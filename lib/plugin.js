import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createAggregation } from './aggregation.js'
import { createBalance } from './balance.js'
import { createExchangeRate } from './exchange-rate.js'
import { registerRoutes } from './http.js'
import { RETIRED_WORKSPACE_ID, createLedger } from './ledger.js'
import { createPricingRuntime } from './pricing-runtime.js'
import { createSessionSync } from './session-sync.js'
import { createCostAccumulator, createEmptyPricingState } from './pricing.js'
import { createVersionCheck } from './version-check.js'

const name = 'dsh-all-usage'
// The page is served from this package, so a version mismatch between the
// running host and the page means DSH is still executing an older plugin (it
// only imports at startup). Publishing it lets the panel say so instead of
// leaving the user to guess why a new panel talks to an old payload.
const pluginVersion = (() => {
  try {
    const meta = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return typeof meta.version === 'string' ? meta.version : ''
  } catch (error) {
    return ''
  }
})()
const inject = ['sessionQuery', 'workspaceRegistry', 'timer', 'sessionPersistence', 'storage', 'webServer']

function apply(ctx) {
  const services = {
    credentials: ctx.get('credentials'),
    settings: ctx.get('settings'),
    storage: ctx.get('storage'),
    webServer: ctx.get('webServer'),
    sessionPersistence: ctx.get('sessionPersistence'),
  }
  const requestToken = randomBytes(32).toString('base64url')
  const state = {
    wsMeta: new Map(),
    // True once recorded usage from a vanished workspace was moved into the
    // shared "deleted" bucket; the bucket row is only advertised when it holds
    // something.
    retiredBucketUsed: false,
    // Last client-side environment report (diagnostics only): the desktop host
    // cannot be inspected from outside the app.
    clientEnv: null,
    pathIndex: new Map(),
    memberOf: new Map(),
    byDay: new Map(),
    byDayUtc: new Map(),
    perWorkspace: new Map(),
    perModel: new Map(),
    // One digest per session (day/workspace/model buckets) so a session can be
    // unwound from the cubes without keeping its detail rows in memory.
    perSession: new Map(),
    usageByStep: new Map(),
    turnRecords: new Map(),
    usageByLocalDate: new Map(),
    usageByUtcDate: new Map(),
    sessionModel: new Map(),
    sessionContextTimes: new Map(),
    totals: { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: createCostAccumulator() },
    sessionCount: new Set(),
    sessionSeq: new Map(),
    chains: new Map(),
    liveResyncPending: new Set(),
    liveResyncTriggers: new Map(),
    liveResyncTimers: new Map(),
    liveResyncAttempts: new Map(),
    scan: { started: false, done: false, scanned: 0, total: 0, failed: 0 },
    aliases: {},
    kvUnit: null,
    aliasWriteChain: Promise.resolve(),
    aliasesReady: Promise.resolve(),
    balanceCache: { fetchedAt: 0, payload: null },
    requestToken,
    // The status poll must be able to notice that the capability rotated without
    // being handed the capability itself: this id is derived from the token, so it
    // changes exactly when the token does and reveals nothing about it.
    capabilityId: createHash('sha256').update(requestToken).digest('base64url').slice(0, 16),
    instanceId: randomBytes(12).toString('base64url'),
    pluginVersion,
    statsRevision: 0,
    dataRevision: 0,
    metadataRevision: 0,
    scanRevision: 0,
    pricingRevision: 0,
    statsUpdatedAt: Date.now(),
    statsDirtyScheduled: false,
    statsDirtyKinds: new Set(),
    sync: {
      lastStartedAt: 0,
      lastCompletedAt: 0,
      lastErrorAt: 0,
      lastErrorCode: null,
      persistenceSnapshotsAvailable: false,
      sessionsTotal: 0,
      sessionsRead: 0,
      sessionsSkippedByRevision: 0,
      sessionsRestoredFromLedger: 0,
      sessionsFailed: 0,
      // Cumulative registry-probe diagnostics. They deliberately survive a
      // baseline reset so the status endpoint can show whether the
      // `domain/changed` fast path fires at all on this host.
      workspaceProbeEvents: 0,
      workspaceSyncRuns: 0,
      workspaceSyncAdded: 0,
      workspaceSyncRemoved: 0,
      workspaceSyncDeferred: 0,
    },
    ledgerRecords: new Map(),
    // The shard filenames are the index; a record is read (and cached, LRU by size)
    // only when something asks for it, so the whole ledger is never resident.
    ledgerKeys: new Set(),
    // date -> { sessionId -> rows on that date }: how /records finds the sessions a
    // range needs without the detail rows staying resident.
    sessionsByLocalDate: new Map(),
    sessionsByUtcDate: new Map(),
    rowTouch: new Map(),
    ledgerRecordSizes: new Map(),
    ledgerRecordBytes: 0,
    queryCache: new Map(),
    recordsQueryCache: new Map(),
    snapshotCache: null,
    ledgerRevision: Date.now(),
    ledgerUnit: null,
    ledgerReady: Promise.resolve(),
    ledgerWriteChain: Promise.resolve(),
    ledgerPending: new Map(),
    ledgerWriting: new Set(),
    ledgerWriteWaiters: new Map(),
    ledgerWriteRunning: false,
    ledgerWriteScheduled: false,
    ledgerWriteTimer: null,
    ledgerDirtySessions: new Set(),
    ledgerDirtyEpochs: new Map(),
    ledgerWriteFailedSessions: new Set(),
    pricingState: createEmptyPricingState(),
    pricingResolutionCache: new Map(),
    holidayCache: new Map(),
    pricingUnit: null,
    pricingSyncUnit: null,
    pricingReady: Promise.resolve(),
    pricingWriteChain: Promise.resolve(),
    pricingSyncWriteChain: Promise.resolve(),
    pricingSyncInFlight: false,
    pricingSyncTimer: null,
    aggregationGeneration: 0,
    disposed: false,
    baselineRetryDelay: 1000,
    baselineRetryScheduled: false,
    baselineFallbackTimer: null,
    knownSessionIds: new Set(),
    reconcileHintScheduled: false,
    reconcilePending: false,
    reconcileInFlight: false,
    reconcileTimer: null,
    workspaceSyncTimer: null,
    workspaceSyncDeferred: false,
    workspaceProbeTimer: null,
    workspaceSyncInFlight: false,
    workspaceSyncPending: false,
  }

  const host = { ctx, services, state, webServer: services.webServer, aggregation: null, ledger: null, pricing: null, balance: null, exchangeRate: null, sessionSync: null, aliases: null }
  function commitPendingStats() {
    if (!state.statsDirtyScheduled) return
    state.statsDirtyScheduled = false
    const kinds = state.statsDirtyKinds
    state.statsDirtyKinds = new Set()
    if (state.disposed) return
    state.statsRevision += 1
    if (kinds.has('data')) state.dataRevision += 1
    if (kinds.has('metadata')) state.metadataRevision += 1
    if (kinds.has('scan')) state.scanRevision += 1
    if (kinds.has('pricing')) state.pricingRevision += 1
    state.statsUpdatedAt = Date.now()
  }
  function markStatsChanged(kind = 'data') {
    const kinds = Array.isArray(kind) ? kind : [kind]
    let recordsChanged = false
    for (const value of kinds) {
      if (value !== 'data' && value !== 'metadata' && value !== 'scan' && value !== 'pricing') continue
      state.statsDirtyKinds.add(value)
      if (value === 'data' || value === 'pricing') recordsChanged = true
    }
    state.snapshotCache = null
    // Scope results are keyed by the revision, so a superseded entry can never be
    // read again — dropping it here keeps the cache at "live revisions only"
    // instead of letting old 30-115 KB results sit until the size cap evicts them.
    if (recordsChanged) state.queryCache.clear()
    if (recordsChanged) state.recordsQueryCache.clear()
    if (state.disposed || state.statsDirtyScheduled) return
    state.statsDirtyScheduled = true
    if (typeof queueMicrotask === 'function') queueMicrotask(commitPendingStats)
    else Promise.resolve().then(commitPendingStats)
  }
  function resetSyncState() {
    state.sync.lastStartedAt = 0
    state.sync.lastCompletedAt = 0
    state.sync.lastErrorAt = 0
    state.sync.lastErrorCode = null
    state.sync.persistenceSnapshotsAvailable = false
    state.sync.sessionsTotal = 0
    state.sync.sessionsRead = 0
    state.sync.sessionsSkippedByRevision = 0
    state.sync.sessionsRestoredFromLedger = 0
    state.sync.sessionsFailed = 0
  }
  function beginSync() {
    resetSyncState()
    state.sync.lastStartedAt = Date.now()
    markStatsChanged('scan')
  }
  function noteSyncError(code) {
    state.sync.lastErrorAt = Date.now()
    state.sync.lastErrorCode = code
    markStatsChanged('scan')
  }
  function syncSnapshot() {
    return {
      lastStartedAt: state.sync.lastStartedAt,
      lastCompletedAt: state.sync.lastCompletedAt,
      lastErrorAt: state.sync.lastErrorAt,
      lastErrorCode: state.sync.lastErrorCode,
      persistenceSnapshotsAvailable: state.sync.persistenceSnapshotsAvailable,
      sessionsTotal: state.sync.sessionsTotal,
      sessionsRead: state.sync.sessionsRead,
      sessionsSkippedByRevision: state.sync.sessionsSkippedByRevision,
      sessionsRestoredFromLedger: state.sync.sessionsRestoredFromLedger,
      sessionsFailed: state.sync.sessionsFailed,
      workspaceProbeEvents: state.sync.workspaceProbeEvents,
      workspaceSyncRuns: state.sync.workspaceSyncRuns,
      workspaceSyncAdded: state.sync.workspaceSyncAdded,
      workspaceSyncRemoved: state.sync.workspaceSyncRemoved,
      workspaceSyncDeferred: state.sync.workspaceSyncDeferred,
    }
  }
  Object.assign(host, { commitPendingStats, markStatsChanged, resetSyncState, beginSync, noteSyncError, syncSnapshot })

  host.pricingSnapshot = (...args) => host.pricing.pricingSnapshot(...args)
  host.pricingHealth = (...args) => host.pricing.pricingHealth(...args)
  host.syncSnapshot = (...args) => syncSnapshot(...args)
  host.aggregation = createAggregation(host)
  host.ledger = createLedger(host)
  host.pricing = createPricingRuntime(host)
  host.balance = createBalance(host)
  host.exchangeRate = createExchangeRate(host)
  host.sessionSync = createSessionSync(host)
  // The header asks the host for this, so the page never talks to the registry
  // itself (the desktop shell would not allow it) and the answer is cached here.
  host.versionCheck = createVersionCheck({ currentVersion: pluginVersion })

  async function loadAliases() {
    const storage = services.storage
    if (storage === undefined || storage === null) return
    try {
      const backend = storage.backend.get('json')
      if (backend === undefined || backend === null || backend.kv === undefined) return
      const unit = await backend.kv.open({ name: 'all_usage_aliases', version: 0, tables: [], hasGlobal: true })
      if (state.disposed) { await unit.close().catch(() => {}); return }
      state.kvUnit = unit
      const snap = await unit.loadAll()
      const global = snap && snap.global
      if (global !== null && global !== undefined && typeof global === 'object') {
        let changed = false
        for (const key of Object.keys(global)) {
          const value = global[key]
          const next = typeof value === 'string' ? value.trim() : ''
          if (next !== '' && state.aliases[key] !== next) {
            state.aliases[key] = next
            changed = true
          }
        }
        if (changed) markStatsChanged('metadata')
      }
    } catch (err) {
      console.error('[all-usage] alias storage unavailable:', err)
    }
  }
  function persistAliases() {
    if (state.disposed) return Promise.reject(new Error('alias-storage-unavailable'))
    const snapshotAliases = {}
    for (const key of Object.keys(state.aliases)) snapshotAliases[key] = state.aliases[key]
    const operation = state.aliasWriteChain.then(() => {
      const unit = state.kvUnit
      if (unit === null || unit === undefined || typeof unit.setGlobal !== 'function') throw new Error('alias-storage-unavailable')
      return unit.setGlobal(snapshotAliases)
    })
    state.aliasWriteChain = operation.catch((err) => {
      console.error('[all-usage] alias persist failed:', err)
    })
    return operation
  }
  async function setAlias(wsId, raw) {
    await state.aliasesReady
    if (typeof wsId !== 'string' || wsId.length === 0 || wsId.length > 256) return { ok: false, message: 'invalid-workspace', aliases: Object.assign({}, state.aliases) }
    if (typeof raw !== 'string') return { ok: false, message: 'invalid-alias', aliases: Object.assign({}, state.aliases) }
    const alias = raw.trim().slice(0, 80)
    if (!state.wsMeta.has(wsId) && !(state.retiredBucketUsed && wsId === RETIRED_WORKSPACE_ID)) return { ok: false, message: 'unknown-workspace', aliases: Object.assign({}, state.aliases) }
    if (state.disposed) return { ok: false, messageCode: 'persistence-failed', stage: 'alias', applied: false, persisted: false, aliases: Object.assign({}, state.aliases) }
    const previous = typeof state.aliases[wsId] === 'string' ? state.aliases[wsId] : ''
    const changed = alias !== previous
    if (alias === '') delete state.aliases[wsId]
    else state.aliases[wsId] = alias
    const aliases = Object.assign({}, state.aliases)
    if (changed) markStatsChanged('metadata')
    try {
      await persistAliases()
    } catch (err) {
      return { ok: false, messageCode: 'persistence-failed', stage: 'alias', applied: true, persisted: false, aliases }
    }
    return { ok: true, stage: 'alias', applied: true, persisted: true, aliases }
  }
  host.aliases = { loadAliases, persistAliases, setAlias }

  ctx.effect(() => async () => {
    state.disposed = true
    host.exchangeRate.dispose()
    if (state.reconcileTimer !== null) {
      clearTimeout(state.reconcileTimer)
      state.reconcileTimer = null
    }
    if (state.baselineFallbackTimer !== null) {
      clearTimeout(state.baselineFallbackTimer)
      state.baselineFallbackTimer = null
    }
    if (state.pricingSyncTimer !== null) {
      clearTimeout(state.pricingSyncTimer)
      state.pricingSyncTimer = null
    }
    for (const timer of state.liveResyncTimers.values()) clearTimeout(timer)
    state.liveResyncTimers.clear()
    state.liveResyncAttempts.clear()
    state.liveResyncPending.clear()
    state.liveResyncTriggers.clear()
    state.baselineRetryScheduled = false
    if (state.ledgerWriteTimer !== null) {
      clearTimeout(state.ledgerWriteTimer)
      state.ledgerWriteTimer = null
    }
    state.ledgerWriteScheduled = false
    state.chains.clear()
    await Promise.all([state.aliasesReady, state.ledgerReady, state.pricingReady, state.aliasWriteChain, state.pricingWriteChain, state.pricingSyncWriteChain])
    await host.ledger.drainLedgerWrites()
    const units = [state.kvUnit, state.ledgerUnit, state.pricingUnit, state.pricingSyncUnit]
    state.kvUnit = null
    state.ledgerUnit = null
    state.pricingUnit = null
    state.pricingSyncUnit = null
    await Promise.all(units.map((unit) => unit === null || unit === undefined ? undefined : unit.close().catch(() => {})))
  })

  ctx.effect(() => registerRoutes(host))
  state.ledgerReady = host.ledger.loadLedger()
  state.pricingReady = host.pricing.loadPricing().then(() => { host.pricing.schedulePricingSync() })
  void host.sessionSync.runBaseline()
  host.sessionSync.scheduleReconcileTimer()
  host.sessionSync.scheduleWorkspaceProbeTimer()
  state.aliasesReady = loadAliases()
}

export { name, inject, apply }
export default { name, inject, apply }
