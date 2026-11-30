import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { localeHelperSource } from './support/locale-helpers.js'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
function between(start, end, input = source) {
  const from = input.indexOf(start)
  const to = input.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, 'source section must exist: ' + start)
  return input.slice(from, to)
}

const helperSource = localeHelperSource(source) + String.fromCharCode(10) +
  between('    function money(', '    function costBandLabel(') +
  between('    function normalizeCostCurrency(', '    function currentCostCurrency(') +
  '\nglobalThis.currencyHelpers = { money, referenceRateOf, convertDisplayAmount, exchangeRateNotice, exchangeRateCaption, balanceMoneyDisplay, costDisplay, costAggregate }\n'
function helpers() {
  const context = {}
  vm.runInNewContext(helperSource, context)
  return context.currencyHelpers
}
const currency = helpers()
const fx = Object.freeze({ status: 'ok', base: 'USD', quote: 'CNY', rate: '7.25', date: '2026-11-28' })
function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child)
    Object.freeze(value)
  }
  return value
}

function createElement(type, config, ...children) {
  const { key, ...props } = config || {}
  return { type, key, props, children: children.flat(Infinity) }
}
function callContaining(marker, from = 0, callee = 'React.createElement(') {
  const at = source.indexOf(marker, from)
  assert.ok(at >= 0, 'production expression marker must exist: ' + marker)
  for (let start = source.lastIndexOf(callee, at); start >= from; start = source.lastIndexOf(callee, start - 1)) {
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
  assert.fail('a complete React.createElement call must contain: ' + marker)
}
function evaluate(expression, values = {}) {
  const environment = { React: { createElement }, ...values }
  return new Function(...Object.keys(environment), 'return (' + expression + ')')(...Object.values(environment))
}

const supportedLanguages = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']

test('converts USD to CNY and CNY to USD with the reference-rate direction intact', () => {
  const toCny = currency.convertDisplayAmount('2', 'USD', 'CNY', fx)
  assert.deepEqual(JSON.parse(JSON.stringify(toCny)), { currency: 'CNY', amount: 14.5, converted: true, available: true })
  const toUsd = currency.convertDisplayAmount('145', 'CNY', 'USD', fx)
  assert.deepEqual(JSON.parse(JSON.stringify(toUsd)), { currency: 'USD', amount: 20, converted: true, available: true })
  assert.notEqual(toCny.amount, 2, 'conversion changes the numeric amount instead of only changing its symbol')
})

test('accepts a valid stale reference rate, while a native currency needs no rate', () => {
  assert.equal(currency.convertDisplayAmount(3, 'USD', 'CNY', { ...fx, status: 'stale' }).amount, 21.75)
  assert.deepEqual(JSON.parse(JSON.stringify(currency.convertDisplayAmount('3', 'USD', 'USD', null))), { currency: 'USD', amount: 3, converted: false, available: true })
})

test('rejects malformed, non-positive, unsupported and overflowing conversions without relabeling', () => {
  for (const value of [null, undefined, '', '  ', 'NaN', 'Infinity', Infinity, NaN]) {
    const result = currency.convertDisplayAmount(value, 'USD', 'CNY', fx)
    assert.equal(result.currency, 'USD', String(value))
    assert.equal(result.amount, null, String(value))
    assert.equal(result.available, false, String(value))
    assert.equal(result.converted, false, String(value))
  }
  for (const badRate of [null, {}, { ...fx, status: 'error' }, { ...fx, status: 'ok', base: 'CNY' }, { ...fx, status: 'ok', quote: 'USD' }, { ...fx, rate: '0' }, { ...fx, rate: '-1' }, { ...fx, rate: 'NaN' }, { ...fx, rate: 'Infinity' }]) {
    const result = currency.convertDisplayAmount(2, 'USD', 'CNY', badRate)
    assert.equal(result.currency, 'USD')
    assert.equal(result.amount, 2)
    assert.equal(result.available, false)
  }
  const overflow = currency.convertDisplayAmount(Number.MAX_VALUE, 'USD', 'CNY', { ...fx, rate: '1e308' })
  assert.equal(overflow.currency, 'USD')
  assert.equal(overflow.amount, Number.MAX_VALUE)
  assert.equal(overflow.available, false)
  const unknown = currency.convertDisplayAmount('5', 'EUR', 'CNY', fx)
  assert.equal(unknown.currency, 'EUR')
  assert.equal(unknown.amount, 5)
  assert.equal(unknown.available, false)
})

test('formats with the selected locale and preserves the requested fractional precision', () => {
  assert.equal(currency.money('USD', 1234.5, 'en', 2), '$1,234.50')
  assert.equal(currency.money('CNY', 1234.5, 'zh', 2), '¥1,234.50')
  assert.equal(currency.money('EUR', 1234.5, 'de', 2), 'EUR 1.234,50')
  assert.equal(currency.money('USD', NaN, 'en', 2), '—')
})

test('balance display follows the target currency for all eight supported languages', () => {
  const sourceRows = [{ currency: 'USD', total: '1234.5', granted: '12.25', toppedUp: '1222.25' }]
  for (const language of supportedLanguages) {
    const display = currency.balanceMoneyDisplay(sourceRows, language, fx)
    const expectedCurrency = language === 'zh' ? 'CNY' : 'USD'
    assert.ok(display.value.startsWith(expectedCurrency === 'CNY' ? '¥' : '$'), language + ' primary currency')
    assert.ok(display.sub.includes(expectedCurrency === 'CNY' ? '¥' : '$'), language + ' granted and top-up use the same target')
    assert.equal(display.needsRate, language === 'zh', language)
  }
  assert.equal(currency.balanceMoneyDisplay(sourceRows, 'zh', fx).value, '¥8,950.13')
  assert.equal(currency.balanceMoneyDisplay(sourceRows, 'en', fx).value, '$1,234.50')
})

test('balance prefers an available native target and never adds separate currencies', () => {
  const rows = [
    { currency: 'USD', total: '10', granted: '2', toppedUp: '8' },
    { currency: 'CNY', total: '99', granted: '9', toppedUp: '90' },
  ]
  const zh = currency.balanceMoneyDisplay(rows, 'zh', null)
  assert.equal(zh.value, '¥99.00')
  assert.ok(zh.sub.includes('¥9.00') && zh.sub.includes('¥90.00'))
  assert.equal(zh.needsRate, false)
  const en = currency.balanceMoneyDisplay(rows, 'en', null)
  assert.equal(en.value, '$10.00')
  assert.ok(en.sub.includes('$2.00') && en.sub.includes('$8.00'))
  assert.equal(en.needsRate, false)
})

test('balance keeps the source currency and adds a localized notice when conversion is unavailable', () => {
  for (const [language, symbol, notice] of [['zh', '¥', '汇率暂不可用'], ['en', '$', 'Exchange rate unavailable']]) {
    const target = language === 'zh' ? 'CNY' : 'USD'
    const sourceCurrency = target === 'CNY' ? 'USD' : 'CNY'
    const display = currency.balanceMoneyDisplay([{ currency: sourceCurrency, total: '12.5', granted: '2.5', toppedUp: '10' }], language, { status: 'error' })
    assert.ok(display.value.startsWith(sourceCurrency === 'CNY' ? '¥' : '$'))
    assert.ok(display.sub.includes(notice))
    assert.equal(display.needsRate, true)
  }
  assert.match(currency.balanceMoneyDisplay([{ currency: 'USD', total: '1', granted: '0', toppedUp: '1' }], 'zh', null).sub, /正在加载参考汇率/)
})

test('balance retains unsupported source currencies without merging their values', () => {
  const display = currency.balanceMoneyDisplay([
    { currency: 'EUR', total: '4.25', granted: '1', toppedUp: '3.25' },
  ], 'zh', fx)
  assert.equal(display.value, 'EUR 4.25')
  assert.ok(display.sub.includes('EUR 1.00') && display.sub.includes('EUR 3.25'))
  assert.equal(display.needsRate, false)
  const empty = currency.balanceMoneyDisplay([], 'en', fx)
  assert.equal(empty.value, '—')
  assert.equal(empty.sub, '')
  assert.equal(empty.needsRate, false)
})

test('cost display retains legacy USD behavior and converts only its presentation value', () => {
  const row = freezeDeep({ currency: 'USD', input: '0.1', output: '0.2', baseTotal: '0.3', total: '2', pricedCalls: 1 })
  const before = JSON.stringify(row)
  assert.equal(currency.costDisplay(row, 'en'), '$2.0000')
  assert.equal(currency.costDisplay(row, 'en', { currency: 'CNY', exchangeRate: fx }), '¥14.5000')
  assert.equal(currency.costDisplay(row, 'zh', { currency: 'USD', exchangeRate: fx }), '$2.0000')
  assert.equal(JSON.stringify(row), before, 'display conversion leaves the USD ledger aggregate unchanged')
  const unknown = freezeDeep({ currency: 'EUR', total: '3.125', pricedCalls: 1 })
  assert.equal(currency.costDisplay(unknown, 'en', { currency: 'CNY', exchangeRate: fx }), 'EUR 3.1250')
  assert.equal(currency.costDisplay({ currency: 'USD', total: '0', pricedCalls: 0 }, 'en', { currency: 'CNY', exchangeRate: fx }), '—')
})

test('cost display converts aggregates without mutating cost breakdown inputs', () => {
  const row = freezeDeep({ cost: { status: 'priced', currency: 'USD', breakdown: { input: '1.1', output: '2.2', cacheRead: '0.3', cacheWrite: '0.4' }, baseTotal: '4', total: '5.5' } })
  const before = JSON.stringify(row)
  assert.equal(currency.costDisplay(row, 'en', { currency: 'CNY', exchangeRate: fx }), '¥39.8750')
  assert.equal(JSON.stringify(row), before)
  assert.equal(currency.costAggregate(row).total, '5.5')
})

test('all production cost consumers pass the selected display context', () => {
  const start = source.indexOf('    function UsageDonutChart(')
  const uses = [...source.slice(start).matchAll(/costDisplay\(([^()]*)\)/g)].map((match) => match[1])
  assert.equal(uses.length, 11, 'cover donut aria/tooltip/legend, record row/detail, summary, workspace/model and aggregated CSV costs')
  assert.ok(uses.every((args) => /,\s*(?:props\.)?costDisplayOptions\s*$/.test(args)), uses.join('\n'))
  assert.ok(source.includes('previous.costDisplayOptions === next.costDisplayOptions'), 'record memo comparator observes display currency and FX changes')
  assert.match(source, /const pricingRenderRevision = React\.useMemo\(\(\) => \(\{\}\), \[[^\]]*\bcostCurrency\b[^\]]*\bexchangeRate\b[^\]]*\]\)/)
})

test('donut and record panel receive the same parent display options', () => {
  const modelAt = source.indexOf('      const modelDonutChart =')
  const workspaceAt = source.indexOf('      const workspaceDonutChart =', modelAt)
  const modelExpr = callContaining('MemoUsageDonutChart, {', modelAt)
  const workspaceExpr = callContaining('MemoUsageDonutChart, {', workspaceAt)
  const options = { currency: 'CNY', exchangeRate: fx }
  for (const expression of [modelExpr, workspaceExpr]) {
    const element = evaluate(expression, {
      MemoUsageDonutChart: 'MemoUsageDonutChart', detailView: 'model', modelRows: [{}], rows: [{}],
      queryKey: 'q', liveQueryVersion: 'v', modelView: 'provider', modelDonutItems: [], workspaceDonutItems: [],
      title: '', icon: '', language: 'en', tr: (_zh, en) => en, costDisplayOptions: options,
    })
    assert.equal(element.props.costDisplayOptions, options)
  }
  const recordsAt = source.indexOf('      const recordsPanel =')
  const recordsExpr = callContaining('MemoUsageRecordsPanel, {', recordsAt)
  const records = evaluate(recordsExpr, {
    MemoUsageRecordsPanel: 'MemoUsageRecordsPanel', detailView: 'logs', recordsPanelRef: null, panelRef: null, detailScopeLabel: 'today',
    selectedDetailScope: { utc: false }, auditLoading: false, auditExporting: false, auditError: '', auditRows: [],
    auditSelectedId: null, auditHasMore: false, language: 'en', costDisplayOptions: options,
    detailKey: 'd', liveQueryVersion: 'v', auditCursor: '', exportAuditCsv() {}, loadMoreAudit() {}, setAuditSelectedId() {},
  })
  assert.equal(records.props.costDisplayOptions, options)
})

test('record memo comparator rerenders when only display options change', () => {
  const comparator = new Function(between('    function equalRecordsPanelProps(', '    const MemoUsageRecordsPanel =') + '\nreturn equalRecordsPanelProps')()
  const before = { visible: true, scopeLabel: 'today', rows: [], costDisplayOptions: { currency: 'USD', exchangeRate: fx } }
  const same = { ...before }
  const changed = { ...before, costDisplayOptions: { currency: 'CNY', exchangeRate: fx } }
  assert.equal(comparator(before, same), true)
  assert.equal(comparator(before, changed), false)
})

test('aggregate CSV uses converted display costs while audit CSV declares and preserves USD source values', () => {
  const aggregateCsv = between('      const exportCsv = () => {', '      const modelElements =')
  assert.match(aggregateCsv, /costDisplay\(agg\.totals, language, costDisplayOptions\)/)
  assert.match(aggregateCsv, /costDisplay\(m, language, costDisplayOptions\)/)
  assert.match(aggregateCsv, /costDisplay\(w, language, costDisplayOptions\)/)
  assert.match(source, /tr\('成本', 'Cost'\) \+ ' \(USD\)'/)
  const rawCostExpression = "row.cost && row.cost.status === 'priced' ? row.cost.total : ''"
  assert.ok(source.includes(rawCostExpression), 'audit export keeps the exact source total field')
  const auditCost = new Function('row', 'return (' + rawCostExpression + ')')
  assert.equal(auditCost({ cost: { status: 'priced', total: '12.340000' } }), '12.340000')
  assert.equal(auditCost({ cost: { status: 'unpriced', total: '0' } }), '')
})

test('wraps long FX notices only on the affected summary and balance surfaces', () => {
  function declarations(pattern, label) {
    const rule = source.match(pattern)
    assert.ok(rule, 'the production CSS rule must exist: ' + label)
    return Object.fromEntries(rule[1].split(';').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
      const split = entry.indexOf(':')
      return [entry.slice(0, split).trim(), entry.slice(split + 1).trim()]
    }))
  }
  const summaryWrap = declarations(/\.uh-ios-summary-meta-caption\.uh-currency-wrap\s*\{([^{}]*)\}/, 'summary currency wrap')
  assert.equal(summaryWrap['white-space'], 'normal')
  assert.equal(summaryWrap['overflow-wrap'], 'anywhere')
  const cardWrap = declarations(/\.uh-ios-metrics\s*>\s*\.uh-card\.uh-currency-wrap\s+\.uh-card-sub\s*\{([^{}]*)\}/, 'balance currency wrap')
  assert.equal(cardWrap['white-space'], 'normal')
  assert.equal(cardWrap.overflow, 'visible')
  assert.equal(cardWrap['overflow-wrap'], 'anywhere')
  const ordinaryCardSub = declarations(/\.uh-ios-metrics\s*>\s*\.uh-card\s+\.uh-card-sub\s*\{([^{}]*)\}/, 'ordinary balance card subline')
  assert.equal(ordinaryCardSub['white-space'], 'nowrap')
  assert.equal(ordinaryCardSub.overflow, 'hidden')

  const notice = 'Exchange rate unavailable; showing original currency.'
  const summaryCall = callContaining("className: 'uh-ios-summary-meta-caption'")
  const summary = evaluate(summaryCall, { costCoverage: '1 priced', costCurrencyNotice: notice })
  const ordinarySummary = evaluate(summaryCall, { costCoverage: '1 priced', costCurrencyNotice: '' })
  assert.match(summary.props.className, /\buh-currency-wrap\b/)
  assert.equal(summary.children[1], ' · ' + notice)
  assert.doesNotMatch(ordinarySummary.props.className, /\buh-currency-wrap\b/)
  assert.equal(ordinarySummary.children[1], '')

  const cardSource = between('      const card = (label, value, sub, delay, icon, brandKey, currencyNote) =>', '      const summaryRateMetric =')
  const card = new Function('React', 'MemoModelIcon', 'LineIcon', cardSource + '\nreturn card')({ createElement }, 'MemoModelIcon', 'LineIcon')
  const balanceCall = callContaining("card(tr('DeepSeek 账户余额', 'DeepSeek Account Balance')", 0, 'card(')
  const balance = evaluate(balanceCall, {
    card, tr: (_zh, en) => en, MemoModelIcon: 'MemoModelIcon', LineIcon: 'LineIcon', balanceValue: '¥12.00', balanceSub: notice,
    balanceDisplay: { needsRate: true }, exchangeRate: { status: 'error' },
    exchangeRateCaption: currency.exchangeRateCaption, language: 'en',
  })
  const ordinaryBalance = evaluate(balanceCall, {
    card, tr: (_zh, en) => en, MemoModelIcon: 'MemoModelIcon', LineIcon: 'LineIcon', balanceValue: '$12.00', balanceSub: 'Balance loaded',
    balanceDisplay: { needsRate: false }, exchangeRate: fx,
    exchangeRateCaption: currency.exchangeRateCaption, language: 'en',
  })
  assert.match(balance.props.className, /\buh-currency-wrap\b/)
  assert.equal(balance.props.title, notice)
  assert.equal(balance.children[2].children[0], notice)
  assert.doesNotMatch(ordinaryBalance.props.className, /\buh-currency-wrap\b/)
  assert.equal(ordinaryBalance.props.title, undefined)
})
