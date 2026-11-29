import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as immediate } from 'node:timers/promises'
import { createSessionSync } from '../lib/session-sync.js'
import { ledgerShardIndex, RETIRED_WORKSPACE_ID } from '../lib/ledger.js'
import { normalizeCostSnapshot, normalizePricingState, serializeCostAggregate } from '../lib/pricing.js'
import { createInvariantHost, createLedgerBackend } from './support/ledger-invariants.js'

const TIME = Date.parse('2026-05-31T23:59:59.999Z')
const CWD = 'G:/fixture/one'
const OWNER = 'w-original'
const LEGACY = '[null,null,null,"custom / unknown"]'
const STRUCTURED = '["custom","unknown","unknown",null]'
const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning']
const values = (input = 10) => ({ input, output: 20, cacheRead: 3, cacheWrite: 4, reasoning: 5 })
const keyOf = (sid, turn) => sid + ':step:' + turn + ':1'
function deferred() { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
function dateOf(time, utc) { const d = new Date(time); return utc ? d.toISOString().slice(0, 10) : d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
function hourOf(time, utc) { const d = new Date(time); if (utc) d.setUTCMinutes(0, 0, 0); else d.setMinutes(0, 0, 0); return d.getTime() }
function eventsFor(samples = [{ turn: 1, time: TIME, input: 10 }]) {
  const out = [{ seq: 0, time: TIME - 1000, type: 'request/context', data: { provider: 'custom', model: 'unknown', turn: 1, step: 1 } }]
  for (const sample of samples) {
    out.push({ seq: out.length, time: sample.time, type: 'assistant/message', data: { turn: sample.turn, step: 1,
      message: { source: { provider: 'custom', model: 'unknown' } },
      usage: Object.fromEntries(Object.entries(values(sample.input)).map(([k, v]) => [k + 'Tokens', v])) } })
    out.push({ seq: out.length, time: sample.time, type: 'turn/end', data: { turn: sample.turn } })
  }
  return out
}
function expected(sid, turn = 1, time = TIME, input = 10, display = OWNER, seq = 1, identity = STRUCTURED) {
  return { sid, key: keyOf(sid, turn), turn, time, seq, values: values(input), display, identity, cost: '0' }
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'all-usage-flush-projection-'))
  const storage = createLedgerBackend(root)
  const f = createInvariantHost({ backend: storage.backend })
  const listeners = new Map()
  const observations = { sourceReads: 0, removes: [], replay: [], persists: [] }
  f.host.ctx = {
    sessionQuery: { async listSessions() { return [] }, async readSession() { observations.sourceReads += 1; return { events: [] } } },
    workspaceRegistry: { list: () => [{ id: OWNER, path: CWD }, { id: 'w-other', path: 'G:/fixture/other' }] },
    on(name, fn) { const handlers = listeners.get(name) || []; handlers.push(fn); listeners.set(name, handlers) },
    async timeout() {},
  }
  f.host.beginSync = () => {}; f.host.noteSyncError = () => {}
  f.state.wsMeta.set(OWNER, { id: OWNER, path: CWD })
  f.state.wsMeta.set('w-other', { id: 'w-other', path: 'G:/fixture/other' })
  f.state.pathIndex.set(CWD.toLowerCase(), OWNER)
  f.state.pricingReady = Promise.resolve()
  const persist = f.ledger.persistLedgerRecord
  f.ledger.persistLedgerRecord = record => { observations.persists.push(record); return persist(record) }
  const apply = f.ledger.applyLedgerRecord
  f.ledger.applyLedgerRecord = (record, materialization) => { if (materialization === 'source-flush-alignment') observations.replay.push(record); return apply(record, materialization) }
  const remove = f.aggregation.removeSession
  f.aggregation.removeSession = sid => { observations.removes.push(sid); return remove(sid) }
  f.host.sessionSync = createSessionSync(f.host)
  await f.ledger.loadLedger()
  let queryCalls = 0
  const query = f.aggregation.queryUsageScope
  f.aggregation.queryUsageScope = (...args) => { queryCalls += 1; return query(...args) }
  const disk = async sid => JSON.parse(await readFile(join(root, 'all_usage_ledger_' + String(ledgerShardIndex(sid)).padStart(2, '0'), 'sessions', sid + '.json'), 'utf8')).record
  const flush = (sid, events) => listeners.get('session/flush')[0]({ id: sid, header: { id: sid, cwd: CWD }, events })
  const dirty = sid => { f.state.ledgerDirtySessions.add(sid); f.state.ledgerDirtyEpochs.set(sid, (f.state.ledgerDirtyEpochs.get(sid) || 0) + 1) }
  const install = async (sid, events, { legacy = false, displays, turnDisplays } = {}) => {
    let record
    if (legacy) {
      const raw = { version: 1, sessionId: sid, workspaceId: OWNER, sourceCwd: CWD, lastSeq: events.at(-1).seq,
        turns: events.filter(e => e.type === 'turn/end').map(e => ({ key: String(e.seq), seq: e.seq, time: e.time, workspaceId: OWNER, turn: e.data.turn })),
        usage: events.filter(e => e.type === 'assistant/message').map(e => ({ key: keyOf(sid, e.data.turn), seq: e.seq, time: e.time, workspaceId: OWNER, modelId: 'custom / unknown', turn: e.data.turn, step: 1, values: values(e.data.usage.inputTokens) })) }
      record = f.ledger.normalizeLedgerRecord(raw, sid)
      f.ledger.prepareLedgerRecord(record)
    } else record = f.ledger.buildLedgerRecord({ id: sid, header: { cwd: CWD }, events }, OWNER, 'scan')
    f.ledger.storeLedgerRecord(record)
    const view = { ...record,
      usage: record.usage.map((row, i) => ({ ...row, workspaceId: displays?.[i] || row.workspaceId })),
      turns: record.turns.map((turn, i) => ({ ...turn, workspaceId: turnDisplays?.[i] || turn.workspaceId })) }
    f.ledger.applyLedgerRecord(view)
    f.state.sessionSeq.set(sid, record.lastSeq)
    await f.ledger.persistLedgerRecord(record); await f.ledger.drainLedgerWrites()
    return record
  }
  const settleFree = async sid => {
    const snapshot = await f.ledger.readCostSnapshot(sid)
    const receipt = await f.ledger.commitCostPatch(sid, { expectedFact: snapshot.expectedFact, generation: snapshot.facts.generation,
      costs: snapshot.currentCosts.map(item => ({ key: item.key, cost: normalizeCostSnapshot({ ...item.cost,
        status: 'priced', reason: '', pricingMode: 'official-model', currency: 'USD', multiplier: '1',
        rates: { input: '0', output: '0', cacheRead: '0', cacheWrite: '0' },
        breakdown: { input: '0', output: '0', cacheRead: '0', cacheWrite: '0' }, baseTotal: '0', total: '0' }) })) })
    assert.equal(receipt.code, 'APPLIED'); assert.equal(receipt.persisted, true)
  }
  t.after(async () => {
    f.state.disposed = true
    for (const timer of f.state.liveResyncTimers.values()) clearTimeout(timer)
    for (const name of ['ledgerWriteTimer', 'workspaceSyncTimer', 'baselineFallbackTimer', 'reconcileTimer', 'workspaceProbeTimer']) if (f.state[name]) clearTimeout(f.state[name])
    await Promise.allSettled(Array.from(f.state.chains.values()))
    await f.ledger.drainLedgerWrites(); await f.state.ledgerUnit?.close()
    await rm(root, { recursive: true, force: true })
  })
  return { ...f, root, storage, listeners, observations, disk, flush, dirty, install, settleFree, queryCalls: () => queryCalls }
}
function sum(rows) { return Object.fromEntries(FIELDS.map(k => [k, rows.reduce((n, row) => n + row.values[k], 0)])) }
function moneyUnits(value) {
  const text = String(value), sign = text.startsWith('-') ? -1n : 1n
  const [whole, fraction = ''] = text.replace(/^-/, '').split('.')
  return sign * (BigInt(whole) * 1000000000000n + BigInt(fraction.padEnd(12, '0')))
}
function assertValues(target, rows, message) {
  assert.ok(target, message)
  const actual = target.values || target.tokens || target
  assert.deepEqual(Object.fromEntries(FIELDS.map(k => [k, actual[k]])), sum(rows), message)
  if (typeof target.calls === 'number') assert.equal(target.calls, rows.length, message + ' calls')
  if (target.cost !== undefined) assert.equal(moneyUnits(serializeCostAggregate(target.cost).total), rows.reduce((n, row) => n + moneyUnits(row.cost), 0n), message + ' literal money')
}
// Only fixture literals drive these checks. No query, buildRecord or fee calculator is an oracle.
async function assertRawAndDurable(f, rows, turns) {
  assert.equal(f.queryCalls(), 0, 'raw/durable oracle precedes the first query')
  assertValues(f.state.totals, rows, 'raw global five buckets')
  assert.equal(f.state.totals.turns, turns.length)
  assert.equal(Array.from(f.state.perModel.values()).reduce((n, m) => n + m.calls, 0), rows.length)
  for (const ws of new Set(rows.map(r => r.display))) assertValues(f.state.perWorkspace.get(ws), rows.filter(r => r.display === ws), 'raw workspace ' + ws)
  for (const id of new Set(rows.map(r => r.identity))) assertValues(f.state.perModel.get(id), rows.filter(r => r.identity === id), 'raw model ' + id)
  for (const sid of new Set(rows.map(r => r.sid))) {
    const own = rows.filter(r => r.sid === sid), digest = f.state.perSession.get(sid)
    assert.equal(digest.keys.size, own.length)
    for (const row of own) {
      const meta = digest.keys.get(row.key)
      assert.equal(meta.identity.identityKey, row.identity, 'raw key identity before query')
      assert.equal(meta.wsId, row.display); assert.equal(meta.time, row.time); assert.equal(meta.seq, row.seq)
      const bucket = digest.buckets.get(JSON.stringify([dateOf(row.time, false), dateOf(row.time, true), row.display, row.identity, hourOf(row.time, false), hourOf(row.time, true)]))
      const same = own.filter(r => dateOf(r.time, false) === dateOf(row.time, false) && dateOf(r.time, true) === dateOf(row.time, true) && r.display === row.display && r.identity === row.identity && hourOf(r.time, false) === hourOf(row.time, false) && hourOf(r.time, true) === hourOf(row.time, true))
      assertValues(bucket, same, 'raw session day/hour digest')
    }
    const stored = await f.disk(sid)
    assert.equal(stored.workspaceId, OWNER); assert.equal(stored.sourceCwd, CWD)
    assert.equal(stored.usage.length, own.length)
    for (const item of stored.usage) {
      const row = own.find(r => r.key === item.key)
      assert.ok(row, 'durable key is in independent source fixture')
      const identity = item.identity || stored.usageIdentities[item.identityRef]
      assert.equal(identity.identityKey, row.identity)
      assert.equal(item.workspaceId, OWNER, 'display view never changes original durable owner')
      assert.equal(item.time, row.time); assert.equal(item.seq, row.seq); assert.deepEqual(item.values, row.values)
      assert.equal(item.cost.total, row.cost)
    }
  }
  for (const utc of [false, true]) for (const date of new Set(rows.map(r => dateOf(r.time, utc)))) {
    const own = rows.filter(r => dateOf(r.time, utc) === date), day = (utc ? f.state.byDayUtc : f.state.byDay).get(date)
    assertValues(day, own, 'raw calendar day')
    for (const ws of new Set(own.map(r => r.display))) assertValues(day.byWs.get(ws), own.filter(r => r.display === ws), 'raw calendar workspace')
    for (const id of new Set(own.map(r => r.identity))) assertValues(day.byModel.get(id), own.filter(r => r.identity === id), 'raw calendar model')
    for (const row of own) {
      const same = own.filter(r => r.display === row.display && r.identity === row.identity)
      assertValues(day.queryUsage.get(row.display).get(row.identity), same, 'raw daily query cube')
      assertValues(day.queryHours.get(hourOf(row.time, utc)).usage.get(row.display).get(row.identity), same.filter(r => hourOf(r.time, utc) === hourOf(row.time, utc)), 'raw hourly query cube')
    }
  }
  // Include leaves absent from the expected set: zero calls must not hide old tokens/cost.
  for (const [id, leaf] of f.state.perModel) assertValues(leaf, rows.filter(r => r.identity === id), 'all raw model leaves ' + id)
  for (const [ws, leaf] of f.state.perWorkspace) assertValues(leaf, rows.filter(r => r.display === ws), 'all raw workspace leaves ' + ws)
  for (const utc of [false, true]) for (const [date, day] of utc ? f.state.byDayUtc : f.state.byDay) {
    const own = rows.filter(r => dateOf(r.time, utc) === date)
    assertValues(day, own, 'all raw calendar days')
    for (const [id, leaf] of day.byModel) assertValues(leaf, own.filter(r => r.identity === id), 'all raw day model leaves')
    for (const [ws, leaf] of day.byWs) assertValues(leaf, own.filter(r => r.display === ws), 'all raw day workspace leaves')
    for (const [ws, models] of day.queryUsage) for (const [id, leaf] of models) assertValues(leaf, own.filter(r => r.display === ws && r.identity === id), 'all raw daily query leaves')
    for (const [hour, bucket] of day.queryHours) for (const [ws, models] of bucket.usage) for (const [id, leaf] of models) assertValues(leaf,
      own.filter(r => r.display === ws && r.identity === id && hourOf(r.time, utc) === hour), 'all raw hourly query leaves')
  }
  for (const turn of turns) {
    const actual = f.state.turnRecords.get(turn.sid + ':turn:' + turn.turn)
    assert.ok(actual, 'source turn index is restored'); assert.equal(actual.wsId, turn.display); assert.equal(actual.time, turn.time)
  }
}
function turnExpected(sid, turn = 1, time = TIME, display = OWNER) { return { sid, turn, time, display } }

test('legacy same-key flush aligns structured identity before any query or cost accept', { timeout: 5000 }, async t => {
  const f = await fixture(t), events = eventsFor()
  await f.install('s', events, { legacy: true })
  await assertRawAndDurable(f, [expected('s', 1, TIME, 10, OWNER, 1, LEGACY)], [turnExpected('s')])
  f.dirty('s'); await f.flush('s', events)
  assert.equal(f.state.perSession.get('s').keys.get(keyOf('s', 1)).identity.identityKey, STRUCTURED, 'flush source facts must replace legacy digest identity before query')
  await assertRawAndDurable(f, [expected('s')], [turnExpected('s')])
  assert.equal(f.observations.sourceReads, 0)
  const snapshot = await f.ledger.readCostSnapshot('s')
  const cost = normalizeCostSnapshot({ ...snapshot.currentCosts[0].cost, status: 'priced', reason: '', pricingMode: 'official-model', currency: 'USD',
    rates: { input: '1', output: '2', cacheRead: '0.25', cacheWrite: '0.5' },
    breakdown: { input: '0.00001', output: '0.00004', cacheRead: '0.00000075', cacheWrite: '0.000002' },
    multiplier: '1', billableInputTokens: 10, billableOutputTokens: 20, baseTotal: '0.00005275', total: '0.00005275' })
  const receipt = await f.ledger.commitCostPatch('s', { expectedFact: snapshot.expectedFact, generation: snapshot.facts.generation, costs: [{ key: keyOf('s', 1), cost }] })
  assert.equal(receipt.code, 'APPLIED'); assert.equal(receipt.accepted, true); assert.equal(receipt.persisted, true)
  assert.equal(serializeCostAggregate(f.state.totals.cost).total, '0.00005275')
  assert.equal((await f.disk('s')).usage[0].cost.total, '0.00005275')
  assert.equal(f.observations.replay.length, 1)
  const query = f.aggregation.queryUsageScope({ utc: true, start: '2026-05-31', end: '2026-06-01' })
  assert.equal(query.totals.input, 10)
})

test('cold legacy flush restores two turns/context and each display key without changing another sid', { timeout: 5000 }, async t => {
  const f = await fixture(t), events = eventsFor([{ turn: 1, time: TIME, input: 10 }, { turn: 2, time: TIME + 2, input: 7 }])
  await f.install('s', events, { legacy: true, displays: [OWNER, RETIRED_WORKSPACE_ID], turnDisplays: [RETIRED_WORKSPACE_ID, 'w-other'] })
  await f.install('other', eventsFor([{ turn: 1, time: TIME + 10, input: 2 }]))
  await f.settleFree('s'); await f.settleFree('other')
  const otherTurn = f.state.turnRecords.get('other:turn:1'), otherContext = f.state.sessionContextTimes.get('other'), otherModel = f.state.sessionModel.get('other'), otherDisk = await f.disk('other')
  f.aggregation.evictColdRows({ rows: 0 }); assert.equal(f.state.usageByStep.size, 0)
  f.dirty('s'); await f.flush('s', events)
  await assertRawAndDurable(f, [expected('s'), expected('s', 2, TIME + 2, 7, RETIRED_WORKSPACE_ID, 3), expected('other', 1, TIME + 10, 2)],
    [turnExpected('s', 1, TIME, RETIRED_WORKSPACE_ID), turnExpected('s', 2, TIME + 2, 'w-other'), turnExpected('other', 1, TIME + 10)])
  assert.equal(f.state.turnRecords.get('other:turn:1'), otherTurn); assert.equal(f.state.sessionContextTimes.get('other'), otherContext); assert.equal(f.state.sessionModel.get('other'), otherModel)
  assert.deepEqual(await f.disk('other'), otherDisk)
  assert.equal(f.state.sessionModel.get('s').identityKey, STRUCTURED)
  assert.equal(f.state.sessionContextTimes.get('s').get('context:1:1'), TIME - 1000)
  assert.equal(f.observations.replay[0].usage[1].workspaceId, RETIRED_WORKSPACE_ID)
  assert.ok(f.observations.persists.every(record => record.usage.every(row => row.workspaceId === OWNER)))
})

test('already aligned cold flush takes the fast path with zero replay or source read', { timeout: 5000 }, async t => {
  const f = await fixture(t), events = eventsFor()
  await f.install('s', events)
  await f.settleFree('s')
  f.aggregation.evictColdRows({ rows: 0 })
  const digest = f.state.perSession.get('s'), turn = f.state.turnRecords.get('s:turn:1')
  f.dirty('s'); await f.flush('s', events)
  await assertRawAndDurable(f, [expected('s')], [turnExpected('s')])
  assert.equal(f.state.perSession.get('s'), digest); assert.equal(f.state.turnRecords.get('s:turn:1'), turn)
  assert.equal(f.state.usageByStep.size, 0); assert.equal(f.observations.replay.length, 0); assert.equal(f.observations.removes.length, 0); assert.equal(f.observations.sourceReads, 0)
})

for (const field of ['time', 'seq', 'key']) test('flush aligns a stored metadata mismatch: ' + field, { timeout: 5000 }, async t => {
  const f = await fixture(t), events = eventsFor()
  const record = f.ledger.buildLedgerRecord({ id: 's', header: { cwd: CWD }, events }, OWNER, 'scan')
  if (field === 'time') record.usage[0].time = TIME - 2
  if (field === 'seq') record.usage[0].seq = 0
  if (field === 'key') record.usage[0].key = keyOf('s', 9)
  f.ledger.storeLedgerRecord(record); f.ledger.applyLedgerRecord(record)
  f.state.sessionSeq.set('s', record.lastSeq)
  await f.ledger.persistLedgerRecord(record); f.dirty('s'); await f.flush('s', events)
  await assertRawAndDurable(f, [expected('s')], [turnExpected('s')])
  assert.equal(f.observations.replay.length, 1)
})

test('older flush preserves published newer live rows and dirty epoch before store', { timeout: 5000 }, async t => {
  const f = await fixture(t), events = eventsFor()
  const previous = await f.install('s', events)
  const live = eventsFor([{ turn: 2, time: TIME + 2, input: 7 }])[1]
  live.seq = 3
  f.host.sessionSync.foldEvent(OWNER, live.time, live.type, live.data, 's', live.seq)
  f.state.sessionSeq.set('s', 3); f.dirty('s')
  const epoch = f.state.ledgerDirtyEpochs.get('s'), disk = await f.disk('s')
  await f.flush('s', events)
  assert.equal(f.state.ledgerRecords.get('s'), previous, 'old cut is rejected before source store')
  assert.equal(f.state.totals.input, 17); assert.equal(f.state.perSession.get('s').keys.size, 2)
  assert.equal(f.state.ledgerDirtyEpochs.get('s'), epoch); assert.equal(f.state.ledgerDirtySessions.has('s'), true)
  assert.deepEqual(await f.disk('s'), disk); assert.equal(f.observations.replay.length, 0)
})

test('pending trigger with the same sequence but different payload keeps its recovery owner', { timeout: 5000 }, async t => {
  const f = await fixture(t), events = eventsFor()
  await f.install('s', events)
  await f.settleFree('s')
  const previous = f.state.ledgerRecords.get('s')
  f.aggregation.evictColdRows({ rows: 0 })
  const trigger = structuredClone(events[1]); trigger.seq = 3; trigger.data.usage.inputTokens = 99
  for (const handler of f.listeners.get('session/event')) handler({ id: 's', header: { cwd: CWD } }, trigger)
  await Promise.allSettled(Array.from(f.state.chains.values()))
  assert.equal(f.state.liveResyncTriggers.get('s').size, 1)
  const wrong = structuredClone(trigger); wrong.data.usage.inputTokens = 77
  const cut = [events[0], wrong]
  const pending = f.state.liveResyncTriggers.get('s'), epoch = f.state.ledgerDirtyEpochs.get('s'), reads = f.observations.sourceReads
  await f.flush('s', cut)
  assert.equal(f.state.ledgerRecords.get('s'), previous, 'same tail does not prove trigger signature coverage')
  assert.equal(f.state.totals.input, 10); assert.equal(f.state.liveResyncTriggers.get('s'), pending)
  assert.equal(f.state.ledgerDirtyEpochs.get('s'), epoch); assert.equal(f.state.ledgerDirtySessions.has('s'), true)
  assert.equal(f.state.liveResyncPending.has('s'), true); assert.equal(f.observations.sourceReads, reads); assert.equal(f.observations.replay.length, 0)
})

for (const invalidation of ['generation', 'disposed']) test('flush rechecks ' + invalidation + ' after readiness await', { timeout: 5000 }, async t => {
  const f = await fixture(t), events = eventsFor()
  const previous = await f.install('s', events, { legacy: true }), gate = deferred()
  f.state.pricingReady = gate.promise; f.dirty('s')
  const epoch = f.state.ledgerDirtyEpochs.get('s'), disk = await f.disk('s')
  const flushing = f.flush('s', events)
  await immediate()
  if (invalidation === 'generation') f.state.aggregationGeneration += 1
  else f.state.disposed = true
  gate.resolve(); await flushing
  assert.equal(f.state.ledgerRecords.get('s'), previous)
  assert.equal(f.state.ledgerDirtyEpochs.get('s'), epoch); assert.equal(f.state.ledgerDirtySessions.has('s'), true)
  assert.deepEqual(await f.disk('s'), disk); assert.equal(f.observations.replay.length, 0)
})

test('a store-rejected old cut does not clear the newer selected canonical debt', { timeout: 5000 }, async t => {
  const f = await fixture(t), full = eventsFor([{ turn: 1, time: TIME, input: 10 }, { turn: 2, time: TIME + 2, input: 7 }])
  const previous = await f.install('s', full)
  f.state.sessionSeq.delete('s'); f.dirty('s')
  const epoch = f.state.ledgerDirtyEpochs.get('s')
  await f.flush('s', full.slice(0, 3))
  assert.equal(f.state.ledgerRecords.get('s'), previous); assert.equal(f.state.totals.input, 17)
  assert.equal(f.state.ledgerDirtyEpochs.get('s'), epoch); assert.equal(f.state.ledgerDirtySessions.has('s'), true)
  assert.equal(f.observations.replay.length, 0)
})

test('slow source replay preserves nonzero historical cost against an opposing current catalog', { timeout: 5000 }, async t => {
  const f = await fixture(t), events = eventsFor()
  const seed = f.ledger.buildLedgerRecord({ id: 's', header: { cwd: CWD }, events }, OWNER, 'scan')
  seed.usage[0].seq = 0
  f.ledger.storeLedgerRecord(seed); f.ledger.applyLedgerRecord(seed)
  f.state.sessionSeq.set('s', seed.lastSeq)
  await f.ledger.persistLedgerRecord(seed)
  const snapshot = await f.ledger.readCostSnapshot('s')
  const historicalCost = normalizeCostSnapshot({ ...snapshot.currentCosts[0].cost, status: 'priced', reason: '', currency: 'USD',
    rates: { input: '1', output: '2', cacheRead: '0.25', cacheWrite: '0.5' },
    breakdown: { input: '0.00001', output: '0.00004', cacheRead: '0.00000075', cacheWrite: '0.000002' },
    multiplier: '1', billableInputTokens: 10, billableOutputTokens: 20, baseTotal: '0.00005275', total: '0.00005275' })
  const receipt = await f.ledger.commitCostPatch('s', { expectedFact: snapshot.expectedFact, generation: snapshot.facts.generation, costs: [{ key: keyOf('s', 1), cost: historicalCost }] })
  assert.equal(receipt.code, 'APPLIED'); assert.equal(receipt.persisted, true)
  const before = (await f.disk('s')).usage[0].cost
  f.state.pricingState = normalizePricingState({ overrides: [{ providerId: 'custom', modelId: 'unknown', input: '1000', output: '1000', cacheRead: '1000', cacheWrite: '1000', currency: 'USD' }] })
  f.state.pricingResolutionCache.clear()
  f.aggregation.evictColdRows({ rows: 0 }); assert.equal(f.state.usageByStep.size, 0)
  f.dirty('s'); await f.flush('s', events)
  await assertRawAndDurable(f, [{ ...expected('s'), cost: '0.00005275' }], [turnExpected('s')])
  assert.deepEqual((await f.disk('s')).usage[0].cost, before)
  assert.equal(f.observations.replay.length, 1); assert.equal(f.observations.sourceReads, 0)
})
