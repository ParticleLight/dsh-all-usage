import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { calculateCost, createCostAccumulator, createEmptyPricingState, normalizePricingState, resolvePricing } from '../lib/pricing.js'
import { createPricingRuntime } from '../lib/pricing-runtime.js'

const clone = value => structuredClone(value)
function freeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const part of Object.values(value)) freeze(part)
    Object.freeze(value)
  }
  return value
}
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
const values = { input: 1000000, output: 2000000, cacheRead: 100000, cacheWrite: 200000, reasoning: 900000 }
const identity = { provider: 'openai', requestedModel: 'gpt-5.5', actualModel: 'gpt-5.5', identityKey: 'fixture-route', label: 'fixture route' }
const instant = Date.parse('2026-11-02T08:00:00.123Z')
const entry = { providerId: 'openai', modelId: 'gpt-5.5', input: '9', output: '18', cacheRead: '0.9', cacheWrite: '1.8' }
function fixture(options = {}) {
  const pricingState = normalizePricingState({ overrides: [options.entry || entry], sync: { autoEnabled: false } })
  const row = { key: 'usage:1', sid: 's-1', wsId: 'display-owner', canonicalWorkspaceId: 'original-owner', time: instant, identity, modelId: 'gpt-5.5', values, turn: 2, step: 3, seq: 4, ownContextAt: null, ...options.row }
  const rows = options.rows === undefined ? [row] : options.rows
  const currentCosts = freeze(clone(options.currentCosts || rows.map(item => ({ key: item.key, cost: calculateCost(item.values, resolvePricing(item.identity, createEmptyPricingState()), item.time) }))))
  const facts = freeze(clone({ sid: 's-1', generation: 0, workspaceId: 'original-owner', sourceCwd: 'G:/fixture', sourceRevision: 'rev-1', lastRevision: 4, lastSeq: 4, contextTimes: [], rows }))
  const expectedFact = freeze({ opaque: 'storage-owned-token' })
  const snapshot = freeze({ facts, currentCosts, expectedFact })
  const live = rows.map(item => freeze({ ...clone(item), cost: clone(options.liveCost || currentCosts.find(part => part.key === item.key)?.cost) }))
  const state = {
    disposed: false, aggregationGeneration: 0,
    pricingReady: Promise.resolve(), ledgerReady: Promise.resolve(),
    pricingResolutionCache: new Map(),
    usageByStep: new Map(live.map(item => [item.key, item])),
    perSession: new Map([['s-1', { keys: new Map(rows.map(item => [item.key, {}])) }]]),
    sessionContextTimes: new Map(), totals: { cost: createCostAccumulator() },
    dataRevision: 0, pricingRevision: 0, pricingState, pricingSyncTimer: null,
    pricingUnit: { async setGlobal(value) { await options.setGlobal?.(value) } },
    pricingWriteChain: Promise.resolve(),
  }
  const reads = [], commits = [], revisions = []
  const forbidden = () => { throw new Error('pricing must not write or enqueue outside the canonical cost port') }
  const host = {
    state, services: {}, markStatsChanged(kind) { revisions.push(kind) },
    sessionSync: { enqueue: forbidden },
    aggregation: {
      coerceIdentity: item => item,
      resolveCurrentPricing: item => ({ ...resolvePricing(item, state.pricingState), multiplier: '1.5' }),
      adjustQueryCost: forbidden, adjustSessionCostOnly: forbidden,
      addCostAggregateDirection: forbidden, ensureDay: forbidden,
      ensureDayModel: forbidden, ensureDayWs: forbidden, ensureModel: forbidden, ensureWs: forbidden,
    },
    ledger: {
      recordFor: forbidden, persistLedgerRecord: forbidden, pinRecord: forbidden,
      async drainLedgerWrites() {},
      async readCostSnapshot(sid) {
        reads.push(sid)
        return options.read ? options.read(snapshot, sid) : snapshot
      },
      async commitCostPatch(sid, patch, args = {}) {
        commits.push({ sid, patch, args })
        return options.commit ? options.commit(patch, args) : {
          code: patch.costs.length === 0 ? 'NOOP' : 'APPLIED', phase: 'persisted', accepted: patch.costs.length > 0, applied: patch.costs.length,
          appliedKeys: patch.costs.map(item => item.key), persisted: true, dirty: false,
        }
      },
    },
  }
  return { runtime: createPricingRuntime(host), state, snapshot, reads, commits, revisions, live }
}

test('cost port computes one immutable sid candidate with the independent four-bucket amount', async () => {
  const f = fixture()
  const original = clone(f.snapshot)
  const result = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
  assert.equal(result.completed, true)
  assert.equal(result.backfill.considered, 1)
  assert.equal(result.backfill.priced, 1)
  assert.equal(f.reads.length, 1)
  assert.equal(f.commits.length, 1)
  const request = f.commits[0]
  assert.equal(request.sid, 's-1')
  assert.equal(request.patch.expectedFact, f.snapshot.expectedFact)
  assert.equal(request.patch.generation, 0)
  assert.deepEqual(request.patch.costs.map(item => item.key), ['usage:1'])
  const cost = request.patch.costs[0].cost
  assert.deepEqual(cost.breakdown, { input: '9', output: '36', cacheRead: '0.09', cacheWrite: '0.36' })
  assert.equal(cost.baseTotal, '45.45')
  assert.equal(cost.total, '68.175')
  assert.equal(cost.billableInputTokens, 1000000)
  assert.equal(cost.billableOutputTokens, 2000000)
  assert.deepEqual(f.snapshot, original)
  assert.equal(f.live[0].cost.status, 'unpriced')
  assert.deepEqual(f.revisions, [])
})

test('snapshot currentCosts controls eligibility instead of the resident row cost', async () => {
  const old = calculateCost(values, { ...resolvePricing(identity, normalizePricingState({ overrides: [entry] })), multiplier: '1.5' }, instant)
  const f = fixture({ liveCost: old })
  const result = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
  assert.equal(result.backfill.priced, 1)
  assert.equal(f.commits.length, 1)
  const keep = fixture({ currentCosts: [{ key: 'usage:1', cost: old }], liveCost: calculateCost(values, resolvePricing(identity, createEmptyPricingState()), instant) })
  const kept = await keep.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
  assert.equal(kept.backfill.considered, 0)
  assert.equal(kept.backfill.priced, 0)
  assert.equal(keep.commits.length, 1)
  assert.deepEqual(keep.commits[0].patch.costs, [])
})

test('backfill then temporal use the same private working cost and submit once', async () => {
  const f = fixture({ entry: { ...entry, providerId: 'deepseek', modelId: 'deepseek-v4-flash' }, row: { identity: { ...identity, provider: 'deepseek', requestedModel: 'deepseek-v4-flash', actualModel: 'deepseek-v4-flash' } } })
  const result = await f.runtime.reconcileUsageCosts({ backfill: true, force: true })
  assert.equal(result.backfill.priced, 1)
  assert.equal(result.temporal.reconciled, 0)
  assert.equal(result.temporal.considered, 1)
  assert.equal(f.commits.length, 1)
  assert.equal(f.commits[0].patch.costs.length, 1)
})

for (const code of ['STALE', 'MISSING', 'UNAVAILABLE', 'INVALID', 'FAILED', 'CANCELLED']) {
  test('unaccepted ' + code + ' leaves rows and change counters untouched without retry', async () => {
    const f = fixture({ commit: async () => ({ code, phase: 'validated', accepted: false, applied: 0, appliedKeys: [], persisted: false, dirty: false }) })
    const before = clone(f.snapshot)
    const result = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
    assert.equal(result.completed, false)
    assert.equal(result.backfill.considered, 0)
    assert.equal(result.backfill.priced, 0)
    assert.equal(f.reads.length, 1)
    assert.equal(f.commits.length, 1)
    assert.deepEqual(f.snapshot, before)
    assert.deepEqual(f.revisions, [])
  })
}

test('NOOP completes after storage confirms existing durability without an applied change', async () => {
  const f = fixture({ commit: async () => ({ code: 'NOOP', phase: 'persisted', accepted: false, applied: 0, appliedKeys: [], persisted: true, dirty: false }) })
  const result = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
  assert.equal(result.completed, true)
  assert.equal(result.backfill.considered, 1)
  assert.equal(result.backfill.priced, 0)
  assert.deepEqual(f.revisions, [])
})

for (const receipt of [
  { code: 'NOOP', phase: 'validated', accepted: false, applied: 0, appliedKeys: [], persisted: false, dirty: false },
  { code: 'NOOP', phase: 'persisted', accepted: false, applied: 0, appliedKeys: [], persisted: true, dirty: true },
]) {
  test('unconfirmed or dirty NOOP never completes, persisted=' + receipt.persisted, async () => {
    const f = fixture({ commit: async () => receipt })
    const result = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
    assert.equal(result.completed, false)
    assert.equal(result.backfill.considered, 0)
    assert.equal(f.commits.length, 1)
  })
}

test('unchanged costs confirm outstanding debt on every retry until storage acknowledges recovery', async () => {
  const priced = calculateCost(values, { ...resolvePricing(identity, normalizePricingState({ overrides: [entry] })), multiplier: '1.5' }, instant)
  let failing = true
  const f = fixture({ currentCosts: [{ key: 'usage:1', cost: priced }], commit: async patch => {
    assert.deepEqual(patch.costs, [])
    return { code: failing ? 'DIRTY' : 'NOOP', phase: failing ? 'failed' : 'persisted', accepted: false, applied: 0, appliedKeys: [], persisted: !failing, dirty: failing }
  } })
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
    assert.equal(result.completed, false)
    assert.equal(result.backfill.priced, 0)
    assert.equal(result.ledger.lastFailure.code, 'DIRTY')
  }
  assert.equal(f.commits.length, 3)
  failing = false
  const recovered = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
  assert.equal(recovered.completed, true)
  assert.equal(recovered.backfill.priced, 0)
  assert.equal(f.commits.length, 4)
})

for (const code of ['DIRTY', 'CANCELLED']) {
  test('accepted ' + code + ' counts actual keys but leaves retry ownership with storage', async () => {
    const f = fixture({ commit: async () => ({ code, phase: 'accepted', accepted: true, applied: 1, appliedKeys: ['usage:1'], persisted: false, dirty: true }) })
    const result = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
    assert.equal(result.completed, false)
    assert.equal(result.backfill.considered, 1)
    assert.equal(result.backfill.priced, 1)
    assert.equal(f.reads.length, 1)
    assert.equal(f.commits.length, 1)
    assert.deepEqual(f.revisions, [])
  })
}

test('only storage appliedKeys contribute accepted per-kind counters', async () => {
  const second = { key: 'usage:2', sid: 's-1', wsId: 'display-owner', canonicalWorkspaceId: 'original-owner', time: instant, identity, values, turn: 2, step: 4, seq: 5, ownContextAt: null }
  const f = fixture({ rows: [{ ...second, key: 'usage:1', step: 3, seq: 4 }, second], commit: async () => ({ code: 'APPLIED', phase: 'persisted', accepted: true, applied: 1, appliedKeys: ['usage:2'], persisted: true, dirty: false }) })
  const result = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
  assert.equal(result.backfill.considered, 2)
  assert.equal(result.backfill.priced, 1)
  assert.equal(f.commits[0].patch.costs.length, 2)
})

for (const interruption of ['dispose', 'generation', 'abort']) {
  test(interruption + ' during snapshot await prevents cost submission', async () => {
    const entered = deferred(), release = deferred(), controller = new AbortController()
    const f = fixture({ read: async snapshot => { entered.resolve(); await release.promise; return snapshot } })
    const pending = f.runtime.reconcileUsageCosts({ backfill: true, signal: controller.signal })
    await entered.promise
    if (interruption === 'dispose') f.state.disposed = true
    else if (interruption === 'generation') f.state.aggregationGeneration += 1
    else controller.abort()
    release.resolve()
    const result = await pending
    assert.equal(result.completed, false)
    assert.equal(result.backfill.considered, 0)
    assert.equal(result.backfill.priced, 0)
    assert.equal(f.commits.length, 0)
  })
}

test('already-aborted queued work does not even read a snapshot', async () => {
  const controller = new AbortController()
  controller.abort()
  const f = fixture()
  const result = await f.runtime.reconcileUsageCosts({ backfill: true, signal: controller.signal })
  assert.equal(result.completed, false)
  assert.equal(result.backfill.considered, 0)
  assert.equal(f.reads.length, 0)
  assert.equal(f.commits.length, 0)
})

test('missing snapshot is incomplete and does not synthesize a resident canonical record', async () => {
  const f = fixture({ read: async () => undefined })
  const result = await f.runtime.reconcileUsageCosts({ backfill: true })
  assert.equal(result.completed, false)
  assert.equal(result.backfill.considered, 0)
  assert.equal(f.commits.length, 0)
})

test('cancellation signal is passed into the sole storage commit', async () => {
  const controller = new AbortController()
  const f = fixture({ commit: async (patch, args) => {
    assert.equal(args.signal, controller.signal)
    controller.abort()
    return { code: 'CANCELLED', phase: 'queued', accepted: false, applied: 0, appliedKeys: [], persisted: false, dirty: false, cancelledAt: 'queued' }
  } })
  const result = await f.runtime.reconcileUsageCosts({ backfill: true, signal: controller.signal })
  assert.equal(result.completed, false)
  assert.equal(result.backfill.considered, 0)
  assert.equal(result.backfill.priced, 0)
  assert.equal(f.commits.length, 1)
})

test('all public reconciliation entry points wait behind the same pricing mutation tail', async () => {
  const entered = deferred(), release = deferred()
  const f = fixture({ rows: [], read: async snapshot => { if (f.reads.length === 1) { entered.resolve(); await release.promise } return snapshot } })
  const first = f.runtime.reconcileUsageCosts({ backfill: true })
  await entered.promise
  const backfill = f.runtime.backfillUnpricedCosts()
  const temporal = f.runtime.reconcileTemporalPricing({ force: true })
  await tick()
  assert.equal(f.reads.length, 1)
  release.resolve()
  await Promise.all([first, backfill, temporal])
  assert.equal(f.reads.length, 3)
})


test('a queued configuration update cannot overtake an older prepared cost candidate', async () => {
  const entered = deferred(), release = deferred()
  const f = fixture({ commit: async patch => {
    if (f.commits.length === 1) { entered.resolve(); await release.promise }
    return { code: 'APPLIED', phase: 'persisted', accepted: true, applied: patch.costs.length, appliedKeys: patch.costs.map(item => item.key), persisted: true, dirty: false }
  } })
  const first = f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
  await entered.promise
  const update = f.runtime.updatePricingState({ overrides: [{ ...entry, input: '15' }] }, true)
  await tick()
  assert.equal(f.state.pricingState.overrides[0].input, '9')
  assert.equal(f.commits.length, 1)
  release.resolve()
  await first
  const result = await update
  assert.equal(result.reestimated, true)
  assert.equal(f.commits.length, 2)
  assert.equal(f.commits[0].patch.costs[0].cost.rates.input, '9')
  assert.equal(f.commits[1].patch.costs[0].cost.rates.input, '15')
})

for (const operation of ['update', 'sync']) {
  for (const configFailure of [false, true]) {
    test(operation + ' keeps config persistence separate from accepted ledger DIRTY, configFailure=' + configFailure, async t => {
      if (operation === 'sync') t.mock.method(globalThis, 'fetch', async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ openai: { name: 'OpenAI', models: { 'gpt-5.5': { name: 'GPT-5.5', cost: { input: 5, output: 30 } } } } }) }))
      const f = fixture({ setGlobal: async () => { if (configFailure) throw new Error('fixture-config-write-failure') }, commit: async () => ({ code: 'DIRTY', phase: 'accepted', accepted: true, applied: 1, appliedKeys: ['usage:1'], persisted: false, dirty: true }) })
      const result = operation === 'sync' ? await f.runtime.syncPricing(true) : await f.runtime.updatePricingState({ sync: { autoEnabled: false } }, true)
      assert.equal(result.applied, true)
      assert.equal(result.persisted, !configFailure)
      assert.equal(result.reestimated, false)
      assert.equal(result.backfill.priced, 1)
      assert.equal(f.commits.length, 1)
      assert.equal(Object.hasOwn(result, 'completed'), false)
      assert.equal(Object.hasOwn(result, 'ledger'), false)
      if (configFailure) {
        assert.equal(result.ok, false)
        assert.equal(result.stage, 'pricing')
        assert.equal(result.messageCode, 'persistence-failed')
      } else assert.equal(result.ok, true)
    })
  }
}

test('the pricing mutation tail recovers after a snapshot rejection', async () => {
  let failure = true
  const f = fixture({ rows: [], read: async snapshot => { if (failure) { failure = false; throw new Error('fixture-snapshot-failure') } return snapshot } })
  await assert.rejects(f.runtime.reconcileUsageCosts(), /fixture-snapshot-failure/)
  assert.equal((await f.runtime.reconcileUsageCosts()).completed, true)
})

for (const own of [false, true]) {
  test('temporal stale-instant admission uses frozen ownContextAt, own=' + own, async () => {
    const deep = { provider: 'deepseek', requestedModel: 'deepseek-v4-flash', actualModel: 'deepseek-v4-flash', identityKey: 'deepseek-route', label: 'deepseek' }
    const deepEntry = { providerId: 'deepseek', modelId: 'deepseek-v4-flash', input: '0.22', output: '0.66', cacheRead: '0.007', cacheWrite: '0' }
    const peak = Date.UTC(2026, 7, 17, 2), event = Date.UTC(2026, 7, 17, 10, 30)
    const resolved = { ...resolvePricing(deep, normalizePricingState({ overrides: [deepEntry] })), multiplier: '1.5' }
    const old = calculateCost(values, resolved, peak, 'request-context')
    const f = fixture({ entry: deepEntry, row: { identity: deep, time: event, pricingAt: peak, pricingTimeSource: 'request-context', ownContextAt: own ? peak : null }, currentCosts: [{ key: 'usage:1', cost: old }] })
    f.state.sessionContextTimes.set('s-1', new Map([['context:2:3', own ? event : peak]]))
    const result = await f.runtime.reconcileUsageCosts({ temporal: true })
    assert.equal(result.completed, true)
    assert.equal(f.commits.length, 1)
    if (own) assert.deepEqual(f.commits[0].patch.costs, [])
    if (!own) {
      assert.equal(f.commits[0].patch.costs[0].cost.pricingAt, event)
      assert.equal(f.commits[0].patch.costs[0].cost.pricingTimeSource, 'usage-event')
    }
  })
}

for (const receipt of [
  { code: 'NOOP', phase: 'persisted', accepted: false, applied: 0, appliedKeys: [], persisted: true, dirty: false },
  { code: 'NOOP', phase: 'validated', accepted: false, applied: 0, appliedKeys: [], persisted: false, dirty: false },
  { code: 'NOOP', phase: 'persisted', accepted: false, applied: 0, appliedKeys: [], persisted: true, dirty: true },
  { code: 'DIRTY', phase: 'failed', accepted: false, applied: 0, appliedKeys: [], persisted: false, dirty: true },
]) {
  test('considered unpriced rows need a clean durable NOOP, persisted=' + receipt.persisted + ', dirty=' + receipt.dirty, async () => {
    const unknown = { provider: 'unconfigured', requestedModel: 'opaque', actualModel: 'opaque' }
    const f = fixture({ row: { identity: unknown }, commit: async () => receipt })
    const before = clone(f.snapshot)
    const result = await f.runtime.reconcileUsageCosts({ backfill: true, temporal: false })
    const acknowledged = receipt.code === 'NOOP' && receipt.persisted && !receipt.dirty
    assert.equal(result.backfill.considered, acknowledged ? 1 : 0)
    assert.equal(result.backfill.priced, 0)
    assert.equal(result.completed, acknowledged)
    assert.equal(f.commits.length, 1)
    assert.deepEqual(f.commits[0].patch.costs, [])
    assert.deepEqual(f.snapshot, before)
  })
}

test('equivalent forced temporal cost counts considered after durable NOOP without a cost candidate', async () => {
  const deep = { provider: 'deepseek', requestedModel: 'deepseek-v4-flash', actualModel: 'deepseek-v4-flash' }
  const deepEntry = { providerId: 'deepseek', modelId: 'deepseek-v4-flash', input: '0.22', output: '0.66', cacheRead: '0.007', cacheWrite: '0' }
  const cost = calculateCost(values, { ...resolvePricing(deep, normalizePricingState({ overrides: [deepEntry] })), multiplier: '1.5' }, instant)
  const f = fixture({ entry: deepEntry, row: { identity: deep }, currentCosts: [{ key: 'usage:1', cost }] })
  const result = await f.runtime.reconcileUsageCosts({ force: true })
  assert.equal(result.temporal.considered, 1)
  assert.equal(result.temporal.reconciled, 0)
  assert.equal(result.completed, true)
  assert.deepEqual(f.commits[0].patch.costs, [])
})

for (const interruption of ['dispose', 'generation', 'abort']) {
  test(interruption + ' during cost commit await discards unaccepted considered counts', async () => {
    const entered = deferred(), release = deferred(), controller = new AbortController()
    const f = fixture({ commit: async () => {
      entered.resolve()
      await release.promise
      return { code: interruption === 'abort' ? 'CANCELLED' : 'STALE', phase: 'queued', accepted: false, applied: 0, appliedKeys: [], persisted: false, dirty: false }
    } })
    const before = clone(f.snapshot)
    const pending = f.runtime.reconcileUsageCosts({ backfill: true, signal: controller.signal })
    await entered.promise
    if (interruption === 'dispose') f.state.disposed = true
    else if (interruption === 'generation') f.state.aggregationGeneration += 1
    else controller.abort()
    release.resolve()
    const result = await pending
    assert.equal(result.completed, false)
    assert.equal(result.backfill.considered, 0)
    assert.equal(result.backfill.priced, 0)
    assert.equal(result.temporal.considered, 0)
    assert.equal(result.temporal.reconciled, 0)
    assert.equal(f.commits.length, 1)
    assert.deepEqual(f.snapshot, before)
  })
}

for (const interruption of ['dispose', 'generation', 'abort']) {
  test(interruption + ' after accepted cancellation retains actual considered and changed counts', async () => {
    const entered = deferred(), release = deferred(), controller = new AbortController()
    const f = fixture({ commit: async () => {
      entered.resolve()
      await release.promise
      return { code: 'CANCELLED', phase: 'accepted', accepted: true, applied: 1, appliedKeys: ['usage:1'], persisted: false, dirty: true }
    } })
    const pending = f.runtime.reconcileUsageCosts({ backfill: true, temporal: false, signal: controller.signal })
    await entered.promise
    if (interruption === 'dispose') f.state.disposed = true
    else if (interruption === 'generation') f.state.aggregationGeneration += 1
    else controller.abort()
    release.resolve()
    const result = await pending
    assert.equal(result.completed, false)
    assert.equal(result.backfill.considered, 1)
    assert.equal(result.backfill.priced, 1)
    assert.equal(result.ledger.accepted, 1)
    assert.equal(result.ledger.dirty, 1)
    assert.equal(f.commits.length, 1)
  })
}
