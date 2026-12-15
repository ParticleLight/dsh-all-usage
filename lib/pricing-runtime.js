import { COST_SCHEMA_VERSION, builtinTemporalProfileFor, calculateCost, fetchHolidayCalendar, fetchModelsDevCatalog, normalizeCostSnapshot, normalizeModelId, normalizePricingState, officialProviderIds, serializeCostAggregate, serializePricingState, temporalPlanFor } from './pricing.js'
import { billingInstantOf, contextTimeIsFresh, validEventTime } from './usage-core.js'
import { unclassifiedFirstPartyRoute } from './pricing.js'

// One price table row per usage identity; the cap keeps the panel payload bounded.
const MAX_PRICING_ROWS = 500
// The holiday arrangement changes at most once a year (and only for the next
// one); a day-long cache keeps the panel from re-fetching on every open.
const HOLIDAY_CALENDAR_TTL_MS = 24 * 60 * 60 * 1000
// Sync failures persist only their health record; the catalog is untouched.
const PRICING_SYNC_HEALTH_UNIT = 'all_usage_pricing_sync'
const PRICING_SYNC_HEALTH_VERSION = 1
// Node clamps larger setTimeout delays to 1 ms; long sync intervals wait in chunks.
const MAX_PRICING_SYNC_DELAY_MS = 2_147_483_647

export function createPricingRuntime(host) {
  const { state, markStatsChanged } = host
  const { storage } = host.services
  const { coerceIdentity, resolveCurrentPricing } = host.aggregation
  const drainLedgerWrites = (...args) => host.ledger.drainLedgerWrites(...args)
  // Diagnostic: a DeepSeek-looking route that resolved to something other than
  // first-party would lose the peak/off-peak band and quietly under-count. Counting
  // it puts the route into /status, so the next DSH route is noticed without a
  // release instead of waiting for someone to compare a bill.
  const unclassifiedRoutes = new Map()
  const MAX_UNCLASSIFIED_ROUTES = 8
  let lastReconcile = null
  function noteUnclassifiedRoute(identity, resolved) {
    const routeId = unclassifiedFirstPartyRoute(identity, resolved)
    if (routeId === null) return
    const entry = unclassifiedRoutes.get(routeId)
    if (entry === undefined) {
      unclassifiedRoutes.set(routeId, { provider: routeId, count: 1, lastAt: Date.now() })
      while (unclassifiedRoutes.size > MAX_UNCLASSIFIED_ROUTES) unclassifiedRoutes.delete(unclassifiedRoutes.keys().next().value)
      return
    }
    entry.count += 1
    entry.lastAt = Date.now()
  }
  function pricingHealth() {
    const routes = [...unclassifiedRoutes.values()].map((entry) => ({ ...entry })).sort((a, b) => b.count - a.count)
    return { lastReconcile: lastReconcile === null ? null : { ...lastReconcile }, unclassifiedRoutes: routes }
  }
  let pricingMutation = Promise.resolve()
  // Health-only writes are safe only while all non-health pricing state is already durable.
  let pricingDurable = false
  function serializePricingMutation(task) {
    const next = pricingMutation.then(task, task)
    pricingMutation = next.catch(() => {})
    return next
  }

  function usedPricingModels(tierSchedules = null, temporalSchedules = null, detailed = false) {
    const rows = []
    const seen = new Set()
    const scheduleIds = new Map()
    const scheduleIdFor = (tiers) => {
      if (!Array.isArray(tierSchedules) || tiers.length === 0) return null
      const key = JSON.stringify(tiers)
      const existing = scheduleIds.get(key)
      if (existing !== undefined) return existing
      const id = 'tier-' + tierSchedules.length
      scheduleIds.set(key, id)
      tierSchedules.push({ id, tiers: tiers.map((tier) => ({ ...tier })) })
      return id
    }
    // Peak/off-peak plans are shared by every route priced from the same entry,
    // so they travel once per distinct plan exactly like tier schedules do.
    const temporalIds = new Map()
    const temporalScheduleIdFor = (profile) => {
      if (!Array.isArray(temporalSchedules) || profile === null || typeof profile !== 'object') return null
      const policies = Array.isArray(profile.policies) ? profile.policies : []
      if (policies.length === 0) return null
      // Every attached policy carries the hash of its own content, so the plan
      // identity is a cheap join instead of a full serialization per row
      // (falling back to JSON when a hash is missing).
      const key = policies.every((policy) => typeof policy.policyHash === 'string' && policy.policyHash !== '')
        ? policies.map((policy) => policy.policyId + ':' + policy.policyHash).join('|')
        : JSON.stringify(policies)
      const existing = temporalIds.get(key)
      if (existing !== undefined) return existing
      const id = 'temporal-' + temporalSchedules.length
      temporalIds.set(key, id)
      temporalSchedules.push({ id, policies: policies.map((policy) => ({ ...policy })) })
      return id
    }
    const providerKey = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '')
    // Route identity keys are JSON tuples; rebuilding the exact tuple keeps a
    // synthetic row on the same resolution-cache entry a real usage row uses.
    const parseIdentityKey = (identityKey) => {
      if (typeof identityKey !== 'string' || identityKey === '') return null
      let parsed = null
      try { parsed = JSON.parse(identityKey) } catch (err) { return null }
      if (!Array.isArray(parsed) || parsed.length !== 4) return null
      const textOrNull = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
      return { provider: textOrNull(parsed[0]), requestedModel: textOrNull(parsed[1]), actualModel: textOrNull(parsed[2]), legacyLabel: textOrNull(parsed[3]) }
    }
    // The price edit target of a row: the entry that is actually in effect. A
    // priced row edits its resolved entry, an unpriced row gets a new
    // provider-agnostic manual entry keyed by its own model id.
    const basisKeyFor = (identity, resolved) => {
      const priced = resolved.status === 'priced' && typeof resolved.pricingModel === 'string' && resolved.pricingModel !== ''
      const modelId = priced ? resolved.pricingModel : (identity.actualModel || identity.requestedModel || resolved.pricingModel || identity.label || '')
      const provider = priced ? resolved.providerId || '' : ''
      return providerKey(provider) + '\u0000' + normalizeModelId(modelId)
    }
    const coveredBases = new Set()
    const rowOf = (identity, resolved, options = {}) => {
      const tiers = Array.isArray(resolved.tiers) ? resolved.tiers : []
      const tierScheduleId = resolved.tiered === true ? scheduleIdFor(tiers) : null
      const temporalScheduleId = detailed ? temporalScheduleIdFor(resolved.temporalProfile) : null
      coveredBases.add(basisKeyFor(identity, resolved))
      return {
        identityKey: typeof options.identityKey === 'string' ? options.identityKey : identity.identityKey,
        provider: identity.provider,
        requestedModel: identity.requestedModel,
        actualModel: identity.actualModel,
        model: typeof options.model === 'string' && options.model !== '' ? options.model : identity.label,
        status: resolved.status,
        reason: resolved.reason || '',
        pricingModel: resolved.pricingModel || null,
        providerId: resolved.providerId || null,
        source: resolved.source || 'none',
        currency: resolved.currency || 'USD',
        rates: resolved.rates || null,
        tiered: resolved.tiered === true,
        tierCount: tiers.length,
        ...(tierScheduleId === null ? {} : { tierScheduleId }),
        tieredInvalid: resolved.tieredInvalid === true,
        inputTokenSemantics: resolved.inputTokenSemantics || 'fresh',
        multiplier: resolved.multiplier || '1',
        temporalExplicit: resolved.temporalExplicit === true,
        temporalBuiltin: resolved.temporalBuiltin === true,
        temporalConfigInvalid: resolved.temporalConfigInvalid === true,
        ...(detailed ? { usageBacked: options.usageBacked === true } : {}),
        ...(temporalScheduleId === null ? {} : { temporalScheduleId }),
        ...(resolved.temporalRoute !== undefined && resolved.temporalRoute !== null ? { temporalRoute: resolved.temporalRoute } : {}),
        ...(resolved.temporalProfile && Array.isArray(resolved.temporalProfile.policies) && resolved.temporalProfile.policies.length > 0 ? { temporalPolicyId: String(resolved.temporalProfile.policies[0].policyId || ''), temporalTimezone: resolved.temporalProfile.policies[0].timezone === 'UTC' ? 'UTC' : null } : {}),
      }
    }
    for (const item of state.usageByStep.values()) {
      const identity = coerceIdentity(item.identity || item.modelId)
      if (seen.has(identity.identityKey)) continue
      seen.add(identity.identityKey)
      rows.push(rowOf(identity, resolveCurrentPricing(identity), { usageBacked: true }))
      if (rows.length >= MAX_PRICING_ROWS) break
    }
    if (detailed) {
      // Configured rows the ledger never saw: an override or an
      // identity-scoped mapping would otherwise become invisible and
      // un-editable in the merged price table.
      for (const mapping of state.pricingState.mappings) {
        if (rows.length >= MAX_PRICING_ROWS) break
        const identityKey = typeof mapping.identityKey === 'string' ? mapping.identityKey.trim() : ''
        if (identityKey === '' || seen.has(identityKey)) continue
        seen.add(identityKey)
        const parsed = parseIdentityKey(identityKey)
        const provider = parsed !== null ? parsed.provider : (mapping.provider === '' ? null : mapping.provider)
        const model = parsed !== null ? (parsed.actualModel || parsed.requestedModel || parsed.legacyLabel) : (mapping.model !== '' ? mapping.model : (mapping.catalogModelId === '' ? null : mapping.catalogModelId))
        const identity = {
          identityKey,
          provider,
          requestedModel: parsed !== null ? parsed.requestedModel : model,
          actualModel: parsed !== null ? parsed.actualModel : null,
          label: (provider === null ? '' : provider + ' / ') + (model === null || model === '' ? identityKey : model),
          legacy: parsed !== null && parsed.legacyLabel !== null && parsed.provider === null && parsed.requestedModel === null && parsed.actualModel === null,
        }
        rows.push(rowOf(identity, resolveCurrentPricing(identity), { identityKey, model: identity.label, usageBacked: false }))
      }
      for (const entry of state.pricingState.overrides) {
        if (rows.length >= MAX_PRICING_ROWS) break
        const key = providerKey(entry.providerId) + '\u0000' + normalizeModelId(entry.modelId)
        if (coveredBases.has(key)) continue
        coveredBases.add(key)
        // A non-JSON key: it can never collide with a real route key (those are
        // always JSON tuples), so a configured row cannot poison the shared
        // resolution cache the way a constant key would.
        const identity = {
          identityKey: 'override:' + key,
          provider: entry.providerId === '' ? null : entry.providerId,
          requestedModel: entry.modelId,
          actualModel: null,
          label: entry.displayName || entry.modelId,
          legacy: false,
        }
        rows.push(rowOf(identity, resolveCurrentPricing(identity), { identityKey: '', model: entry.displayName || entry.modelId, usageBacked: false }))
      }
    }
    rows.sort((left, right) => {
      if (left.usageBacked !== right.usageBacked) return left.usageBacked === true ? -1 : 1
      return String(left.model).localeCompare(String(right.model))
    })
    return rows
  }
  function pricingModelSearch(query, limit = 20) {
    const raw = typeof query === 'string' ? query.trim().toLowerCase() : ''
    if (raw === '') return []
    const normalized = raw.replace(/\s+/g, ' ')
    const selected = new Map()
    for (const entry of state.pricingState.catalogEntries) {
      const official = officialProviderIds(entry.modelId)
      if (!official.has(String(entry.providerId || '').toLowerCase())) continue
      const modelId = entry.modelId.toLowerCase()
      const displayName = String(entry.displayName || '').toLowerCase()
      if (!modelId.includes(normalized) && !displayName.includes(normalized)) continue
      const score = modelId === normalized ? 0 : modelId.startsWith(normalized) ? 1 : displayName.startsWith(normalized) ? 2 : 3
      const previous = selected.get(entry.modelId)
      // The mapping column previews the target price before saving, so the
      // search result must carry the rates and the built-in peak/off-peak
      // capability (never the whole catalog entry).
      if (previous === undefined || score < previous.score) selected.set(entry.modelId, {
        value: entry.modelId,
        label: entry.displayName,
        providerId: entry.providerId,
        providerName: entry.providerName || '',
        tiered: entry.tiered === true,
        tierCount: Array.isArray(entry.tiers) ? entry.tiers.length : 0,
        rates: { input: entry.input, output: entry.output, cacheRead: entry.cacheRead, cacheWrite: entry.cacheWrite },
        builtinTemporal: builtinTemporalProfileFor(entry.modelId) !== null,
        score,
      })
    }
    return Array.from(selected.values()).sort((a, b) => a.score - b.score || a.value.localeCompare(b.value)).slice(0, Math.max(1, Math.min(50, Number.isInteger(limit) ? limit : 20))).map(({ score, ...entry }) => entry)
  }
  // The route list only changes when the ledger or the pricing state changes, and
  // building it walks every usage row (~65k here) plus the resolution of each
  // route. The cache keeps the last revision's result, so the per-refresh pricing
  // snapshot and the detail table stop paying that walk.
  let usedModelsCache = { key: '', rows: null }
  function usedPricingModelsCached(tierSchedules, temporalSchedules, detailed) {
    const key = String(state.dataRevision) + ':' + String(state.pricingRevision) + (detailed ? ':d' : ':s')
    if (usedModelsCache.rows !== null && usedModelsCache.key === key) {
      // The schedules travel with the rows; a cached result hands back its own
      // copies so a caller cannot mutate them.
      if (detailed) {
        tierSchedules.push(...usedModelsCache.tierSchedules.map((entry) => ({ id: entry.id, tiers: entry.tiers.map((tier) => ({ ...tier })) })))
        temporalSchedules.push(...usedModelsCache.temporalSchedules.map((entry) => ({ id: entry.id, policies: entry.policies.map((policy) => ({ ...policy })) })))
      }
      return usedModelsCache.rows
    }
    const rows = usedPricingModels(tierSchedules, temporalSchedules, detailed)
    usedModelsCache = {
      key,
      rows,
      tierSchedules: detailed ? tierSchedules.map((entry) => ({ id: entry.id, tiers: entry.tiers.map((tier) => ({ ...tier })) })) : [],
      temporalSchedules: detailed ? temporalSchedules.map((entry) => ({ id: entry.id, policies: entry.policies.map((policy) => ({ ...policy })) })) : [],
    }
    return rows
  }
  function pricingSnapshot(options = {}) {
    const pricingStateSnapshot = state.pricingState
    const detailed = options.detailed !== false
    const tierSchedules = detailed ? [] : null
    const temporalSchedules = detailed ? [] : null
    const snapshot = {
      schemaVersion: pricingStateSnapshot.schemaVersion,
      source: { ...pricingStateSnapshot.source },
      sync: { ...pricingStateSnapshot.sync },
      catalogModelCount: pricingStateSnapshot.catalogEntries.length,
      overrideCount: pricingStateSnapshot.overrides.length,
      mappingCount: pricingStateSnapshot.mappings.length,
      configured: pricingStateSnapshot.catalogEntries.length > 0 || pricingStateSnapshot.overrides.length > 0 || pricingStateSnapshot.mappings.length > 0,
      health: pricingHealth(),
      usedModels: usedPricingModelsCached(tierSchedules, temporalSchedules, detailed),
      cost: serializeCostAggregate(state.totals.cost),
    }
    if (detailed) {
      snapshot.config = {
        sync: { ...pricingStateSnapshot.sync },
        mappings: pricingStateSnapshot.mappings.map((mapping) => ({ ...mapping })),
        // providerId and the peak/off-peak plan must round-trip: dropping
        // providerId would turn a provider-scoped manual price into a
        // provider-agnostic one on the next save (and would stop it from
        // being found as a mapping target).
        overrides: pricingStateSnapshot.overrides.map((entry) => ({
          ...entry,
          ...(Array.isArray(entry.tiers) ? { tiers: entry.tiers.map((tier) => ({ ...tier })) } : {}),
          ...(entry.temporalPricing === undefined ? {} : { temporalPricing: JSON.parse(JSON.stringify(entry.temporalPricing)) }),
        })),
      }
      snapshot.tierSchedules = tierSchedules
      snapshot.temporalSchedules = temporalSchedules
    }
    return snapshot
  }
  async function loadPricing() {
    if (storage === undefined || storage.backend === undefined || typeof storage.backend.get !== 'function') return
    try {
      const backend = storage.backend.get('json')
      if (backend === undefined || backend === null || backend.kv === undefined) return
      const unit = await backend.kv.open({ name: 'all_usage_pricing', version: 0, tables: [], hasGlobal: true })
      if (state.disposed) { await unit.close().catch(() => {}); return }
      state.pricingUnit = unit
      const snapshot = await unit.loadAll()
      if (state.disposed) return
      const global = snapshot && snapshot.global
      const raw = global && typeof global === 'object' && global.pricing !== undefined ? global.pricing : global
      state.pricingState = normalizePricingState(raw)
      state.pricingResolutionCache.clear()
      pricingDurable = true
      // Failure cooldowns live in a small sidecar so error-only changes never rewrite
      // the catalog. A newer catalog sync (or legacy embedded sync state) wins over
      // a stale sidecar; equal attempts prefer the sidecar, which is written last.
      let healthUnit = null
      try {
        healthUnit = await backend.kv.open({ name: PRICING_SYNC_HEALTH_UNIT, version: 0, tables: [], hasGlobal: true })
        if (healthUnit === unit) {
          // Older in-memory KV stubs return one object for every name; never write
          // the lightweight record into the catalog unit.
          healthUnit = null
        } else if (state.disposed) {
          await healthUnit.close().catch(() => {})
          healthUnit = null
        } else {
          state.pricingSyncUnit = healthUnit
          const healthSnapshot = await healthUnit.loadAll()
          if (state.disposed) return
          const healthGlobal = healthSnapshot && healthSnapshot.global
          if (healthGlobal && healthGlobal.version === PRICING_SYNC_HEALTH_VERSION && healthGlobal.sync && typeof healthGlobal.sync === 'object') {
            const health = normalizeSyncHealth(healthGlobal.sync)
            const embedded = state.pricingState.sync
            if (health.lastAttemptAt > 0 && health.lastAttemptAt >= embedded.lastAttemptAt) {
              embedded.lastAttemptAt = health.lastAttemptAt
              embedded.lastSuccessAt = health.lastSuccessAt
              embedded.lastError = health.lastError
              const source = healthGlobal.source
              if (source && typeof source === 'object' && typeof source.hash === 'string' && source.hash === state.pricingState.source.catalogHash) {
                if (Number.isFinite(source.fetchedAt) && source.fetchedAt > state.pricingState.source.fetchedAt) state.pricingState.source.fetchedAt = source.fetchedAt
                state.pricingState.source.lastError = typeof source.lastError === 'string' ? source.lastError.slice(0, 500) : ''
              }
            }
          }
        }
      } catch (err) {
        state.pricingSyncUnit = null
        if (healthUnit !== null && healthUnit !== unit) await healthUnit.close().catch(() => {})
        console.error('[all-usage] pricing sync health unavailable:', err)
      }
    } catch (err) {
      console.error('[all-usage] pricing catalog unavailable:', err)
    }
  }
  function persistPricing() {
    if (state.disposed) return Promise.reject(new Error('pricing-storage-unavailable'))
    const payload = { pricing: serializePricingState(state.pricingState) }
    const operation = state.pricingWriteChain.then(async () => {
      const unit = state.pricingUnit
      if (unit === null || unit === undefined || typeof unit.setGlobal !== 'function') throw new Error('pricing-storage-unavailable')
      await unit.setGlobal(payload)
    })
    state.pricingWriteChain = operation.catch((err) => {
      console.error('[all-usage] pricing persist failed:', err)
    })
    return operation
  }
  async function persistPricingResult() {
    const pricing = pricingSnapshot()
    try {
      await persistPricing()
      pricingDurable = true
      return { ok: true, applied: true, persisted: true, pricing }
    } catch (err) {
      pricingDurable = false
      return { ok: false, messageCode: 'persistence-failed', stage: 'pricing', applied: true, persisted: false, pricing }
    }
  }
  function normalizeSyncHealth(sync) {
    return {
      lastAttemptAt: Number.isFinite(sync.lastAttemptAt) ? sync.lastAttemptAt : 0,
      lastSuccessAt: Number.isFinite(sync.lastSuccessAt) ? sync.lastSuccessAt : 0,
      lastError: typeof sync.lastError === 'string' ? sync.lastError.slice(0, 500) : '',
    }
  }
  function persistPricingSyncHealth() {
    if (state.disposed) return Promise.reject(new Error('pricing-storage-unavailable'))
    const source = state.pricingState.source
    const payload = {
      version: PRICING_SYNC_HEALTH_VERSION,
      sync: normalizeSyncHealth(state.pricingState.sync),
      source: { hash: source.catalogHash, fetchedAt: source.fetchedAt, lastError: typeof source.lastError === 'string' ? source.lastError.slice(0, 500) : '' },
    }
    const prior = state.pricingSyncWriteChain && typeof state.pricingSyncWriteChain.then === 'function' ? state.pricingSyncWriteChain : Promise.resolve()
    const operation = prior.then(async () => {
      const unit = state.pricingSyncUnit
      if (unit === null || unit === undefined || unit === state.pricingUnit || typeof unit.setGlobal !== 'function') throw new Error('pricing-storage-unavailable')
      await unit.setGlobal(payload)
    })
    state.pricingSyncWriteChain = operation.catch((err) => {
      console.error('[all-usage] pricing sync health persist failed:', err)
    })
    return operation
  }
  async function persistPricingSyncHealthResult() {
    const pricing = pricingSnapshot()
    try {
      await persistPricingSyncHealth()
      return { ok: true, applied: true, persisted: true, pricing }
    } catch (err) {
      return { ok: false, messageCode: 'persistence-failed', stage: 'pricing', applied: true, persisted: false, pricing }
    }
  }
  async function syncPricing(force = false) {
    // Reference FX is independent of catalog/pricing mutations and never reprices USD facts.
    const [pricing, exchangeRate] = await Promise.allSettled([
      serializePricingMutation(() => syncPricingOnce(force)),
      Promise.resolve().then(() => host.exchangeRate.fetchExchangeRate(force)),
    ])
    if (pricing.status === 'rejected') throw pricing.reason
    return { ...pricing.value, exchangeRate: exchangeRate.status === 'fulfilled' ? exchangeRate.value : { status: 'error', messageCode: 'exchange-rate-fetch-failed' } }
  }
  async function syncPricingOnce(force) {
    await Promise.all([state.pricingReady, state.ledgerReady])
    if (state.pricingSyncInFlight) return { ok: false, message: 'pricing-sync-in-progress', pricing: pricingSnapshot() }
    const now = Date.now()
    const lastSyncAt = Math.max(state.pricingState.sync.lastSuccessAt, state.pricingState.sync.lastAttemptAt)
    if (!force && lastSyncAt > 0 && now - lastSyncAt < state.pricingState.sync.intervalMs) return { ok: true, skipped: true, pricing: pricingSnapshot() }
    state.pricingSyncInFlight = true
    state.pricingState.sync.lastAttemptAt = now
    try {
      const result = await fetchModelsDevCatalog()
      if (!result.ok) {
        state.pricingState.source.lastError = result.error
        state.pricingState.sync.lastError = result.error
        // A failed attempt changes only sync health, not any configured price,
        // so it must not invalidate the query snapshot/records caches.
        markStatsChanged('sync-health')
        const saved = await persistPricingSyncHealthResult()
        return saved.persisted
          ? { ...saved, ok: false, message: result.error, reestimated: false }
          : { ...saved, reestimated: false }
      }
      const previousHash = state.pricingState.source && state.pricingState.source.catalogHash !== undefined ? String(state.pricingState.source.catalogHash) : ''
      const sameCatalog = previousHash !== '' && result.catalog.catalogHash === previousHash
      if (!sameCatalog) pricingDurable = false
      state.pricingState = normalizePricingState({
        ...serializePricingState(state.pricingState),
        source: { url: result.catalog.sourceUrl, fetchedAt: result.catalog.fetchedAt, catalogHash: result.catalog.catalogHash, lastError: '' },
        sync: { ...state.pricingState.sync, lastSuccessAt: result.catalog.fetchedAt, lastError: '' },
        catalogEntries: result.catalog.entries,
      })
      state.pricingResolutionCache.clear()
      const reconciliation = await reconcileUsageCostsOnce({ backfill: true })
      const backfill = reconciliation.backfill
      const temporal = reconciliation.temporal
      // Only catalog changes, newly priced usage, or temporal snapshot
      // reconciliation can alter computed costs; a successful sync with an
      // unchanged catalog must not invalidate the query snapshot, scoped caches,
      // or records cursors. The sync-health bump still rebuilds the snapshot
      // cache so lastSuccessAt is not stale on the next full response.
      if (String(result.catalog.catalogHash || '') !== previousHash || backfill.priced > 0 || temporal.reconciled > 0) markStatsChanged('pricing')
      else markStatsChanged('sync-health')
      const hasHealthStore = !state.disposed && state.pricingSyncUnit && state.pricingSyncUnit !== state.pricingUnit
      let saved
      if (sameCatalog && pricingDurable && hasHealthStore) {
        // Only timestamps changed. Keep the catalog on disk and advance its small health
        // record; if that cannot be saved, fall back to persisting the full state.
        saved = await persistPricingSyncHealthResult()
        if (!saved.persisted) saved = await persistPricingResult()
      } else {
        saved = await persistPricingResult()
        if (saved.persisted && hasHealthStore) {
          try { await persistPricingSyncHealth() } catch (err) {
            // The saved catalog also contains these sync fields and has a newer attempt,
            // so a stale health file is ignored on restart if this optional write fails.
          }
        }
      }
      await drainLedgerWrites()
      return { ...saved, skipped: false, backfill, reestimated: reconciliation.completed }
    } finally {
      state.pricingSyncInFlight = false
      schedulePricingSync()
    }
  }
  /** Price frozen facts; only the ledger port may publish a candidate. */
  async function visitPricingRows(visitor, options = {}) {
    const visitors = Array.isArray(visitor) ? visitor : [visitor]
    const generation = state.aggregationGeneration
    const current = () => !state.disposed && generation === state.aggregationGeneration && options.signal?.aborted !== true
    const ledger = { accepted: 0, applied: 0, persisted: 0, dirty: 0, failed: 0, lastFailure: null }
    let completed = true
    const sessions = new Set()
    for (const item of state.usageByStep.values()) if (typeof item.sid === 'string') sessions.add(item.sid)
    if (state.perSession instanceof Map) for (const sid of state.perSession.keys()) sessions.add(sid)
    for (const sid of sessions) {
      if (!current()) { completed = false; break }
      if (typeof host.ledger?.readCostSnapshot !== 'function' || typeof host.ledger?.commitCostPatch !== 'function') {
        completed = false
        ledger.failed += 1
        ledger.lastFailure = { code: 'UNAVAILABLE', phase: 'queued', accepted: false }
        break
      }
      const snapshot = await host.ledger.readCostSnapshot(sid)
      if (!current()) { completed = false; break }
      if (snapshot === undefined || snapshot === null || snapshot.facts.generation !== generation) {
        completed = false
        ledger.failed += 1
        ledger.lastFailure = { code: 'MISSING', phase: 'queued', accepted: false }
        continue
      }
      const currentCosts = new Map(snapshot.currentCosts.map(item => [item.key, item.cost]))
      const costs = []
      const changes = []
      const considered = new Map()
      for (const fact of snapshot.facts.rows) {
        const item = { ...fact, cost: currentCosts.get(fact.key) }
        let changed = false
        for (const descriptor of visitors) {
          const next = descriptor.visit(item)
          if (next === null) continue
          considered.set(descriptor, (considered.get(descriptor) || 0) + 1)
          if (next.cost === null) continue
          item.cost = next.cost
          changes.push({ key: fact.key, stats: descriptor.stats, field: descriptor.field })
          changed = true
        }
        if (changed) costs.push({ key: fact.key, cost: item.cost })
      }
      // Even an unchanged candidate must confirm storage-owned durable debt.
      if (!current()) { completed = false; break }
      const receipt = await host.ledger.commitCostPatch(sid, { expectedFact: snapshot.expectedFact, costs, generation }, { signal: options.signal })
      if (receipt.accepted === true || receipt.code === 'NOOP' && receipt.persisted === true && receipt.dirty !== true) {
        for (const [descriptor, count] of considered) descriptor.stats.considered += count
      }
      if (receipt.accepted === true) {
        ledger.accepted += 1
        ledger.applied += receipt.applied
        const appliedKeys = new Set(receipt.appliedKeys)
        for (const change of changes) if (appliedKeys.has(change.key)) change.stats[change.field] += 1
      }
      if (receipt.persisted === true) ledger.persisted += 1
      if (receipt.dirty === true) ledger.dirty += 1
      if (!((receipt.code === 'NOOP' || receipt.code === 'APPLIED' && receipt.accepted === true) && receipt.persisted === true && receipt.dirty !== true)) {
        completed = false
        ledger.failed += 1
        ledger.lastFailure = { code: receipt.code, phase: receipt.phase, accepted: receipt.accepted === true }
      }
      if (!current()) { completed = false; break }
    }
    return { completed: completed && current(), ledger }
  }
  function backfillCostVisitor() {
    return (item) => {
      const oldCost = normalizeCostSnapshot(item.cost)
      if (oldCost !== null && oldCost.pricingMode === 'official-model' && oldCost.status === 'priced') return null
      const billing = billingInstantOf(item, oldCost)
      const next = calculateCost(item.values, resolveCurrentPricing(item.identity || item.modelId), billing.at, billing.source)
      const temporalFailClosed = next.status === 'unsupported' && typeof next.reason === 'string' && next.reason.startsWith('temporal-')
      if (next.status !== 'priced' && !temporalFailClosed) return { cost: null }
      if (costSnapshotEquivalent(oldCost, next)) return { cost: null }
      return { cost: next }
    }
  }
  function pricingRemaining() {
    return state.totals.cost.unpricedCalls + state.totals.cost.ambiguousCalls + state.totals.cost.unsupportedCalls
  }
  function backfillUnpricedCosts(options = {}) {
    return serializePricingMutation(() => backfillUnpricedCostsOnce(options))
  }
  async function backfillUnpricedCostsOnce(options) {
    const stats = { considered: 0, priced: 0 }
    const traversal = await visitPricingRows({ visit: backfillCostVisitor(), stats, field: 'priced' }, options)
    return { ...stats, remaining: pricingRemaining(), completed: traversal.completed, ledger: traversal.ledger }
  }

  function costSnapshotEquivalent(left, right) {
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
    if (left.schemaVersion !== right.schemaVersion || left.status !== right.status || left.currency !== right.currency || left.pricingModel !== right.pricingModel || left.providerId !== right.providerId || left.inputTokenSemantics !== right.inputTokenSemantics || left.multiplier !== right.multiplier || left.billableInputTokens !== right.billableInputTokens || left.billableOutputTokens !== right.billableOutputTokens || left.baseTotal !== right.baseTotal || left.total !== right.total || left.reason !== right.reason || left.tiered !== right.tiered || left.contextTokens !== right.contextTokens || left.pricingAt !== right.pricingAt || left.pricingTimeSource !== right.pricingTimeSource || left.pricingBand !== right.pricingBand || left.pricingHoliday !== right.pricingHoliday || left.pricingPolicyId !== right.pricingPolicyId || left.pricingPolicyHash !== right.pricingPolicyHash || left.pricingTimezone !== right.pricingTimezone || left.temporalApplicable !== right.temporalApplicable || left.temporalExemptReason !== right.temporalExemptReason) return false
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      if (left.breakdown !== null && left.breakdown !== undefined && right.breakdown !== null && right.breakdown !== undefined) {
        if (left.breakdown[key] !== right.breakdown[key]) return false
      }
      if (left.rates[key] !== right.rates[key] || right.rates[key] === undefined) return false
    }
    const leftTier = left.selectedTier || null
    const rightTier = right.selectedTier || null
    if (leftTier === null !== (rightTier === null)) return false
    if (leftTier !== null && (leftTier.type !== rightTier.type || leftTier.size !== rightTier.size)) return false
    return true
  }
  function snapshotPolicyMatches(rawCost, resolved) {
    const exemptReason = rawCost.temporalExemptReason
    const route = resolved.temporalRoute
    if (exemptReason === 'route-not-official') return route !== 'official' && route !== 'mapped'
    if (exemptReason === 'no-temporal-profile' && resolved.temporalProfile === undefined && resolved.temporalConfigInvalid !== true) return true
    if (typeof rawCost.pricingPolicyId !== 'string' || typeof rawCost.pricingPolicyHash !== 'string') return false
    const policies = resolved.temporalProfile && Array.isArray(resolved.temporalProfile.policies) ? resolved.temporalProfile.policies : []
    if (!policies.some((policy) => policy.policyId === rawCost.pricingPolicyId && policy.policyHash === rawCost.pricingPolicyHash)) return false
    const plan = temporalPlanFor(resolved, rawCost.pricingAt)
    if (plan.status !== 'applied') return false
    return plan.policyHash === rawCost.pricingPolicyHash && plan.band === rawCost.pricingBand
  }
  function temporalCostVisitor(force) {
    return (item) => {
      const rawCost = item.cost
      if (rawCost === null || rawCost === undefined || typeof rawCost !== 'object' || rawCost.pricingMode !== 'official-model') return null
      const identity = coerceIdentity(item.identity || item.modelId)
      const resolved = resolveCurrentPricing(identity)
      const route = resolved.temporalRoute
      if (route !== 'official' && route !== 'mapped') return null
      const legacyShape = rawCost.schemaVersion !== COST_SCHEMA_VERSION || rawCost.pricingTimeSource === null || rawCost.pricingTimeSource === undefined || rawCost.pricingTimeSource === 'legacy-unknown'
      const ownStamp = Number.isFinite(item.ownContextAt) && item.ownContextAt === rawCost.pricingAt
      const staleInstant = rawCost.pricingTimeSource === 'request-context' && Number.isFinite(rawCost.pricingAt) && validEventTime(item.time)
        && !ownStamp && !contextTimeIsFresh(rawCost.pricingAt, item.time)
      if (!legacyShape && !force && !staleInstant) {
        if (rawCost.status === 'priced' && snapshotPolicyMatches(rawCost, resolved)) return null
        if (rawCost.status !== 'priced') return null
      }
      const oldCost = normalizeCostSnapshot(rawCost)
      const billing = billingInstantOf(item, oldCost, !staleInstant)
      const next = calculateCost(item.values, resolved, billing.at, billing.source)
      if (costSnapshotEquivalent(oldCost, next) && rawCost.schemaVersion === next.schemaVersion) return { cost: null }
      return { cost: next }
    }
  }
  /** Preserve event-time snapshots on catalog refresh; reprice all rows only on demand. */
  function reconcileTemporalPricing(options = {}) {
    return serializePricingMutation(() => reconcileTemporalPricingOnce(options))
  }
  async function reconcileTemporalPricingOnce(options) {
    const stats = { considered: 0, reconciled: 0 }
    const traversal = await visitPricingRows({ visit: temporalCostVisitor(options.force === true), stats, field: 'reconciled' }, options)
    lastReconcile = { at: Date.now(), backfill: null, temporal: { ...stats } }
    return { ...stats, completed: traversal.completed, ledger: traversal.ledger }
  }
  function reconcileUsageCosts(options = {}) {
    return serializePricingMutation(() => reconcileUsageCostsOnce(options))
  }
  async function reconcileUsageCostsOnce(options) {
    const backfill = { considered: 0, priced: 0 }
    const temporal = { considered: 0, reconciled: 0 }
    const visitors = []
    if (options.backfill === true) visitors.push({ visit: backfillCostVisitor(), stats: backfill, field: 'priced' })
    if (options.temporal !== false) visitors.push({ visit: temporalCostVisitor(options.force === true), stats: temporal, field: 'reconciled' })
    const traversal = await visitPricingRows(visitors, options)
    const result = { backfill: { ...backfill, remaining: pricingRemaining() }, temporal: { ...temporal }, completed: traversal.completed, ledger: traversal.ledger }
    lastReconcile = { at: Date.now(), backfill: { ...result.backfill }, temporal: { ...result.temporal } }
    return result
  }
  function updatePricingState(raw, backfill, repriceTemporal = false) {
    return serializePricingMutation(async () => {
      const result = await updatePricingStateOnce(raw, backfill, repriceTemporal)
      const saved = await persistPricingResult()
      return { ...saved, backfill: result.backfill, reestimated: result.completed }
    })
  }
  async function updatePricingStateOnce(raw, backfill, repriceTemporal) {
    const input = raw && typeof raw === 'object' && raw.pricing && typeof raw.pricing === 'object' ? raw.pricing : raw
    const current = serializePricingState(state.pricingState)
    const merged = { ...current, ...(input && typeof input === 'object' ? input : {}) }
    if (input && typeof input === 'object' && input.sync && typeof input.sync === 'object' && !Array.isArray(input.sync)) merged.sync = { ...current.sync, ...input.sync }
    state.pricingState = normalizePricingState(merged)
    state.pricingResolutionCache.clear()
    pricingDurable = false
    const reconciliation = await reconcileUsageCostsOnce({ backfill: backfill === true, force: repriceTemporal === true })
    const result = reconciliation.backfill
    const temporal = reconciliation.temporal
    markStatsChanged('pricing')
    schedulePricingSync()
    return { backfill: { ...result, temporalReconciled: temporal.reconciled }, completed: reconciliation.completed }
  }
  /**
   * Fetch one year of the Chinese holiday arrangement for the editor. Nothing is
   * persisted here: the panel freezes the returned dates into a pricing policy,
   * which is what makes later reconciliation reproducible.
   */
  async function loadHolidayCalendar(year) {
    const cache = state.holidayCache instanceof Map ? state.holidayCache : (state.holidayCache = new Map())
    const key = String(Number(year))
    const cached = cache.get(key)
    if (cached !== undefined && Date.now() - cached.fetchedAt < HOLIDAY_CALENDAR_TTL_MS) return { ok: true, cached: true, ...cached }
    const result = await fetchHolidayCalendar(year)
    if (!result.ok) return result
    const entry = {
      year: result.calendar.year,
      dates: result.calendar.dates,
      paperUrl: result.calendar.paperUrl,
      sourceUrl: result.calendar.sourceUrl,
      fetchedAt: result.calendar.fetchedAt,
    }
    cache.set(key, entry)
    return { ok: true, cached: false, ...entry }
  }
  function schedulePricingSync() {
    if (state.pricingSyncTimer !== null) { clearTimeout(state.pricingSyncTimer); state.pricingSyncTimer = null }
    if (state.disposed || state.pricingState.sync.autoEnabled !== true) return
    const now = Date.now()
    const dueAt = nextPricingSyncDueAt(now)
    const delay = Math.min(MAX_PRICING_SYNC_DELAY_MS, Math.max(0, dueAt - now))
    state.pricingSyncTimer = setTimeout(() => {
      state.pricingSyncTimer = null
      if (state.disposed || state.pricingState.sync.autoEnabled !== true) return
      const now = Date.now()
      if (now < nextPricingSyncDueAt(now)) { schedulePricingSync(); return }
      void syncPricing(true).catch((err) => {
        console.error('[all-usage] background pricing sync failed:', err)
      })
    }, delay)
    if (state.pricingSyncTimer && typeof state.pricingSyncTimer.unref === 'function') state.pricingSyncTimer.unref()
  }
  function nextPricingSyncDueAt(now) {
    const { lastSuccessAt, lastAttemptAt, intervalMs } = state.pricingState.sync
    const lastSyncAt = Math.max(lastSuccessAt, lastAttemptAt)
    return lastSyncAt > 0 ? lastSyncAt + intervalMs : now
  }


  return {
    usedPricingModels,
    pricingModelSearch,
    pricingSnapshot,
    loadPricing,
    persistPricing,
    syncPricing,
    backfillUnpricedCosts,
    reconcileTemporalPricing,
    reconcileUsageCosts,
    noteUnclassifiedRoute,
    pricingHealth,
    updatePricingState,
    schedulePricingSync,
    loadHolidayCalendar
  }
}
