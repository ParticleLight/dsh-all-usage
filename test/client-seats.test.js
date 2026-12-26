import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
function between(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from)
  assert.ok(from >= 0 && to > from, 'real client seat boundaries must exist: ' + start)
  return source.slice(from, to)
}
const seatSource = between('    const DISPLAY_LOCATION_KEY =', '    function useDisplayLocation()') + '\n' +
  between('    function installUsageSeats(', '    exports.inject =') + '\n' +
  between('    exports.inject =', '    return module.exports;')
const FOOTER = 'sidebar.footer.action', ROW = 'sidebar.panellist', MAIN = 'main'
const SLOT_NAMES = [FOOTER, ROW, MAIN]
const SESSION = 'conversation.session.panel.section'
const EXPECTED = { footer: [FOOTER], panel: [MAIN, ROW], both: [FOOTER, MAIN, ROW] }

// Model only the host boundary: declarations activate inject callbacks, collapse
// calls their cleanup, and registration disposers remove their own entries. The
// production installer, preference store and apply/effect wiring all run in vm.
function createSlots(declared = SLOT_NAMES) {
  const declarations = new Set(declared), entries = new Map(), events = []
  const injections = new Map([...SLOT_NAMES, SESSION].map(name => [name, new Set()]))
  const slots = {
    events,
    entry: name => entries.get(name),
    names: () => [...entries.keys()].sort(),
    listenerCount: () => [...injections.values()].reduce((sum, set) => sum + set.size, 0),
    register(options, component) {
      const { name } = options
      assert.ok(declarations.has(name), 'registration requires a live declaration: ' + name)
      assert.equal(entries.has(name), false, 'duplicate registration: ' + name)
      if (name === ROW) assert.ok(entries.has(MAIN), 'main must exist before its navigation row')
      const entry = { options, component, label: typeof options.label === 'function' ? options.label() : options.label }
      entries.set(name, entry)
      events.push('add:' + name)
      let disposed = false
      return () => {
        if (disposed) return
        if (name === MAIN) assert.equal(entries.has(ROW), false, 'navigation row must leave before main')
        disposed = true
        assert.equal(entries.get(name), entry, 'a disposer owns only its registration')
        entries.delete(name)
        events.push('drop:' + name)
      }
    },
    inject(name, callback) {
      const listeners = injections.get(name)
      assert.ok(listeners, 'unexpected slot dependency: ' + name)
      const record = { callback, cleanup: null }
      listeners.add(record)
      if (declarations.has(name)) record.cleanup = callback()
      let stopped = false
      return () => {
        if (stopped) return
        stopped = true
        listeners.delete(record)
        const cleanup = record.cleanup
        record.cleanup = null
        cleanup?.()
      }
    },
    declare(name, present = true) {
      if (declarations.has(name) === present) return
      if (present) declarations.add(name)
      else declarations.delete(name)
      for (const record of [...injections.get(name)]) {
        if (present) record.cleanup = record.callback()
        else {
          const cleanup = record.cleanup
          record.cleanup = null
          cleanup?.()
        }
      }
      if (!present) assert.equal(entries.has(name), false, 'withdrawn declarations release their seat')
    },
  }
  return slots
}
function harness({ location = 'footer', declared = SLOT_NAMES, timerKey = 'timer' } = {}) {
  const slots = createSlots(declared), languageListeners = new Set(), effects = new Set()
  const storage = new Map([['dsh-all-usage.display-location', location]])
  const timer = { interval() {} }
  const availableTimers = new Map(timerKey === null ? [] : [[timerKey, timer]])
  const timerConsumers = new Map()
  let language = 'en'
  function UsageSidebarEntry() {}
  function UsagePanelHost() {}
  function UsagePanelIcon() {}
  function SessionUsage() {}
  const context = {
    window: { localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } },
    React: { createElement: (type, props) => ({ type, props }) },
    UsageSidebarEntry, UsagePanelHost, UsagePanelIcon, SessionUsage,
    currentLanguage: () => language,
    pick: (current, zh, en) => current === 'zh' ? zh : en,
    subscribeLanguage: callback => { languageListeners.add(callback); return () => languageListeners.delete(callback) },
    adoptLocaleScope() {}, exports: {},
  }
  vm.runInNewContext(seatSource + '\nglobalThis.api = { plugin: exports, setDisplayLocation, listeners: displayLocationListeners }', context)
  const api = context.api
  function setTimer(name, service) {
    if (availableTimers.get(name) === service) return
    const consumer = timerConsumers.get(name)
    consumer?.dispose?.()
    if (service === undefined) availableTimers.delete(name)
    else availableTimers.set(name, service)
    if (consumer) consumer.start()
  }
  const ctx = {
    get: name => name === 'slots' ? slots : undefined,
    inject([name], apply) {
      assert.equal(timerConsumers.has(name), false)
      const consumer = { dispose: null, start() {
        consumer.dispose = null
        const service = availableTimers.get(name)
        if (service === undefined) return
        apply({ get: key => key === name ? service : undefined, effect(callback) { consumer.dispose = callback() } })
      } }
      timerConsumers.set(name, consumer)
      consumer.start()
    },
    effect(callback) {
      const cleanup = callback()
      const dispose = () => { if (effects.delete(dispose)) cleanup() }
      effects.add(dispose)
      return dispose
    },
  }
  return {
    slots, timer, api, effects, languageListeners, UsageSidebarEntry, UsagePanelHost, UsagePanelIcon,
    setTimer,
    mount: () => api.plugin.apply(ctx),
    unmount: () => {
      for (const dispose of [...effects]) dispose()
      for (const consumer of timerConsumers.values()) consumer.dispose?.()
      timerConsumers.clear()
    },
    choose: api.setDisplayLocation,
    language(next) { language = next; for (const callback of [...languageListeners]) callback() },
  }
}
function assertSeats(h, location) {
  assert.deepEqual(h.slots.names(), [...EXPECTED[location]].sort())
}

test('the optional session section follows its declaration independently of dashboard location', t => {
  const h = harness()
  t.after(h.unmount)
  h.mount()
  assertSeats(h, 'footer')
  h.slots.declare(SESSION)
  const section = h.slots.entry(SESSION)
  assert.equal(section.label, 'Session usage')
  assert.equal(section.component({}), null)
  for (const sessionId of ['first', 'second']) {
    const view = section.component({ sessionId })
    assert.equal(view.type.name, 'SessionUsage')
    assert.equal(view.props.sid, sessionId)
    assert.equal(view.props.key, sessionId)
    assert.equal(view.props.timer, h.timer)
  }
  h.choose('panel')
  assert.equal(h.slots.entry(SESSION), section)
  h.slots.declare(SESSION, false)
  assertSeats(h, 'panel')
  h.slots.declare(SESSION)
  h.unmount()
  assert.deepEqual(h.slots.names(), [])
  assert.equal(h.slots.listenerCount(), 0)
})

test('entry seats follow the list/keyed contracts and forward host props through one effect', t => {
  const h = harness({ location: 'both' })
  t.after(h.unmount)
  h.mount()
  assert.deepEqual(Array.from(h.api.plugin.inject), ['slots'])
  assert.equal(h.effects.size, 1)
  const footer = h.slots.entry(FOOTER), main = h.slots.entry(MAIN), row = h.slots.entry(ROW)
  assert.equal(footer.options.id, 'all-usage')
  assert.equal(footer.options.order, 10)
  assert.equal(main.options.key, 'all-usage')
  assert.equal(row.options.id, main.options.key)
  assert.equal(row.options.order, 10)
  assert.equal(row.label, 'Usage Statistics')
  assert.equal(row.component, h.UsagePanelIcon)
  const button = footer.component({ wide: true })
  assert.equal(button.type, h.UsageSidebarEntry)
  assert.equal(button.props.wide, true)
  assert.equal(button.props.timerCtx, h.timer)
  assert.equal(footer.component({ wide: false }).props.wide, false)
  assert.equal(main.component().type, h.UsagePanelHost)
  assert.equal(main.component().props.timerCtx, h.timer)
  assert.deepEqual(h.slots.events, ['add:' + FOOTER, 'add:' + MAIN, 'add:' + ROW])
})

test('entry seats use the available timer without duplicates and retain the modern preference', t => {
  const h = harness({ location: 'both', timerKey: null })
  h.mount()
  t.after(h.unmount)
  assert.deepEqual(h.slots.names(), [])
  const modern = { interval() {} }
  h.setTimer('std:timer', modern)
  assertSeats(h, 'both')
  const modernMain = h.slots.entry(MAIN)
  assert.equal(modernMain.component().props.timerCtx, modern)
  h.setTimer('timer', h.timer)
  assert.equal(h.slots.entry(MAIN), modernMain, 'a legacy timer must not duplicate or replace modern seats')
  h.setTimer('std:timer', undefined)
  assertSeats(h, 'both')
  assert.equal(h.slots.entry(MAIN).component().props.timerCtx, h.timer)
  h.setTimer('timer', undefined)
  assert.deepEqual(h.slots.names(), [])
  h.setTimer('std:timer', modern)
  assertSeats(h, 'both')
  h.unmount()
  assert.deepEqual(h.slots.names(), [])
  assert.equal(h.slots.listenerCount(), 0)
})

test('all nine position transitions create only requested seats and equal values keep registrations', t => {
  for (const from of ['footer', 'panel', 'both']) for (const to of ['footer', 'panel', 'both']) {
    const h = harness({ location: from })
    t.after(h.unmount)
    h.mount()
    assertSeats(h, from)
    const original = new Map(SLOT_NAMES.map(name => [name, h.slots.entry(name)]))
    const events = h.slots.events.slice()
    h.choose(from)
    assert.deepEqual(h.slots.events, events, 'same location does not churn registrations')
    h.choose(to)
    assertSeats(h, to)
    for (const name of EXPECTED[from].filter(name => EXPECTED[to].includes(name))) {
      assert.equal(h.slots.entry(name), original.get(name), 'retained seat keeps its identity: ' + name)
    }
    const settled = h.slots.events.slice()
    h.choose(to)
    assert.deepEqual(h.slots.events, settled)
  }
})

test('late declarations work with either main or its row arriving first and footer is independent', t => {
  for (const order of [[ROW, MAIN], [MAIN, ROW]]) {
    const h = harness({ location: 'both', declared: [] })
    t.after(h.unmount)
    h.mount()
    assert.deepEqual(h.slots.names(), [])
    h.slots.declare(order[0])
    assert.deepEqual(h.slots.names(), order[0] === MAIN ? [MAIN] : [])
    h.slots.declare(FOOTER)
    assert.ok(h.slots.entry(FOOTER), 'footer can appear before the panel pair is ready')
    h.slots.declare(order[1])
    assertSeats(h, 'both')
    assert.ok(h.slots.events.indexOf('add:' + MAIN) < h.slots.events.indexOf('add:' + ROW))
    const events = h.slots.events.slice()
    h.slots.declare(order[1])
    assert.deepEqual(h.slots.events, events, 'an unchanged declaration is not a new lifetime')
  }
})

test('main declaration loss drops the row first and recovery recreates the pair', t => {
  const h = harness({ location: 'panel' })
  t.after(h.unmount)
  h.mount()
  const main = h.slots.entry(MAIN), row = h.slots.entry(ROW)
  h.slots.events.length = 0
  h.slots.declare(MAIN, false)
  assert.deepEqual(h.slots.names(), [])
  assert.deepEqual(h.slots.events, ['drop:' + ROW, 'drop:' + MAIN])
  h.slots.declare(MAIN)
  assertSeats(h, 'panel')
  assert.notEqual(h.slots.entry(MAIN), main)
  assert.notEqual(h.slots.entry(ROW), row)
  assert.deepEqual(h.slots.events.slice(2), ['add:' + MAIN, 'add:' + ROW])
})

test('row and footer declaration loss leave other live seats intact and honor choices during downtime', t => {
  const h = harness({ location: 'both' })
  t.after(h.unmount)
  h.mount()
  const main = h.slots.entry(MAIN), footer = h.slots.entry(FOOTER)
  h.slots.declare(ROW, false)
  assert.equal(h.slots.entry(MAIN), main)
  assert.equal(h.slots.entry(FOOTER), footer)
  assert.deepEqual(h.slots.names(), [MAIN, FOOTER].sort())
  h.choose('footer')
  assertSeats(h, 'footer')
  h.choose('both')
  assert.deepEqual(h.slots.names(), [MAIN, FOOTER].sort())
  h.slots.declare(ROW)
  assertSeats(h, 'both')
  const restoredMain = h.slots.entry(MAIN), restoredRow = h.slots.entry(ROW)
  h.slots.declare(FOOTER, false)
  assert.equal(h.slots.entry(MAIN), restoredMain)
  assert.equal(h.slots.entry(ROW), restoredRow)
  h.choose('panel')
  h.slots.declare(FOOTER)
  assertSeats(h, 'panel')
  h.choose('both')
  assertSeats(h, 'both')
})

test('language changes re-register the resolved row label without remounting main or footer', t => {
  const h = harness({ location: 'both' })
  t.after(h.unmount)
  h.mount()
  const main = h.slots.entry(MAIN), row = h.slots.entry(ROW), footer = h.slots.entry(FOOTER)
  h.slots.events.length = 0
  h.language('zh')
  assert.notEqual(h.slots.entry(ROW), row)
  assert.equal(h.slots.entry(ROW).label, '用量统计')
  assert.equal(h.slots.entry(MAIN), main)
  assert.equal(h.slots.entry(FOOTER), footer)
  assert.deepEqual(h.slots.events, ['drop:' + ROW, 'add:' + ROW])
  h.choose('footer')
  const events = h.slots.events.slice()
  h.language('en')
  assert.deepEqual(h.slots.events, events, 'language does not create an unrequested row')
  h.choose('panel')
  assert.equal(h.slots.entry(ROW).label, 'Usage Statistics')
})

test('effect unload releases live seats, declaration waits and shared subscriptions, including stale callbacks', () => {
  const h = harness({ location: 'both' })
  h.mount()
  const staleLocation = [...h.api.listeners], staleLanguage = [...h.languageListeners]
  assert.equal(h.slots.listenerCount(), 4)
  assert.equal(staleLocation.length, 1)
  assert.equal(staleLanguage.length, 1)
  h.unmount()
  assert.deepEqual(h.slots.names(), [])
  assert.equal(h.slots.listenerCount(), 0)
  assert.equal(h.api.listeners.size, 0)
  assert.equal(h.languageListeners.size, 0)
  assert.equal(h.effects.size, 0)
  const events = h.slots.events.slice()
  h.choose('panel')
  h.language('zh')
  for (const callback of [...staleLocation, ...staleLanguage]) callback()
  for (const name of SLOT_NAMES) { h.slots.declare(name, false); h.slots.declare(name) }
  h.unmount()
  assert.deepEqual(h.slots.events, events, 'retired callbacks cannot resurrect a registration')
})

test('unloading before declarations arrive cancels pending waits and a fresh effect can mount later', t => {
  const h = harness({ location: 'both', declared: [] })
  t.after(h.unmount)
  h.mount()
  assert.equal(h.slots.listenerCount(), 4)
  h.unmount()
  for (const name of SLOT_NAMES) h.slots.declare(name)
  assert.deepEqual(h.slots.names(), [])
  assert.equal(h.api.listeners.size, 0)
  assert.equal(h.languageListeners.size, 0)
  h.mount()
  assertSeats(h, 'both')
  assert.equal(h.slots.listenerCount(), 4)
  assert.equal(h.api.listeners.size, 1)
  assert.equal(h.languageListeners.size, 1)
})
