import assert from 'node:assert/strict'
import nodeTest from 'node:test'
const test = (name, run) => nodeTest(name, { timeout: 5000 }, run)
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as immediate } from 'node:timers/promises'
import { normalizeCostSnapshot, serializeCostAggregate } from '../lib/pricing.js'
import { ledgerShardIndex, retargetLedgerRecord, withLedgerRecordLock } from '../lib/ledger.js'
import { createInvariantHost, createLedgerBackend } from './support/ledger-invariants.js'

const TIME = Date.parse('2026-05-31T23:59:59Z')
const VALUES = { input: 11, output: 2, cacheRead: 3, cacheWrite: 4, reasoning: 5 }
function deferred() { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
function sourceFacts(record) {
  const identity = item => item.identity || record.usageIdentities?.[item.identityRef]
  return { sessionId: record.sessionId, workspaceId: record.workspaceId, sourceCwd: record.sourceCwd,
    sourceRevision: record.sourceRevision, lastRevision: record.lastRevision, lastSeq: record.lastSeq,
    contextTimes: record.contextTimes, turns: record.turns,
    usage: record.usage.map(item => ({ key: item.key, workspaceId: item.workspaceId, identity: identity(item),
      values: item.values, time: item.time, seq: item.seq, turn: item.turn, step: item.step,
      pricingAt: item.pricingAt, pricingTimeSource: item.pricingTimeSource })) }
}
// Literal independent fee: (11*1 + 2*2 + 3*.25 + 4*.5)/1e6 = .00001775.
// The normalizer validates shape; neither the oracle nor fixture calls calculateCost.
function pricedCost(record, factor = 1) {
  const total = factor === 1 ? '0.00001775' : '0.0000355'
  return normalizeCostSnapshot({ ...record.usage[0].cost, status: 'priced', pricingMode: 'official-model', reason: '',
    rates: { input: '1', output: '2', cacheRead: '0.25', cacheWrite: '0.5' },
    breakdown: factor === 1 ? { input: '0.000011', output: '0.000004', cacheRead: '0.00000075', cacheWrite: '0.000002' }
      : { input: '0.000022', output: '0.000008', cacheRead: '0.0000015', cacheWrite: '0.000004' },
    multiplier: String(factor), baseTotal: '0.00001775', total })
}
async function fixture(t, { retired = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'all-usage-cost-patch-'))
  const storage = createLedgerBackend(root)
  const f = createInvariantHost({ backend: storage.backend })
  f.state.wsMeta.set('w-original', { name: 'original' })
  await f.ledger.loadLedger()
  const events = [
    { seq: 0, time: TIME - 1000, type: 'request/context', data: { provider: 'fixture', model: 'cost-model', turn: 1, step: 1 } },
    { seq: 1, time: TIME, type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'message', role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'cost-model' } }, usage: Object.fromEntries(Object.entries(VALUES).map(([key, value]) => [key + 'Tokens', value])) } },
    { seq: 2, time: TIME + 1000, type: 'turn/end', data: { turn: 1 } },
  ]
  const record = f.ledger.buildLedgerRecord({ id: 'cost-sid', header: { cwd: 'G:/gd04/original' }, events }, 'w-original', 'flush', 'source-1')
  f.ledger.storeLedgerRecord(record)
  if (retired) { f.state.wsMeta.clear(); f.ledger.replaceLedgerRecord(retargetLedgerRecord(record)) }
  f.ledger.applyLedgerRecord(f.state.ledgerRecords.get(record.sessionId))
  await f.ledger.persistLedgerRecord(record)
  f.host.commitPendingStats()
  let queryCalls = 0
  f.aggregation.queryUsageScope = () => { queryCalls += 1; throw new Error('query-forbidden-before-raw-oracle') }
  t.after(async () => { await f.ledger.drainLedgerWrites(); await f.state.ledgerUnit?.close(); await rm(root, { recursive: true, force: true }); assert.equal(queryCalls, 0) })
  const disk = async () => JSON.parse(await readFile(join(root, 'all_usage_ledger_' + String(ledgerShardIndex(record.sessionId)).padStart(2, '0'), 'sessions', record.sessionId + '.json'), 'utf8')).record
  return { ...f, root, storage, record, disk }
}
function patchOf(snapshot, cost) { return { expectedFact: snapshot.expectedFact, generation: snapshot.facts.generation, costs: [{ key: snapshot.facts.rows[0].key, cost }] } }
function assertReleased(state) { assert.equal(state.ledgerReading.size, 0); assert.equal(state.ledgerWriting.size, 0) }
function assertRawCost(f, expected) {
  const id = f.record.usage[0].identity.identityKey
  const workspace = f.state.wsMeta.has('w-original') ? 'w-original' : 'retired:deleted'
  const date = new Date(TIME)
  const localDate = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
  const days = [f.state.byDay.get(localDate), f.state.byDayUtc.get(date.toISOString().slice(0, 10))]
  const targets = [f.state.totals, f.state.perWorkspace.get(workspace), f.state.perModel.get(id)]
  for (const day of days) {
    targets.push(day, day.byWs.get(workspace), day.byModel.get(id), day.queryUsage.get(workspace).get(id))
    for (const hour of day.queryHours.values()) if (hour.usage.get(workspace)?.has(id)) targets.push(hour.usage.get(workspace).get(id))
  }
  for (const bucket of f.state.perSession.get('cost-sid').buckets.values()) targets.push(bucket)
  for (const target of targets) {
    const cost = serializeCostAggregate(target.cost)
    assert.equal(cost.total, expected)
    assert.equal(cost.pricedCalls, 1)
    assert.equal(cost.unpricedCalls, 0)
    const values = target.values || target.tokens || target
    assert.equal(values.input, 11)
    assert.equal(values.output, 2)
    assert.equal(values.cacheRead, 3)
    assert.equal(values.cacheWrite, 4)
    assert.equal(values.reasoning, 5)
  }
}


test('cost snapshot is a detached deeply frozen fact/cost value with original and display owners', async t => {
  const f = await fixture(t, { retired: true })
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  assert.equal(snapshot.facts.workspaceId, 'w-original')
  assert.equal(snapshot.facts.sourceCwd, 'G:/gd04/original')
  assert.equal(snapshot.facts.rows[0].wsId, 'retired:deleted')
  assert.equal(snapshot.facts.rows[0].canonicalWorkspaceId, 'w-original')
  assert.equal(snapshot.facts.rows[0].ownContextAt, TIME - 1000)
  assert.throws(() => { snapshot.facts.rows[0].values.input = 999 }, TypeError)
  assert.throws(() => { snapshot.currentCosts[0].cost.status = 'priced' }, TypeError)
  assert.notStrictEqual(snapshot.facts.rows[0].identity, f.record.usage[0].identity)
  assert.deepEqual(sourceFacts(await f.disk()), sourceFacts(f.record))
  assert.equal(await f.ledger.readCostSnapshot('missing'), undefined)
  assertReleased(f.state)
})

test('cost-only accept publishes canonical, all raw projections and revision before real disk IO; repeated token is NOOP', async t => {
  const f = await fixture(t, { retired: true })
  const before = sourceFacts(await f.disk())
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const cost = pricedCost(f.record)
  const original = f.state.ledgerUnit.withRecordWrite.bind(f.state.ledgerUnit)
  const entered = deferred(), gate = deferred()
  const revision = f.state.pricingRevision
  f.state.ledgerUnit.withRecordWrite = (sid, run) => original(sid, ({ read, put }) => run({ read, put: async value => {
    entered.resolve(); await gate.promise; return put(value)
  } }))
  const pending = f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, cost))
  try {
    await Promise.race([entered.promise, pending.then(receipt => { throw new Error('patch ended before IO: ' + JSON.stringify(receipt)) })])
    assert.equal(f.state.pricingRevision, revision + 1)
    assert.equal(f.state.ledgerRecords.get('cost-sid').__durableRecord.usage[0].cost.total, '0.00001775')
    assertRawCost(f, '0.00001775')
    assert.deepEqual(sourceFacts(await f.disk()), before)
    assert.notEqual((await f.disk()).usage[0].cost.status, 'priced')
  } finally { gate.resolve() }
  const receipt = await pending
  assert.deepEqual({ code: receipt.code, phase: receipt.phase, accepted: receipt.accepted, applied: receipt.applied, persisted: receipt.persisted, dirty: receipt.dirty },
    { code: 'APPLIED', phase: 'persisted', accepted: true, applied: 1, persisted: true, dirty: false })
  assert.deepEqual(receipt.appliedKeys, [snapshot.facts.rows[0].key])
  assert.equal((await f.disk()).usage[0].cost.total, '0.00001775')
  assert.deepEqual(sourceFacts(await f.disk()), before)
  assert.deepEqual(f.state.totals.input, 11)
  assert.equal(f.state.totals.reasoning, 5)
  assert.equal(f.state.totals.turns, 1)
  const writes = f.storage.writes.length
  const noop = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, cost))
  assert.equal(noop.code, 'NOOP'); assert.equal(noop.applied, 0); assert.equal(noop.persisted, true)
  assert.equal(f.storage.writes.length, writes)
  assert.equal(f.state.pricingRevision, revision + 1)
  assertReleased(f.state)
})

for (const mutate of ['time', 'values', 'identity', 'workspace', 'context', 'turn', 'sourceRevision']) {
  test('changed source fact rejects with zero patch effects: ' + mutate, async t => {
    const f = await fixture(t)
    const snapshot = await f.ledger.readCostSnapshot('cost-sid')
    const current = structuredClone(f.record)
    if (mutate === 'time') current.usage[0].time += 1
    if (mutate === 'values') current.usage[0].values.input += 1
    if (mutate === 'identity') current.usage[0].identity.label = 'changed'
    if (mutate === 'workspace') current.usage[0].workspaceId = 'w-new'
    if (mutate === 'context') current.contextTimes[0].time += 1
    if (mutate === 'turn') current.turns[0].time += 1
    if (mutate === 'sourceRevision') current.sourceRevision = 'source-2'
    f.ledger.replaceLedgerRecord(current)
    const writes = f.storage.writes.length, revision = f.state.pricingRevision
    const total = serializeCostAggregate(f.state.totals.cost)
    const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
    assert.equal(receipt.code, 'STALE'); assert.equal(receipt.accepted, false); assert.equal(receipt.applied, 0)
    assert.strictEqual(f.state.ledgerRecords.get('cost-sid'), current)
    assert.deepEqual(serializeCostAggregate(f.state.totals.cost), total)
    assert.equal(f.state.pricingRevision, revision); assert.equal(f.storage.writes.length, writes)
    assertReleased(f.state)
  })
}

test('queued cancellation leaves an existing full-record obligation intact', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const controller = new AbortController(), gate = deferred()
  f.state.chains.set('cost-sid', gate.promise)
  const patch = f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)), { signal: controller.signal })
  const full = f.ledger.persistLedgerRecord(f.record)
  controller.abort()
  assert.equal((await patch).code, 'CANCELLED')
  gate.resolve()
  await full; await f.ledger.drainLedgerWrites(); await immediate()
  assert.notEqual((await f.disk()).usage[0].cost.status, 'priced')
  assert.equal(f.state.ledgerPending.size, 0)
  assertReleased(f.state)
})

test('cancel after accept ends caller wait while original worker persists through generation reset/dispose', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const controller = new AbortController(), entered = deferred(), gate = deferred()
  const original = f.state.ledgerUnit.withRecordWrite.bind(f.state.ledgerUnit)
  f.state.ledgerUnit.withRecordWrite = (sid, run) => original(sid, ({ read, put }) => run({ read, put: async value => { entered.resolve(); await gate.promise; return put(value) } }))
  const pending = f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)), { signal: controller.signal })
  await Promise.race([entered.promise, pending.then(receipt => { throw new Error('patch ended before IO: ' + JSON.stringify(receipt)) })])
  controller.abort(); f.state.aggregationGeneration += 1; f.state.disposed = true
  const cancelled = await pending
  assert.equal(cancelled.code, 'CANCELLED'); assert.equal(cancelled.accepted, true); assert.equal(cancelled.applied, 1)
  assert.equal(cancelled.persisted, false); assert.equal(cancelled.dirty, true); assert.equal(cancelled.cancelledAt, 'accepted')
  assert.equal(f.state.ledgerWriting.has('cost-sid'), true)
  gate.resolve(); await f.ledger.drainLedgerWrites(); await immediate()
  assert.equal((await f.disk()).usage[0].cost.total, '0.00001775')
  assertReleased(f.state)
})

test('accepted EIO retains same-writer debt; explicit drain retries and never rewrites a newer canonical', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const original = f.state.ledgerUnit.withRecordWrite.bind(f.state.ledgerUnit)
  let fail = true, attempts = 0
  f.state.ledgerUnit.withRecordWrite = (sid, run) => original(sid, ({ read, put }) => run({ read, put: value => {
    attempts += 1; if (fail) { fail = false; throw new Error('cost-patch-EIO') } return put(value)
  } }))
  const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
  assert.equal(receipt.code, 'DIRTY'); assert.equal(receipt.applied, 1); assert.equal(receipt.persisted, false)
  assert.equal(f.state.ledgerWriteFailedSessions.has('cost-sid'), true)
  assert.equal(f.state.ledgerDirtySessions.has('cost-sid'), true)
  assert.equal(f.state.ledgerPending.get('cost-sid').record.ready, false)
  assert.notEqual((await f.disk()).usage[0].cost.status, 'priced')
  assert.equal(attempts, 1)
  const newer = { ...f.state.ledgerRecords.get('cost-sid'), sourceRevision: 'source-2', lastSeq: 4, updatedAt: f.ledger.nextLedgerRevision() }
  f.ledger.replaceLedgerRecord(newer)
  await f.ledger.drainLedgerWrites()
  const raw = await f.disk()
  assert.equal(raw.sourceRevision, 'source-2'); assert.equal(raw.lastSeq, 4); assert.equal(raw.usage[0].cost.total, '0.00001775')
  assert.equal(f.state.ledgerPending.size, 0); assert.equal(f.state.ledgerWriteFailedSessions.has('cost-sid'), false)
  assert.equal(f.state.ledgerDirtySessions.has('cost-sid'), true, 'source epoch belongs to session-sync')
  assertReleased(f.state)
})

test('prepare failure and invalidated prepared token do not install canonical or publish pricing', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const original = f.state.ledgerRecords.get('cost-sid'), revision = f.state.pricingRevision, writes = f.storage.writes.length
  const prepare = f.aggregation.prepareCostProjection
  f.aggregation.prepareCostProjection = () => { throw new Error('prepare-failure') }
  assert.equal((await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))).code, 'FAILED')
  f.aggregation.prepareCostProjection = prepare
  f.aggregation.commitPreparedProjection = () => false
  assert.equal((await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))).code, 'STALE')
  assert.strictEqual(f.state.ledgerRecords.get('cost-sid'), original)
  assert.equal(f.state.pricingRevision, revision); assert.equal(f.storage.writes.length, writes)
  assertReleased(f.state)
})

test('host publication failure is already accepted and leaves projection/canonical plus durable debt', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const publish = f.host.markStatsChanged
  // createLedger captured this existing host primitive at construction; replace its
  // downstream commit instead to inject the same post-accept publication failure.
  const commit = f.host.commitPendingStats
  let fail = true
  f.host.commitPendingStats = () => { if (fail) { fail = false; throw new Error('publisher-failure') } return commit() }
  const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
  assert.equal(typeof publish, 'function')
  assert.equal(receipt.code, 'DIRTY'); assert.equal(receipt.accepted, true); assert.equal(receipt.applied, 1)
  assert.equal(serializeCostAggregate(f.state.totals.cost).total, '0.00001775')
  assert.equal(f.state.ledgerRecords.get('cost-sid').usage[0].cost.total, '0.00001775')
  f.host.commitPendingStats = commit
  await f.ledger.drainLedgerWrites()
  assert.equal((await f.disk()).usage[0].cost.total, '0.00001775')
  assertReleased(f.state)
})

test('another host newer durable source is rejected under the shared physical record lock', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  await withLedgerRecordLock(f.root, 'cost-sid', async () => {
    const current = await f.disk()
    current.sourceRevision = 'other-host'; current.updatedAt += 1
    // Raw fixture backend unit is used only by this controlled lock owner.
    const unit = await f.storage.backend.kv.open({ name: 'all_usage_ledger_' + String(ledgerShardIndex('cost-sid')).padStart(2, '0'), layout: 'per-record' })
    await unit.putRecord('sessions', 'cost-sid', current)
  })
  const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
  assert.equal(receipt.code, 'STALE'); assert.equal(receipt.applied, 0)
  assert.equal((await f.disk()).sourceRevision, 'other-host')
  assertReleased(f.state)
})
test('empty-cost retry acknowledges debt only after durable success and remains DIRTY across repeated EIO', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const original = f.state.ledgerUnit.withRecordWrite.bind(f.state.ledgerUnit)
  let fail = true, attempts = 0
  f.state.ledgerUnit.withRecordWrite = (sid, run) => original(sid, ({ read, put }) => run({ read, put: value => {
    attempts += 1; if (fail) throw new Error('persistent-cost-EIO'); return put(value)
  } }))
  assert.equal((await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))).code, 'DIRTY')
  for (let index = 0; index < 2; index += 1) {
    const retry = await f.ledger.commitCostPatch('cost-sid', { expectedFact: snapshot.expectedFact, generation: snapshot.facts.generation, costs: [] })
    assert.equal(retry.code, 'DIRTY'); assert.equal(retry.accepted, false); assert.equal(retry.applied, 0)
    assert.equal(retry.persisted, false); assert.equal(retry.dirty, true)
    assert.notEqual((await f.disk()).usage[0].cost.status, 'priced')
    assertReleased(f.state)
  }
  assert.equal(attempts, 3)
  fail = false
  const recovered = await f.ledger.commitCostPatch('cost-sid', { expectedFact: snapshot.expectedFact, generation: snapshot.facts.generation, costs: [] })
  assert.equal(recovered.code, 'NOOP'); assert.equal(recovered.persisted, true); assert.equal(recovered.dirty, false)
  assert.equal(attempts, 4); assert.equal(f.state.ledgerPending.size, 0)
  assert.equal((await f.disk()).usage[0].cost.total, '0.00001775')
  assert.equal(f.state.ledgerDirtySessions.has('cost-sid'), true)
  assertReleased(f.state)
})

for (const stage of ['locked', 'validated']) {
  test('cancel at ' + stage + ' is a zero-effect patch before accept', async t => {
    const f = await fixture(t)
    const snapshot = await f.ledger.readCostSnapshot('cost-sid')
    const controller = new AbortController(), entered = deferred(), gate = deferred()
    const original = f.state.ledgerUnit.withRecordWrite.bind(f.state.ledgerUnit)
    const prepare = f.aggregation.prepareCostProjection
    if (stage === 'locked') f.state.ledgerUnit.withRecordWrite = (sid, run) => original(sid, ({ read, put }) => run({ put, read: async () => { entered.resolve(); await gate.promise; return read() } }))
    else f.aggregation.prepareCostProjection = changes => { const prepared = prepare(changes); controller.abort(); return prepared }
    const revision = f.state.pricingRevision, writes = f.storage.writes.length
    const originalResident = f.state.ledgerRecords.get('cost-sid')
    const pending = f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)), { signal: controller.signal })
    if (stage === 'locked') { await entered.promise; controller.abort() }
    const cancelled = await pending
    assert.equal(cancelled.code, 'CANCELLED'); assert.equal(cancelled.accepted, false)
    assert.equal(cancelled.cancelledAt, stage)
    gate.resolve(); await f.ledger.drainLedgerWrites(); await immediate()
    assert.strictEqual(f.state.ledgerRecords.get('cost-sid'), originalResident)
    assert.equal(f.state.pricingRevision, revision); assert.equal(f.storage.writes.length, writes)
    assertReleased(f.state)
  })
}

test('same snapshot rebases a second price against locked current cost without duplicate deltas', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const revision = f.state.pricingRevision
  assert.equal((await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))).code, 'APPLIED')
  assert.equal((await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record, 2)))).code, 'APPLIED')
  assertRawCost(f, '0.0000355')
  assert.equal((await f.disk()).usage[0].cost.total, '0.0000355')
  assert.equal(f.state.pricingRevision, revision + 2)
  assert.equal(f.state.totals.input, 11); assert.equal(f.state.totals.turns, 1)
  assertReleased(f.state)
})

test('retry debt refuses another host newer facts instead of overwriting its durable source', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const original = f.state.ledgerUnit.withRecordWrite.bind(f.state.ledgerUnit)
  let fail = true
  f.state.ledgerUnit.withRecordWrite = (sid, run) => original(sid, ({ read, put }) => run({ read, put: value => { if (fail) { fail = false; throw new Error('first-cost-EIO') } return put(value) } }))
  assert.equal((await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))).code, 'DIRTY')
  await withLedgerRecordLock(f.root, 'cost-sid', async () => {
    const other = await f.disk(); other.sourceRevision = 'other-host-new'; other.lastSeq = 19
    const unit = await f.storage.backend.kv.open({ name: 'all_usage_ledger_' + String(ledgerShardIndex('cost-sid')).padStart(2, '0'), layout: 'per-record' })
    await unit.putRecord('sessions', 'cost-sid', other)
  })
  const writes = f.storage.writes.length
  await f.ledger.drainLedgerWrites()
  assert.equal((await f.disk()).sourceRevision, 'other-host-new')
  assert.equal((await f.disk()).lastSeq, 19); assert.equal(f.storage.writes.length, writes)
  assert.equal(f.state.ledgerWriteFailedSessions.has('cost-sid'), true)
  assert.equal(f.state.ledgerPending.get('cost-sid').record.ready, false)
  assertReleased(f.state)
})

test('cold row repricing preserves source facts and reopens from actual tree bytes', async t => {
  const f = await fixture(t, { retired: true })
  const before = sourceFacts(await f.disk())
  const key = f.record.usage[0].key
  f.state.usageByStep.delete(key)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
  assert.equal(receipt.code, 'APPLIED'); assert.equal(receipt.persisted, true)
  assert.equal(f.state.usageByStep.has(key), false, 'pricing does not materialize an evicted detail row')
  const reopened = createInvariantHost({ backend: createLedgerBackend(f.root).backend })
  await reopened.ledger.loadLedger()
  const restored = await reopened.ledger.recordFor('cost-sid')
  assert.deepEqual(sourceFacts(await f.disk()), before)
  assert.deepEqual(sourceFacts(restored), before)
  assert.equal(restored.usage[0].cost.total, '0.00001775')
  await reopened.state.ledgerUnit.close()
  assertReleased(f.state)
})

test('generation reset cannot replace an older queued patch slot or strand its waiter', async t => {
  const f = await fixture(t)
  const old = await f.ledger.readCostSnapshot('cost-sid')
  const gate = deferred()
  f.state.ledgerWriteChain = gate.promise
  const first = f.ledger.commitCostPatch('cost-sid', patchOf(old, pricedCost(f.record)))
  await immediate()
  assert.equal(f.state.ledgerPending.get('cost-sid').costPatch.kind, 'cost-patch')
  f.state.aggregationGeneration += 1; f.state.chains.clear()
  const next = await f.ledger.readCostSnapshot('cost-sid')
  const second = await f.ledger.commitCostPatch('cost-sid', patchOf(next, pricedCost(f.record)))
  assert.equal(second.code, 'STALE')
  gate.resolve(); await f.ledger.drainLedgerWrites()
  assert.equal((await first).code, 'STALE')
  await immediate(); assert.equal(f.state.ledgerPending.size, 0)
  assertReleased(f.state)
})

test('physical lock failure and foreign token are preaccept zero-effect receipts', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const revision = f.state.pricingRevision, original = f.state.ledgerRecords.get('cost-sid'), writes = f.storage.writes.length
  f.state.ledgerUnit.withRecordWrite = async () => { throw Object.assign(new Error('fixture-lock-timeout'), { code: 'ELEDGERLOCK' }) }
  const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
  assert.equal(receipt.code, 'FAILED'); assert.equal(receipt.accepted, false); assert.equal(receipt.applied, 0)
  assert.equal((await f.ledger.commitCostPatch('cost-sid', { expectedFact: {}, generation: 0, costs: [] })).code, 'INVALID')
  assert.strictEqual(f.state.ledgerRecords.get('cost-sid'), original)
  assert.equal(f.state.pricingRevision, revision); assert.equal(f.storage.writes.length, writes)
  assertReleased(f.state)
})

for (const interruption of ['generation', 'dispose']) {
  test('snapshot await interrupted by ' + interruption + ' returns no borrowed facts and releases its pin', async t => {
    const f = await fixture(t)
    const entered = deferred(), gate = deferred(), read = f.state.ledgerUnit.readRecord.bind(f.state.ledgerUnit)
    f.state.ledgerRecords.clear()
    f.state.ledgerUnit.readRecord = async sid => { entered.resolve(); await gate.promise; return read(sid) }
    const pending = f.ledger.readCostSnapshot('cost-sid')
    await entered.promise
    if (interruption === 'generation') f.state.aggregationGeneration += 1
    else f.state.disposed = true
    gate.resolve(); assert.equal(await pending, undefined)
    assertReleased(f.state)
  })
}

test('coalescing a full-record persist into cost debt retains its source compare under the same owner', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const original = f.state.ledgerUnit.withRecordWrite.bind(f.state.ledgerUnit)
  let fail = true
  f.state.ledgerUnit.withRecordWrite = (sid, run) => original(sid, ({ read, put }) => run({ read, put: value => { if (fail) { fail = false; throw new Error('coalesced-cost-EIO') } return put(value) } }))
  assert.equal((await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))).code, 'DIRTY')
  const pending = f.ledger.persistLedgerRecord(f.state.ledgerRecords.get('cost-sid'))
  assert.equal(f.state.ledgerPending.get('cost-sid').record.retry, true)
  await pending
  assert.equal((await f.disk()).usage[0].cost.total, '0.00001775')
  assert.equal(f.state.ledgerWriteFailedSessions.has('cost-sid'), false)
  assertReleased(f.state)
})


test('compact normalization matches expanded identity semantics for valid, mixed and malformed pools', async t => {
  const f = await fixture(t)
  const base = f.ledger.serializeLedgerRecordForTest(f.record)
  const cases = [
    ['pooled', () => {}],
    ['pool takes precedence over inline', raw => { raw.usage[0].identity = { identityKey: 'ignored-inline', label: 'ignored-inline' } }],
    ['noninteger ref uses inline', raw => { raw.usage[0].identityRef = '0'; raw.usage[0].identity = f.record.usage[0].identity }],
    ['invalid ref remains invalid despite inline', raw => { raw.usage[0].identityRef = 9999; raw.usage[0].identity = f.record.usage[0].identity }],
    ['negative ref', raw => { raw.usage[0].identityRef = -1 }],
    ['null pool identity', raw => { raw.usageIdentities[0] = null; raw.usage[0].modelId = 'legacy-fallback' }],
    ['missing pool', raw => { delete raw.usageIdentities }],
    ['mixed owner', raw => { raw.usage[0].workspaceId = 'foreign-owner' }],
    ['null sample', raw => { raw.usage[0] = null }],
  ]
  for (const [name, change] of cases) {
    const raw = structuredClone(base)
    change(raw)
    const original = structuredClone(raw)
    const expected = f.ledger.normalizeLedgerRecord(f.ledger.expandLedgerRecordForTest(raw), raw.sessionId)
    const actual = f.ledger.normalizeLedgerRecord(raw, raw.sessionId)
    assert.deepEqual(actual, expected, name)
    assert.equal(actual.needsUpgrade, expected.needsUpgrade, name)
    assert.deepEqual(raw, original, name + ': input is unchanged')
    assert.equal(actual.workspaceId, 'w-original', name)
    assert.equal(actual.sourceCwd, 'G:/gd04/original', name)
    if (name.startsWith('pool')) assert.equal(actual.usage[0].identity.identityKey, f.record.usage[0].identity.identityKey)
    if (name.startsWith('invalid') || name === 'negative ref' || name === 'missing pool' || name === 'null sample') assert.equal(actual.rebuildRequired, 'invalid-usage', name)
    if (name === 'mixed owner') { assert.equal(actual.rebuildRequired, 'mixed-workspace'); assert.equal(actual.usage[0].workspaceId, 'foreign-owner') }
  }
})


test('legacy raw aliases compare through the same pure fact codec before cost acceptance', async t => {
  const f = await fixture(t)
  const raw = f.ledger.serializeLedgerRecordForTest(f.record)
  delete raw.source
  delete raw.sourceRevision
  const logical = f.ledger.normalizeLedgerRecord(raw, 'cost-sid', false)
  assert.equal(logical.source, 'scan')
  assert.equal(logical.sourceRevision, raw.lastRevision)
  f.ledger.replaceLedgerRecord(logical)
  await f.state.ledgerUnit.putRecord('sessions', 'cost-sid', raw)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
  assert.equal(receipt.code, 'APPLIED')
  assert.equal(receipt.persisted, true)
  assert.equal((await f.disk()).usage[0].cost.total, '0.00001775')
  assert.deepEqual(sourceFacts(await f.disk()), sourceFacts(logical))
  assertReleased(f.state)
})

test('pure durable fact validation never advances private or public revisions for changed external source', async t => {
  const f = await fixture(t)
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  const raw = f.ledger.serializeLedgerRecordForTest(f.record)
  raw.updatedAt = f.state.ledgerRevision + 1000000000
  const before = { ledger: f.state.ledgerRevision, data: f.state.dataRevision, pricing: f.state.pricingRevision, cost: serializeCostAggregate(f.state.totals.cost) }
  const normalized = f.ledger.normalizeLedgerRecord(raw, 'cost-sid', false)
  assert.equal(normalized.updatedAt, raw.updatedAt)
  assert.equal(f.state.ledgerRevision, before.ledger)
  raw.sourceRevision = 'other-host-source'
  await f.state.ledgerUnit.putRecord('sessions', 'cost-sid', raw)
  const durableBefore = await f.disk()
  const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
  assert.equal(receipt.code, 'STALE')
  assert.equal(receipt.accepted, false)
  assert.equal(receipt.applied, 0)
  assert.deepEqual({ ledger: f.state.ledgerRevision, data: f.state.dataRevision, pricing: f.state.pricingRevision, cost: serializeCostAggregate(f.state.totals.cost) }, before)
  assert.deepEqual(await f.disk(), durableBefore)
  assertReleased(f.state)
})


test('mixed canonical retains published per-key display owner and its rebuild obligation during cost-only accept', async t => {
  const f = await fixture(t)
  f.state.wsMeta.clear(); f.state.wsMeta.set('w-current', { name: 'current' })
  const mixed = { ...f.record, workspaceId: 'w-current', rebuildRequired: 'mixed-workspace' }
  f.ledger.replaceLedgerRecord(mixed)
  await f.state.ledgerUnit.putRecord('sessions', 'cost-sid', f.ledger.serializeLedgerRecordForTest(mixed))
  const before = sourceFacts(await f.disk())
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  assert.equal(snapshot.facts.workspaceId, 'w-current')
  assert.equal(snapshot.facts.rows[0].canonicalWorkspaceId, 'w-original')
  assert.equal(snapshot.facts.rows[0].wsId, 'w-original')
  const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
  assert.equal(receipt.code, 'APPLIED')
  assert.equal(receipt.persisted, true)
  const durable = await f.disk()
  assert.deepEqual(sourceFacts(durable), before)
  assert.equal(durable.rebuildRequired, 'mixed-workspace')
  assert.equal(f.state.ledgerRecords.get('cost-sid').rebuildRequired, 'mixed-workspace')
  assert.equal(f.ledger.normalizeLedgerRecord(durable, 'cost-sid', false).needsUpgrade, true)
  assert.equal(serializeCostAggregate(f.state.perWorkspace.get('w-original').cost).total, '0.00001775')
  assertReleased(f.state)
})


test('cold canonical uses its already retired per-key display owner without changing original durable ownership', async t => {
  const f = await fixture(t, { retired: true })
  f.ledger.replaceLedgerRecord(f.record)
  const meta = f.state.perSession.get('cost-sid').keys.get(f.record.usage[0].key)
  assert.equal(meta.wsId, 'retired:deleted')
  const before = sourceFacts(await f.disk())
  const snapshot = await f.ledger.readCostSnapshot('cost-sid')
  assert.equal(snapshot.facts.workspaceId, 'w-original')
  assert.equal(snapshot.facts.rows[0].canonicalWorkspaceId, 'w-original')
  assert.equal(snapshot.facts.rows[0].wsId, 'retired:deleted')
  const receipt = await f.ledger.commitCostPatch('cost-sid', patchOf(snapshot, pricedCost(f.record)))
  assert.equal(receipt.code, 'APPLIED')
  assert.equal(receipt.persisted, true)
  assert.deepEqual(sourceFacts(await f.disk()), before)
  assertRawCost(f, '0.00001775')
  assertReleased(f.state)
})
