import assert from 'node:assert/strict'
import { request } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const RUNTIME_ROOT = process.env.DSH_RUNTIME_ROOT || 'F:\\dsh-web\\runtime'
const requestedRuntimeVersion = process.env.DSH_RUNTIME_VERSION
const RUNTIME_VERSIONS = requestedRuntimeVersion ? [requestedRuntimeVersion] : ['0.2.0-rc.2', '0.1.7-rc.2', '0.1.5-rc.1', '0.1.1-rc.2', '0.1.1-rc.1']
const REQUIRE_RUNTIME_SMOKE = process.env.DSH_REQUIRE_RUNTIME_SMOKE === '1'
// Each DSH runtime pins its own Cordis/loader/timer line; an unknown runtime
// falls back to any installed version so a new release still gets smoke-tested.
// `settings` names the file-backed settings provider a runtime ships, when it
// ships one. 0.1.5 and earlier ship @deepseek-ai/dsh-settings-file; 0.1.7 replaced
// it with an abstract settings seam that no runtime package instantiates, so the
// smoke runs without a settings service there — all-usage treats the settings
// service as optional, and the smoke asserts exactly that.
const FILE_SETTINGS = { package: '@deepseek-ai/dsh-settings-file', provider: 'FileSettingsProvider' }
const RUNTIME_PROFILES = {
  '0.1.1-rc.1': { cordis: '4.0.1', loader: '1.0.2', timer: '1.1.3', settings: FILE_SETTINGS, ledgerLayout: 'whole-unit' },
  '0.1.1-rc.2': { cordis: '4.0.1', loader: '1.0.2', timer: '1.1.3', settings: FILE_SETTINGS, ledgerLayout: 'whole-unit' },
  '0.1.5-rc.1': { cordis: '4.0.2', loader: '1.0.3', timer: '1.1.4', settings: FILE_SETTINGS, ledgerLayout: 'per-record' },
  '0.1.5-rc.2': { cordis: '4.0.2', loader: '1.0.3', timer: '1.1.4', settings: FILE_SETTINGS, ledgerLayout: 'per-record' },
  '0.1.7-rc.2': { cordis: '4.0.4', loader: '1.0.5', timer: '1.1.6', settings: null, ledgerLayout: 'per-record' },
  // 0.2.0 keeps the 0.1.7 Cordis line and the abstract settings seam.
  '0.2.0-rc.2': { cordis: '4.0.4', loader: '1.0.5', timer: '1.1.6', settings: null, ledgerLayout: 'per-record' },
  // 0.2.1-alpha.2 moves the Cordis/loader/timer line and keeps the abstract settings seam.
  '0.2.1-alpha.2': { cordis: '4.0.5-alpha.1', loader: '1.0.6-alpha.1', timer: '1.1.7-alpha.1', settings: null, ledgerLayout: 'per-record' },
  // 0.2.1-rc.1 promotes that same Cordis line to stable (4.0.5 / 1.0.6 / 1.1.7)
  // and keeps the abstract settings seam.
  '0.2.1-rc.1': { cordis: '4.0.5', loader: '1.0.6', timer: '1.1.7', settings: null, ledgerLayout: 'per-record' },
  // 0.2.1-rc.2 keeps that Cordis line and the abstract settings seam.
  '0.2.1-rc.2': { cordis: '4.0.5', loader: '1.0.6', timer: '1.1.7', settings: null, ledgerLayout: 'per-record' },
  // 0.2.2-alpha.3 moves that Cordis line to its own prerelease
  // (4.0.6-alpha.2 / 1.0.7-alpha.2 / 1.1.8-alpha.2).
  '0.2.2-alpha.3': { cordis: '4.0.6-alpha.2', loader: '1.0.7-alpha.2', timer: '1.1.8-alpha.2', settings: null, ledgerLayout: 'per-record' },
  // 0.2.2-rc.1 promotes the next Cordis line to stable (4.1.0 / 1.1.0 / 1.2.0).
  '0.2.2-rc.1': { cordis: '4.1.0', loader: '1.1.0', timer: '1.2.0', settings: null, ledgerLayout: 'per-record' },
  // 0.2.2-rc.2 keeps that Cordis line and the abstract settings seam.
  '0.2.2-rc.2': { cordis: '4.1.0', loader: '1.1.0', timer: '1.2.0', settings: null, ledgerLayout: 'per-record' },
  '0.2.2-rc.5': { cordis: '4.1.0', loader: '1.1.0', timer: '1.2.0', settings: null, ledgerLayout: 'per-record' },
  // 0.3.0 splits Session into library/store/data provider plugins and
  // moves session queries onto the projection registry.
  '0.3.0-rc.1': { cordis: '4.2.0', loader: '1.2.0', timer: '1.3.0', settings: null, ledgerLayout: 'per-record', splitSessionServices: true },
  '0.3.0-rc.2': { cordis: '4.2.0', loader: '1.2.0', timer: '1.3.0', settings: null, ledgerLayout: 'per-record', splitSessionServices: true },
  '0.3.0-rc.3': { cordis: '4.2.1', loader: '1.2.1', timer: '1.3.1', settings: null, ledgerLayout: 'per-record', splitSessionServices: true },
  '0.3.0-rc.4': { cordis: '4.2.1', loader: '1.2.1', timer: '1.3.1', settings: null, ledgerLayout: 'per-record', splitSessionServices: true },
}
// DSH 0.1.5 replaced the whole-unit JSON store with a per-record one: a legacy
// runtime keeps one document per shard table (<storages>/all_usage_ledger_NN.json,
// its sessions keyed by session id), while 0.1.5+ keeps one document per session
// under a shard directory (<storages>/all_usage_ledger_NN/sessions/<session>.json).
// A version outside the table follows the current layout.
const PER_RECORD_LAYOUT = 'per-record'
const WHOLE_UNIT_LAYOUT = 'whole-unit'
function ledgerLayoutOf(version) {
  const profile = RUNTIME_PROFILES[version]
  return profile !== undefined && profile.ledgerLayout !== undefined ? profile.ledgerLayout : PER_RECORD_LAYOUT
}

async function findPackage(packageName, version) {
  const pnpmRoot = join(RUNTIME_ROOT, 'node_modules', '.pnpm')
  const segments = packageName.split('/')
  const directPackageDir = join(RUNTIME_ROOT, 'node_modules', ...segments)
  try {
    const metadata = JSON.parse(await readFile(join(directPackageDir, 'package.json'), 'utf8'))
    if (metadata.name === packageName && (version === undefined || metadata.version === version)) return directPackageDir
  } catch (error) {
    // CI may use a flat npm-installed runtime instead of pnpm's virtual store.
  }
  let entries
  try {
    entries = await readdir(pnpmRoot)
  } catch (error) {
    return null
  }
  for (const entry of entries) {
    const packageDir = join(pnpmRoot, entry, 'node_modules', ...segments)
    try {
      const metadata = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'))
      if (metadata.name === packageName && (version === undefined || metadata.version === version)) return packageDir
    } catch (error) {
      // A pnpm store entry may be a partial or platform-incompatible package.
    }
  }
  return null
}

async function locateRuntime(version) {
  const profile = RUNTIME_PROFILES[version] || {}
  const required = {
    cordis: ['@deepseek-ai/cordis', profile.cordis],
    loader: ['@deepseek-ai/cordis-plugin-loader', profile.loader],
    timer: ['@deepseek-ai/cordis-plugin-timer', profile.timer],
    session: ['@deepseek-ai/dsh-session', version],
    sessionQuery: ['@deepseek-ai/dsh-session-query', version],
    sessionPersistenceJsonl: ['@deepseek-ai/dsh-session-persistence-jsonl', version],
    storage: ['@deepseek-ai/dsh-storage', version],
    storageJson: ['@deepseek-ai/dsh-storage-json', version],
    storageDomain: ['@deepseek-ai/dsh-storage-domain', version],
    workspace: ['@deepseek-ai/dsh-workspace', version],
    webServer: ['@deepseek-ai/dsh-host-webserver', version],
  }
  if (profile.settings !== null && profile.settings !== undefined) required.settings = [profile.settings.package, version]
  if (profile.splitSessionServices) {
    required.sessionStore = ['@deepseek-ai/dsh-session-store', version]
    required.sessionDataPersisted = ['@deepseek-ai/dsh-session-data-persisted', version]
    required.sessionProjection = ['@deepseek-ai/dsh-session-projection', version]
    required.clientConnection = ['@deepseek-ai/dsh-client-connection', version]
  }
  const entries = Object.fromEntries(await Promise.all(Object.entries(required).map(async ([key, [name, packageVersion]]) => [key, await findPackage(name, packageVersion)])))
  const missing = Object.entries(entries).filter(([, value]) => value === null).map(([key]) => key)
  const resolved = { version, entries, settings: profile.settings ?? null, splitSessionServices: profile.splitSessionServices === true }
  return missing.length === 0 ? resolved : { ...resolved, missing }
}

async function importEntry(packageDir, relativePath = 'lib/index.js') {
  return import(pathToFileURL(join(packageDir, relativePath)).href)
}

// DSH 0.1.5 replaced the Session `events` getter with `snapshotEvents()`.
function readSessionEvents(session) {
  if (session === null || session === undefined) return []
  if (Array.isArray(session.events)) return session.events
  if (typeof session.snapshotEvents === 'function') {
    const snapshot = session.snapshotEvents()
    if (Array.isArray(snapshot)) return snapshot
  }
  return []
}

// The ledger write is debounced and asynchronous, so poll the shard files until
// the flushed session row lands instead of racing the writer. The layout follows
// the runtime: 0.1.1 keeps one whole-unit document per shard table
// (<storages>/all_usage_ledger_NN.json, its sessions keyed by session id), while
// 0.1.5+ keeps one document per session under its shard directory
// (<storages>/all_usage_ledger_NN/sessions/<id>.json, wrapped in `record`).
async function waitForLedgerRecord(scratch, sessionId, ledgerLayout, attempts = 80) {
  const dir = join(scratch, 'storages')
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let units = []
    try { units = await readdir(dir) } catch (error) { units = [] }
    for (const unit of units) {
      if (ledgerLayout === WHOLE_UNIT_LAYOUT) {
        if (!/^all_usage_ledger_\d{2}\.json$/.test(unit)) continue
        try {
          const document = JSON.parse(await readFile(join(dir, unit), 'utf8'))
          const row = document && document.tables && document.tables.sessions && document.tables.sessions[sessionId]
          if (row !== undefined && row !== null) return row
        } catch (error) { /* whole-unit shard still being written */ }
      } else {
        if (!/^all_usage_ledger_\d{2}$/.test(unit)) continue
        try {
          const text = await readFile(join(dir, unit, 'sessions', sessionId + '.json'), 'utf8')
          const document = JSON.parse(text)
          if (document !== null && typeof document === "object" && document.record !== undefined) return document.record
        } catch (error) { /* record not written yet */ }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return null
}

function hookCount(ctx, name) {
  const hooks = ctx.events && ctx.events._hooks && ctx.events._hooks[name]
  return Array.isArray(hooks) ? hooks.length : 0
}

function requestJson(url) {
  return new Promise((resolve, reject) => {
    const requestUrl = new URL(url)
    const req = request({ hostname: requestUrl.hostname, port: requestUrl.port, path: requestUrl.pathname + requestUrl.search, method: 'GET', headers: { accept: 'application/json' } }, (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { text += chunk })
      response.on('end', () => {
        try { resolve({ status: response.statusCode, body: JSON.parse(text) }) }
        catch (error) { reject(error) }
      })
    })
    req.on('error', reject)
    req.end()
  })
}

async function waitForSnapshot(webServer, predicate = (body) => body && body.scan && body.scan.done === true) {
  const address = webServer.server && webServer.server.address()
  const port = address && typeof address === 'object' ? address.port : webServer.port
  if (!Number.isInteger(port) || port < 1) throw new Error('real webServer did not expose a listening port')
  const url = 'http://127.0.0.1:' + String(port) + '/api/all-usage'
  let last
  for (let attempt = 0; attempt < 80; attempt += 1) {
    let response
    try {
      response = await requestJson(url)
    } catch (error) {
      if (attempt === 79) throw error
      await new Promise((resolve) => setTimeout(resolve, 25))
      continue
    }
    last = response.body
    if (response.status === 200 && predicate(last)) return { response, body: last }
    await new Promise((resolve) => setImmediate(resolve))
  }
  return { response: null, body: last }
}

async function runRuntimeSmoke(runtime) {
  const modules = {}
  for (const [key, packageDir] of Object.entries(runtime.entries)) modules[key] = await importEntry(packageDir)
  const localPlugin = await import(pathToFileURL(join(REPO_ROOT, 'lib', 'index.js')).href)
  assert.ok(Array.isArray(localPlugin.inject) && localPlugin.inject.includes('webServer'), 'the Host must require webServer before apply')
  const root = new modules.cordis.Context()
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-all-usage-runtime-' + runtime.version.replaceAll('.', '-') + '-'))
  const allUsageName = pathToFileURL(join(REPO_ROOT, 'lib', 'index.js')).href
  let allUsageId
  let sessionData
  try {
    await root.plugin(modules.loader.default || modules.loader)
    allUsageId = await root.loader.create({ id: 'all-usage', name: allUsageName })

    // all-usage is created before its required services; load the real services
    // on the ancestor Context, matching the DSH Web profile's service topology.
    await root.plugin(modules.timer.default || modules.timer)
    if (runtime.splitSessionServices) await root.plugin(modules.sessionStore.default || modules.sessionStore)
    else await root.plugin(modules.session.SessionStore)
    await root.plugin(modules.storage.default || modules.storage)
    await root.plugin(modules.storageJson, { root: join(scratch, 'storages') })
    await root.plugin(modules.storageDomain, { backend: 'json' })
    // This smoke covers host/storage lifecycle; price scheduling has dedicated tests.
    // Persist the opt-out before webServer satisfies the plugin's final dependency.
    const pricingSeed = await root.get('storage').backend.get('json').kv.open({ name: 'all_usage_pricing', version: 0, tables: [], hasGlobal: true })
    await pricingSeed.setGlobal({ pricing: { sync: { autoEnabled: false } } })
    await pricingSeed.close()
    await root.plugin(modules.sessionPersistenceJsonl.default || modules.sessionPersistenceJsonl, {
      root: join(scratch, 'sessions'),
      compression: 'none',
      packChunks: false,
    })
    if (runtime.splitSessionServices) {
      await root.plugin(modules.sessionDataPersisted.default || modules.sessionDataPersisted)
      await root.plugin(modules.sessionProjection.default || modules.sessionProjection)
    }
    await root.plugin(modules.workspace.default || modules.workspace)
    const workspace = await root.get('workspaceRegistry').create(scratch, 'Runtime Smoke')
    await root.plugin(modules.sessionQuery.default || modules.sessionQuery)
    await root.plugin(modules.webServer.default || modules.webServer, { host: '127.0.0.1', port: 0 })
    if (runtime.splitSessionServices) {
      // rc.2 WebServer defaults every plugin route to authenticated access.
      // Use the real Connection host/source fence and a test-only credential
      // provider that admits an in-process owner Peer, not an anonymous bypass.
      await root.plugin(modules.clientConnection.default || modules.clientConnection, { trustedHosts: [] })
    }
    await root.loader.await()
    if (runtime.splitSessionServices) {
      const connection = root.get('connection')
      const testPeer = connection.createPeer({ principal: { kind: 'owner' } })
      connection.authentication.register({ authenticate: () => testPeer })
    }

    const webServer = root.get('webServer')
    assert.equal(root.get('timer').constructor.name, 'TimerService')
    assert.equal(root.get('sessionPersistence').constructor.name, 'JsonlSessionPersistence')
    assert.equal(root.get('storage').constructor.name, 'Storage')
    assert.equal(root.get('workspaceRegistry').constructor.name, 'WorkspaceRegistry')
    assert.equal(root.get('sessionQuery').constructor.name, 'SessionQueryEngine')
    assert.equal(webServer.constructor.name, 'WebServer')
    // The plugin owns exactly one prefix route. An exact route would be matched
    // before the host's /api admission route and reopen the remote-access bypass.
    const pluginPrefix = '/api/all-usage'
    assert.equal(webServer.prefixes.has(pluginPrefix), true, 'real webServer must register the usage prefix')
    assert.equal(webServer.exact.has(pluginPrefix), false, 'the usage surface must not register an exact route')
    const eventHooksAfterLoad = {
      event: hookCount(root, 'session/event'),
      flush: hookCount(root, 'session/flush'),
      disposed: hookCount(root, 'session/disposed'),
    }
    assert.ok(eventHooksAfterLoad.event >= 1)
    assert.ok(eventHooksAfterLoad.flush >= 1)
    assert.ok(eventHooksAfterLoad.disposed >= 1)

    // Settings is optional to all-usage and appears after the plugin has already started.
    if (runtime.settings !== null) {
      await root.plugin(modules.settings.default || modules.settings, {
        path: join(scratch, 'settings.yaml'),
        dshHome: scratch,
        watch: false,
      })
      await root.loader.await()
      assert.equal(root.get('settings').constructor.name, runtime.settings.provider)
    } else {
      // 0.1.7 ships no settings provider: the plugin must stay healthy without one.
      assert.equal(root.get('settings'), undefined)
    }
    const fetched = await waitForSnapshot(webServer)
    assert.ok(fetched.response)
    assert.equal(fetched.response.status, 200)
    assert.equal(fetched.body.scan.done, true)
    assert.equal(fetched.body.totals.input, 0)
    // The revision signal must come from the real persistence service: DSH
    // 0.1.5 renamed listSnapshots() to list(), and without it every baseline
    // silently re-reads every session log.
    const runtimeAddress = webServer.server && webServer.server.address()
    const runtimePort = runtimeAddress && typeof runtimeAddress === 'object' ? runtimeAddress.port : webServer.port
    const runtimeStatus = await requestJson('http://127.0.0.1:' + String(runtimePort) + '/api/all-usage/status')
    assert.equal(runtimeStatus.status, 200)
    assert.equal(runtimeStatus.body.sync.persistenceSnapshotsAvailable, true)

    const sessions = root.get('sessions')
    let session
    if (runtime.splitSessionServices) {
      // 0.3.0-rc.2 constructs Session objects from writable SessionData. Follow
      // the documented prepare → persist prefix → enter → announce lifecycle.
      sessionData = await root.get('sessionData').create('runtime-smoke-session', { cwd: workspace.path })
      session = sessions.prepare(sessionData, { mode: 'create' })
      await sessionData.flush()
      sessions.enter(session)
      sessions.announce(session)
    } else {
      session = sessions.create('runtime-smoke-session', { meta: { cwd: workspace.path } })
    }
    await root.loader.await()
    await workspace.attachSession(session.id)
    assert.equal(workspace.sessionIds.includes(session.id), true)
    session.append('request/context', { provider: 'deepseek', model: 'deepseek-chat' })
    session.append('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'usage', usage: { inputTokens: 10, outputTokens: 15, cacheReadTokens: 3, cacheWriteTokens: 2, reasoningTokens: 1 } } })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: { id: 'runtime-smoke-message', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }, content: [{ type: 'text', text: 'runtime smoke' }] },
      usage: { inputTokens: 12, outputTokens: 18, cacheReadTokens: 4, cacheWriteTokens: 2, reasoningTokens: 2 },
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    assert.deepEqual(readSessionEvents(session).map((event) => event.type), ['request/context', 'assistant/chunk', 'assistant/message', 'turn/end'])
    assert.equal(await sessions.flush(session), true)
    const measured = await waitForSnapshot(webServer, (body) => body.scan && body.scan.done === true && body.totals.input === 12 && body.totals.output === 18 && body.totals.cacheRead === 4 && body.totals.cacheWrite === 2 && body.totals.reasoning === 2)
    const diagnostic = { snapshot: measured.body === null ? null : { scan: measured.body.scan, sync: measured.body.sync, totals: measured.body.totals, perModel: measured.body.perModel }, sessionHeader: session.header, eventTypes: readSessionEvents(session).map((event) => ({ type: event.type, seq: event.seq })), workspaces: root.get('workspaceRegistry').list().map((item) => ({ id: item.id, path: item.path, sessionIds: item.sessionIds })) }
    if (!measured.response) throw new Error('real firehose did not reach expected totals: ' + JSON.stringify(diagnostic))
    assert.equal(measured.body.totals.input, 12)
    assert.equal(measured.body.totals.output, 18)
    assert.equal(measured.body.totals.cacheRead, 4)
    assert.equal(measured.body.totals.cacheWrite, 2)
    assert.equal(measured.body.totals.reasoning, 2)
    assert.equal(measured.body.perModel.length, 1)
    assert.equal(measured.body.perModel[0].actualModel, 'deepseek-chat')
    const storageEntries = await readdir(join(scratch, 'storages'), { withFileTypes: true })
    // The retired monolith is never recreated, whichever layout the runtime writes.
    assert.equal(storageEntries.some((entry) => entry.name === 'all_usage_ledger.json'), false, 'the monolith must never be recreated')
    const ledgerLayout = ledgerLayoutOf(runtime.version)
    const wholeUnitFiles = storageEntries.filter((entry) => entry.isFile() && /^all_usage_ledger_\d{2}\.json$/.test(entry.name))
    const shardDirs = storageEntries.filter((entry) => entry.isDirectory() && /^all_usage_ledger_\d{2}$/.test(entry.name))
    if (ledgerLayout === WHOLE_UNIT_LAYOUT) {
      assert.ok(wholeUnitFiles.length > 0, 'a legacy runtime must open its whole-unit ledger files')
      assert.equal(shardDirs.length, 0, 'a legacy runtime must not write per-record shard directories')
    } else {
      assert.ok(shardDirs.length > 0, 'the ledger must open its shard directories')
      assert.equal(wholeUnitFiles.length, 0, 'shards are directories now, not whole-unit files')
    }
    // A runtime that stops exposing the live event log must not persist an
    // empty record: the flushed session has to keep its sequence and usage.
    const ledgerRow = await waitForLedgerRecord(scratch, 'runtime-smoke-session', ledgerLayout)
    assert.ok(ledgerRow, 'the persisted ledger must contain the flushed session')
    assert.equal(ledgerRow.lastSeq, 3)
    assert.ok(Array.isArray(ledgerRow.usage) && ledgerRow.usage.length > 0, 'the persisted ledger must keep the flushed usage')
    // The on-disk shape pools the route identity once per record and points each
    // usage item at it, which is what keeps a record from repeating it per row.
    assert.ok(Array.isArray(ledgerRow.usageIdentities) && ledgerRow.usageIdentities.length > 0, 'the row must carry a shared identity list')
    assert.equal(typeof ledgerRow.usage[0].identityRef, 'number', 'each usage item must reference the shared identity')
    assert.equal(ledgerRow.usage[0].identity, undefined, 'the inline identity must not be written twice')

    if (runtime.splitSessionServices) {
      // A real fork copies the parent chunk, settlement and turn. The child
      // must persist its own rows only, with their original absolute sequences.
      const childData = await session.readonlyView().fork('runtime-smoke-fork', { at: ledgerRow.lastSeq, meta: {} })
      try {
        const child = sessions.prepare(childData, { mode: 'create' })
        await childData.flush()
        const leave = sessions.enter(child)
        try {
          sessions.announce(child)
          await workspace.attachSession(child.id)
          assert.equal(child.inheritedEventCount, 4)
          child.append('request/context', { provider: 'deepseek', model: 'deepseek-chat' })
          child.append('assistant/message', {
            turn: 2, step: 1, stream: [],
            message: { id: 'fork-message', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' }, content: [{ type: 'text', text: 'fork' }] },
            usage: { inputTokens: 7, outputTokens: 3 },
          }, { surfaceOp: 'append' })
          child.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
          assert.equal(await sessions.flush(child), true)
          const childRow = await waitForLedgerRecord(scratch, child.id, ledgerLayout)
          assert.ok(childRow)
          assert.equal(childRow.inheritedEventCount, 4)
          assert.deepEqual(childRow.usage.map(row => row.turn), [2])
          assert.deepEqual(childRow.turns.map(row => row.turn), [2])
          assert.equal(childRow.lastSeq, readSessionEvents(child).at(-1).seq)
          const afterFork = await waitForSnapshot(webServer, body => body.totals.input === 19)
          assert.equal(afterFork.body.totals.input, 19)
          assert.equal(afterFork.body.totals.output, 21)
          assert.equal(afterFork.body.totals.turns, 2)
        } finally { leave() }
      } finally { await childData.close() }
    }

    const prefixesBeforeDispose = webServer.prefixes.size
    assert.ok(prefixesBeforeDispose >= 1)
    await root.loader.remove(allUsageId)
    await root.loader.await()
    assert.equal(webServer.prefixes.size, prefixesBeforeDispose - 1)
    assert.equal(webServer.prefixes.has(pluginPrefix), false, 'dispose must remove the usage prefix')
    assert.equal(hookCount(root, 'session/event'), eventHooksAfterLoad.event - 1)
    assert.equal(hookCount(root, 'session/flush'), eventHooksAfterLoad.flush - 1)
    assert.equal(hookCount(root, 'session/disposed'), eventHooksAfterLoad.disposed - 1)
    assert.equal(root.get('timer').constructor.name, 'TimerService')
    assert.equal(root.get('storage').constructor.name, 'Storage')
    assert.equal(typeof localPlugin.apply, 'function')
  } finally {
    if (allUsageId !== undefined && root.loader.resolve) {
      try { await root.loader.remove(allUsageId) } catch (error) { /* already removed */ }
    }
    try { await root.loader.await() } catch (error) { /* preserve the primary assertion */ }
    await root.fiber.dispose()
    if (sessionData !== undefined) await sessionData.close().catch(() => {})
    await rm(scratch, { recursive: true, force: true })
  }
}

// The runtime matrix spans two on-disk ledger layouts; pin the boundary here so a
// profile edit cannot silently judge a legacy runtime by the new shape.
test('each runtime profile declares its ledger layout', () => {
  assert.equal(ledgerLayoutOf('0.1.1-rc.1'), WHOLE_UNIT_LAYOUT)
  assert.equal(ledgerLayoutOf('0.1.1-rc.2'), WHOLE_UNIT_LAYOUT)
  assert.equal(ledgerLayoutOf('0.1.5-rc.1'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.1.5-rc.2'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.1.7-rc.2'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.2.0-rc.2'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.2.1-alpha.2'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.2.1-rc.1'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.2.1-rc.2'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.2.2-alpha.3'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.2.2-rc.1'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.2.2-rc.2'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.3.0-rc.1'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.3.0-rc.2'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.3.0-rc.3'), PER_RECORD_LAYOUT)
  assert.equal(ledgerLayoutOf('0.3.0-rc.4'), PER_RECORD_LAYOUT)
  // A version outside the profile table follows the current layout.
  assert.equal(ledgerLayoutOf('9.9.9-rc.1'), PER_RECORD_LAYOUT)
})

// Both on-disk layouts must be readable: the legacy whole-unit document keys its
// sessions table by session id, while the per-record store wraps one session in a
// `record` document. The smoke proves the runtime writes the layout its profile
// declares; this pins the reader half without a legacy runtime installed.
test('the ledger reader follows the runtime layout', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-all-usage-ledger-read-'))
  try {
    await mkdir(join(scratch, 'storages', 'all_usage_ledger_09', 'sessions'), { recursive: true })
    await writeFile(join(scratch, 'storages', 'all_usage_ledger_07.json'), JSON.stringify({ tables: { sessions: { 'legacy-session': { version: 3, lastSeq: 3, usage: [{ key: 'usage-step' }] } } } }), 'utf8')
    await writeFile(join(scratch, 'storages', 'all_usage_ledger_09', 'sessions', 'record-session.json'), JSON.stringify({ version: 0, record: { version: 3, lastSeq: 1, usage: [{ key: 'usage-step' }] } }), 'utf8')
    const legacy = await waitForLedgerRecord(scratch, 'legacy-session', WHOLE_UNIT_LAYOUT)
    assert.equal(legacy && legacy.lastSeq, 3)
    const perRecord = await waitForLedgerRecord(scratch, 'record-session', PER_RECORD_LAYOUT)
    assert.equal(perRecord && perRecord.lastSeq, 1)
    // The layout selects the files it reads, so the other shape is never parsed.
    assert.equal(await waitForLedgerRecord(scratch, 'legacy-session', PER_RECORD_LAYOUT, 1), null)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

for (const version of RUNTIME_VERSIONS) {
  const runtime = await locateRuntime(version)
  const title = 'loads dsh-all-usage through real Cordis runtime ' + version
  if (runtime.missing && REQUIRE_RUNTIME_SMOKE) {
    test(title, async () => {
      throw new Error('required DSH runtime packages are missing under ' + RUNTIME_ROOT + ': ' + runtime.missing.join(', '))
    })
  } else {
    test(title, { skip: runtime.missing ? 'runtime packages missing: ' + runtime.missing.join(', ') : false }, async () => {
      await runRuntimeSmoke(runtime)
    })
  }
}
