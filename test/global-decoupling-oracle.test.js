// Independent GD acceptance: expectations come from literal source facts and BigInt arithmetic.
// Never obtain expected values from calculateCost, ledger normalization, or query repair.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { normalizePricingState, serializeCostAggregate } from '../lib/pricing.js'
import { createInvariantHost, createLedgerBackend } from './support/ledger-invariants.js'

const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning']
const RATE_UNITS = { input: 1000000n, output: 2000000n, cacheRead: 250000n, cacheWrite: 500000n }
const ORACLE_DIR = fileURLToPath(new URL('../docs/memory/benchmarks/gd-20261128/oracle/', import.meta.url))
async function tempRoot(prefix) { await mkdir(ORACLE_DIR, { recursive: true }); return mkdtemp(ORACLE_DIR + prefix) }
const SPECS = [
  { sid: 'gd-alpha', workspaceId: 'w-alpha', model: 'deepseek-v4-flash', factor: 1, time: Date.parse('2026-05-31T15:59:59.999Z'), values: { input: 11, output: 5, cacheRead: 3, cacheWrite: 2, reasoning: 7 } },
  { sid: 'gd-beta', workspaceId: 'w-beta', model: 'deepseek-v4-pro', factor: 3, time: Date.parse('2026-05-31T16:00:00.123Z'), values: { input: 23, output: 7, cacheRead: 5, cacheWrite: 4, reasoning: 13 } },
  { sid: 'gd-gamma', workspaceId: 'w-beta', model: 'deepseek-v4-flash', factor: 1, time: Date.parse('2026-06-01T00:00:00.999Z'), values: { input: 31, output: 11, cacheRead: 7, cacheWrite: 6, reasoning: 17 } },
].map(row => ({ ...row, key: row.sid + ':step:1:1', modelKey: JSON.stringify(['deepseek', row.model, row.model, null]) }))

function rates(factor) { return { input: String(factor), output: String(factor * 2), cacheRead: String(factor / 4), cacheWrite: String(factor / 2) } }
function money(text) {
  const [whole, fraction = ''] = String(text || '0').split('.')
  assert.match(fraction.slice(12), /^0*$/, 'oracle precision exceeded')
  return BigInt(whole) * 1000000000000n + BigInt((fraction + '0'.repeat(12)).slice(0, 12))
}
function fee(rows, field) { return rows.reduce((sum, row) => sum + BigInt(row.values[field]) * RATE_UNITS[field] * BigInt(row.factor), 0n) }
function metric(actual, rows, label) {
  const values = actual?.values || actual?.tokens || actual || {}
  for (const field of FIELDS) assert.equal(values[field] || 0, rows.reduce((sum, row) => sum + row.values[field], 0), label + ':' + field)
  const cost = serializeCostAggregate(actual?.cost)
  assert.equal(actual?.calls ?? cost.pricedCalls, rows.length, label + ':calls')
  assert.equal(cost.pricedCalls, rows.length, label + ':priced')
  for (const field of ['unpricedCalls', 'ambiguousCalls', 'unsupportedCalls']) assert.equal(cost[field], 0, label + ':' + field)
  for (const field of Object.keys(RATE_UNITS)) assert.equal(money(cost[field]), fee(rows, field), label + ':cost.' + field)
  const total = Object.keys(RATE_UNITS).reduce((sum, field) => sum + fee(rows, field), 0n)
  assert.equal(money(cost.baseTotal), total, label + ':baseTotal')
  assert.equal(money(cost.total), total, label + ':total')
}
function groups(rows, keyOf) {
  const result = new Map()
  for (const row of rows) { const key = keyOf(row); if (!result.has(key)) result.set(key, []); result.get(key).push(row) }
  return result
}
function mapMetrics(actual, expected, label) {
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), label + ':keys')
  for (const [key, rows] of expected) metric(actual.get(key), rows, label + ':' + key)
}
function scoped(actual, rows, label) {
  const workspaces = groups(rows, row => row.workspaceId)
  assert.deepEqual([...actual.keys()].sort(), [...workspaces.keys()].sort(), label + ':workspaces')
  for (const [id, subset] of workspaces) mapMetrics(actual.get(id), groups(subset, row => row.modelKey), label + ':' + id)
}
function dayOf(time, utc) {
  const date = new Date(time)
  return utc ? date.toISOString().slice(0, 10) : date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
}
function hourOf(time, utc) { const date = new Date(time); if (utc) date.setUTCMinutes(0, 0, 0); else date.setMinutes(0, 0, 0); return date.getTime() }
function assertRaw(fixture) {
  const { state } = fixture
  metric(state.totals, SPECS, 'raw global')
  assert.equal(state.totals.turns, 3)
  mapMetrics(state.perWorkspace, groups(SPECS, row => row.workspaceId), 'raw workspace')
  mapMetrics(state.perModel, groups(SPECS, row => row.modelKey), 'raw model')
  assert.deepEqual([...state.perSession.keys()].sort(), SPECS.map(row => row.sid).sort(), 'raw session set')
  for (const row of SPECS) {
    const digest = state.perSession.get(row.sid)
    assert.deepEqual([...digest.keys.keys()], [row.key], 'raw logical key')
    const key = digest.keys.get(row.key)
    assert.equal(key.wsId, row.workspaceId)
    assert.equal(key.time, row.time)
    assert.equal(key.identity.identityKey, row.modelKey)
    const bucketKey = JSON.stringify([dayOf(row.time, false), dayOf(row.time, true), row.workspaceId, row.modelKey, hourOf(row.time, false), hourOf(row.time, true)])
    mapMetrics(digest.buckets, new Map([[bucketKey, [row]]]), 'raw digest')
  }
  for (const utc of [false, true]) {
    const days = utc ? state.byDayUtc : state.byDay
    const expected = groups(SPECS, row => dayOf(row.time, utc))
    assert.deepEqual([...days.keys()].sort(), [...expected.keys()].sort(), 'raw calendar days')
    for (const [date, rows] of expected) {
      const day = days.get(date)
      metric(day, rows, 'raw day:' + date)
      mapMetrics(day.byWs, groups(rows, row => row.workspaceId), 'raw day/workspace')
      mapMetrics(day.byModel, groups(rows, row => row.modelKey), 'raw day/model')
      scoped(day.queryUsage, rows, 'raw day/query')
      const hours = groups(rows, row => hourOf(row.time, utc))
      assert.deepEqual([...day.queryHours.keys()].sort(), [...hours.keys()].sort(), 'raw hour set')
      for (const [hour, subset] of hours) scoped(day.queryHours.get(hour).usage, subset, 'raw hour/query')
    }
  }
}
function assertDurable(raw, row) {
  assert.ok(raw, 'durable record exists')
  assert.equal(raw.version, 3)
  assert.equal(raw.sessionId, row.sid)
  assert.equal(raw.workspaceId, row.workspaceId)
  assert.equal(raw.sourceCwd, 'G:/gd-oracle/' + row.workspaceId)
  assert.equal(raw.usage.length, 1, 'chunk/message logical replacement is durable')
  assert.equal(raw.turns.length, 1)
  const item = raw.usage[0]
  assert.equal(item.key, row.key)
  assert.equal(item.workspaceId, row.workspaceId)
  assert.equal(item.time, row.time)
  assert.deepEqual(item.values, row.values)
  const identity = item.identity || raw.usageIdentities[item.identityRef]
  assert.equal(identity.identityKey, row.modelKey)
  assert.equal(item.cost.status, 'priced')
  assert.equal(item.cost.pricingAt, row.time)
  assert.deepEqual(item.cost.rates, rates(row.factor))
  for (const field of Object.keys(RATE_UNITS)) assert.equal(money(item.cost.breakdown[field]), fee([row], field), 'durable fee:' + field)
  assert.equal(money(item.cost.total), Object.keys(RATE_UNITS).reduce((sum, field) => sum + fee([row], field), 0n))
}
async function fixture(root) {
  const disk = createLedgerBackend(root)
  const result = createInvariantHost({ backend: disk.backend })
  result.state.pricingState = normalizePricingState({ catalogEntries: [1, 3].map((factor, index) => ({ providerId: 'deepseek', modelId: index ? 'deepseek-v4-pro' : 'deepseek-v4-flash', inputTokenSemantics: 'fresh', ...rates(factor), temporalPricing: { policies: [{ policyId: 'gd-fixed', timezone: 'UTC', effectiveFrom: 0, effectiveUntil: null, defaultPlan: null, rules: [{ id: 'all-day', weekdays: [0, 1, 2, 3, 4, 5, 6], windows: [{ startMinute: 0, endMinute: 1440 }], rates: rates(factor) }] }] } })), sync: { autoEnabled: false } })
  for (const id of ['w-alpha', 'w-beta']) result.state.wsMeta.set(id, { id, path: 'G:/gd-oracle/' + id, title: id })
  await result.ledger.loadLedger()
  assert.ok(result.state.ledgerUnit)
  return { ...result, disk }
}
function sourceEvents(row) {
  const usage = Object.fromEntries(FIELDS.map(field => [field + 'Tokens', row.values[field]]))
  return [
    { seq: 0, time: row.time, type: 'request/context', data: { provider: 'deepseek', model: row.model, turn: 1, step: 1 } },
    { seq: 1, time: row.time, type: 'assistant/chunk', data: { turn: 1, step: 1, chunk: { type: 'usage', usage: { ...usage, inputTokens: 1 } } } },
    { seq: 2, time: row.time, type: 'assistant/message', data: { turn: 1, step: 1, message: { source: { provider: 'deepseek', model: row.model } }, usage } },
    { seq: 3, time: row.time, type: 'turn/end', data: { turn: 1 } },
  ]
}
async function seed(result) {
  for (const row of SPECS) {
    const record = result.ledger.buildLedgerRecord({ id: row.sid, header: { cwd: 'G:/gd-oracle/' + row.workspaceId }, events: sourceEvents(row) }, row.workspaceId, 'scan', 'gd-source-v1')
    result.ledger.storeLedgerRecord(record)
    result.ledger.applyLedgerRecord(record)
    result.ledger.applyLedgerRecord(record, 'ledger-reuse')
    await result.ledger.persistLedgerRecord(record)
  }
  await result.ledger.drainLedgerWrites()
}
async function close(result) { await result.ledger.drainLedgerWrites(); result.state.disposed = true; await result.state.ledgerUnit?.close() }

for (const zone of ['UTC', 'Asia/Shanghai', 'America/New_York', 'Australia/Lord_Howe']) {
  test('GD oracle raw and independent durable before query: ' + zone, async (t) => {
    const prior = process.env.TZ
    process.env.TZ = zone
    const root = await tempRoot('ledger-')
    const hosts = []
    t.after(async () => { for (const host of hosts) await close(host); await rm(root, { recursive: true, force: true }); if (prior === undefined) delete process.env.TZ; else process.env.TZ = prior })
    const current = await fixture(root); hosts.push(current)
    const query = current.aggregation.queryUsageScope
    current.aggregation.queryUsageScope = () => assert.fail('raw/durable gate precedes query')
    await seed(current)
    assertRaw(current)
    for (const row of SPECS) assertDurable((await current.disk.readDoc(row.sid)).record, row)
    const reopened = await fixture(root); hosts.push(reopened)
    for (const row of SPECS) {
      const raw = await reopened.state.ledgerUnit.readRecord(row.sid)
      assertDurable(raw, row)
      const record = reopened.ledger.normalizeLedgerRecord(raw, row.sid)
      reopened.ledger.storeLedgerRecord(record); reopened.ledger.applyLedgerRecord(record)
    }
    assertRaw(reopened)
    for (const [date, rows] of groups(SPECS, row => dayOf(row.time, true))) metric(query({ start: date, end: date, utc: true }).totals, rows, 'query after gates')
    for (const [key, count] of current.state.diagCounters) if (key.startsWith('q.reconciled.')) assert.equal(count, 0)
  })
}

test('GD oracle negative controls reject missing raw contribution, durable drift and reasoning double fee before query', async (t) => {
  const root = await tempRoot('negative-')
  const current = await fixture(root)
  t.after(async () => { await close(current); await rm(root, { recursive: true, force: true }) })
  current.aggregation.queryUsageScope = () => assert.fail('negative controls must fail before query')
  await seed(current); assertRaw(current)
  current.state.totals.input -= 9
  assert.throws(() => assertRaw(current), { code: 'ERR_ASSERTION' })
  current.state.totals.input += 9
  const durable = (await current.disk.readDoc(SPECS[0].sid)).record
  const badTokens = structuredClone(durable); badTokens.usage[0].values.input += 1
  assert.throws(() => assertDurable(badTokens, SPECS[0]), { code: 'ERR_ASSERTION' })
  const badCost = structuredClone(durable); badCost.usage[0].cost.total = '0.00003675'
  assert.throws(() => assertDurable(badCost, SPECS[0]), { code: 'ERR_ASSERTION' })
  assertRaw(current); assertDurable(durable, SPECS[0])
})
