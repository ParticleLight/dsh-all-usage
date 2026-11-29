import assert from 'node:assert/strict'
import test from 'node:test'
import { createInvariantHost } from './support/ledger-invariants.js'
import { addCostAccumulator, calculateCost, createCostAccumulator, normalizePricingState, serializeCostAggregate } from '../lib/pricing.js'

const BASE = Date.parse('2026-11-01T12:00:00Z')
const scope = { utc: true, start: '2026-11-01', end: '2026-11-02' }
function fixture() {
  const result = createInvariantHost()
  result.state.pricingState = normalizePricingState({ catalogEntries: [{ providerId: 'openai', modelId: 'gpt-4.1', input: '1', output: '2' }] })
  const identity = result.aggregation.makeIdentity('openai', 'gpt-4.1', 'gpt-4.1', null)
  for (let day = 0; day < 2; day++) for (let index = 0; index < 4; index++) result.aggregation.addUsage('w' + index % 2, BASE + day * 86400000 + index * 1000, { inputTokens: 2000, outputTokens: 20 }, identity, 's' + index, { turn: day + 1, step: 1 }, day + 1, 'ledger-reuse')
  result.host.commitPendingStats()
  return result
}
function damage(state, date = scope.start) { const day = state.byDayUtc.get(date); day.queryUsage = new Map(); day.queryHours = new Map() }
const input = day => [...day.queryUsage.values()].flatMap(models => [...models.values()]).reduce((sum, bucket) => sum + bucket.input, 0)

test('complete route and message identities promote a legacy fallback to the canonical tuple', () => {
  const { aggregation } = fixture()
  const legacy = aggregation.coerceIdentity(undefined)
  const route = { header: { config: { provider: 'deepseek', model: 'deepseek-v4-flash' } } }
  const message = { message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } }
  assert.deepEqual(aggregation.identityFromRoute(route, legacy), aggregation.identityFromRoute(route))
  assert.deepEqual(aggregation.identityFromMessage(message, legacy), aggregation.identityFromMessage(message))
  assert.equal(aggregation.identityFromRoute({}, legacy), legacy)
  assert.equal(aggregation.identityFromMessage({}, legacy), legacy)
  assert.equal(aggregation.identityFromRoute({ provider: ' ', model: '' }, legacy).identityKey, legacy.identityKey)
  assert.equal(aggregation.identityFromMessage({ message: { source: {} } }, legacy).identityKey, legacy.identityKey)
})

test('repair precedes a hot cache and invalidates other scopes without changing the public cursor', async () => {
  const { state, aggregation } = fixture()
  const workspace = { ...scope, workspaceId: 'w0' }
  const expected = aggregation.queryUsageScope(workspace)
  const page = await aggregation.queryRecords(scope, undefined, 1)
  const revision = aggregation.queryRevision()
  damage(state)
  const repaired = aggregation.queryUsageScope(workspace)
  assert.equal(repaired.totals.input, expected.totals.input)
  assert.equal(input(state.byDayUtc.get(scope.start)), 8000)
  assert.equal(aggregation.queryUsageScope(scope).totals.input, 16000)
  assert.equal(aggregation.queryRevision(), revision)
  assert.equal((await aggregation.queryRecords(scope, page.nextCursor, 1)).error, undefined)
  const map = state.byDayUtc.get(scope.start).queryUsage
  const keys = [...state.queryCache.keys()]
  aggregation.queryUsageScope(workspace)
  assert.equal(state.byDayUtc.get(scope.start).queryUsage, map)
  assert.deepEqual([...state.queryCache.keys()], keys)
  assert.equal(Object.hasOwn(repaired, 'projectionRevision'), false)
})

test('repair includes heat-only dates and preserves hour turn objects', () => {
  const { state, aggregation } = fixture()
  const date = scope.end
  const day = state.byDayUtc.get(date)
  const turns = [...day.queryHours].map(([hour, value]) => [hour, value.turns])
  day.queryUsage = new Map()
  aggregation.queryUsageScope({ ...scope, end: scope.start })
  assert.equal(input(day), 8000)
  for (const [hour, ref] of turns) assert.equal(day.queryHours.get(hour).turns, ref)
})

test('local and UTC repair preserve actual turn records and the existing input-only guard', () => {
  const { host, state, aggregation } = fixture()
  const row = state.usageByStep.values().next().value
  aggregation.addTurn(row.wsId, row.time, row.sid, row.turn, row.identity)
  host.commitPendingStats()
  for (const utc of [false, true]) {
    const date = utc ? row.dateUtc : row.date
    const day = (utc ? state.byDayUtc : state.byDay).get(date)
    const hours = [...day.queryHours].map(([hour, value]) => [hour, value.turns])
    const turns = day.queryTurns
    const good = aggregation.queryUsageScope({ utc, start: date, end: date })
    day.queryUsage = new Map()
    const repaired = aggregation.queryUsageScope({ utc, start: date, end: date })
    assert.equal(repaired.totals.turns, good.totals.turns)
    assert.equal(repaired.totals.input, good.totals.input)
    assert.equal(day.queryTurns, turns)
    for (const [hour, reference] of hours) assert.equal(day.queryHours.get(hour).turns, reference)
    const stable = day.queryUsage
    for (const models of stable.values()) for (const metric of models.values()) metric.output = 0
    aggregation.queryUsageScope({ utc, start: date, end: date })
    assert.equal(day.queryUsage, stable, 'GD05 preserves the input-only drift detector')
  }
})

test('an identical rebuilt projection keeps its map and epoch even if the day total is wrong', () => {
  const { state, aggregation } = fixture()
  const day = state.byDayUtc.get(scope.start)
  day.tokens.input += 2000
  const original = day.queryUsage
  aggregation.queryUsageScope(scope)
  const keys = [...state.queryCache.keys()]
  aggregation.queryUsageScope(scope)
  assert.equal(day.queryUsage, original)
  assert.deepEqual([...state.queryCache.keys()], keys)
})

test('records retry the same cursor offset after projection-only changes across await', async () => {
  const { host, state, aggregation } = fixture()
  const raw = new Map(state.usageByStep)
  state.usageByStep.clear()
  const pages = []
  let change = false
  host.ledger.readUsageRows = async refs => {
    pages.push(refs.map(ref => ref.key))
    if (change) { change = false; damage(state); aggregation.queryUsageScope(scope) }
    return refs.map(ref => ({ item: raw.get(ref.key), date: scope.start }))
  }
  const first = await aggregation.queryRecords(scope, undefined, 2)
  const cache = [...state.recordsQueryCache.values()][0]
  change = true
  const next = await aggregation.queryRecords(scope, first.nextCursor, 2)
  assert.equal(next.error, undefined)
  assert.equal(pages.length, 3)
  assert.deepEqual(pages[1], pages[2])
  assert.equal([...state.recordsQueryCache.values()][0], cache)
  assert.equal(next.queryRevision, first.queryRevision)
  assert.ok(next.items.every(row => !first.items.some(prior => prior.id === row.id)))
})

test('projection-only churn exhausts exactly three records attempts', async () => {
  const { host, state, aggregation } = fixture()
  const raw = new Map(state.usageByStep)
  state.usageByStep.clear()
  let reads = 0
  host.ledger.readUsageRows = async refs => {
    reads++
    damage(state); aggregation.queryUsageScope(scope)
    return refs.map(ref => ({ item: raw.get(ref.key), date: scope.start }))
  }
  assert.deepEqual(await aggregation.queryRecords(scope, undefined, 2), { error: 'stale-cursor' })
  assert.equal(reads, 3)
})

test('cost projection preparation is pure, deduplicated and stale candidates never publish', () => {
  const { state, aggregation } = fixture()
  const row = [...state.usageByStep.values()][0]
  const oldCost = row.cost
  const newCost = calculateCost(row.values, { ...aggregation.resolveCurrentPricing(row.identity), multiplier: '2' }, row.time, 'usage-event')
  const change = { sid: row.sid, key: row.key, canonicalWorkspaceId: row.wsId, displayWorkspaceId: row.wsId, time: row.time, identity: row.identity, values: row.values, turn: row.turn, oldCost, newCost }
  const before = serializeCostAggregate(state.totals.cost)
  const prepared = aggregation.prepareCostProjection([change])
  assert.deepEqual(serializeCostAggregate(state.totals.cost), before)
  assert.equal(row.cost, oldCost)
  damage(state); aggregation.queryUsageScope(scope)
  assert.equal(aggregation.commitPreparedProjection(prepared), false)
  assert.deepEqual(serializeCostAggregate(state.totals.cost), before)
  const fresh = aggregation.prepareCostProjection([change])
  assert.equal(aggregation.commitPreparedProjection(fresh), true)
  assert.equal(state.usageByStep.get(row.key).cost, newCost)
  assert.equal(aggregation.commitPreparedProjection(fresh), false)
  const expected = calculateCost(row.values, aggregation.resolveCurrentPricing(row.identity), row.time, 'usage-event')
  assert.equal(oldCost.total, expected.total)
  aggregation.removeSession(row.sid)
  assert.equal(state.totals.input, 12000)
})

function costOf(rows) {
  const total = createCostAccumulator()
  for (const row of rows) addCostAccumulator(total, row.cost)
  return serializeCostAggregate(total)
}
function verifyRawCosts(state, aggregation) {
  const rows = [...state.usageByStep.values()]
  const check = (cost, selected) => assert.deepEqual(serializeCostAggregate(cost), costOf(selected))
  check(state.totals.cost, rows)
  for (const [wsId, value] of state.perWorkspace) check(value.cost, rows.filter(row => row.wsId === wsId))
  for (const [identityKey, value] of state.perModel) check(value.cost, rows.filter(row => row.identity.identityKey === identityKey))
  for (const utc of [false, true]) for (const [date, day] of utc ? state.byDayUtc : state.byDay) {
    const selected = rows.filter(row => (utc ? row.dateUtc : row.date) === date)
    check(day.cost, selected)
    for (const [wsId, value] of day.byWs) check(value.cost, selected.filter(row => row.wsId === wsId))
    for (const [identityKey, value] of day.byModel) check(value.cost, selected.filter(row => row.identity.identityKey === identityKey))
    const query = (root, included) => { for (const [wsId, models] of root) for (const [identityKey, value] of models) check(value.cost, included.filter(row => row.wsId === wsId && row.identity.identityKey === identityKey)) }
    query(day.queryUsage, selected)
    for (const [hour, value] of day.queryHours) query(value.usage, selected.filter(row => aggregation.hourStartOf(row.time, utc) === hour))
  }
  for (const [sid, session] of state.perSession) for (const bucket of session.buckets.values()) check(bucket.cost, rows.filter(row => row.sid === sid && row.wsId === bucket.wsId && row.identity.identityKey === bucket.identity.identityKey && row.date === bucket.date && row.dateUtc === bucket.dateUtc && aggregation.hourStartOf(row.time, false) === aggregation.hourStartOf(bucket.time, false) && aggregation.hourStartOf(row.time, true) === aggregation.hourStartOf(bucket.time, true)))
}
function changesFor(aggregation, rows) {
  return rows.map(row => ({ sid: row.sid, key: row.key, canonicalWorkspaceId: row.wsId, displayWorkspaceId: row.wsId, time: row.time, identity: row.identity, values: row.values, turn: row.turn, oldCost: row.cost, newCost: calculateCost(row.values, { ...aggregation.resolveCurrentPricing(row.identity), multiplier: '2' }, row.time, 'usage-event') }))
}

test('multi-row cost publication matches the raw oracle before query in every cost projection', () => {
  const { host, state, aggregation } = fixture()
  const rows = [...state.usageByStep.values()]
  const changes = changesFor(aggregation, rows.slice(0, 5))
  // One-model totals can intentionally share an accumulator through two paths.
  state.perModel.get(rows[0].identity.identityKey).cost = state.totals.cost
  const tokens = state.totals.input
  const publicRevision = aggregation.queryRevision()
  const prepared = aggregation.prepareCostProjection(changes)
  verifyRawCosts(state, aggregation)
  assert.equal(aggregation.commitPreparedProjection(prepared), true)
  assert.equal(aggregation.queryRevision(), publicRevision, 'C owns the public pricing publication')
  assert.equal(state.totals.input, tokens)
  verifyRawCosts(state, aggregation)
  host.markStatsChanged('pricing'); host.commitPendingStats()
  assert.notEqual(aggregation.queryRevision(), publicRevision)
  const query = aggregation.queryUsageScope(scope)
  assert.equal(query.totals.cost.total, costOf([...state.usageByStep.values()]).total)
  // Ordinary data mutation has its original separate-accumulator contract.
  state.perModel.get(rows[0].identity.identityKey).cost = addCostAccumulator(createCostAccumulator(), state.totals.cost)
  aggregation.removeSession(rows[0].sid)
  verifyRawCosts(state, aggregation)
})

test('a late invalid cost change and a foreign candidate publish no partial state', () => {
  const { state, aggregation } = fixture()
  const rows = [...state.usageByStep.values()]
  const changes = changesFor(aggregation, rows.slice(0, 2))
  const totalRef = state.totals.cost
  const rowRef = state.usageByStep.get(rows[0].key)
  assert.throws(() => aggregation.prepareCostProjection([changes[0], { ...changes[1], key: 'missing' }]), /stale cost projection/)
  assert.throws(() => aggregation.prepareCostProjection([changes[0], changes[0]]), /duplicate/)
  assert.equal(aggregation.commitPreparedProjection(Object.freeze({})), false)
  assert.equal(state.totals.cost, totalRef)
  assert.equal(state.usageByStep.get(rows[0].key), rowRef)
  const prepared = aggregation.prepareCostProjection(changes)
  assert.equal(fixture().aggregation.commitPreparedProjection(prepared), false)
  aggregation.addUsage('w0', BASE, { inputTokens: 3000, outputTokens: 30 }, rows[0].identity, 'added', { turn: 1, step: 1 }, 1, 'ledger-reuse')
  assert.equal(aggregation.commitPreparedProjection(prepared), false, 'pending data mutation invalidates an old candidate too')
  verifyRawCosts(state, aggregation)
})

test('fallback range loads retry a projection change before filling the cache', async () => {
  const { host, state, aggregation } = fixture()
  state.perSession.values().next().value.keys.values().next().value.time = undefined
  let loads = 0
  host.ledger.loadRowsForRange = async () => {
    loads++
    if (loads === 1) { damage(state); aggregation.queryUsageScope(scope); assert.equal(state.recordsQueryCache.size, 0) }
  }
  const result = await aggregation.queryRecords(scope, undefined, 2)
  assert.equal(result.error, undefined)
  assert.equal(loads, 2)
  assert.equal(state.recordsQueryCache.size, 1)
})

test('an obsolete failed page retries privately but a stable I/O error propagates', async () => {
  const { host, state, aggregation } = fixture()
  const raw = new Map(state.usageByStep)
  state.usageByStep.clear()
  let reads = 0
  host.ledger.readUsageRows = async refs => {
    if (++reads === 1) { damage(state); aggregation.queryUsageScope(scope); throw new Error('superseded read') }
    return refs.map(ref => ({ item: raw.get(ref.key), date: scope.start }))
  }
  assert.equal((await aggregation.queryRecords(scope, undefined, 2)).error, undefined)
  assert.equal(reads, 2)
  host.ledger.readUsageRows = async () => { throw new Error('stable I/O failure') }
  await assert.rejects(aggregation.queryRecords(scope, undefined, 2), /stable/)
})
