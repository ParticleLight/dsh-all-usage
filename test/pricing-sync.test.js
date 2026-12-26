import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import * as pricing from '../lib/pricing.js'
import * as usageCore from '../lib/usage-core.js'

const runtimeText = await readFile(new URL('../lib/pricing-runtime.js', import.meta.url), 'utf8')
const pluginText = await readFile(new URL('../lib/plugin.js', import.meta.url), 'utf8')
const runtimeSource = runtimeText.replace(/^import .*\r?\n/gm, '').replace('export function createPricingRuntime', 'function createPricingRuntime')
function between(text, start, end) {
  assert.equal(text.split(start).length, 2, 'unique source boundary: ' + start)
  const tail = text.slice(text.indexOf(start) + start.length)
  assert.ok(tail.includes(end), 'closing source boundary: ' + end)
  return tail.slice(0, tail.indexOf(end))
}
const disposeBody = between(pluginText, '  ctx.effect(() => async () => {', '\n  })')
const startup = pluginText.split(/\r?\n/).find(line => line.includes('state.pricingReady = host.pricing.loadPricing()'))
assert.ok(startup?.includes('host.pricing.schedulePricingSync()'))
const NOW = Date.UTC(2026, 10, 29, 14)
const INTERVAL = 6 * 60 * 60 * 1000
const CATALOG_A = 'a'.repeat(64)
const CATALOG_B = 'b'.repeat(64)
const ENTRY_A = { providerId: 'acme', modelId: 'model-a', displayName: 'Model A', input: '1.25', output: '5', cacheRead: '0.25', cacheWrite: '0.5', reasoning: '0.75' }
const ENTRY_B = { ...ENTRY_A, input: '1.5' }
const plain = value => JSON.parse(JSON.stringify(value))
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function fixture({ raw = {}, stored = raw, syncStored = null, waitForLoad = null, waitForFetch = null, outcome = 'failure', outcomes = null, catalogEntries = [], exchangeRateOutcome = 'success', storage = true, syncWriteFailure = false, pricingWriteFailure = false } = {}) {
  const clock = { now: NOW }, timers = new Map(), writes = [], syncWrites = [], errors = [], exchangeRateCalls = [], closedUnits = []
  const control = { failSyncWrite: syncWriteFailure, failPricingWrite: pricingWriteFailure }
  let nextId = 0, fetches = 0, outcomeIndex = 0
  const setTimeout = (callback, delay) => {
    const timer = { id: ++nextId, callback, delay, unrefed: false, unref() { this.unrefed = true } }
    timers.set(timer.id, timer)
    return timer
  }
  const clearTimeout = timer => timers.delete(timer?.id)
  class ClockDate extends Date { static now() { return clock.now } }
  const pricingUnit = {
    async loadAll() { if (waitForLoad) await waitForLoad; return { global: structuredClone(stored) } },
    async setGlobal(value) {
      if (control.failPricingWrite) throw new Error('fixture-pricing-write-failure')
      writes.push(structuredClone(value))
    },
    async close() { closedUnits.push('all_usage_pricing') },
  }
  const syncUnit = {
    async loadAll() { return { global: syncStored === null || syncStored === undefined ? null : structuredClone(syncStored) } },
    async setGlobal(value) {
      if (control.failSyncWrite) throw new Error('fixture-sync-health-write-failure')
      syncWrites.push(structuredClone(value))
    },
    async close() { closedUnits.push('all_usage_pricing_sync') },
  }
  const state = {
    disposed: false, aggregationGeneration: 0,
    pricingState: pricing.normalizePricingState(raw), pricingResolutionCache: new Map(),
    pricingSyncInFlight: false, pricingSyncTimer: null,
    pricingReady: Promise.resolve(), ledgerReady: Promise.resolve(), aliasesReady: Promise.resolve(),
    pricingWriteChain: Promise.resolve(), pricingSyncWriteChain: Promise.resolve(), aliasWriteChain: Promise.resolve(),
    pricingUnit: storage ? pricingUnit : null, pricingSyncUnit: null, kvUnit: null, ledgerUnit: null,
    usageByStep: new Map(), perSession: new Map(), totals: { cost: pricing.createCostAccumulator() },
    dataRevision: 0, pricingRevision: 0,
    reconcileTimer: null, ledgerWriteTimer: null,
    liveResyncTimers: new Map(), liveResyncAttempts: new Map(), liveResyncPending: new Set(),
    liveResyncTriggers: new Set(), chains: new Map(),
  }
  const host = {
    state, markStatsChanged() {},
    services: storage ? { storage: { backend: { get: () => ({ kv: { open: async ({ name }) => {
      if (name === 'all_usage_pricing') return pricingUnit
      if (name === 'all_usage_pricing_sync') return syncUnit
      throw new Error('unexpected storage unit: ' + name)
    } } }) } } } : {},
    aggregation: { coerceIdentity: value => value, resolveCurrentPricing: identity => pricing.resolvePricing(identity, state.pricingState) },
    ledger: { async drainLedgerWrites() {} },
    sessionSync: { dispose() {} },
    exchangeRate: {
      async fetchExchangeRate(force) {
        exchangeRateCalls.push(force)
        if (exchangeRateOutcome === 'throw') throw new Error('fixture-exchange-rate-failure')
        return exchangeRateOutcome === 'error'
          ? { status: 'error', messageCode: 'exchange-rate-fetch-failed' }
          : { status: 'ok', base: 'USD', quote: 'CNY', rate: '7.25', date: '2026-11-29' }
      },
      dispose() {},
    },
  }
  const context = vm.createContext({
    ...pricing, ...usageCore, Map, Set, Promise, Date: ClockDate, setTimeout, clearTimeout,
    console: { error(...args) { errors.push(args) } },
    fetch() { assert.fail('unexpected global fetch') },
    async fetchModelsDevCatalog() {
      fetches++
      if (waitForFetch) await waitForFetch
      const mode = Array.isArray(outcomes) ? outcomes[Math.min(outcomeIndex++, outcomes.length - 1)] : outcome
      if (mode === 'throw') throw new Error('fixture-catalog-failure')
      if (mode === 'success') return { ok: true, catalog: { sourceUrl: 'fixture:catalog', fetchedAt: clock.now, catalogHash: 'fixture-hash', entries: catalogEntries } }
      if (mode && typeof mode === 'object') {
        if (typeof mode.catalogHash === 'string') return { ok: true, catalog: { sourceUrl: 'fixture:catalog', fetchedAt: clock.now, catalogHash: mode.catalogHash, entries: mode.entries ?? catalogEntries } }
        return structuredClone(mode)
      }
      return { ok: false, error: 'catalog-fetch-failed' }
    },
  })
  host.pricing = vm.runInContext(runtimeSource + '\ncreatePricingRuntime', context)(host)
  const start = vm.runInContext('((state, host) => {' + startup + '\n})', context)
  const dispose = vm.runInContext('(async (state, host) => {' + disposeBody + '\n})', context)
  const flush = async () => {
    await new Promise(resolve => setImmediate(resolve))
    await Promise.all([state.pricingWriteChain, state.pricingSyncWriteChain])
  }
  return {
    state, host, clock, timers, writes, syncWrites, control, closedUnits, errors, exchangeRateCalls, flush,
    get fetches() { return fetches },
    get closed() { return closedUnits.filter(name => name === 'all_usage_pricing').length },
    get syncClosed() { return closedUnits.filter(name => name === 'all_usage_pricing_sync').length },
    start() { start(state, host); return state.pricingReady },
    dispose() { return dispose(state, host) },
    async fire() {
      const timer = state.pricingSyncTimer
      assert.ok(timer && timers.has(timer.id), 'pricing timer should be pending')
      timers.delete(timer.id)
      clock.now += timer.delay
      timer.callback()
      await flush()
      return timer.delay
    },
  }
}

test('unconfigured pricing starts one immediate unrefed sync after load', async () => {
  const f = fixture()
  await f.start()
  assert.equal(f.state.pricingState.sync.autoEnabled, true)
  assert.equal(f.timers.size, 1)
  assert.equal(f.state.pricingSyncTimer.delay, 0)
  assert.equal(f.state.pricingSyncTimer.unrefed, true)
  assert.equal(f.fetches, 0)
  f.host.pricing.schedulePricingSync()
  assert.equal(f.timers.size, 1)
  assert.deepEqual(f.exchangeRateCalls, [], 'auto-sync waits for its scheduled tick')
  await f.dispose()
})

test('the scheduled six-hour cycle refreshes both catalog and exchange rate', async () => {
  const f = fixture({ outcome: 'success' })
  await f.start()
  assert.equal(f.state.pricingState.sync.intervalMs, INTERVAL)
  assert.equal(f.state.pricingSyncTimer.delay, 0)
  assert.equal(await f.fire(), 0)
  assert.equal(f.fetches, 1)
  assert.deepEqual(f.exchangeRateCalls, [true])
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
  await f.dispose()
})

test('saved false wins before scheduling even when pricing load is delayed', async () => {
  const load = deferred(), f = fixture({ stored: { pricing: { sync: { autoEnabled: false } } }, waitForLoad: load.promise })
  const ready = f.start()
  await f.flush()
  assert.equal(f.timers.size, 0)
  load.resolve()
  await ready
  assert.equal(f.state.pricingState.sync.autoEnabled, false)
  assert.equal(f.timers.size, 0)
  assert.equal(f.fetches, 0)
  await f.dispose()
})

test('recent success or attempt schedules only the remaining interval', async () => {
  for (const sync of [
    { lastSuccessAt: NOW - 600000, lastAttemptAt: 0 },
    { lastSuccessAt: 0, lastAttemptAt: NOW - 600000 },
    { lastSuccessAt: NOW - 1200000, lastAttemptAt: NOW - 600000 },
    { lastSuccessAt: NOW - 600000, lastAttemptAt: NOW - 1200000 },
  ]) {
    const f = fixture({ raw: { sync: { autoEnabled: true, intervalMs: 3600000, ...sync } } })
    await f.start()
    assert.equal(f.state.pricingSyncTimer.delay, 3000000, JSON.stringify(sync))
    assert.equal(f.fetches, 0)
    await f.dispose()
  }
})

test('continuous first-sync failures wait a full interval between attempts', async () => {
  const f = fixture()
  await f.start()
  const delays = []
  for (let i = 0; i < 4; i++) delays.push(await f.fire())
  assert.deepEqual(delays, [0, INTERVAL, INTERVAL, INTERVAL])
  assert.equal(f.fetches, 4)
  assert.equal(f.writes.length, 0, 'offline retries must not rewrite the catalog')
  assert.equal(f.syncWrites.length, 4)
  for (const [index, record] of f.syncWrites.entries()) {
    assert.deepEqual(JSON.parse(JSON.stringify(record)), {
      version: 1,
      sync: { lastAttemptAt: NOW + index * INTERVAL, lastSuccessAt: 0, lastError: 'catalog-fetch-failed' },
      source: { hash: '', fetchedAt: 0, lastError: 'catalog-fetch-failed' },
    })
  }
  assert.equal(f.state.pricingState.sync.lastSuccessAt, 0)
  assert.equal(f.state.pricingState.sync.lastAttemptAt, f.clock.now)
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
  assert.equal(f.timers.size, 1)
  await f.dispose()
})

test('an overdue previous success does not cause immediate retries after failure', async () => {
  const f = fixture({ raw: { sync: { autoEnabled: true, intervalMs: 3600000, lastSuccessAt: NOW - 7200000 } } })
  await f.start()
  assert.equal(await f.fire(), 0)
  assert.equal(f.state.pricingSyncTimer.delay, 3600000)
  assert.equal(f.state.pricingState.sync.lastSuccessAt, NOW - 7200000)
  await f.dispose()
})

test('successful first sync schedules the next full interval', async () => {
  const f = fixture({ outcome: 'success' })
  await f.start()
  await f.fire()
  assert.equal(f.state.pricingState.sync.lastSuccessAt, f.clock.now)
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 1)
  assert.deepEqual(f.exchangeRateCalls, [true])
  await f.dispose()
})

test('FX rejection is attached without changing a successful pricing receipt', async () => {
  const f = fixture({ outcome: 'success', exchangeRateOutcome: 'throw' })
  const receipt = await f.host.pricing.syncPricing(true)
  assert.equal(receipt.ok, true)
  assert.equal(receipt.persisted, true)
  assert.deepEqual(JSON.parse(JSON.stringify(receipt.exchangeRate)), { status: 'error', messageCode: 'exchange-rate-fetch-failed' })
  assert.deepEqual(f.exchangeRateCalls, [true])
  await f.dispose()
})

test('pricing rejection remains a rejection while the parallel FX request settles', async () => {
  const f = fixture({ outcome: 'throw', exchangeRateOutcome: 'throw' })
  await assert.rejects(f.host.pricing.syncPricing(true), /fixture-catalog-failure/)
  assert.deepEqual(f.exchangeRateCalls, [true])
  await f.dispose()
})

test('a thrown catalog error or missing storage still waits before retrying', async () => {
  for (const options of [{ outcome: 'throw' }, { storage: false }]) {
    const f = fixture(options)
    await f.start()
    await f.fire()
    assert.equal(f.fetches, 1)
    assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
    assert.equal(f.errors.length, 1)
    await f.dispose()
  }
})

test('turning auto sync off clears its timer and keeps manual sync available', async () => {
  const f = fixture()
  await f.start()
  await f.host.pricing.updatePricingState({ sync: { autoEnabled: false } }, false)
  assert.equal(f.state.pricingSyncTimer, null)
  assert.equal(f.timers.size, 0)
  assert.equal(f.fetches, 0)
  assert.deepEqual(f.exchangeRateCalls, [])
  const manualReceipt = await f.host.pricing.syncPricing(true)
  assert.equal(f.fetches, 1)
  assert.deepEqual(f.exchangeRateCalls, [true], 'manual sync still forces the reference-rate refresh')
  assert.equal(manualReceipt.exchangeRate.rate, '7.25')
  assert.equal(f.state.pricingSyncTimer, null)
  assert.equal(f.timers.size, 0)
  await f.dispose()
})

test('actual plugin disposal cancels a queued sync and prevents rescheduling', async () => {
  const f = fixture()
  await f.start()
  await f.dispose()
  assert.equal(f.state.disposed, true)
  assert.equal(f.state.pricingSyncTimer, null)
  assert.equal(f.timers.size, 0)
  assert.equal(f.closed, 1)
  assert.equal(f.syncClosed, 1)
  f.host.pricing.schedulePricingSync()
  assert.equal(f.timers.size, 0)
  assert.equal(f.fetches, 0)
})

test('disposal during a pending load prevents its later startup timer', async () => {
  const load = deferred(), f = fixture({ waitForLoad: load.promise })
  const ready = f.start()
  await f.flush()
  const disposal = f.dispose()
  load.resolve()
  await ready
  await disposal
  assert.equal(f.timers.size, 0)
  assert.equal(f.state.pricingSyncTimer, null)
  assert.equal(f.closed, 1)
  assert.equal(f.syncClosed, 0)
})

test('finishing an in-flight fetch after disposal leaves no timer', async () => {
  const fetchGate = deferred(), f = fixture({ waitForFetch: fetchGate.promise })
  await f.start()
  await f.fire()
  assert.equal(f.state.pricingSyncInFlight, true)
  await f.dispose()
  fetchGate.resolve()
  await f.flush()
  assert.equal(f.state.pricingSyncInFlight, false)
  assert.equal(f.state.pricingSyncTimer, null)
  assert.equal(f.timers.size, 0)
  assert.equal(f.fetches, 1)
  assert.equal(f.closed, 1)
  assert.equal(f.syncClosed, 1)
})

test('a first offline sync persists only a small health record and reports its receipt', async () => {
  const f = fixture({ outcome: { ok: false, error: 'http-503' } })
  await f.start()
  const receipt = await f.host.pricing.syncPricing(false)
  assert.equal(receipt.ok, false)
  assert.equal(receipt.applied, true)
  assert.equal(receipt.persisted, true)
  assert.equal(receipt.message, 'http-503')
  assert.equal(receipt.reestimated, false)
  assert.equal(receipt.pricing.catalogModelCount, 0)
  assert.equal(receipt.pricing.sync.lastAttemptAt, NOW)
  assert.equal(f.fetches, 1)
  assert.equal(f.writes.length, 0)
  assert.equal(f.syncWrites.length, 1)
  assert.deepEqual(plain(f.syncWrites[0]), {
    version: 1,
    sync: { lastAttemptAt: NOW, lastSuccessAt: 0, lastError: 'http-503' },
    source: { hash: '', fetchedAt: 0, lastError: 'http-503' },
  })
  assert.ok(JSON.stringify(f.syncWrites[0]).length < 300)
  assert.equal(f.errors.length, 0)
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
  await f.dispose()
})

test('failed health persistence is reported without rewriting the catalog', async () => {
  const f = fixture({ outcome: { ok: false, error: 'http-503' }, syncWriteFailure: true })
  await f.start()
  const receipt = await f.host.pricing.syncPricing(false)
  assert.equal(receipt.ok, false)
  assert.equal(receipt.applied, true)
  assert.equal(receipt.persisted, false)
  assert.equal(receipt.messageCode, 'persistence-failed')
  assert.equal(receipt.stage, 'pricing')
  assert.equal(receipt.pricing.sync.lastError, 'http-503')
  assert.equal(f.writes.length, 0)
  assert.equal(f.syncWrites.length, 0)
  assert.equal(f.errors.length, 1)
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
  await f.dispose()
})

test('failure after a successful sync keeps persisted prices and restores the cooldown after restart', async () => {
  const outcomes = [{ catalogHash: CATALOG_A, entries: [ENTRY_A] }, { ok: false, error: 'http-503' }, { ok: false, error: 'http-503' }]
  const f = fixture({ outcomes, catalogEntries: [ENTRY_A] })
  await f.start()
  const first = await f.host.pricing.syncPricing(false)
  assert.equal(first.ok, true)
  assert.equal(first.persisted, true)
  assert.equal(first.pricing.source.catalogHash, CATALOG_A)
  assert.equal(first.pricing.source.fetchedAt, NOW)
  assert.equal(first.pricing.catalogModelCount, 1)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 1)
  const fullRecord = plain(f.writes[0])
  const savedPrices = plain(f.state.pricingState.catalogEntries)
  const cachedResolution = { status: 'priced', rate: 'fixture-rate' }
  f.state.pricingResolutionCache.set('fixture-route', cachedResolution)
  assert.equal(savedPrices[0].input, '1.25')
  assert.equal(savedPrices[0].cacheRead, '0.25')
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)

  f.clock.now += INTERVAL
  const failed = await f.host.pricing.syncPricing(false)
  assert.equal(failed.ok, false)
  assert.equal(failed.applied, true)
  assert.equal(failed.persisted, true)
  assert.equal(failed.message, 'http-503')
  assert.equal(failed.reestimated, false)
  assert.equal(failed.pricing.source.fetchedAt, NOW)
  assert.equal(failed.pricing.source.lastError, 'http-503')
  assert.equal(failed.pricing.sync.lastSuccessAt, NOW)
  assert.equal(failed.pricing.sync.lastAttemptAt, NOW + INTERVAL)
  assert.equal(failed.pricing.sync.lastError, 'http-503')
  assert.equal(failed.pricing.catalogModelCount, 1)
  assert.equal(f.writes.length, 1, '503 must leave the full catalog record byte-for-byte unchanged')
  assert.deepEqual(plain(f.writes[0]), fullRecord)
  assert.equal(f.syncWrites.length, 2)
  assert.deepEqual(plain(f.syncWrites[1]), {
    version: 1,
    sync: { lastAttemptAt: NOW + INTERVAL, lastSuccessAt: NOW, lastError: 'http-503' },
    source: { hash: CATALOG_A, fetchedAt: NOW, lastError: 'http-503' },
  })
  assert.deepEqual(plain(f.state.pricingState.catalogEntries), savedPrices)
  assert.equal(f.state.pricingResolutionCache.get('fixture-route'), cachedResolution, 'a failed refresh keeps the resolved-price cache')
  assert.equal(f.state.pricingState.source.fetchedAt, NOW)
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
  const skipped = await f.host.pricing.syncPricing(false)
  assert.equal(skipped.skipped, true)
  assert.equal(f.fetches, 2)

  f.clock.now += INTERVAL
  const repeated = await f.host.pricing.syncPricing(false)
  assert.equal(repeated.ok, false)
  assert.equal(repeated.persisted, true)
  assert.equal(f.fetches, 3)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 3)
  assert.deepEqual(plain(f.syncWrites[2]), {
    version: 1,
    sync: { lastAttemptAt: NOW + 2 * INTERVAL, lastSuccessAt: NOW, lastError: 'http-503' },
    source: { hash: CATALOG_A, fetchedAt: NOW, lastError: 'http-503' },
  })
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
  assert.equal(f.state.pricingState.catalogEntries.length, 1)
  assert.equal(f.state.pricingState.catalogEntries[0].input, '1.25')

  const latestCatalog = plain(f.writes.at(-1).pricing)
  const latestHealth = plain(f.syncWrites.at(-1))
  await f.dispose()
  const restarted = fixture({ stored: latestCatalog, syncStored: latestHealth, outcome: { ok: false, error: 'http-503' } })
  restarted.clock.now = NOW + 2 * INTERVAL + 60 * 60 * 1000
  await restarted.start()
  assert.equal(restarted.fetches, 0)
  assert.equal(restarted.timers.size, 1)
  assert.equal(restarted.state.pricingSyncTimer.delay, INTERVAL - 60 * 60 * 1000)
  assert.equal(restarted.state.pricingState.sync.lastAttemptAt, NOW + 2 * INTERVAL)
  assert.equal(restarted.state.pricingState.sync.lastSuccessAt, NOW)
  assert.equal(restarted.state.pricingState.sync.lastError, 'http-503')
  assert.equal(restarted.state.pricingState.source.fetchedAt, NOW)
  assert.equal(restarted.state.pricingState.source.catalogHash, CATALOG_A)
  assert.equal(restarted.state.pricingState.source.lastError, 'http-503')
  assert.deepEqual(plain(restarted.state.pricingState.catalogEntries), savedPrices)
  const snapshot = restarted.host.pricing.pricingSnapshot()
  assert.equal(snapshot.configured, true)
  assert.equal(snapshot.catalogModelCount, 1)
  assert.equal(snapshot.source.fetchedAt, NOW)
  assert.equal(snapshot.sync.lastAttemptAt, NOW + 2 * INTERVAL)
  assert.equal(restarted.writes.length, 0)
  assert.equal(restarted.syncWrites.length, 0)
  await restarted.dispose()
})

test('unchanged successful catalogs update only health while changed catalogs rewrite the full record', async () => {
  const f = fixture({ outcomes: [{ catalogHash: CATALOG_A, entries: [ENTRY_A] }, { catalogHash: CATALOG_A, entries: [ENTRY_A] }, { catalogHash: CATALOG_B, entries: [ENTRY_B] }] })
  await f.start()
  const first = await f.host.pricing.syncPricing(false)
  assert.equal(first.ok, true)
  assert.equal(first.persisted, true)
  assert.equal(first.pricing.source.catalogHash, CATALOG_A)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 1)
  const fullA = plain(f.writes[0])
  assert.equal(fullA.pricing.source.catalogHash, CATALOG_A)
  assert.equal(fullA.pricing.catalogEntries[0].input, '1.25')

  f.clock.now += 60 * 1000
  const same = await f.host.pricing.syncPricing(true)
  assert.equal(same.ok, true)
  assert.equal(same.applied, true)
  assert.equal(same.persisted, true)
  assert.equal(same.skipped, false)
  assert.equal(same.pricing.source.fetchedAt, NOW + 60 * 1000)
  assert.equal(same.pricing.sync.lastSuccessAt, NOW + 60 * 1000)
  assert.equal(same.pricing.sync.lastAttemptAt, NOW + 60 * 1000)
  assert.equal(same.pricing.sync.lastError, '')
  assert.equal(same.pricing.catalogModelCount, 1)
  assert.equal(f.fetches, 2)
  assert.equal(f.writes.length, 1, 'an identical successful catalog must not be rewritten')
  assert.deepEqual(plain(f.writes[0]), fullA)
  assert.equal(f.syncWrites.length, 2)
  assert.deepEqual(plain(f.syncWrites[1]), {
    version: 1,
    sync: { lastAttemptAt: NOW + 60 * 1000, lastSuccessAt: NOW + 60 * 1000, lastError: '' },
    source: { hash: CATALOG_A, fetchedAt: NOW + 60 * 1000, lastError: '' },
  })
  assert.equal(f.state.pricingState.source.fetchedAt, NOW + 60 * 1000)
  assert.equal(f.state.pricingState.catalogEntries[0].input, '1.25')
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
  assert.equal(f.errors.length, 0)

  f.clock.now += 60 * 1000
  const changed = await f.host.pricing.syncPricing(true)
  assert.equal(changed.ok, true)
  assert.equal(changed.persisted, true)
  assert.equal(changed.skipped, false)
  assert.equal(changed.pricing.source.catalogHash, CATALOG_B)
  assert.equal(changed.pricing.source.fetchedAt, NOW + 2 * 60 * 1000)
  assert.equal(changed.pricing.catalogModelCount, 1)
  assert.equal(f.fetches, 3)
  assert.equal(f.writes.length, 2)
  assert.equal(f.syncWrites.length, 3)
  assert.equal(plain(f.writes[1]).pricing.source.catalogHash, CATALOG_B)
  assert.equal(plain(f.writes[1]).pricing.source.fetchedAt, NOW + 2 * 60 * 1000)
  assert.equal(plain(f.writes[1]).pricing.catalogEntries[0].input, '1.5')
  assert.equal(plain(f.writes[1]).pricing.sync.lastSuccessAt, NOW + 2 * 60 * 1000)
  assert.equal(plain(f.writes[1]).pricing.sync.lastError, '')
  assert.deepEqual(plain(f.syncWrites[2]), {
    version: 1,
    sync: { lastAttemptAt: NOW + 2 * 60 * 1000, lastSuccessAt: NOW + 2 * 60 * 1000, lastError: '' },
    source: { hash: CATALOG_B, fetchedAt: NOW + 2 * 60 * 1000, lastError: '' },
  })
  assert.equal(plain(f.state.pricingState.catalogEntries[0]).input, '1.5')
  assert.equal(f.state.pricingSyncTimer.delay, INTERVAL)
  await f.dispose()
})

test('when health persistence fails an unchanged success falls back to the full record', async () => {
  const f = fixture({ raw: { sync: { autoEnabled: false } }, outcomes: [{ catalogHash: CATALOG_A, entries: [ENTRY_A] }, { catalogHash: CATALOG_A, entries: [ENTRY_A] }] })
  await f.start()
  assert.equal(f.timers.size, 0)
  const first = await f.host.pricing.syncPricing(true)
  assert.equal(first.ok, true)
  assert.equal(first.persisted, true)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 1)
  assert.equal(f.timers.size, 0)

  f.control.failSyncWrite = true
  f.clock.now += 60 * 1000
  const second = await f.host.pricing.syncPricing(true)
  assert.equal(second.ok, true)
  assert.equal(second.applied, true)
  assert.equal(second.persisted, true)
  assert.equal(second.skipped, false)
  assert.equal(second.pricing.source.fetchedAt, NOW + 60 * 1000)
  assert.equal(second.pricing.sync.lastSuccessAt, NOW + 60 * 1000)
  assert.equal(f.writes.length, 2, 'the failed health write must trigger a full-state fallback')
  assert.equal(f.syncWrites.length, 1)
  assert.equal(plain(f.writes[1]).pricing.source.fetchedAt, NOW + 60 * 1000)
  assert.equal(plain(f.writes[1]).pricing.sync.lastSuccessAt, NOW + 60 * 1000)
  assert.equal(plain(f.writes[1]).pricing.sync.lastError, '')
  assert.equal(f.timers.size, 0)
  assert.equal(f.errors.length, 1)

  const latestCatalog = plain(f.writes[1].pricing)
  const staleHealth = plain(f.syncWrites[0])
  await f.dispose()
  const restarted = fixture({ stored: latestCatalog, syncStored: staleHealth })
  restarted.clock.now = NOW + 120 * 1000
  await restarted.start()
  assert.equal(restarted.state.pricingState.source.fetchedAt, NOW + 60 * 1000)
  assert.equal(restarted.state.pricingState.sync.lastSuccessAt, NOW + 60 * 1000)
  assert.equal(restarted.state.pricingState.sync.autoEnabled, false)
  assert.equal(restarted.fetches, 0)
  assert.equal(restarted.timers.size, 0)
  await restarted.dispose()
})

test('manual sync with auto disabled keeps timers off and writes full state only when prices change', async () => {
  const f = fixture({ raw: { sync: { autoEnabled: false } }, outcomes: [{ catalogHash: CATALOG_A, entries: [ENTRY_A] }, { catalogHash: CATALOG_A, entries: [ENTRY_A] }, { catalogHash: CATALOG_B, entries: [ENTRY_B] }] })
  await f.start()
  assert.equal(f.timers.size, 0)
  const first = await f.host.pricing.syncPricing(true)
  assert.equal(first.ok, true)
  assert.equal(first.persisted, true)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 1)
  assert.equal(f.timers.size, 0)

  f.clock.now += 1000
  const same = await f.host.pricing.syncPricing(true)
  assert.equal(same.ok, true)
  assert.equal(same.persisted, true)
  assert.equal(same.pricing.source.fetchedAt, NOW + 1000)
  assert.equal(same.pricing.sync.lastSuccessAt, NOW + 1000)
  assert.equal(f.fetches, 2)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 2)
  assert.equal(f.timers.size, 0)
  assert.equal(f.state.pricingSyncTimer, null)
  assert.equal(f.state.pricingState.catalogEntries[0].input, '1.25')

  f.clock.now += 1000
  const changed = await f.host.pricing.syncPricing(true)
  assert.equal(changed.ok, true)
  assert.equal(changed.persisted, true)
  assert.equal(changed.pricing.source.catalogHash, CATALOG_B)
  assert.equal(changed.pricing.source.fetchedAt, NOW + 2000)
  assert.equal(f.fetches, 3)
  assert.equal(f.writes.length, 2)
  assert.equal(f.syncWrites.length, 3)
  assert.equal(plain(f.writes[1]).pricing.catalogEntries[0].input, '1.5')
  assert.equal(plain(f.writes[1]).pricing.source.fetchedAt, NOW + 2000)
  assert.equal(f.state.pricingState.catalogEntries[0].input, '1.5')
  assert.equal(f.timers.size, 0)
  assert.equal(f.state.pricingSyncTimer, null)
  assert.equal(f.errors.length, 0)
  await f.dispose()
})

test('a catalog that failed to persist is retried in full until the whole state is durable', async () => {
  const response = { catalogHash: CATALOG_B, entries: [ENTRY_B] }
  const f = fixture({ pricingWriteFailure: true, outcomes: [response, response, response, response] })
  await f.start()
  const first = await f.host.pricing.syncPricing(true)
  assert.equal(first.ok, false)
  assert.equal(first.applied, true)
  assert.equal(first.persisted, false)
  assert.equal(first.messageCode, 'persistence-failed')
  assert.equal(first.pricing.catalogModelCount, 1)
  assert.equal(f.writes.length, 0)
  assert.equal(f.syncWrites.length, 0, 'health must not claim success when the catalog has never been saved')
  assert.equal(f.errors.length, 1)

  f.clock.now += 1000
  const second = await f.host.pricing.syncPricing(true)
  assert.equal(second.persisted, false)
  assert.equal(f.fetches, 2)
  assert.equal(f.writes.length, 0, 'the same failing full write must be retried, not bypassed as health-only')
  assert.equal(f.syncWrites.length, 0)
  assert.equal(f.errors.length, 2)

  f.control.failPricingWrite = false
  f.clock.now += 1000
  const recovered = await f.host.pricing.syncPricing(true)
  assert.equal(recovered.ok, true)
  assert.equal(recovered.persisted, true)
  assert.equal(recovered.pricing.source.fetchedAt, NOW + 2000)
  assert.equal(f.fetches, 3)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 1)
  assert.equal(plain(f.writes[0]).pricing.source.catalogHash, CATALOG_B)
  assert.equal(plain(f.writes[0]).pricing.source.fetchedAt, NOW + 2000)
  assert.equal(plain(f.writes[0]).pricing.catalogEntries[0].input, '1.5')
  assert.equal(plain(f.writes[0]).pricing.sync.lastSuccessAt, NOW + 2000)
  assert.equal(plain(f.syncWrites[0]).source.hash, CATALOG_B)

  f.clock.now += 1000
  const same = await f.host.pricing.syncPricing(true)
  assert.equal(same.ok, true)
  assert.equal(same.persisted, true)
  assert.equal(same.pricing.source.fetchedAt, NOW + 3000)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 2)
  assert.equal(plain(f.syncWrites[1]).source.fetchedAt, NOW + 3000)
  assert.equal(plain(f.syncWrites[1]).sync.lastSuccessAt, NOW + 3000)
  assert.equal(f.errors.length, 2)
  await f.dispose()
})

test('long sync intervals wait in bounded segments and recheck the absolute due time', async () => {
  const longInterval = 30 * 24 * 60 * 60 * 1000
  const maxDelay = 2_147_483_647
  const f = fixture({ raw: { sync: { autoEnabled: true, intervalMs: longInterval } }, outcomes: [{ catalogHash: CATALOG_A, entries: [ENTRY_A] }, { catalogHash: CATALOG_A, entries: [ENTRY_A] }] })
  await f.start()
  assert.equal(f.state.pricingSyncTimer.delay, 0)
  assert.equal(await f.fire(), 0)
  assert.equal(f.fetches, 1)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 1)
  assert.equal(f.state.pricingSyncTimer.delay, maxDelay)
  assert.equal(f.state.pricingSyncTimer.unrefed, true)

  // An early wakeup must not fetch: reschedule against the absolute due time.
  const early = f.state.pricingSyncTimer
  f.timers.delete(early.id)
  early.callback()
  assert.equal(f.fetches, 1)
  assert.equal(f.timers.size, 1)
  assert.equal(f.state.pricingSyncTimer.delay, maxDelay)

  const firstSegment = await f.fire()
  assert.equal(firstSegment, maxDelay)
  assert.equal(f.clock.now, NOW + maxDelay)
  assert.equal(f.fetches, 1)
  assert.equal(f.state.pricingSyncTimer.delay, longInterval - maxDelay)
  assert.ok(longInterval - maxDelay > 0 && longInterval - maxDelay < maxDelay)
  const secondSegment = await f.fire()
  assert.equal(secondSegment, longInterval - maxDelay)
  assert.equal(firstSegment + secondSegment, longInterval)
  assert.equal(f.clock.now, NOW + longInterval)
  assert.equal(f.fetches, 2)
  assert.equal(f.writes.length, 1)
  assert.equal(f.syncWrites.length, 2)
  assert.equal(f.state.pricingState.sync.lastSuccessAt, NOW + longInterval)
  assert.equal(f.state.pricingSyncTimer.delay, maxDelay)
  assert.equal(f.state.pricingState.sync.lastError, '')
  assert.equal(f.errors.length, 0)
  await f.dispose()
})
