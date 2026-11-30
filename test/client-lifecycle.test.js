import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
function between(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from)
  assert.ok(from >= 0 && to > from, 'real client lifecycle boundaries must exist')
  return source.slice(from, to)
}
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const settle = async () => { for (let index = 0; index < 24; index += 1) await Promise.resolve() }
const snapshot = (token = 'token-a') => ({ requestToken: token, instanceId: 'host-a', queryRevision: '1:1', scan: { done: true } })
function harness() {
  const calls = [], publications = [], effects = [], intervals = [], timers = new Map()
  const state = {
    stats: { aliases: { a: 'old-a', b: 'old-b' } }, aliasDrafts: { a: 'new-a', b: 'old-b' }, aliasSaving: false, aliasOpen: true,
    pricingDraft: { sync: { autoEnabled: false }, overrides: [{ model: 'local', input: '7', temporalPricing: { policies: [{ effectiveFrom: 123 }] } }] },
    pricingTemporalDrafts: { row: { effectiveFrom: '2026-11-28', dateMeta: { originalInstant: 123, edited: true, inputShift: 480, editedInstant: 456 } } },
    pricingSaving: false, pricingSyncing: false, pricingSyncSaving: false, exchangeRateSyncing: false, pricingOpen: true,
    archiveBusy: false, archiveDays: '90', archivePlan: { records: 1 }, archiveConfirm: true,
    pricingHolidayLoading: false, pricingHolidayYear: '2026', detailView: 'logs', language: 'en',
  }
  const request = (kind, args = []) => { const call = { kind, args, ...deferred() }; calls.push(call); return call.promise }
  const context = {
    ...state, aliases: state.stats.aliases, workspaces: [{ id: 'a' }, { id: 'b' }],
    React: { useCallback: (fn) => fn, useEffect: (fn) => effects.push(fn) },
    getStats: () => request('snapshot'), getStatus: () => request('status'), getBalance: (...args) => request('balance', args),
    getPricing: () => request('pricing'), getPricingModels: (...args) => request('models', args),
    setAliasRpc: (...args) => request('alias', args), setPricingRpc: (...args) => request('save', args),
    syncPricingRpc: (...args) => request('sync', args), loadHolidayCalendarRpc: (...args) => request('holiday', args),
    archiveLedgerRpc: (...args) => request('archive', args),
    pricingDraftValidationError: () => '', pricingDraftPayloadTooLarge: () => false, pricingDraftOf: (value) => value.config,
    pricingDraftAfterSync: (previous) => previous, validArchiveDays: () => 90, archiveErrorCodeOf: () => 'archive',
    archivePlanSummary: () => ({ records: 1 }), persistUsageUiState: (value) => publications.push(['persist', value]),
    tr: (zh, en) => en, queryVersion: (value) => value.queryRevision, statusRefreshKind: () => 'none', retryDelayFor: () => 1,
    requestTokenRef: { current: 'token-a' }, aliasPendingRef: { current: new Set() },
    pricingOpenRef: { current: true }, pricingModelSearchTimerRef: { current: {} }, pricingModelSearchSeqRef: { current: {} }, pricingSearchEpochRef: { current: 0 },
    refreshVersionRef: { current() {} }, refreshPricingPanelRef: { current() {} }, refreshRef: { current() {} }, refreshStatsRef: { current() {} },
    refreshExchangeRateRef: { current: (...args) => publications.push(['exchangeRate', ...args]) },
    timer: { interval: (callback) => { const entry = { callback, cancelled: false }; intervals.push(entry); return () => { entry.cancelled = true } } },
    setTimeout: (callback) => { const id = timers.size + 1; timers.set(id, callback); return id }, clearTimeout: (id) => timers.delete(id),
    invalidatePricingSearches: () => { context.pricingSearchEpochRef.current += 1 },
  }
  const setters = ['Stats', 'Status', 'Balance', 'StatsError', 'LastStatsAt', 'AliasError', 'AliasSaving', 'AliasOpen', 'AliasDrafts',
    'PricingLoading', 'PricingError', 'PricingDetails', 'PricingDraft', 'PricingSaving', 'PricingSyncing', 'PricingSyncSaving',
    'PricingModelSearchOptions', 'PricingModelSearchText', 'PricingModelSearchOpen', 'PricingPickedTargets', 'PricingOpenEditor',
    'PricingTemporalDrafts', 'PricingHolidayStatus', 'PricingOpen', 'PricingHolidayLoading', 'ArchivePlan', 'ArchiveResult', 'ArchiveError', 'ArchiveConfirm', 'ArchiveOpen', 'ArchiveBusy']
  for (const name of setters) context['set' + name] = (update) => {
    const key = name[0].toLowerCase() + name.slice(1)
    state[key] = typeof update === 'function' ? update(state[key]) : update
    context[key] = state[key]
    publications.push([key, state[key]])
    context.onPublication?.(key)
  }
  const helperCode = between('    function createRequestGate', '    function snapshotVersion')
  const priceCode = between('    function pricingDraftOf', '    function pricingStatusLabel')
  const errorCode = between('    const writeFailureCode =', '    const setAliasRpc =')
  vm.runInNewContext(helperCode + '\n' + priceCode + '\n' + errorCode + '\nglobalThis.helpers = { createRequestGate, createLifecycleGate }', context)
  state.pricingDraft = context.pricingDraftOf({ config: state.pricingDraft })
  context.pricingDraft = state.pricingDraft
  context.lifecycle = context.helpers.createLifecycleGate()
  for (const name of ['statsGate', 'statusGate', 'balanceGate', 'queryGate', 'recordsGate', 'pricingGate']) context[name] = context.helpers.createRequestGate()
  const marker = source.indexOf('        let scanDone = false')
  const mountStart = source.lastIndexOf('      React.useEffect(() => {', marker)
  const mountEnd = source.indexOf('      // The snapshot carries exactly one timezone calendar per request', marker)
  assert.ok(mountStart >= 0 && mountEnd > marker)
  const writeCode = between('      const writeWithFreshToken =', '      const totalTokens =')
  const pricingRefresh = between('      const refreshOpenPricing = React.useCallback(', '      const setLanguage =')
  vm.runInNewContext(source.slice(mountStart, mountEnd) + '\n' + pricingRefresh + '\n' + writeCode + '\nglobalThis.api = { writeWithFreshToken, saveAllAliases, savePricingSettings, syncPricingNow, updatePricingSync, loadRowHolidays, previewArchive, applyArchive, searchRowTargets, openPricingPanel, refreshOpenPricing }', context)
  let cleanups = []
  const mount = () => { cleanups = effects.map((effect) => effect()).filter((cleanup) => typeof cleanup === 'function') }
  const unmount = () => { cleanups.forEach((cleanup) => cleanup()); cleanups = []; publications.length = 0 }
  mount()
  return { state, context, calls, publications, timers, intervals, mount, unmount,
    requests: (kind) => calls.filter((call) => call.kind === kind), ...context.api }
}
async function ready() {
  const h = harness()
  h.requests('snapshot')[0].resolve(snapshot())
  await settle()
  h.publications.length = 0
  return h
}
const success = { ok: true, aliases: { a: 'new-a', b: 'old-b' }, pricing: { config: { overrides: [] } }, dates: ['2026-01-01'] }

test('mounted capability recovery retries once with the same write payload', async () => {
  const h = await ready()
  const saving = h.saveAllAliases()
  const first = h.requests('alias')[0]
  first.reject({ status: 403 })
  await settle()
  h.requests('snapshot')[1].resolve(snapshot('token-b'))
  await settle()
  assert.equal(h.requests('alias').length, 2)
  assert.deepEqual(h.requests('alias')[0].args.slice(0, 2), h.requests('alias')[1].args.slice(0, 2))
  assert.equal(h.requests('alias')[1].args[2], 'token-b')
  h.requests('alias')[1].resolve(success)
  await saving
  assert.equal(h.state.aliasOpen, false)
  assert.equal(h.state.aliasSaving, false)
})

for (const moment of ['before-403', 'token-get', 'second-post']) {
  test('cleanup at ' + moment + ' stops token renewal, new submissions and late publications', async () => {
    const h = await ready()
    const saving = h.saveAllAliases()
    if (moment === 'before-403') h.unmount()
    h.requests('alias')[0].reject({ status: 403 })
    await settle()
    if (moment === 'before-403') {
      assert.equal(h.requests('snapshot').length, 1)
    } else {
      if (moment === 'token-get') h.unmount()
      h.requests('snapshot')[1].resolve(snapshot('token-b'))
      await settle()
      if (moment === 'token-get') assert.equal(h.requests('alias').length, 1)
      else {
        assert.equal(h.requests('alias').length, 2)
        h.unmount()
        h.requests('alias')[1].resolve(success)
      }
    }
    await saving
    await settle()
    assert.equal(h.publications.length, 0)
    assert.equal(h.state.aliasOpen, true)
    assert.ok(h.intervals.every((interval) => interval.cancelled))
    if (moment !== 'second-post') assert.equal(h.context.requestTokenRef.current, 'token-a')
  })
}

test('an old generation never publishes into a remounted effect', async () => {
  const h = await ready()
  const saving = h.saveAllAliases()
  h.requests('alias')[0].reject({ status: 403 })
  await settle()
  h.unmount()
  h.mount()
  h.requests('snapshot')[2].resolve(snapshot('token-c'))
  await settle()
  h.publications.length = 0
  h.requests('snapshot')[1].resolve(snapshot('token-b'))
  await saving
  await settle()
  assert.equal(h.context.requestTokenRef.current, 'token-c')
  assert.equal(h.requests('alias').length, 1)
  assert.equal(h.publications.length, 0)
})

const actions = [
  ['alias', (h) => h.saveAllAliases()],
  ['save', (h) => h.savePricingSettings(true)],
  ['sync', (h) => h.syncPricingNow()],
  ['auto-sync', (h) => h.updatePricingSync(true)],
  ['holiday', (h) => h.loadRowHolidays({ key: 'row' })],
  ['archive-preview', (h) => h.previewArchive()],
  ['archive-apply', (h) => h.applyArchive()],
]
for (const [name, start] of actions) {
  for (const outcome of ['success', 'failure']) {
    test(name + ' ' + outcome + ' after cleanup does not publish callback, finally or outer then', async () => {
      const h = await ready()
      const draft = h.state.pricingDraft, meta = h.state.pricingTemporalDrafts
      const before = h.calls.length
      start(h)
      const pending = h.calls[before]
      assert.ok(pending)
      h.unmount()
      if (outcome === 'success') pending.resolve(success)
      else pending.reject({ status: 503, messageCode: 'persistence-failed', applied: true, persisted: false })
      await settle()
      assert.deepEqual(h.publications, [])
      assert.equal(h.calls.length, before + 1, 'the issued POST remains a backend responsibility, without a new request')
      if (name !== 'auto-sync') assert.equal(h.state.pricingDraft, draft)
      assert.equal(h.state.pricingTemporalDrafts, meta)
    })
  }
}

test('alias outer then and finally stop after cleanup queued by its successful acknowledgement', async () => {
  const h = await ready()
  const saving = h.saveAllAliases()
  h.context.onPublication = (key) => { if (key === 'stats') queueMicrotask(() => h.unmount()) }
  h.requests('alias')[0].resolve(success)
  await saving
  await settle()
  assert.deepEqual(h.publications, [])
  assert.equal(h.state.aliasOpen, true)
  assert.equal(h.state.aliasSaving, true)
})

for (const kind of ['pricing', 'pricing-refresh']) {
  test(kind + ' GET cannot publish into an unmounted or remounted panel', async () => {
    const h = await ready()
    if (kind === 'pricing') h.openPricingPanel()
    else h.refreshOpenPricing()
    h.unmount()
    h.mount()
    h.requests('snapshot')[1].resolve(snapshot('token-c'))
    await settle()
    h.publications.length = 0
    h.requests('pricing')[0].resolve({ config: { overrides: [] } })
    await settle()
    assert.deepEqual(h.publications, [])
  })
}

test('cleanup invalidates each existing domain gate without replacing it', async () => {
  const h = await ready()
  const names = ['statsGate', 'statusGate', 'balanceGate', 'queryGate', 'recordsGate', 'pricingGate']
  const tokens = names.map((name) => h.context[name].next())
  const pricing = h.context.pricingGate.next()
  assert.equal(h.context.recordsGate.isCurrent(tokens[4]), true, 'pricing must not invalidate records')
  h.unmount()
  names.forEach((name, index) => assert.equal(h.context[name].isCurrent(tokens[index]), false))
  assert.equal(h.context.pricingGate.isCurrent(pricing), false)
})

test('model-search timers and issued requests both respect lifecycle cleanup', async () => {
  const waiting = await ready()
  waiting.searchRowTargets({ key: 'row' }, 'model')
  const timer = [...waiting.timers.values()][0]
  waiting.unmount()
  timer()
  assert.equal(waiting.requests('models').length, 0)
  assert.equal(waiting.timers.size, 0)
  const pending = await ready()
  pending.searchRowTargets({ key: 'row' }, 'model')
  ;[...pending.timers.values()][0]()
  pending.unmount()
  pending.requests('models')[0].resolve({ items: [{ id: 'late' }] })
  await settle()
  assert.deepEqual(pending.publications, [])
})

test('a helper called after cleanup sends nothing and publishes no missing-token error', async () => {
  const h = await ready()
  h.unmount()
  h.context.requestTokenRef.current = ''
  let sent = 0
  await h.writeWithFreshToken(() => { sent += 1; return Promise.resolve(success) }, () => assert.fail('late success'), () => assert.fail('late error'))
  assert.equal(sent, 0)
  assert.deepEqual(h.publications, [])
})

for (const [name, start, kind] of [
  ['save', (h) => h.savePricingSettings(true), 'save'],
  ['sync', (h) => h.syncPricingNow(), 'sync'],
  ['auto-sync', (h) => h.updatePricingSync(true), 'save'],
]) {
  test(name + ' incomplete ledger receipt preserves UTC/mask through refresh and same-value retry', async () => {
    const h = await ready()
    const localOverrides = JSON.parse(JSON.stringify(h.state.pricingDraft.overrides))
    const meta = h.state.pricingTemporalDrafts
    start(h)
    const first = h.requests(kind)[0]
    const body = JSON.parse(JSON.stringify(first.args.slice(0, -1)))
    first.reject({ status: 503, messageCode: 'reestimate-incomplete', stage: 'pricing', applied: true, persisted: true, reestimated: false })
    await settle()
    assert.equal(h.state.pricingError, 'reestimate-incomplete')
    assert.deepEqual(JSON.parse(JSON.stringify(h.state.pricingDraft.overrides)), localOverrides)
    assert.equal(h.state.pricingTemporalDrafts, meta)
    if (name === 'auto-sync') assert.equal(h.state.pricingDraft.sync.autoEnabled, true)
    h.refreshOpenPricing()
    h.requests('pricing')[0].resolve({ config: { sync: { autoEnabled: name === 'auto-sync' }, overrides: [{ model: 'server' }] } })
    await settle()
    assert.equal(h.state.pricingError, 'reestimate-incomplete')
    assert.deepEqual(JSON.parse(JSON.stringify(h.state.pricingDraft.overrides)), localOverrides)
    assert.equal(h.state.pricingTemporalDrafts, meta)
    start(h)
    const retry = h.requests(kind)[1]
    assert.deepEqual(JSON.parse(JSON.stringify(retry.args.slice(0, -1))), body)
    retry.resolve({ ok: true, persisted: true, reestimated: true, pricing: { config: { sync: { autoEnabled: name === 'auto-sync' }, overrides: localOverrides } } })
    await settle()
    assert.equal(h.state.pricingError, '')
    if (name === 'save') assert.deepEqual(JSON.parse(JSON.stringify(h.state.pricingTemporalDrafts)), {})
    else assert.equal(h.state.pricingTemporalDrafts, meta)
  })
}
