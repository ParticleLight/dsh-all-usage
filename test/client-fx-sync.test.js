import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { localeHelperSource } from './support/locale-helpers.js'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
function between(start, end, input = source) {
  const from = input.indexOf(start)
  const to = input.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, 'production source boundary must exist: ' + start)
  return input.slice(from, to)
}
function callContaining(marker, callee = 'React.createElement(') {
  const at = source.indexOf(marker)
  assert.ok(at >= 0, 'production call marker must exist: ' + marker)
  for (let start = source.lastIndexOf(callee, at); start >= 0; start = source.lastIndexOf(callee, start - 1)) {
    let depth = 1, quote = '', comment = ''
    for (let index = start + callee.length; index < source.length; index += 1) {
      const char = source[index], next = source[index + 1]
      if (comment === '//') { if (char === '\n') comment = ''; continue }
      if (comment === '/*') { if (char === '*' && next === '/') { comment = ''; index += 1 }; continue }
      if (quote !== '') { if (char === '\\') index += 1; else if (char === quote) quote = ''; continue }
      if (char === '/' && (next === '/' || next === '*')) { comment = '/' + next; index += 1; continue }
      if (char === "'" || char === '"' || char.charCodeAt(0) === 96) { quote = char; continue }
      if (char === '(') depth += 1
      if (char === ')') depth -= 1
      if (depth === 0) {
        if (index >= at + marker.length) return source.slice(start, index + 1)
        break
      }
    }
  }
  assert.fail('complete React.createElement call must contain: ' + marker)
}

const getRateSource = between('    const getExchangeRate =', '    const readWriteResponse =')
const readWriteResponseSource = between('    const readWriteResponse = async (response) =>', '    const writeFailureCode =')
const writeFailureSource = between('    const writeFailureCode =', '    const setAliasRpc =')
const effectSource = between('      const exchangeRateToken =', '      const [range,')
const writeWrapperSource = between('      const writeWithFreshToken =', '      const saveAliases =')
const syncHandlerSource = between('      const syncPricingNow = () => {', '      const updatePricingSync =')
const syncButtonSource = callContaining('onClick: syncPricingNow')
const rateButtonSource = callContaining('onClick: () => refreshExchangeRateRef.current(true)')

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function flushPromises() {
  for (let index = 0; index < 12; index += 1) await Promise.resolve()
  await new Promise((resolve) => setImmediate(resolve))
}
function createElement(type, props, ...children) { return { type, props: props || {}, children } }
function fxHarness({ needsExchangeRate = true, requestToken = 'read-token', exchangeRateSyncing = false, fetchImpl } = {}) {
  const effects = [], intervals = [], fxCalls = [], exchangeRateUpdates = [], fxSyncingUpdates = [], pricingSyncingUpdates = [], errors = []
  const syncResponse = deferred()
  const pricingCalls = [], invalidations = []
  const refreshExchangeRateRef = { current: () => {} }
  const mockState = { stats: { requestToken, pricing: null }, pricingDetails: null, pricingDraft: { sync: { autoEnabled: true } } }
  const responseImpl = fetchImpl || (() => Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'ok', base: 'USD', quote: 'CNY', rate: '7.25', date: '2026-11-29' }) }))
  const context = {
    React: {
      createElement,
      useEffect(effect, dependencies) { effects.push({ effect, dependencies }) },
    },
    LineIcon: 'LineIcon',
    tr(_local, fallback) { return fallback },
    stats: mockState.stats,
    balance: { status: 'ok', currencies: [] },
    language: 'en', costCurrency: needsExchangeRate ? 'CNY' : 'USD', exchangeRate: null,
    balanceMoneyDisplay: () => ({ needsRate: needsExchangeRate }),
    refreshExchangeRateRef,
    exchangeRateSyncing,
    pricingSaving: false, pricingSyncing: false, pricingSyncSaving: false, pricingBusy: false,
    requestTokenRef: { current: 'write-token' },
    lifecycle: { capture: () => 1, isCurrent: () => true },
    setExchangeRate(value) { exchangeRateUpdates.push(value) },
    setExchangeRateSyncing(value) { fxSyncingUpdates.push(value) },
    setPricingSyncing(value) { pricingSyncingUpdates.push(value) },
    setPricingError(value) { errors.push(value) },
    setStats(update) { mockState.stats = typeof update === 'function' ? update(mockState.stats) : update },
    setPricingDetails(value) { mockState.pricingDetails = value },
    setPricingDraft(update) { mockState.pricingDraft = typeof update === 'function' ? update(mockState.pricingDraft) : update },
    pricingDraftAfterSync(previous, pricing) { return { ...previous, ...pricing } },
    setPricingModelSearchOptions() {}, setPricingModelSearchText() {}, setPricingModelSearchOpen() {}, setPricingPickedTargets() {},
    invalidatePricingSearches() { invalidations.push(true) },
    refreshRef: { current() {} },
    writeFailureCode(_reason, fallback) { return fallback },
    syncPricingRpc(token) { pricingCalls.push(token); return syncResponse.promise },
    getStats: async () => ({ requestToken: 'fresh-token' }),
    fetch(url, options) { fxCalls.push({ url, options }); return responseImpl(url, options) },
    timer: {
      interval(callback, ms) { const item = { callback, ms, disposed: 0 }; intervals.push(item); return () => { item.disposed += 1 } },
    },
    __fxEffects: effects,
  }
  const capture = 'globalThis.fxSync = { effect: globalThis.__fxEffects[0], refreshExchangeRateRef, syncPricingNow }'
  vm.runInNewContext([
    getRateSource, effectSource, writeFailureSource, writeWrapperSource, syncHandlerSource,
    capture,
  ].join(String.fromCharCode(10)), context)
  const evaluateButton = (expression) => vm.runInNewContext('globalThis.fxSyncButton = ' + expression, context)
  const api = context.fxSync
  return {
    ...api, context, mockState, fxCalls, exchangeRateUpdates, fxSyncingUpdates, pricingSyncingUpdates, pricingCalls, errors, invalidations, intervals, syncResponse,
    runEffect() { return api.effect.effect() },
    syncButton() { return evaluateButton(syncButtonSource) },
    rateButton() { return evaluateButton(rateButtonSource) },
  }
}

const displayHelpersSource = localeHelperSource(source) + String.fromCharCode(10)
  + between('    function money(', '    function costBandLabel(')
  + between('    function normalizeCostCurrency(', '    function currentCostCurrency(')
  + String.fromCharCode(10) + 'globalThis.costDisplayForFxTest = costDisplay' + String.fromCharCode(10)
const displayContext = {}
vm.runInNewContext(displayHelpersSource, displayContext)

const fx = Object.freeze({ status: 'ok', base: 'USD', quote: 'CNY', rate: '7.25', date: '2026-11-29' })

test('pricing sync button consumes the joined FX receipt and displays USD total times rate only', async () => {
  const oldGet = deferred()
  const h = fxHarness({ fetchImpl: () => Promise.resolve({ ok: true, json: () => oldGet.promise }) })
  const cleanup = h.runEffect()
  assert.equal(h.fxCalls.length, 1, 'CNY display starts its normal automatic GET')
  const button = h.syncButton()
  assert.equal(button.props.onClick, h.syncPricingNow)
  assert.equal(button.props.disabled, false)
  button.props.onClick()
  assert.deepEqual(h.pricingCalls, ['write-token'])
  assert.deepEqual(h.pricingSyncingUpdates, [true])

  const receipt = { ok: true, persisted: true, pricing: { sync: { lastSuccessAt: 123 } }, exchangeRate: fx }
  h.syncResponse.resolve(receipt)
  await flushPromises()
  assert.deepEqual(h.exchangeRateUpdates, [fx], 'successful sync applies its FX receipt without issuing a second GET')
  assert.equal(h.fxSyncingUpdates.at(-1), false)
  assert.equal(h.pricingSyncingUpdates.at(-1), false)
  assert.equal(h.mockState.stats.pricing.sync.lastSuccessAt, 123)

  const row = Object.freeze({ currency: 'USD', total: '2', pricedCalls: 1 })
  const before = JSON.stringify(row)
  assert.equal(displayContext.costDisplayForFxTest(row, 'en', { currency: 'CNY', exchangeRate: h.exchangeRateUpdates[0] }), '¥14.5000')
  assert.equal(JSON.stringify(row), before, 'display conversion leaves source USD ledger total unchanged')

  oldGet.resolve({ status: 'ok', base: 'USD', quote: 'CNY', rate: '6.5', date: '2026-11-28' })
  await flushPromises()
  assert.deepEqual(h.exchangeRateUpdates, [fx], 'late automatic response cannot replace the newer sync receipt')
  cleanup()
})

test('manual FX button forces a real GET and reports its pending state', async () => {
  const h = fxHarness({ needsExchangeRate: false })
  const cleanup = h.runEffect()
  await flushPromises()
  assert.deepEqual(h.fxCalls, [], 'no automatic FX fetch when all displays use native currency')
  assert.deepEqual(h.intervals, [], 'no automatic timer without an FX need')
  const button = h.rateButton()
  assert.equal(button.props.disabled, false)
  const pending = button.props.onClick()
  assert.equal(h.fxCalls.length, 1)
  assert.equal(h.fxCalls[0].url, '/api/all-usage/exchange-rate?force=1')
  assert.equal(h.fxCalls[0].options.headers['x-all-usage-request-token'], 'read-token')
  assert.deepEqual(h.fxSyncingUpdates, [false, true])
  await pending
  assert.deepEqual(h.exchangeRateUpdates, [fx])
  assert.deepEqual(h.fxSyncingUpdates, [false, true, false])
  cleanup()
})

test('pricing sync and FX buttons expose in-flight/empty-token disabled states', () => {
  const syncing = fxHarness({ exchangeRateSyncing: true })
  assert.equal(syncing.syncButton().props.disabled, true)
  assert.equal(syncing.rateButton().props.disabled, true)
  const noToken = fxHarness({ requestToken: '' })
  assert.equal(noToken.rateButton().props.disabled, true)
})

test('pricing 502 response retains the server FX error for client refresh handling', async () => {
  const returnedRate = { status: 'stale', base: 'USD', quote: 'CNY', rate: '7.1', messageCode: 'upstream-error' }
  const context = {}
  vm.runInNewContext(readWriteResponseSource + String.fromCharCode(10) + 'globalThis.readWrite = readWriteResponse' + String.fromCharCode(10), context)
  await assert.rejects(context.readWrite({
    ok: false, status: 502,
    json: async () => ({ messageCode: 'pricing-sync-failed', exchangeRate: returnedRate }),
  }), (error) => {
    assert.equal(error.status, 502)
    assert.equal(error.messageCode, 'pricing-sync-failed')
    assert.deepEqual(JSON.parse(JSON.stringify(error.exchangeRate)), returnedRate)
    return true
  })
})
