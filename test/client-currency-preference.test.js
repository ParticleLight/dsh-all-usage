import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

// CLIENT_SOURCE_PATH is reserved for the explicit historical negative-control run.
const source = await readFile(process.env.CLIENT_SOURCE_PATH || new URL('../src/client.js', import.meta.url), 'utf8')
const from = source.indexOf('    const COST_CURRENCY_KEY =')
const to = source.indexOf('    const DISPLAY_LOCATION_KEY =', from)
assert.ok(from >= 0 && to > from, 'real cost-currency store helpers must exist before display-location store')
const storeSource = source.slice(from, to)
const currencyKey = 'dsh-all-usage.cost-currency'
const validCurrencies = ['CNY', 'USD']

function memoryStorage(initial) {
  const values = new Map()
  if (arguments.length > 0) values.set(currencyKey, String(initial))
  return {
    values, reads: [], writes: [], readError: false, writeError: false,
    getItem(key) {
      this.reads.push(key)
      if (this.readError) throw new Error('SecurityError')
      return this.values.get(key) ?? null
    },
    setItem(key, value) {
      this.writes.push([key, String(value)])
      if (this.writeError) throw new Error('QuotaExceededError')
      this.values.set(key, String(value))
    },
  }
}

// Only React's state/effect boundary and localStorage are doubled. The key,
// normalizer, cache, persistence, subscribers and hook execute the actual client source.
function harness({ storage = memoryStorage(), missingStorage = false, deniedStorage = false } = {}) {
  const states = [], pendingEffects = []
  const windowValue = missingStorage ? {} : { localStorage: storage }
  if (deniedStorage) Object.defineProperty(windowValue, 'localStorage', { get() { throw new Error('SecurityError') } })
  const context = {
    window: windowValue,
    React: {
      useState(initial) {
        const state = { value: typeof initial === 'function' ? initial() : initial, updates: [] }
        states.push(state)
        return [state.value, (value) => { state.value = value; state.updates.push(value) }]
      },
      useEffect(effect) { pendingEffects.push(effect) },
    },
  }
  vm.runInNewContext(storeSource + String.fromCharCode(10) + 'globalThis.api = { normalizeCostCurrency, currentCostCurrency, subscribeCostCurrency, setCostCurrency, useCostCurrency }', context)
  const api = context.api
  function render(hook) {
    const stateIndex = states.length, effectIndex = pendingEffects.length
    const result = hook()
    const state = states[stateIndex]
    const effects = pendingEffects.splice(effectIndex)
    let cleanups = []
    return {
      result,
      get value() { return state.value },
      get updates() { return state.updates },
      commit() { cleanups = effects.map((effect) => effect()).filter((value) => typeof value === 'function') },
      unmount() { for (const cleanup of cleanups) cleanup(); cleanups = [] },
    }
  }
  return { ...api, storage, renderCurrency: () => render(api.useCostCurrency) }
}

test('normalizes only exact CNY to CNY and defaults every other value to USD', () => {
  const h = harness()
  assert.equal(h.normalizeCostCurrency('CNY'), 'CNY')
  for (const value of ['USD', undefined, null, '', 'cny', 'usd', ' CNY ', 0, false, {}, []]) {
    assert.equal(h.normalizeCostCurrency(value), 'USD', String(value))
  }
})

test('defaults to USD without writing a preference', () => {
  const h = harness()
  assert.equal(h.currentCostCurrency(), 'USD')
  const view = h.renderCurrency()
  assert.equal(view.result, 'USD')
  assert.deepEqual(h.storage.writes, [])
})

for (const initial of validCurrencies) {
  test('restores persisted ' + initial + ' and retains it in a fresh store', () => {
    const storage = memoryStorage(initial), h = harness({ storage })
    assert.equal(h.currentCostCurrency(), initial)
    assert.equal(h.renderCurrency().result, initial)
    assert.equal(harness({ storage }).currentCostCurrency(), initial)
  })
}

test('invalid stored values fall back to USD without rewriting until a choice is made', () => {
  for (const invalid of ['', 'cny', 'CNY ', 'invalid', 'null', '{}', '0']) {
    const storage = memoryStorage(invalid), h = harness({ storage })
    assert.equal(h.currentCostCurrency(), 'USD', JSON.stringify(invalid))
    assert.equal(storage.values.get(currencyKey), invalid, 'reading a bad value is side-effect free')
    assert.deepEqual(storage.writes, [])
    h.setCostCurrency('CNY')
    assert.equal(storage.values.get(currencyKey), 'CNY')
  }
})

test('invalid runtime choices normalize, persist USD, and publish the normalized value', () => {
  for (const invalid of [undefined, null, {}, [], 0, false, 'cny', ' CNY ']) {
    const h = harness({ storage: memoryStorage('CNY') }), notices = []
    assert.equal(h.currentCostCurrency(), 'CNY')
    h.subscribeCostCurrency((value) => notices.push(value))
    h.setCostCurrency(invalid)
    assert.equal(h.currentCostCurrency(), 'USD')
    assert.equal(h.storage.values.get(currencyKey), 'USD')
    assert.deepEqual(notices, ['USD'])
  }
})

test('failed storage reads use USD and still allow an in-memory choice', () => {
  const storage = memoryStorage('CNY')
  storage.readError = true
  const h = harness({ storage })
  assert.equal(h.currentCostCurrency(), 'USD')
  assert.doesNotThrow(() => h.setCostCurrency('CNY'))
  assert.equal(h.currentCostCurrency(), 'CNY')
  assert.equal(storage.values.get(currencyKey), 'CNY')
})

test('failed writes still publish in memory and a same-value retry persists without duplicate notification', () => {
  const storage = memoryStorage('USD'), h = harness({ storage }), notices = []
  const view = h.renderCurrency()
  view.commit()
  h.subscribeCostCurrency((value) => notices.push(value))
  storage.writeError = true
  assert.doesNotThrow(() => h.setCostCurrency('CNY'))
  assert.equal(view.value, 'CNY')
  assert.equal(h.currentCostCurrency(), 'CNY')
  assert.equal(storage.values.get(currencyKey), 'USD')
  assert.equal(harness({ storage }).currentCostCurrency(), 'USD', 'reload sees the last durable value')
  storage.writeError = false
  h.setCostCurrency('CNY')
  assert.equal(storage.values.get(currencyKey), 'CNY', 'same-value choice retries persistence')
  assert.deepEqual(notices, ['CNY'], 'retry does not republish the current value')
  assert.equal(harness({ storage }).currentCostCurrency(), 'CNY')
  view.unmount()
})

for (const option of ['missingStorage', 'deniedStorage']) {
  test('tolerates ' + option, () => {
    const h = harness({ [option]: true })
    assert.equal(h.currentCostCurrency(), 'USD')
    const view = h.renderCurrency()
    view.commit()
    assert.doesNotThrow(() => h.setCostCurrency('CNY'))
    assert.equal(view.value, 'CNY')
    view.unmount()
  })
}

for (const initial of validCurrencies) for (const next of validCurrencies) {
  test('transition ' + initial + ' -> ' + next + ' persists, publishes once, and reloads', () => {
    const storage = memoryStorage(initial), h = harness({ storage }), notices = []
    assert.equal(h.currentCostCurrency(), initial)
    h.subscribeCostCurrency((value) => notices.push(value))
    h.setCostCurrency(next)
    assert.equal(h.currentCostCurrency(), next)
    assert.equal(storage.values.get(currencyKey), next)
    assert.equal(harness({ storage }).currentCostCurrency(), next)
    h.setCostCurrency(next)
    assert.deepEqual(notices, initial === next ? [] : [next], 'same-value choice never duplicates publication')
  })
}

test('unsubscribe is idempotent and isolates remaining subscribers', () => {
  const h = harness(), first = [], second = []
  h.currentCostCurrency()
  const unsubscribe = h.subscribeCostCurrency((value) => first.push(value))
  const stopSecond = h.subscribeCostCurrency((value) => second.push(value))
  h.setCostCurrency('CNY')
  unsubscribe(); unsubscribe()
  h.setCostCurrency('USD')
  assert.deepEqual(first, ['CNY'])
  assert.deepEqual(second, ['CNY', 'USD'])
  stopSecond()
  h.setCostCurrency('CNY')
  assert.deepEqual(second, ['CNY', 'USD'])
})

test('two mounted surfaces share currency updates and release their own subscriptions', () => {
  const h = harness({ storage: memoryStorage('USD') })
  const footer = h.renderCurrency(), panel = h.renderCurrency()
  footer.commit(); panel.commit()
  h.setCostCurrency('CNY')
  assert.equal(footer.value, 'CNY')
  assert.equal(panel.value, 'CNY')
  footer.unmount()
  h.setCostCurrency('USD')
  assert.equal(footer.value, 'CNY', 'unmounted surface receives no later publication')
  assert.equal(panel.value, 'USD')
  panel.unmount()
  h.setCostCurrency('CNY')
  assert.equal(panel.value, 'USD')
})

for (const next of validCurrencies) {
  test('subscription catches ' + next + ' selected between render and effect', () => {
    const initial = next === 'CNY' ? 'USD' : 'CNY'
    const h = harness({ storage: memoryStorage(initial) }), view = h.renderCurrency()
    assert.equal(view.value, initial)
    h.setCostCurrency(next)
    assert.equal(view.value, initial, 'the passive subscription is not mounted yet')
    view.commit()
    assert.equal(view.value, next, 'effect subscribes then rereads the latest store value')
    const updateCount = view.updates.length
    h.setCostCurrency(next)
    assert.equal(view.value, next)
    assert.equal(view.updates.length, updateCount, 'same-value choice does not republish')
    view.unmount()
    h.setCostCurrency(initial)
    assert.equal(view.value, next, 'effect cleanup unsubscribes')
  })
}

// Exercise the production FX fetch helper and UsagePage effect. Only the pure balance
// policy decision is stubbed here; display-conversion behavior has separate coverage.
const exchangeRateFrom = source.indexOf('    const getExchangeRate =')
const exchangeRateTo = source.indexOf('    const readWriteResponse =', exchangeRateFrom)
assert.ok(exchangeRateFrom >= 0 && exchangeRateTo > exchangeRateFrom, 'real exchange-rate fetch helper must exist')
const exchangeRateSource = source.slice(exchangeRateFrom, exchangeRateTo)
const fxEffectFrom = source.indexOf('      const exchangeRateToken =')
const fxEffectTo = source.indexOf('      const [range,', fxEffectFrom)
assert.ok(fxEffectFrom >= 0 && fxEffectTo > fxEffectFrom, 'real UsagePage exchange-rate effect block must exist')
const fxEffectSource = source.slice(fxEffectFrom, fxEffectTo)

function fxEffectHarness({ costCurrency = 'USD', needsRate = false, requestToken = 'capability-token', fetchImpl } = {}) {
  const calls = [], updates = [], syncingUpdates = [], intervals = [], effects = []
  const refreshExchangeRateRef = { current: () => {} }
  const fetchValue = fetchImpl || (() => Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'ok', rate: '7.2' }) }))
  const context = {
    costCurrency,
    stats: { requestToken },
    balance: { status: 'ok', currencies: [] },
    language: 'en',
    exchangeRate: null,
    // The real formatter policy is intentionally outside this effect test.
    balanceMoneyDisplay: () => ({ needsRate }),
    refreshExchangeRateRef,
    setExchangeRate(value) { updates.push(value) },
    setExchangeRateSyncing(value) { syncingUpdates.push(value) },
    fetch(url, options) { calls.push({ url, options }); return fetchValue(url, options) },
    timer: {
      interval(callback, ms) {
        const record = { callback, ms, disposeCount: 0 }
        intervals.push(record)
        return () => { record.disposeCount += 1 }
      },
    },
    React: { useEffect(effect, dependencies) { effects.push({ effect, dependencies }) } },
    __fxEffects: effects,
  }
  const capture = 'globalThis.fxCapture = { needsExchangeRate, exchangeRateToken, refreshExchangeRateRef, effect: globalThis.__fxEffects[0] }'
  vm.runInNewContext(exchangeRateSource + String.fromCharCode(10) + fxEffectSource + String.fromCharCode(10) + capture, context)
  return {
    ...context.fxCapture, calls, updates, syncingUpdates, intervals, refreshExchangeRateRef,
    runEffect() { return context.fxCapture.effect.effect() },
  }
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function flushPromises() { for (let index = 0; index < 6; index += 1) await Promise.resolve() }

test('USD with native balance skips automatic FX polling but keeps a forced manual refresh', async () => {
  const h = fxEffectHarness({ costCurrency: 'USD', needsRate: false, requestToken: 'available-token' })
  const cleanup = h.runEffect()
  await flushPromises()
  assert.equal(h.needsExchangeRate, false)
  assert.deepEqual(h.calls, [], 'no FX GET without a conversion need')
  assert.deepEqual(h.intervals, [], 'no background timer without a conversion need')
  assert.equal(typeof h.refreshExchangeRateRef.current, 'function', 'manual refresh remains wired with a capability token')
  await h.refreshExchangeRateRef.current(true)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].url, '/api/all-usage/exchange-rate?force=1')
  assert.deepEqual(h.syncingUpdates, [false, true, false])
  cleanup()
})

test('a required exchange rate with an empty token does not fetch or start polling', () => {
  const h = fxEffectHarness({ costCurrency: 'CNY', requestToken: '' })
  assert.equal(h.needsExchangeRate, true)
  assert.equal(h.runEffect(), undefined)
  assert.deepEqual(h.calls, [])
  assert.deepEqual(h.intervals, [])
  h.refreshExchangeRateRef.current(true)
  assert.deepEqual(h.calls, [], 'the refresh ref remains a no-op without a token')
})

test('CNY preference makes a real GET with the request capability header', async () => {
  const h = fxEffectHarness({ costCurrency: 'CNY', requestToken: 'cap-123' })
  const cleanup = h.runEffect()
  await flushPromises()
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].url, '/api/all-usage/exchange-rate')
  assert.equal(h.calls[0].options.method || 'GET', 'GET')
  assert.equal(h.calls[0].options.headers.accept, 'application/json')
  assert.equal(h.calls[0].options.headers['x-all-usage-request-token'], 'cap-123')
  assert.deepEqual(h.updates, [{ status: 'ok', rate: '7.2' }])
  assert.equal(h.intervals[0].ms, 300000)
  cleanup()
})

test('the FX endpoint 404 maps to a distinct host-not-loaded state', async () => {
  const h = fxEffectHarness({
    costCurrency: 'CNY', requestToken: 'cap-404',
    fetchImpl: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ messageCode: 'not-found' }) }),
  })
  const cleanup = h.runEffect()
  await flushPromises()
  assert.equal(JSON.stringify(h.updates), JSON.stringify([{ status: 'error', messageCode: 'exchange-rate-host-unavailable' }]))
  cleanup()
})

test('manual force refresh and the 300000ms timer use real GET requests and settle pending state', async () => {
  const h = fxEffectHarness({ costCurrency: 'CNY', requestToken: 'cap-poll' })
  const cleanup = h.runEffect()
  const manual = h.refreshExchangeRateRef.current(true)
  h.intervals[0].callback()
  await Promise.all([manual, flushPromises()])
  assert.deepEqual(h.calls.map((call) => call.url), [
    '/api/all-usage/exchange-rate',
    '/api/all-usage/exchange-rate?force=1',
    '/api/all-usage/exchange-rate',
  ])
  assert.ok(h.calls.every((call) => call.options.headers['x-all-usage-request-token'] === 'cap-poll'))
  assert.equal(h.intervals[0].ms, 300000)
  assert.equal(h.syncingUpdates.at(-1), false)
  cleanup()
  assert.equal(h.intervals[0].disposeCount, 1)
})

test('within one effect, only the newest out-of-order response publishes', async () => {
  const bodies = []
  const h = fxEffectHarness({ costCurrency: 'CNY', requestToken: 'cap-race', fetchImpl: () => {
    const body = deferred()
    bodies.push(body)
    return Promise.resolve({ ok: true, json: () => body.promise })
  } })
  const cleanup = h.runEffect()
  h.refreshExchangeRateRef.current(true)
  assert.equal(bodies.length, 2)
  bodies[1].resolve({ id: 'latest' })
  await flushPromises()
  assert.deepEqual(h.updates, [{ id: 'latest' }])
  bodies[0].resolve({ id: 'stale' })
  await flushPromises()
  assert.deepEqual(h.updates, [{ id: 'latest' }])
  cleanup()
})

for (const outcome of ['resolve', 'reject']) {
  test('cleanup ignores a late ' + outcome + ' and releases the interval and refresh ref', async () => {
    const body = deferred()
    const h = fxEffectHarness({ costCurrency: 'CNY', requestToken: 'cap-cleanup', fetchImpl: () => Promise.resolve({ ok: true, json: () => body.promise }) })
    const cleanup = h.runEffect()
    assert.equal(h.calls.length, 1)
    assert.equal(h.intervals.length, 1)
    cleanup()
    assert.equal(h.intervals[0].disposeCount, 1)
    const callsAfterCleanup = h.calls.length
    h.refreshExchangeRateRef.current(true)
    assert.equal(h.calls.length, callsAfterCleanup, 'cleanup resets the refresh ref to a no-op')
    if (outcome === 'resolve') body.resolve({ id: 'late' })
    else body.reject(new Error('late failure'))
    await flushPromises()
    assert.deepEqual(h.updates, [], 'a dead effect ignores late success and failure')
  })
}
