import assert from 'node:assert/strict'
import test from 'node:test'
import { createAggregation } from '../lib/aggregation.js'
import { createCostAccumulator } from '../lib/pricing.js'

// A minimal host: the digest only needs the shared state, and the counters it
// maintains live there.
function makeHost() {
  const state = {
    dayMap: new Map(),
    byDay: new Map(), byDayUtc: new Map(), perWorkspace: new Map(), perModel: new Map(),
    usageByStep: new Map(), turnRecords: new Map(), usageByLocalDate: new Map(), usageByUtcDate: new Map(),
    sessionModel: new Map(), sessionContextTimes: new Map(), sessionCount: new Set(), sessionSeq: new Map(),
    wsMeta: new Map(), pathIndex: new Map(), memberOf: new Map(), chains: new Map(),
    perSession: new Map(),
    totals: { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: createCostAccumulator() },
    statsRevision: 0, dataRevision: 0, metadataRevision: 0, scanRevision: 0, pricingRevision: 0,
    statsDirtyScheduled: false, statsDirtyKinds: new Set(), aggregationGeneration: 0, retiredBucketUsed: false,
    pricingState: null, instanceId: 'test', statsUpdatedAt: 0, snapshotCache: null, queryCache: new Map(), recordsQueryCache: new Map(),
    scan: { started: true, done: true, scanned: 0, total: 0, failed: 0 },
    ledgerRecords: new Map(), ledgerRevision: 0, sync: {},
  }
  const host = {
    state,
    markStatsChanged() {},
    commitPendingStats() {},
    resetSyncState() {},
    pricingSnapshot: () => ({}),
    syncSnapshot: () => ({}),
  }
  host.aggregation = createAggregation(host)
  return host
}

function identityFor(model) {
  return { identityKey: 'deepseek / ' + model, provider: 'deepseek', requestedModel: model, actualModel: model, label: model }
}

function costFor(amount, at) {
  return {
    schemaVersion: 2, pricingMode: 'official-model', status: 'priced', currency: 'USD', source: 'catalog',
    pricingModel: 'deepseek-v4-flash', providerId: 'deepseek', inputTokenSemantics: 'fresh', multiplier: '1',
    billableInputTokens: 0, billableOutputTokens: 0, pricingAt: at, pricingTimeSource: 'usage-event',
    pricingBand: 'peak', pricingHoliday: false, pricingTimezone: 'UTC', temporalApplicable: false,
    rates: { input: '1', output: '1', cacheRead: '1', cacheWrite: '1' },
    breakdown: { input: amount, output: '0', cacheRead: '0', cacheWrite: '0' },
    baseTotal: amount, total: amount, reason: '', tiered: false, reasoningRateAvailable: false,
  }
}

function row(key, sid, wsId, date, model, amount, turn) {
  return {
    key, seq: 1, wsId, time: Date.parse(date + 'T03:00:00Z'), date, dateUtc: date,
    values: { input: 10, output: 2, cacheRead: 1, cacheWrite: 0, reasoning: 0 },
    identity: identityFor(model), modelId: model, cost: costFor(amount, Date.parse(date + 'T03:00:00Z')),
    turn, step: 1, materialization: 'scan', sid,
  }
}

function digestOf(host, sid) {
  const session = host.state.perSession.get(sid)
  if (session === undefined) return { calls: 0, input: 0, cost: '0' }
  let calls = 0
  let input = 0
  for (const bucket of session.buckets.values()) { calls += bucket.calls; input += bucket.values.input }
  return { calls, input, cost: String(session.buckets.values().next().value === undefined ? '0' : '') }
}

test('the per-session digest describes exactly the rows that were folded', () => {
  const host = makeHost()
  const rows = [
    row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1),
    row('s1:step:1:2', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.2', 1),
    row('s1:step:2:1', 's1', 'ws-b', '2026-08-18', 'deepseek-v4-pro', '0.3', 2),
    row('s2:step:1:1', 's2', 'ws-a', '2026-08-18', 'deepseek-v4-flash', '0.4', 1),
  ]
  for (const sample of rows) host.aggregation.upsertUsageSample(host.state.usageByStep, sample)
  assert.equal(host.state.usageByStep.size, rows.length)
  for (const [sid, expectedCalls, expectedInput] of [['s1', 3, 30], ['s2', 1, 10]]) {
    const digest = digestOf(host, sid)
    assert.equal(digest.calls, expectedCalls, sid + ' calls')
    assert.equal(digest.input, expectedInput, sid + ' input tokens')
  }
  // Every row key is tracked, so a removal can clear the date index without the rows.
  const session = host.state.perSession.get('s1')
  assert.equal(session.keys.size, 3)
  assert.equal(host.state.usageByLocalDate.get('2026-08-17').size, 2)
})

test('session usage isolates shared models and conserves calls and tokens after row eviction', () => {
  const { state, aggregation } = makeHost()
  const first = row('a:step:1:1', 'a', 'ws-a', '2026-08-17', 'flash', '0.1', 1)
  const sameHour = row('a:step:1:2', 'a', 'ws-a', '2026-08-17', 'flash', '0.1', 1)
  const second = row('a:step:2:1', 'a', 'ws-b', '2026-08-18', 'flash', '0.2', 2)
  const routed = row('a:step:2:2', 'a', 'ws-b', '2026-08-18', 'flash', '0.3', 2)
  routed.identity = aggregation.makeIdentity('gateway', 'auto', 'flash')
  routed.values = { input: 7, output: 6, cacheRead: 5, cacheWrite: 4, reasoning: 3 }
  const other = row('b:step:1:1', 'b', 'ws-a', '2026-08-17', 'flash', '0.4', 1)
  for (const sample of [first, sameHour, second, routed, other]) aggregation.foldUsageRow(sample)
  assert.equal(aggregation.evictColdRows({ rows: 0 }).rows, 5)
  const before = structuredClone(state.perSession)
  const result = aggregation.querySessionUsage('a')
  assert.deepEqual(result, {
    sid: 'a',
    totals: { calls: 4, input: 37, output: 12, cacheRead: 8, cacheWrite: 4, reasoning: 3 },
    perModel: [
      { ...aggregation.serializeIdentity(first.identity), calls: 3, input: 30, output: 6, cacheRead: 3, cacheWrite: 0, reasoning: 0 },
      { ...aggregation.serializeIdentity(routed.identity), calls: 1, ...routed.values },
    ],
  })
  const sibling = aggregation.querySessionUsage('b')
  assert.deepEqual(sibling.totals, { calls: 1, ...other.values })
  assert.equal(sibling.perModel.length, 1)
  assert.deepEqual(aggregation.querySessionUsage('a'), result)
  assert.deepEqual(state.perSession, before)
  assert.equal(state.usageByStep.size, 0)
  assert.equal(state.queryCache.size, 0)
  const all = aggregation.queryUsageScope({ start: first.date, end: second.date, utc: true })
  for (const key of Object.keys(result.totals)) {
    assert.equal(result.perModel.reduce((sum, model) => sum + model[key], 0), result.totals[key], key)
    assert.equal(result.totals[key] + sibling.totals[key], all.totals[key], key)
  }
})

test('session usage returns zeroes without creating a digest or visiting another session', () => {
  const { state, aggregation } = makeHost()
  state.perSession.set('other', { get buckets() { assert.fail('unrelated session') } })
  assert.deepEqual(aggregation.querySessionUsage('empty'), {
    sid: 'empty',
    totals: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    perModel: [],
  })
  assert.equal(state.perSession.has('empty'), false)
})

test('a session unwinds from the digest alone, with its rows already gone', () => {
  const host = makeHost()
  const rows = [
    row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1),
    row('s1:step:2:1', 's1', 'ws-b', '2026-08-18', 'deepseek-v4-pro', '0.3', 2),
    row('s2:step:1:1', 's2', 'ws-a', '2026-08-18', 'deepseek-v4-flash', '0.4', 1),
  ]
  for (const sample of rows) host.aggregation.upsertUsageSample(host.state.usageByStep, sample)
  const baseline = { input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls }
  assert.equal(baseline.input, 30)
  assert.equal(baseline.pricedCalls, 3)
  // Simulate the eviction slice: the detail rows of s1 are gone, the digest is not.
  host.state.usageByStep.delete('s1:step:1:1')
  host.state.usageByStep.delete('s1:step:2:1')
  host.aggregation.removeSession('s1')
  assert.equal(host.state.totals.input, 10, 'only the second session is left')
  assert.equal(host.state.totals.cost.pricedCalls, 1)
  assert.equal(host.state.perSession.has('s1'), false)
  assert.equal(host.state.usageByStep.size, 1)
  assert.equal(host.state.usageByLocalDate.get('2026-08-17'), undefined, 'the evicted day index is cleaned')
  // The surviving session still unwinds exactly.
  host.aggregation.removeSession('s2')
  assert.equal(host.state.totals.input, 0)
  assert.equal(host.state.totals.cost.pricedCalls, 0)
})

test('removing an evicted digest bucket subtracts its full call and session counts', () => {
  const host = makeHost()
  const rows = [
    row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1),
    row('s1:step:1:2', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.2', 1),
    row('s2:step:1:1', 's2', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.3', 1),
  ]
  for (const sample of rows) host.aggregation.foldUsageRow(sample)
  host.aggregation.evictColdRows({ rows: 0 })
  host.aggregation.removeSession('s1')
  const day = host.state.byDay.get('2026-08-17')
  const model = Array.from(day.byModel.values())[0]
  const query = Array.from(day.queryUsage.get('ws-a').values())[0]
  assert.equal(host.state.perModel.get(model.identityKey).calls, 1)
  assert.equal(model.calls, 1)
  assert.equal(query.calls, 1)
  assert.equal(query.input, 10)
  assert.equal(query.cost.pricedCalls, 1)
  assert.deepEqual(Array.from(day.sessionIds), ['s2'])
  assert.deepEqual(Array.from(query.sessions), ['s2'])
})

test('settled rows can be dropped and read back without changing a single total', () => {
  const host = makeHost()
  const rows = [
    row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1),
    row('s1:step:1:2', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.2', 1),
  ]
  for (const sample of rows) host.aggregation.foldUsageRow(sample)
  const totalsBefore = { input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls }
  assert.equal(totalsBefore.input, 20)
  assert.equal(totalsBefore.pricedCalls, 2)
  // The rows are settled (priced, priced from the event time), so they can go.
  const evicted = host.aggregation.evictColdRows({ rows: 0 })
  assert.equal(evicted.rows, 2)
  assert.equal(host.state.usageByStep.size, 0)
  assert.equal(host.state.perSession.get('s1').keys.size, 2, 'the digest still knows the rows')
  // Applying the record again must not count anything twice.
  for (const sample of rows) host.aggregation.foldUsageRow(sample)
  assert.equal(host.state.usageByStep.size, 0, 'the digest refuses a second fold')
  assert.deepEqual({ input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls }, totalsBefore)
  // Reading a row back for a query is inert: it is data, not a new contribution.
  assert.equal(host.aggregation.adoptUsageRow(rows[0]), true)
  assert.equal(host.aggregation.adoptUsageRow(rows[0]), false, 'adopting twice is a no-op')
  assert.equal(host.state.usageByStep.size, 1)
  assert.deepEqual({ input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls }, totalsBefore)
  // And the session still unwinds exactly, rows resident or not.
  host.aggregation.removeSession('s1')
  assert.equal(host.state.totals.input, 0)
  assert.equal(host.state.totals.cost.pricedCalls, 0)
})

test('a row whose pricing can still change stays resident', () => {
  const host = makeHost()
  const stale = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  stale.cost = { ...stale.cost, pricingTimeSource: 'request-context', pricingAt: Date.parse('2026-08-17T00:00:00Z') }
  host.aggregation.foldUsageRow(stale)
  const settled = row('s2:step:1:1', 's2', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  host.aggregation.foldUsageRow(settled)
  const evicted = host.aggregation.evictColdRows({ rows: 0 })
  assert.equal(evicted.rows, 1, 'only the settled row goes')
  assert.equal(host.state.usageByStep.has('s1:step:1:1'), true, 'a stale request-context row is kept')
  assert.equal(host.state.usageByStep.has('s2:step:1:1'), false)
})

test('a scoped cube that drifted is rebuilt from the digest', () => {
  const host = makeHost()
  host.aggregation.foldUsageRow(row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1))
  host.aggregation.foldUsageRow(row('s2:step:1:1', 's2', 'ws-b', '2026-08-17', 'deepseek-v4-pro', '0.2', 1))
  const day = host.state.byDay.get('2026-08-17')
  const scopedInput = () => {
    let total = 0
    for (const models of day.queryUsage.values()) for (const bucket of models.values()) total += bucket.input
    return total
  }
  assert.equal(scopedInput(), day.tokens.input, 'both cubes start in step')
  // Inflate the scoped cube the way the live path did for the current day.
  for (const models of day.queryUsage.values()) for (const bucket of models.values()) bucket.input += 5000
  assert.equal(scopedInput(), day.tokens.input + 10000)
  // A read rebuilds it from the digest, which describes the same rows.
  host.aggregation.queryUsageScope({ start: '2026-08-17', end: '2026-08-17', utc: false })
  assert.equal(scopedInput(), day.tokens.input, 'the scoped cube is back in step with the day cube')
})

test('a replayed row is stored without being counted twice', () => {
  const host = makeHost()
  const sample = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  host.aggregation.foldUsageRow(sample)
  const totals = { input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls, turns: host.state.totals.turns }
  assert.equal(totals.input, 10)
  // Hand the row back to the ledger the way eviction does, then replay the event: a
  // restart used to replay a whole day like this and count every row again.
  host.aggregation.evictColdRows({ rows: 0 })
  assert.equal(host.state.usageByStep.size, 0)
  host.aggregation.upsertUsageSample(host.state.usageByStep, sample)
  assert.equal(host.state.usageByStep.size, 1, 'the row is back for the log')
  assert.deepEqual({ input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls, turns: host.state.totals.turns }, totals, 'and nothing was counted twice')
})

test('a replayed event older than the newest folded row is ignored', () => {
  const host = makeHost()
  const first = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  host.aggregation.foldUsageRow(first)
  const later = row('s1:step:2:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.2', 2)
  later.time = first.time + 3600000
  host.aggregation.foldUsageRow(later)
  const totals = { input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls }
  assert.equal(totals.pricedCalls, 2)
  // The same history replayed after a restart, renumbered and with its own timestamp.
  const replay = row('s1:step:9:9', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 9)
  replay.materialization = 'live'
  host.aggregation.upsertUsageSample(host.state.usageByStep, replay)
  assert.deepEqual({ input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls }, totals, 'the replay was stored but not counted')
})

test('the per-session digest retains usage turn references for replay and cleanup', () => {
  const host = makeHost()
  const sample = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  host.aggregation.foldUsageRow(sample)
  const session = host.state.perSession.get('s1')
  const bucket = Array.from(session.buckets.values())[0]
  const turnKey = 's1:turn:1'
  assert.equal(bucket.turns.get(turnKey), 1, 'the digest records the row turn')
  const queryMap = host.state.byDay.get(sample.date).queryUsage
  const queryBucket = Array.from(queryMap.get('ws-a').values())[0]
  assert.equal(queryBucket.turnKeys.has(turnKey), true)
  queryBucket.input += 5000
  host.aggregation.queryUsageScope({ start: sample.date, end: sample.date, utc: false })
  const rebuiltQueryMap = host.state.byDay.get(sample.date).queryUsage
  const rebuiltBucket = Array.from(rebuiltQueryMap.get('ws-a').values())[0]
  assert.equal(rebuiltBucket.turnKeys.has(turnKey), true, 'digest rebuild preserves the turn filter index')
  host.aggregation.evictColdRows({ rows: 0 })
  host.aggregation.removeSession('s1')
  assert.equal(rebuiltBucket.turnKeys.has(turnKey), false, 'removing an evicted session clears query turn references')
})

test('a scoped rebuild retains turn references until every usage row is replaced', () => {
  const host = makeHost()
  const first = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  const second = row('s1:step:1:2', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.2', 1)
  for (const sample of [first, second]) host.aggregation.foldUsageRow(sample)
  host.aggregation.addTurn('ws-a', first.time, 's1', 1, first.identity, 'ledger-reuse', 3)
  const day = host.state.byDay.get(first.date)
  let bucket = Array.from(day.queryUsage.get('ws-a').values())[0]
  bucket.input += 5000
  host.aggregation.queryUsageScope({ start: first.date, end: first.date, utc: false })
  bucket = Array.from(day.queryUsage.get('ws-a').values())[0]
  const turnKey = 's1:turn:1'
  assert.equal(bucket.turnKeyRefs.get(turnKey), 2, 'rebuild counts each row sharing the turn')
  assert.equal(bucket.calls, 2)
  const hour = day.queryHours.get(host.aggregation.hourStartOf(first.time, false))
  assert.equal(Array.from(hour.turns.get('ws-a').values())[0].turns, 1, 'usage reconciliation retains hourly turn/end records')
  const replacement = { ...first, values: { ...first.values, input: 11 }, turn: 2 }
  host.aggregation.upsertUsageSample(host.state.usageByStep, replacement)
  bucket = Array.from(day.queryUsage.get('ws-a').values())[0]
  assert.equal(bucket.turnKeyRefs.get(turnKey), 1, 'replacing one row keeps the other row indexed')
  assert.equal(bucket.turnKeys.has(turnKey), true)
})

test('a live replay of a completed turn is rejected before it enters resident rows', () => {
  const host = makeHost()
  const first = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  host.aggregation.foldUsageRow(first)
  host.aggregation.addTurn('ws-a', first.time, 's1', 1, first.identity, 'ledger-reuse', 2)
  const before = { input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls }
  host.aggregation.evictColdRows({ rows: 0 })
  const replay = row('s1:step:9:9', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  replay.time = first.time
  replay.seq = 9
  replay.materialization = 'live'
  const result = host.aggregation.upsertUsageSample(host.state.usageByStep, replay)
  assert.equal(result.accepted, false)
  assert.equal(host.state.usageByStep.has(replay.key), false, 'a rejected replay is never inserted as an unindexed row')
  assert.deepEqual({ input: host.state.totals.input, pricedCalls: host.state.totals.cost.pricedCalls }, before)
  assert.equal(host.state.perSession.get('s1').keys.has(replay.key), false)
})

test('a live event rejected by the time fence does not leave an orphan row', () => {
  const host = makeHost()
  const first = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  host.aggregation.foldUsageRow(first)
  const later = row('s1:step:2:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.2', 2)
  later.time = first.time + 3600000
  host.aggregation.foldUsageRow(later)
  const replay = row('s1:step:3:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 3)
  replay.time = first.time
  replay.materialization = 'live'
  const result = host.aggregation.upsertUsageSample(host.state.usageByStep, replay)
  assert.equal(result.accepted, false)
  assert.equal(host.state.usageByStep.has(replay.key), false)
  assert.equal(host.state.perSession.get('s1').keys.has(replay.key), false)
})

test('an older out-of-order ledger event is still folded during a scan', () => {
  const host = makeHost()
  const latest = row('s1:step:2:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.2', 2)
  latest.time += 3600000
  host.aggregation.foldUsageRow(latest)
  const lateLedgerRow = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  lateLedgerRow.time = latest.time - 3600000
  lateLedgerRow.seq = 9
  lateLedgerRow.materialization = 'scan'
  host.aggregation.foldUsageRow(lateLedgerRow)
  assert.equal(host.state.usageByStep.has(lateLedgerRow.key), true)
  assert.equal(host.state.totals.input, 20, 'the persistent ledger remains authoritative even when event times are out of order')
})

test('removing an evicted session unwinds each UTC hour independently', () => {
  const host = makeHost()
  const first = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
  const second = row('s1:step:2:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.2', 2)
  const survivor = row('s2:step:1:1', 's2', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.3', 1)
  second.time = first.time + 3600000
  survivor.time = first.time + 2 * 3600000
  for (const sample of [first, second, survivor]) host.aggregation.foldUsageRow(sample)
  host.aggregation.evictColdRows({ rows: 0 })
  host.aggregation.removeSession('s1')
  const day = host.state.byDayUtc.get('2026-08-17')
  const inputAt = (hour) => {
    const value = day.queryHours.get(hour)
    if (value === undefined) return 0
    let total = 0
    for (const models of value.usage.values()) for (const metric of models.values()) total += metric.input
    return total
  }
  const firstHour = Date.parse('2026-08-17T03:00:00Z')
  const survivorHour = firstHour + 2 * 3600000
  const hourlyState = Array.from(day.queryHours, ([hour, value]) => [hour, Array.from(value.usage, ([wsId, models]) => [wsId, Array.from(models.values(), (metric) => ({ calls: metric.calls, input: metric.input, sessions: Array.from(metric.sessions) }))])])
  assert.equal(inputAt(firstHour), 0, 'removed usage leaves no negative contribution in its first hour: ' + JSON.stringify(hourlyState))
  assert.equal(inputAt(firstHour + 3600000), 0, 'removed usage is removed from its second hour')
  assert.equal(inputAt(survivorHour), 10, 'the surviving session remains in its original hour')
  assert.equal(inputAt(firstHour) + inputAt(firstHour + 3600000) + inputAt(survivorHour), day.tokens.input)
})

test('retargeting a session moves its digest with its rows', () => {
  const host = makeHost()
  host.aggregation.upsertUsageSample(host.state.usageByStep, row('s1:step:1:1', 's1', 'ws-old', '2026-08-17', 'deepseek-v4-flash', '0.1', 1))
  assert.equal(host.aggregation.retargetSession('s1', 'ws-new'), 1)
  const session = host.state.perSession.get('s1')
  assert.equal(session.buckets.size, 1)
  assert.equal(Array.from(session.buckets.values())[0].wsId, 'ws-new')
  host.aggregation.removeSession('s1')
  assert.equal(host.state.totals.input, 0)
  assert.equal(host.state.totals.cost.pricedCalls, 0)
  // A workspace entry is created on demand and may stay behind as a zero row (the
  // same happens for a plain add/remove); what must never stay is a non-zero one.
  const residue = []
  for (const [wsId, ws] of host.state.perWorkspace) {
    if (ws.input !== 0 || ws.cost.pricedCalls !== 0) residue.push({ wsId, input: ws.input, pricedCalls: ws.cost.pricedCalls })
  }
  assert.deepEqual(residue, [], 'a workspace may keep a zeroed row, never a non-zero one: ' + JSON.stringify(residue))
})

// These injected-state controls document the recovery probe, separately from
// the normal update-path oracle: a green query alone is not accounting proof.
for (const utc of [false, true]) {
  for (const [input, delta, recovers] of [[10, 1000, false], [10, 1001, true], [200000, 2000, false], [200000, 2001, true], [0, 5000, false]]) {
    test('scoped recovery probe ' + (utc ? 'UTC' : 'local') + ' input=' + input + ' delta=' + delta + ' restores=' + recovers, () => {
      const host = makeHost()
      const sample = row('s1:step:1:1', 's1', 'ws-a', '2026-08-17', 'deepseek-v4-flash', '0.1', 1)
      sample.values.input = input
      host.aggregation.foldUsageRow(sample)
      host.aggregation.evictColdRows({ rows: 0 })
      assert.equal(host.state.usageByStep.size, 0, 'the digest alone must support a recovery')
      const date = utc ? sample.dateUtc : sample.date
      const day = (utc ? host.state.byDayUtc : host.state.byDay).get(date)
      const original = day.queryUsage
      const hour = [...day.queryHours.keys()][0]
      const buckets = [day.queryUsage.get('ws-a').values().next().value, day.queryHours.get(hour).usage.get('ws-a').values().next().value]
      for (const bucket of buckets) {
        bucket.input += delta
        for (const field of ['output', 'cacheRead', 'cacheWrite', 'reasoning']) bucket[field] += 99
        bucket.calls += 1
        bucket.cost.total = { digits: 1n, scale: 0 }
      }
      assert.equal(day.tokens.input, input, 'the independent day total is unchanged')
      const scope = { start: date, end: date, utc }
      const result = host.aggregation.queryUsageScope(scope)
      const wanted = { ...sample.values, calls: 1 }
      if (!recovers) {
        wanted.input += delta
        for (const field of ['output', 'cacheRead', 'cacheWrite', 'reasoning']) wanted[field] += 99
        wanted.calls += 1
      }
      for (const metric of [result.totals, result.hourly.find(value => value.time === hour)]) {
        assert.ok(metric, 'the selected hour remains present')
        assert.deepEqual(Object.fromEntries(Object.keys(wanted).map(field => [field, metric[field]])), wanted)
        assert.equal(metric.cost.total, recovers ? '0.1' : '1')
      }
      assert.equal(day.queryUsage === original, !recovers, 'only a triggered recovery replaces the scoped cube')
      assert.equal(host.state.diagCounters.get('q.reconciled.' + date) || 0, Number(recovers), 'recovery counter independently reports its own coverage')
      host.aggregation.queryUsageScope(scope)
      assert.equal(host.state.diagCounters.get('q.reconciled.' + date) || 0, Number(recovers), 'a repeated query does not add a second recovery')
      assert.equal(host.state.totals.input, input, 'recovery does not change the independent global total')
    })
  }
}
