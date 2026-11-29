import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { localeHelperSource } from './support/locale-helpers.js'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
const from = source.indexOf('    const LANGUAGE_STORAGE_KEY =')
const to = source.indexOf('    const USAGE_UI_STATE_KEY =', from)
assert.ok(from >= 0 && to > from, 'real language and display-location stores must exist')
const storeSource = localeHelperSource(source) + String.fromCharCode(10) + source.slice(from, to)
const locationKey = 'dsh-all-usage.display-location'
const languageKey = 'dsh-all-usage.language'
const languageChosenKey = 'dsh-all-usage.language.chosen'
const locations = ['footer', 'panel', 'both']

function memoryStorage(initial = null) {
  const values = new Map([[languageKey, 'en'], [languageChosenKey, '1']])
  if (initial !== null) values.set(locationKey, initial)
  return {
    values, reads: [], writes: [], readError: false, writeError: false,
    getItem(key) {
      this.reads.push(key)
      if (this.readError) throw new Error('SecurityError')
      return this.values.get(key) ?? null
    },
    setItem(key, value) {
      this.writes.push([key, String(value)])
      if (this.writeError) throw new Error('QuotaExceededError')
      this.values.set(key, String(value))
    },
  }
}

// Only React's render/effect boundary and storage are doubled. The state store,
// normalizers, hooks and language persistence all execute the current source.
function harness({ storage = memoryStorage(), missingStorage = false, deniedStorage = false } = {}) {
  const states = [], pendingEffects = []
  const windowValue = missingStorage ? {} : { localStorage: storage }
  if (deniedStorage) Object.defineProperty(windowValue, 'localStorage', { get() { throw new Error('SecurityError') } })
  const context = {
    window: windowValue,
    navigator: { languages: ['en'] },
    React: {
      useState(initial) {
        const state = { value: typeof initial === 'function' ? initial() : initial, updates: [] }
        states.push(state)
        return [state.value, (value) => { state.value = value; state.updates.push(value) }]
      },
      useEffect(effect) { pendingEffects.push(effect) },
    },
  }
  vm.runInNewContext(storeSource + String.fromCharCode(10) + 'globalThis.api = { normalizeDisplayLocation, currentDisplayLocation, setDisplayLocation, subscribeDisplayLocation, useDisplayLocation, currentLanguage, useUsageLanguage }', context)
  const api = context.api
  function render(hook) {
    const stateIndex = states.length, effectIndex = pendingEffects.length
    const result = hook()
    const state = states[stateIndex]
    const effects = pendingEffects.splice(effectIndex)
    let cleanups = []
    return {
      result,
      get value() { return state.value },
      get updates() { return state.updates },
      commit() { cleanups = effects.map((effect) => effect()).filter((value) => typeof value === 'function') },
      unmount() { for (const cleanup of cleanups) cleanup(); cleanups = [] },
    }
  }
  return { ...api, storage, renderLocation: () => render(api.useDisplayLocation), renderLanguage: () => render(api.useUsageLanguage) }
}

test('display location defaults to the historical footer when no preference exists', () => {
  const h = harness()
  assert.equal(h.currentDisplayLocation(), 'footer')
  assert.equal(h.renderLocation().value, 'footer')
  assert.deepEqual(h.storage.writes, [], 'reading the default does not write a preference')
})

for (const initial of locations) {
  test('display location restores persisted ' + initial, () => {
    const h = harness({ storage: memoryStorage(initial) })
    assert.equal(h.currentDisplayLocation(), initial)
    assert.equal(h.renderLocation().value, initial)
  })
}

test('invalid stored values fall back to footer and a later choice repairs persistence', () => {
  for (const initial of ['', 'invalid', 'PANEL', ' panel ', 'null', '{}', '0']) {
    const h = harness({ storage: memoryStorage(initial) })
    assert.equal(h.currentDisplayLocation(), 'footer', JSON.stringify(initial))
    assert.equal(h.storage.values.get(locationKey), initial, 'reading an invalid value is side-effect free')
    h.setDisplayLocation('panel')
    assert.equal(h.storage.values.get(locationKey), 'panel')
  }
})

test('invalid runtime choices normalize before publication and persistence', () => {
  for (const invalid of [undefined, null, {}, [], 0, false, 'PANEL', ' both ']) {
    const h = harness({ storage: memoryStorage('both') }), notices = []
    h.currentDisplayLocation()
    h.subscribeDisplayLocation((value) => notices.push(value))
    assert.equal(h.normalizeDisplayLocation(invalid), 'footer')
    h.setDisplayLocation(invalid)
    assert.equal(h.currentDisplayLocation(), 'footer')
    assert.equal(h.storage.values.get(locationKey), 'footer')
    assert.deepEqual(notices, ['footer'])
  }
})

test('failed storage reads use footer and still allow an in-memory choice', () => {
  const storage = memoryStorage('panel')
  storage.readError = true
  const h = harness({ storage })
  assert.equal(h.currentDisplayLocation(), 'footer')
  assert.doesNotThrow(() => h.setDisplayLocation('both'))
  assert.equal(h.currentDisplayLocation(), 'both')
  assert.equal(storage.values.get(locationKey), 'both')
})

test('failed storage writes still publish the choice and a same-value retry can persist it', () => {
  const storage = memoryStorage('footer'), h = harness({ storage }), notices = []
  const view = h.renderLocation()
  view.commit()
  h.subscribeDisplayLocation((value) => notices.push(value))
  storage.writeError = true
  assert.doesNotThrow(() => h.setDisplayLocation('panel'))
  assert.equal(view.value, 'panel')
  assert.equal(h.currentDisplayLocation(), 'panel')
  assert.equal(storage.values.get(locationKey), 'footer')
  assert.equal(harness({ storage }).currentDisplayLocation(), 'footer', 'reload sees only the durable choice')
  storage.writeError = false
  h.setDisplayLocation('panel')
  assert.equal(storage.values.get(locationKey), 'panel', 'the same value retries the failed write')
  assert.deepEqual(notices, ['panel'], 'retrying persistence does not duplicate publications')
  assert.equal(harness({ storage }).currentDisplayLocation(), 'panel')
  view.unmount()
})

for (const option of ['missingStorage', 'deniedStorage']) {
  test('display location tolerates ' + option, () => {
    const h = harness({ [option]: true })
    assert.equal(h.currentDisplayLocation(), 'footer')
    const view = h.renderLocation()
    view.commit()
    assert.doesNotThrow(() => h.setDisplayLocation('both'))
    assert.equal(view.value, 'both')
    view.unmount()
  })
}

for (const initial of locations) for (const next of locations) {
  test('display location transition ' + initial + ' -> ' + next + ' persists and reloads', () => {
    const storage = memoryStorage(initial), h = harness({ storage }), notices = []
    assert.equal(h.currentDisplayLocation(), initial)
    h.subscribeDisplayLocation((value) => notices.push(value))
    h.setDisplayLocation(next)
    assert.equal(h.currentDisplayLocation(), next)
    assert.equal(storage.values.get(locationKey), next)
    assert.equal(harness({ storage }).currentDisplayLocation(), next)
    h.setDisplayLocation(next)
    assert.deepEqual(notices, initial === next ? [] : [next], 'only changed values publish, once')
  })
}

test('unsubscribing one listener is idempotent and preserves another subscriber', () => {
  const h = harness(), first = [], second = []
  h.currentDisplayLocation()
  const unsubscribe = h.subscribeDisplayLocation((value) => first.push(value))
  const stopSecond = h.subscribeDisplayLocation((value) => second.push(value))
  h.setDisplayLocation('panel')
  unsubscribe(); unsubscribe()
  h.setDisplayLocation('both')
  assert.deepEqual(first, ['panel'])
  assert.deepEqual(second, ['panel', 'both'])
  stopSecond()
  h.setDisplayLocation('footer')
  assert.deepEqual(second, ['panel', 'both'])
})

test('the two mounted surfaces share location updates and release their own subscriptions', () => {
  const h = harness({ storage: memoryStorage('both') })
  const footer = h.renderLocation(), panel = h.renderLocation()
  footer.commit(); panel.commit()
  h.setDisplayLocation('panel')
  assert.equal(footer.value, 'panel')
  assert.equal(panel.value, 'panel')
  footer.unmount()
  h.setDisplayLocation('footer')
  assert.equal(footer.value, 'panel', 'unmounted surface gets no later publication')
  assert.equal(panel.value, 'footer')
  panel.unmount()
  h.setDisplayLocation('both')
  assert.equal(panel.value, 'footer')
})

for (const next of locations) {
  test('location subscription catches ' + next + ' chosen between render and effect', () => {
    const initial = next === 'both' ? 'footer' : 'both'
    const h = harness({ storage: memoryStorage(initial) }), view = h.renderLocation()
    assert.equal(view.value, initial)
    h.setDisplayLocation(next)
    assert.equal(view.value, initial, 'the passive subscription has not mounted yet')
    view.commit()
    assert.equal(view.value, next, 'mount must reread the latest snapshot after subscribing')
    const updateCount = view.updates.length
    h.setDisplayLocation(next)
    assert.equal(view.value, next, 'same-value selection must already show the correct radio')
    assert.equal(view.updates.length, updateCount, 'same-value selection does not republish')
    view.unmount()
    h.setDisplayLocation(initial)
    assert.equal(view.value, next, 'the catch-up effect returns its unsubscribe function')
  })
}

test('two language hooks share and persist changes without leaking their subscriptions', () => {
  const h = harness(), footer = h.renderLanguage(), panel = h.renderLanguage()
  footer.commit(); panel.commit()
  footer.result[1]('zh')
  assert.equal(footer.value, 'zh')
  assert.equal(panel.value, 'zh')
  assert.equal(h.storage.values.get(languageKey), 'zh')
  assert.equal(h.storage.values.get(languageChosenKey), '1')
  footer.unmount()
  panel.result[1]('en')
  assert.equal(footer.value, 'zh')
  assert.equal(panel.value, 'en')
  panel.unmount()
  panel.result[1]('ja')
  assert.equal(panel.value, 'en')
})

test('language subscription catches a choice made between render and effect', () => {
  const h = harness(), existing = h.renderLanguage()
  existing.commit()
  const late = h.renderLanguage()
  assert.equal(late.value, 'en')
  existing.result[1]('zh')
  assert.equal(existing.value, 'zh')
  assert.equal(late.value, 'en')
  late.commit()
  assert.equal(late.value, 'zh', 'language must close the same render/effect gap as location')
  late.unmount()
  existing.result[1]('ja')
  assert.equal(late.value, 'zh')
  assert.equal(existing.value, 'ja')
  existing.unmount()
})
