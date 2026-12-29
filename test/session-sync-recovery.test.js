import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { createAggregation } from '../lib/aggregation.js'
import { createLedger } from '../lib/ledger.js'
import { createPricingRuntime } from '../lib/pricing-runtime.js'
import { createSessionSync } from '../lib/session-sync.js'
import { createCostAccumulator, normalizePricingState } from '../lib/pricing.js'

const TOKEN_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning']
const BASE_TIME = Date.parse('2026-10-13T00:00:00Z')
const MODEL = 'deepseek-v4-flash'
function catalog() {
  return [{
    providerId: 'deepseek',
    modelId: MODEL,
    displayName: 'Observed model',
    input: '1',
    output: '2',
    cacheRead: '0.25',
    cacheWrite: '0.5',
  }]
}
function deferred() {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
function routeEvent(time) {
  return { seq: 0, time, type: 'request/context', data: { provider: 'deepseek', model: MODEL } }
}
function turnEnd(time, turn, seq) {
  return { seq, time, type: 'turn/end', data: { turn } }
}
function usage(time, turn, step, input, seq, sid = 's') {
  return { seq, time, type: 'assistant/message', data: { turn, step,
    message: { id: sid + ':' + turn + ':' + step, role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: MODEL } },
    usage: { inputTokens: input, outputTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 1, reasoningTokens: 3 },
  } }
}
// A hand-built host running the real aggregation, ledger, pricing and session-sync
// modules: the observation cut is injected where the Host would expose
// ctx.sessionQuery, and every lease reports its own lifetime.
function makeHost(options) {
  const workspaces = options.workspaces || []
  const sourceCwds = options.sourceCwds || new Map()
  const logs = options.logs || new Map()
  const disk = options.disk || new Map()
  const listeners = new Map()
  const observations = { calls: [], order: [], leases: 0, releases: 0, readCalls: 0 }
  const state = {
    byDay: new Map(), byDayUtc: new Map(), perWorkspace: new Map(), perModel: new Map(), perSession: new Map(),
    usageByStep: new Map(), turnRecords: new Map(), usageByLocalDate: new Map(), usageByUtcDate: new Map(),
    sessionsByLocalDate: new Map(), sessionsByUtcDate: new Map(), rowTouch: new Map(),
    sessionModel: new Map(), sessionContextTimes: new Map(), sessionCount: new Set(), sessionSeq: new Map(),
    wsMeta: new Map(), pathIndex: new Map(), memberOf: new Map(), chains: new Map(),
    totals: { turns: 0, ...Object.fromEntries(TOKEN_KEYS.map((k) => [k, 0])), cost: createCostAccumulator() },
    statsRevision: 0, dataRevision: 0, metadataRevision: 0, scanRevision: 0, pricingRevision: 0,
    statsDirtyScheduled: false, statsDirtyKinds: new Set(), aggregationGeneration: 0, retiredBucketUsed: false,
    pricingState: normalizePricingState({ catalogEntries: catalog(), sync: { autoEnabled: false } }),
    pricingResolutionCache: new Map(), pricingWriteChain: Promise.resolve(), pricingUnit: null,
    holidayCache: new Map(), pricingReady: Promise.resolve(), pricingSyncTimer: null,
    instanceId: 'isolated-observation', statsUpdatedAt: 0, snapshotCache: null, queryCache: new Map(), recordsQueryCache: new Map(),
    scan: { started: false, done: false, scanned: 0, total: 0, failed: 0 },
    ledgerRecords: new Map(), ledgerKeys: new Set(disk.keys()), ledgerRevision: 0,
    ledgerRecordSizes: new Map(), ledgerRecordBytes: 0, ledgerWriteChain: Promise.resolve(), ledgerReady: Promise.resolve(),
    ledgerDirtySessions: new Set(), ledgerDirtyEpochs: new Map(), ledgerWriteFailedSessions: new Set(),
    liveResyncPending: new Set(), liveResyncTriggers: new Map(), liveResyncTimers: new Map(), liveResyncAttempts: new Map(), knownSessionIds: new Set(),
    sync: { sessionsRead: 0, sessionsRestoredFromLedger: 0, sessionsFailed: 0, sessionsSkippedByRevision: 0, sessionsTotal: 0, persistenceSnapshotsAvailable: false, lastCompletedAt: 0, lastErrorAt: 0, lastErrorCode: null, workspaceSyncRuns: 0, workspaceSyncAdded: 0, workspaceSyncRemoved: 0, workspaceSyncDeferred: 0 },
    disposed: false, aliases: {}, reconcileTimer: null, workspaceProbeTimer: null,
    workspaceSyncTimer: null, baselineRetryDelay: 1000,
  }
  function buildLease(sid, eventsFor) {
    let released = false
    let got = false
    observations.leases += 1
    observations.order.push('read')
    return {
      source: 'prepared',
      header: { id: sid, cwd: 'C:/stress' },
      inheritedEventCount: 0,
      cursor: -1,
      get events() {
        if (!got) { got = true; observations.order.push('get') }
        if (eventsFor === null) throw new Error('session cut is unreadable')
        return eventsFor
      },
      retain() { return this },
      [Symbol.dispose]() {
        if (released) return
        released = true
        observations.order.push('release')
        observations.releases += 1
      },
    }
  }
  const sessionQuery = {
    async listSessions() { return Array.from(logs.keys(), (id) => ({ header: { id, cwd: sourceCwds.get(id) || 'C:/stress' } })) },
    async readSession(sid) {
      observations.readCalls += 1
      await yieldLoop()
      return { events: structuredClone(logs.get(sid) || []) }
    },
    async observeSession(sid, options) {
      observations.calls.push({ sid, options })
      await yieldLoop()
      return buildLease(sid, Object.freeze(logs.get(sid) || []))
    },
  }
  const host = { state, services: {}, logs, disk, listeners, observations, workspaces, sourceCwds, root: options.root, makeLease: buildLease,
    ctx: {
      sessionQuery,
      workspaceRegistry: { list: () => workspaces.slice(), ...options.workspaceRegistry },
      on(name, fn) { const list = listeners.get(name) || []; list.push(fn); listeners.set(name, list) },
    },
    markStatsChanged(kind = 'data') {
      state.statsRevision += 1
      if (kind === 'pricing') state.pricingRevision += 1
      else state.dataRevision += 1
      state.snapshotCache = null; state.queryCache.clear(); state.recordsQueryCache.clear()
    },
    commitPendingStats() {}, resetSyncState() {}, beginSync() {}, noteSyncError() {},
    pricingSnapshot: () => ({}), syncSnapshot: () => ({}),
  }
  host.aggregation = createAggregation(host)
  host.ledger = createLedger(host)
  host.pricing = createPricingRuntime(host)
  host.sessionSync = createSessionSync(host)
  state.ledgerUnit = {
    async readRecord(sid) { await yieldLoop(); return structuredClone(disk.get(sid)) },
    async putRecord(table, sid, record) {
      await writeFile(join(options.root, encodeURIComponent(sid) + '.json'), JSON.stringify(record))
      disk.set(sid, structuredClone(record))
    },
  }
  host.close = async () => {
    state.disposed = true
    host.sessionSync.dispose()
    for (const timer of state.liveResyncTimers.values()) clearTimeout(timer)
    for (const key of ['pricingSyncTimer', 'ledgerWriteTimer', 'workspaceSyncTimer', 'reconcileTimer', 'workspaceProbeTimer']) if (state[key]) clearTimeout(state[key])
    await Promise.allSettled(Array.from(state.chains.values()))
    await host.ledger.drainLedgerWrites()
  }
  return host
}
async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'all-usage-recovery-'))
  const host = makeHost({ ...options, root })
  t.after(async () => { await host.close(); await rm(root, { recursive: true, force: true }) })
  return host
}
function addWorkspace(host, id = 'w', path = 'C:/stress') {
  host.workspaces.push({ id, path, title: id })
}
function addSource(host, sid, input, time = BASE_TIME) {
  host.logs.set(sid, [routeEvent(time), usage(time, 1, 1, input, 1, sid), turnEnd(time, 1, 2)])
}
async function settle(host) {
  await Promise.allSettled(Array.from(host.state.chains.values()))
  await host.ledger.drainLedgerWrites()
}
function change(host) {
  for (const fn of host.listeners.get('domain/changed') || []) fn({ domain: 'workspace', table: 'workspaces' })
}
const valuesFor = (input) => ({ input, output: 2, cacheRead: 4, cacheWrite: 1, reasoning: 3 })
const valuesOf = (value) => Object.fromEntries(TOKEN_KEYS.map((key) => [key, value[key]]))
function sumValues(rows) {
  return Object.fromEntries(TOKEN_KEYS.map((key) => [key, rows.reduce((sum, row) => sum + row[key], 0)]))
}
// Expectations come only from the input fixtures, not query/cost/buildLedgerRecord.
// Read every raw cube and the actual JSON written by the durability adapter first.
async function assertFacts(host, expected) {
  const total = sumValues(expected.map((row) => valuesFor(row.input)))
  assert.deepEqual(valuesOf(host.state.totals), total)
  assert.equal(host.state.totals.turns, expected.length)
  assert.equal(host.state.sessionCount.size, new Set(expected.map((row) => row.sid)).size)
  const models = Array.from(host.state.perModel.values())
  assert.deepEqual(sumValues(models), total)
  assert.equal(models.reduce((n, model) => n + model.calls, 0), expected.length)
  for (const wsId of new Set(expected.map((row) => row.wsId || 'w'))) {
    const rows = expected.filter((row) => (row.wsId || 'w') === wsId)
    assert.deepEqual(valuesOf(host.state.perWorkspace.get(wsId)), sumValues(rows.map((row) => valuesFor(row.input))))
  }
  for (const row of expected) {
    const wsId = row.wsId || 'w'
    const digest = host.state.perSession.get(row.sid)
    assert.ok(digest.keys.has(row.sid + ':step:1:1'))
    assert.equal(digest.keys.get(row.sid + ':step:1:1').wsId, wsId)
    assert.deepEqual(sumValues(Array.from(digest.buckets.values(), (bucket) => bucket.values)), valuesFor(row.input))
    assert.equal(Array.from(digest.buckets.values()).reduce((n, bucket) => n + bucket.calls, 0), 1)
    const stored = host.disk.get(row.sid)
    assert.ok(stored, 'durability adapter must acknowledge the record')
    const json = JSON.parse(await readFile(join(host.root, encodeURIComponent(row.sid) + '.json'), 'utf8'))
    assert.deepEqual(json, JSON.parse(JSON.stringify(stored)), 'the durable oracle is the file, not the resident record')
    assert.equal(json.workspaceId, wsId)
    assert.equal(json.sourceCwd, row.cwd || 'C:/stress')
    assert.equal(json.usage.length, 1)
    assert.equal(json.usage[0].key, row.sid + ':step:1:1')
    assert.equal(json.usage[0].workspaceId, wsId)
    assert.equal(json.lastIdentity.provider, 'deepseek')
    assert.equal(json.lastIdentity.actualModel, MODEL)
    assert.deepEqual(json.usage[0].values, valuesFor(row.input))
    assert.equal(json.turns.length, 1)
  }
  for (const utc of [false, true]) {
    const dates = new Map()
    for (const row of expected) {
      const d = new Date(row.time || BASE_TIME)
      const year = utc ? d.getUTCFullYear() : d.getFullYear()
      const month = (utc ? d.getUTCMonth() : d.getMonth()) + 1
      const date = utc ? d.getUTCDate() : d.getDate()
      const key = year + '-' + String(month).padStart(2, '0') + '-' + String(date).padStart(2, '0')
      if (!dates.has(key)) dates.set(key, [])
      dates.get(key).push(row)
    }
    const days = utc ? host.state.byDayUtc : host.state.byDay
    for (const [date, rows] of dates) {
      const day = days.get(date)
      assert.deepEqual(day.tokens, sumValues(rows.map((row) => valuesFor(row.input))))
      assert.equal(day.turns, rows.length)
      assert.deepEqual(sumValues(Array.from(day.byModel.values())), sumValues(rows.map((row) => valuesFor(row.input))))
      for (const wsId of new Set(rows.map((row) => row.wsId || 'w'))) {
        const scoped = rows.filter((row) => (row.wsId || 'w') === wsId)
        assert.deepEqual(valuesOf(day.byWs.get(wsId)), sumValues(scoped.map((row) => valuesFor(row.input))))
        assert.equal(day.perWs.get(wsId), scoped.length)
      }
      const expectedHours = new Map()
      for (const row of rows) {
        const d = new Date(row.time || BASE_TIME)
        if (utc) d.setUTCMinutes(0, 0, 0)
        else d.setMinutes(0, 0, 0)
        const hour = d.getTime()
        if (!expectedHours.has(hour)) expectedHours.set(hour, [])
        expectedHours.get(hour).push(row)
      }
      assert.deepEqual(Array.from(day.queryHours.keys()).sort(), Array.from(expectedHours.keys()).sort())
      for (const [hour, scoped] of expectedHours) {
        const metrics = Array.from(day.queryHours.get(hour).usage.values()).flatMap((workspace) => Array.from(workspace.values()))
        assert.deepEqual(sumValues(metrics), sumValues(scoped.map((row) => valuesFor(row.input))))
        assert.equal(metrics.reduce((n, item) => n + item.calls, 0), scoped.length)
      }
      const hours = Array.from(day.queryHours.values()).flatMap((hour) => Array.from(hour.usage.values()).flatMap((workspace) => Array.from(workspace.values())))
      assert.deepEqual(sumValues(hours), sumValues(rows.map((row) => valuesFor(row.input))))
      assert.equal(hours.reduce((n, hour) => n + hour.calls, 0), rows.length)
    }
  }
}

test('uses explicit membership when workspace environments share a directory', async (t) => {
  const mainDirectory = 'C:/shared'
  const workspaces = [
    { id: 'w-one', defaultEnvironmentId: 'env-one', sessionIds: ['cross-directory'] },
    { id: 'w-two', defaultEnvironmentId: 'env-two', sessionIds: ['same-directory'] },
  ]
  const host = await fixture(t, { workspaces, workspaceRegistry: {
    environments: { mainDirectory: () => mainDirectory },
  } })
  host.sourceCwds.set('cross-directory', 'C:/elsewhere')
  host.sourceCwds.set('same-directory', mainDirectory)
  host.sourceCwds.set('unassigned', mainDirectory)
  addSource(host, 'cross-directory', 7)
  addSource(host, 'same-directory', 11)
  addSource(host, 'unassigned', 101)
  await host.sessionSync.runBaseline()
  await settle(host)
  await assertFacts(host, [
    { sid: 'cross-directory', input: 7, wsId: 'w-one', cwd: 'C:/elsewhere' },
    { sid: 'same-directory', input: 11, wsId: 'w-two', cwd: mainDirectory },
  ])
  assert.equal(host.state.wsMeta.get('w-one').path, mainDirectory)
  assert.equal(host.state.wsMeta.get('w-two').path, mainDirectory)
  assert.equal(host.disk.has('unassigned'), false)
  assert.deepEqual(host.sessionSync.sessionIdsFromRecords(await host.ctx.sessionQuery.listSessions()),
    new Set(['cross-directory', 'same-directory']))
})

test('cold scan includes nested delegates without using cwd or ordinary fork lineage', async (t) => {
  const mainDirectory = 'C:/shared'
  const host = await fixture(t, {
    workspaces: [
      { id: 'w-parent', defaultEnvironmentId: 'p', sessionIds: ['parent'] },
      { id: 'w-other', defaultEnvironmentId: 'o', sessionIds: ['other', 'attached-child'] },
    ],
    workspaceRegistry: { environments: { mainDirectory: () => mainDirectory } },
  })
  const links = {
    grandchild: { origin: 'subagent', parentSession: 'child' },
    child: { origin: 'subagent', parentSession: 'parent' },
    'attached-child': { origin: 'subagent', parentSession: 'other' },
    'ordinary-fork': { parentSession: 'parent' },
    side: { origin: 'side', parentSession: 'parent' },
    'cycle-a': { origin: 'subagent', parentSession: 'cycle-b' },
    'cycle-b': { origin: 'subagent', parentSession: 'cycle-a' },
  }
  const list = host.ctx.sessionQuery.listSessions
  host.ctx.sessionQuery.listSessions = async () => (await list()).map(({ header }) => ({ header: { ...header, ...links[header.id] } }))
  // Newest-first enumeration, including a descendant before its parent.
  for (const [sid, input] of [['grandchild', 5], ['child', 7], ['parent', 11], ['other', 13], ['attached-child', 17], ['ordinary-fork', 101], ['side', 103], ['cycle-a', 107], ['cycle-b', 109]]) {
    addSource(host, sid, input)
  }
  await host.sessionSync.runBaseline()
  await settle(host)
  const expected = [
    { sid: 'parent', input: 11, wsId: 'w-parent' },
    { sid: 'child', input: 7, wsId: 'w-parent' },
    { sid: 'grandchild', input: 5, wsId: 'w-parent' },
    { sid: 'other', input: 13, wsId: 'w-other' },
    { sid: 'attached-child', input: 17, wsId: 'w-other' },
  ]
  await assertFacts(host, expected)
  assert.deepEqual(host.sessionSync.sessionIdsFromRecords(await list().then(records => records.map(({ header }) => ({ header: { ...header, ...links[header.id] } })))), new Set(expected.map(row => row.sid)))
  for (const [sid, input, calls] of [['parent', 23, 3], ['child', 12, 2], ['grandchild', 5, 1], ['other', 30, 2], ['ordinary-fork', 0, 0]]) {
    const result = host.aggregation.querySessionUsage(sid)
    assert.equal(result.totals.input, input, sid)
    assert.equal(result.totals.calls, calls, sid)
    assert.equal(result.perModel.reduce((sum, row) => sum + row.input, 0), input, sid)
  }
})

test('cancels an outstanding baseline retry when the plugin is disposed', async (t) => {
  const host = await fixture(t)
  host.sessionSync.scheduleBaselineRetry()
  assert.equal(host.state.baselineRetryScheduled, true)
  await host.close()
  await yieldLoop()
  assert.equal(host.state.baselineRetryScheduled, false)
  assert.equal(host.state.scan.started, false)
})

test('workspace discovery retries a single or repeated list failure with empty and nonempty baselines', async (t) => {
  for (const initial of [0, 3]) for (const failures of [1, 3]) await t.test(initial + '/' + failures, async (t) => {
    const host = await fixture(t)
    const expected = []
    if (initial) {
      addWorkspace(host, 'old', 'C:/old')
      host.sourceCwds.set('old-session', 'C:/old')
      addSource(host, 'old-session', initial)
      expected.push({ sid: 'old-session', input: initial, wsId: 'old', cwd: 'C:/old' })
    }
    await host.sessionSync.runBaseline()
    addWorkspace(host)
    addSource(host, 'added', 9)
    const list = host.ctx.sessionQuery.listSessions
    let attempts = 0
    host.ctx.sessionQuery.listSessions = async () => {
      if (attempts++ < failures) throw new Error('controlled list failure')
      return list()
    }
    for (let i = 0; i <= failures; i += 1) await host.sessionSync.synchronizeWorkspaceRegistry()
    await settle(host)
    expected.push({ sid: 'added', input: 9 })
    await assertFacts(host, expected)
    const calls = host.observations.calls.length
    const registry = host.ctx.workspaceRegistry.list
    let registryReads = 0
    host.ctx.workspaceRegistry.list = () => { registryReads += 1; return registry() }
    host.workspaces[host.workspaces.length - 1].title = 'Title only'
    await host.sessionSync.synchronizeWorkspaceRegistry()
    await settle(host)
    assert.equal(host.observations.calls.length, calls, 'no-debt metadata probes never rescan')
    assert.equal(registryReads, 1, 'a no-debt probe only observes the registry once')
    await assertFacts(host, expected)
  })
})

test('non-array listings retain debt; successful empty listings settle it without repeated I/O', async (t) => {
  const host = await fixture(t)
  await host.sessionSync.runBaseline()
  addWorkspace(host)
  const list = host.ctx.sessionQuery.listSessions
  let calls = 0
  host.ctx.sessionQuery.listSessions = async () => { calls += 1; return null }
  await host.sessionSync.synchronizeWorkspaceRegistry()
  addSource(host, 'added', 9)
  host.ctx.sessionQuery.listSessions = async () => { calls += 1; return list() }
  await host.sessionSync.synchronizeWorkspaceRegistry()
  await settle(host)
  await assertFacts(host, [{ sid: 'added', input: 9 }])
  addWorkspace(host, 'empty', 'C:/empty')
  await host.sessionSync.synchronizeWorkspaceRegistry()
  const settled = calls
  await host.sessionSync.synchronizeWorkspaceRegistry()
  assert.equal(calls, settled, 'a successful empty candidate list clears only that discovery obligation')
})

test('accepted sid read failure retries from probe or reconcile even when seq is already present', async (t) => {
  for (const trigger of ['probe', 'reconcile']) await t.test(trigger, async (t) => {
    const host = await fixture(t)
    await host.sessionSync.runBaseline()
    addWorkspace(host)
    addSource(host, 'added', 9)
    const observe = host.ctx.sessionQuery.observeSession
    let fail = true
    host.ctx.sessionQuery.observeSession = async (...args) => {
      if (fail) { fail = false; throw new Error('controlled sid read failure') }
      return observe(...args)
    }
    await host.sessionSync.synchronizeWorkspaceRegistry()
    await settle(host)
    assert.equal(host.state.totals.input, 0)
    assert.equal(host.state.sessionSeq.get('added'), -1)
    // A known sequence is not proof that this accepted source read completed.
    host.state.sessionSeq.set('added', 99)
    if (trigger === 'probe') await host.sessionSync.synchronizeWorkspaceRegistry()
    else await host.sessionSync.reconcileSessions()
    await settle(host)
    await assertFacts(host, [{ sid: 'added', input: 9 }])
  })
})

test('an old ledger fallback after a failed read still retries the changed source', async (t) => {
  const host = await fixture(t)
  addWorkspace(host)
  const previous = [routeEvent(BASE_TIME), usage(BASE_TIME, 1, 1, 3, 1, 'added'), turnEnd(BASE_TIME, 1, 2)]
  const record = host.ledger.buildLedgerRecord({ id: 'added', header: { cwd: 'C:/stress' }, events: previous }, 'w', 'scan')
  host.ledger.replaceLedgerRecord(record)
  await host.ledger.persistLedgerRecord(record)
  addSource(host, 'added', 12)
  const observe = host.ctx.sessionQuery.observeSession
  let fail = true
  host.ctx.sessionQuery.observeSession = async (...args) => { if (fail) { fail = false; throw new Error('one read failure') }; return observe(...args) }
  await host.sessionSync.runBaseline()
  assert.equal(host.state.totals.input, 3)
  assert.equal(host.disk.get('added').usage[0].values.input, 3)
  await host.sessionSync.synchronizeWorkspaceRegistry()
  await settle(host)
  await assertFacts(host, [{ sid: 'added', input: 12 }])
})

test('a slow sid never blocks accepting and persisting another sid', async (t) => {
  const host = await fixture(t)
  await host.sessionSync.runBaseline()
  addWorkspace(host)
  addSource(host, 'slow', 3)
  addSource(host, 'fast', 9)
  const gate = deferred()
  const entered = deferred()
  const observe = host.ctx.sessionQuery.observeSession
  host.ctx.sessionQuery.observeSession = async (sid, options) => { if (sid === 'slow') { entered.resolve(); await gate.promise }; return observe(sid, options) }
  await host.sessionSync.synchronizeWorkspaceRegistry()
  await entered.promise
  await host.state.chains.get('fast')
  await host.ledger.drainLedgerWrites()
  assert.equal(host.state.totals.input, 9)
  assert.equal(host.disk.get('fast').usage[0].values.input, 9)
  assert.equal(host.disk.has('slow'), false)
  gate.resolve()
  await settle(host)
  await assertFacts(host, [{ sid: 'slow', input: 3 }, { sid: 'fast', input: 9 }])
})

test('deletion and same-ID re-add during a list await cannot consume the new epoch', async (t) => {
  const host = await fixture(t)
  await host.sessionSync.runBaseline()
  addWorkspace(host)
  addSource(host, 'added', 9)
  const gate = deferred()
  const entered = deferred()
  const list = host.ctx.sessionQuery.listSessions
  host.ctx.sessionQuery.listSessions = async () => { entered.resolve(); await gate.promise; return list() }
  const old = host.sessionSync.synchronizeWorkspaceRegistry()
  await entered.promise
  host.workspaces.length = 0
  change(host)
  addWorkspace(host)
  change(host)
  gate.resolve()
  await old
  await settle(host)
  assert.equal(host.state.totals.input, 0)
  assert.equal(host.disk.size, 0)
  host.ctx.sessionQuery.listSessions = list
  await host.sessionSync.synchronizeWorkspaceRegistry()
  await settle(host)
  await assertFacts(host, [{ sid: 'added', input: 9 }])
})

test('old sid reads are fenced after deletion, generation change, or dispose', async (t) => {
  for (const mutation of ['delete', 're-add', 'generation', 'dispose']) await t.test(mutation, async (t) => {
    const host = await fixture(t)
    await host.sessionSync.runBaseline()
    addWorkspace(host)
    addSource(host, 'added', 9)
    const gate = deferred()
    const entered = deferred()
    const observe = host.ctx.sessionQuery.observeSession
    host.ctx.sessionQuery.observeSession = async (...args) => { entered.resolve(); await gate.promise; return observe(...args) }
    await host.sessionSync.synchronizeWorkspaceRegistry()
    await entered.promise
    if (mutation === 'delete' || mutation === 're-add') { host.workspaces.length = 0; change(host) }
    if (mutation === 're-add') { addWorkspace(host); change(host) }
    if (mutation === 'generation') host.aggregation.resetAggregationState()
    if (mutation === 'dispose') host.state.disposed = true
    gate.resolve()
    await settle(host)
    assert.equal(host.state.totals.input, 0)
    assert.equal(host.disk.size, 0)
    assert.equal(host.observations.leases, host.observations.releases)
    if (mutation === 're-add') {
      host.ctx.sessionQuery.observeSession = observe
      await host.sessionSync.synchronizeWorkspaceRegistry()
      await settle(host)
      await assertFacts(host, [{ sid: 'added', input: 9 }])
    }
  })
})

test('registry refresh failure after await leaves discovery debt for the next probe', async (t) => {
  const host = await fixture(t)
  await host.sessionSync.runBaseline()
  addWorkspace(host)
  addSource(host, 'added', 9)
  const registry = host.ctx.workspaceRegistry.list
  let calls = 0
  host.ctx.workspaceRegistry.list = () => { if (++calls === 2) throw new Error('registry refresh unavailable'); return registry() }
  await assert.rejects(host.sessionSync.synchronizeWorkspaceRegistry(), /registry refresh unavailable/)
  host.ctx.workspaceRegistry.list = registry
  await host.sessionSync.synchronizeWorkspaceRegistry()
  await settle(host)
  await assertFacts(host, [{ sid: 'added', input: 9 }])
})

test('new instances reconstruct outstanding list and sid debts from registry and source', async (t) => {
  for (const fault of ['list', 'sid']) await t.test(fault, async (t) => {
    const first = await fixture(t)
    await first.sessionSync.runBaseline()
    addWorkspace(first)
    addSource(first, 'added', 9)
    if (fault === 'list') first.ctx.sessionQuery.listSessions = async () => { throw new Error('list down') }
    else first.ctx.sessionQuery.observeSession = async () => { throw new Error('sid down') }
    await first.sessionSync.synchronizeWorkspaceRegistry()
    await settle(first)
    assert.equal(first.state.totals.input, 0)
    await first.close()
    const reopened = await fixture(t, { workspaces: structuredClone(first.workspaces), logs: structuredClone(first.logs), disk: structuredClone(first.disk) })
    await reopened.sessionSync.runBaseline()
    await assertFacts(reopened, [{ sid: 'added', input: 9 }])
  })
})

test('live-before-scan, scan-before-live, overlap and same-key corrections do not duplicate contributions', async (t) => {
  for (const order of ['live-first', 'scan-first', 'overlap']) await t.test(order, async (t) => {
    const host = await fixture(t)
    await host.sessionSync.runBaseline()
    addWorkspace(host)
    addSource(host, 'added', 9)
    const session = { id: 'added', header: { cwd: 'C:/stress' }, events: host.logs.get('added') }
    const event = host.logs.get('added')[1]
    // Install membership through a failed discovery. Source history is still owed.
    const list = host.ctx.sessionQuery.listSessions
    host.ctx.sessionQuery.listSessions = async () => { throw new Error('first listing fails') }
    await host.sessionSync.synchronizeWorkspaceRegistry()
    host.ctx.sessionQuery.listSessions = list
    const emit = (frame) => { for (const fn of host.listeners.get('session/event') || []) fn(session, frame) }
    if (order === 'live-first') { emit(event); await settle(host) }
    const sync = host.sessionSync.synchronizeWorkspaceRegistry()
    if (order === 'overlap') emit(event)
    await sync
    await settle(host)
    if (order === 'scan-first') emit(event)
    emit(event)
    await settle(host)
    // Explicit flush preserves source header and exercises the canonical queue.
    for (const fn of host.listeners.get('session/flush') || []) await fn(session)
    await settle(host)
    await assertFacts(host, [{ sid: 'added', input: 9 }])
    const correction = usage(BASE_TIME, 1, 1, 12, 3, 'added')
    session.events = [...session.events, correction]
    host.logs.set('added', session.events)
    emit(correction)
    for (const fn of host.listeners.get('session/flush') || []) await fn(session)
    await settle(host)
    await assertFacts(host, [{ sid: 'added', input: 12 }])
  })
})

test('a candidate rejected before enqueue keeps the workspace listing obligation', async (t) => {
  const host = await fixture(t)
  await host.sessionSync.runBaseline()
  addWorkspace(host)
  addSource(host, 'added', 9)
  const list = host.ctx.sessionQuery.listSessions
  host.ctx.sessionQuery.listSessions = async () => [{ header: { id: '', cwd: 'C:/stress' } }]
  await host.sessionSync.synchronizeWorkspaceRegistry()
  await settle(host)
  assert.equal(host.observations.calls.length, 0)
  host.ctx.sessionQuery.listSessions = list
  await host.sessionSync.synchronizeWorkspaceRegistry()
  await settle(host)
  await assertFacts(host, [{ sid: 'added', input: 9 }])
})

test('accepted null and malformed snapshots remain retryable instead of resolving as success', async (t) => {
  for (const snapshot of [null, { events: null }]) await t.test(String(snapshot), async (t) => {
    const host = await fixture(t)
    await host.sessionSync.runBaseline()
    addWorkspace(host)
    addSource(host, 'added', 9)
    const observe = host.ctx.sessionQuery.observeSession
    host.ctx.sessionQuery.observeSession = async () => snapshot
    await host.sessionSync.synchronizeWorkspaceRegistry()
    await settle(host)
    assert.equal(host.state.totals.input, 0)
    host.ctx.sessionQuery.observeSession = observe
    await host.sessionSync.synchronizeWorkspaceRegistry()
    await settle(host)
    await assertFacts(host, [{ sid: 'added', input: 9 }])
  })
})

test('recovery preserves exact local and UTC day/hour ownership across midnight boundaries', async (t) => {
  const host = await fixture(t)
  await host.sessionSync.runBaseline()
  addWorkspace(host)
  const localMidnight = new Date(2026, 9, 13).getTime()
  const times = [BASE_TIME - 1, BASE_TIME, localMidnight - 1, localMidnight]
  const expected = times.map((time, i) => ({ sid: 'boundary-' + i, input: i + 1, time }))
  for (const row of expected) addSource(host, row.sid, row.input, row.time)
  await host.sessionSync.synchronizeWorkspaceRegistry()
  await settle(host)
  await assertFacts(host, expected)
})
