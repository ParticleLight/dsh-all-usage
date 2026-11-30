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
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function fixture({ raw = {}, stored = raw, waitForLoad = null, waitForFetch = null, outcome = 'failure', exchangeRateOutcome = 'success', storage = true } = {}) {
  const clock = { now: NOW }, timers = new Map(), writes = [], errors = [], exchangeRateCalls = []
  let nextId = 0, fetches = 0, closed = 0
  const setTimeout = (callback, delay) => {
    const timer = { id: ++nextId, callback, delay, unrefed: false, unref() { this.unrefed = true } }
    timers.set(timer.id, timer)
    return timer
  }
  const clearTimeout = timer => timers.delete(timer?.id)
  class ClockDate extends Date { static now() { return clock.now } }
  const unit = {
    async loadAll() { if (waitForLoad) await waitForLoad; return { global: structuredClone(stored) } },
    async setGlobal(value) { writes.push(structuredClone(value)) },
    async close() { closed++ },
  }
  const state = {
    disposed: false, aggregationGeneration: 0,
    pricingState: pricing.normalizePricingState(raw), pricingResolutionCache: new Map(),
    pricingSyncInFlight: false, pricingSyncTimer: null,
    pricingReady: Promise.resolve(), ledgerReady: Promise.resolve(), aliasesReady: Promise.resolve(),
    pricingWriteChain: Promise.resolve(), aliasWriteChain: Promise.resolve(),
    pricingUnit: storage ? unit : null, kvUnit: null, ledgerUnit: null,
    usageByStep: new Map(), perSession: new Map(), totals: { cost: pricing.createCostAccumulator() },
    dataRevision: 0, pricingRevision: 0,
    reconcileTimer: null, baselineFallbackTimer: null, ledgerWriteTimer: null,
    liveResyncTimers: new Map(), liveResyncAttempts: new Map(), liveResyncPending: new Set(),
    liveResyncTriggers: new Set(), chains: new Map(),
  }
  const host = {
    state, markStatsChanged() {},
    services: storage ? { storage: { backend: { get: () => ({ kv: { open: async () => unit } }) } } } : {},
    aggregation: { coerceIdentity: value => value, resolveCurrentPricing: identity => pricing.resolvePricing(identity, state.pricingState) },
    ledger: { async drainLedgerWrites() {} },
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
      if (outcome === 'throw') throw new Error('fixture-catalog-failure')
      if (outcome === 'success') return { ok: true, catalog: { sourceUrl: 'fixture:catalog', fetchedAt: clock.now, catalogHash: 'fixture-hash', entries: [] } }
      return { ok: false, error: 'catalog-fetch-failed' }
    },
  })
  host.pricing = vm.runInContext(runtimeSource + '\ncreatePricingRuntime', context)(host)
  const start = vm.runInContext('((state, host) => {' + startup + '\n})', context)
  const dispose = vm.runInContext('(async (state, host) => {' + disposeBody + '\n})', context)
  const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await state.pricingWriteChain }
  return {
    state, host, clock, timers, writes, errors, exchangeRateCalls, flush,
    get fetches() { return fetches }, get closed() { return closed },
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
  assert.equal(f.writes.length, 4)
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
})
