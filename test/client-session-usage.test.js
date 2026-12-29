import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
const componentStart = source.indexOf('    const SESSION_MODEL_LIMIT = 3')
const componentEnd = source.indexOf('    // Seats are installed only while', componentStart)
assert.ok(componentStart >= 0 && componentEnd > componentStart, 'session usage component must exist')
const componentSource = source.slice(componentStart, componentEnd)
const tokenMath = new Function([
  source.slice(source.indexOf('    function rateOf'), source.indexOf('    // Icon geometry')),
  source.slice(source.indexOf('    function processedTokensOf'), source.indexOf('    /** Tokens for one heatmap cell:')),
  'return { processedTokensOf, rateOf }',
].join(String.fromCharCode(10)))()

// Only React's hook/painter boundary is doubled here; the production session
// component, sorting, breakdown and tooltip selection all execute from source.
function createReactRuntime() {
  const instances = new Map()
  const pending = []
  let current = null
  let nextId = 0
  let dirty = false
  let root = null
  let rendered = null
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]))
  const effects = []
  function registerEffect(effect, deps) {
    const instance = current, index = instance.index++
    const slot = instance.hooks[index] || (instance.hooks[index] = { kind: 'effect', initialized: false, cleanup: null })
    if (!slot.initialized || changed(slot.deps, deps)) {
      slot.initialized = true
      slot.deps = deps
      slot.effect = effect
      slot.run = true
      pending.push({ instance, index })
    }
  }
  const React = {
    Fragment: Symbol.for('test.fragment'),
    createElement(type, props, ...children) {
      const list = []
      const add = value => {
        if (Array.isArray(value)) value.forEach(add)
        else if (value !== null && value !== undefined && value !== false && value !== true) list.push(value)
      }
      children.forEach(add)
      return { element: true, type, props: props ? { ...props } : {}, children: list }
    },
    useState(initial) {
      const instance = current, index = instance.index++
      const slot = instance.hooks[index] || (instance.hooks[index] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial })
      return [slot.value, next => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (Object.is(value, slot.value)) return
        slot.value = value
        dirty = true
      }]
    },
    useReducer: undefined,
    useMemo(factory, deps) {
      const instance = current, index = instance.index++
      const slot = instance.hooks[index]
      if (!slot || changed(slot.deps, deps)) {
        const value = factory()
        instance.hooks[index] = { kind: 'memo', value, deps }
        return value
      }
      return slot.value
    },
    useRef(initial) {
      const instance = current, index = instance.index++
      return instance.hooks[index] || (instance.hooks[index] = { kind: 'ref', current: initial })
    },
    useId() {
      const instance = current, index = instance.index++
      if (!instance.hooks[index]) instance.hooks[index] = { kind: 'id', value: ':' + (++nextId) + ':' }
      return instance.hooks[index].value
    },
    useEffect: registerEffect,
    useLayoutEffect: registerEffect,
  }
  function paint(node, path) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map((child, index) => paint(child, path + '.' + index)).filter(child => child !== null)
    if (!node.element) return paint(String(node), path)
    const { type, props } = node
    if (type === React.Fragment) return node.children.map((child, index) => paint(child, path + '.f' + index)).filter(child => child !== null)
    if (typeof type === 'function') {
      const key = path + '/' + (props.key === undefined ? type.name : String(props.key))
      let instance = instances.get(key)
      if (!instance) { instance = { hooks: [], index: 0 }; instances.set(key, instance) }
      const previous = current
      current = instance
      instance.index = 0
      let child
      try { child = type(props) } finally { current = previous }
      return paint(child, key)
    }
    const host = {
      tag: type,
      props,
      key: path,
      children: node.children.map((child, index) => paint(child, path + '.' + index)).filter(child => child !== null),
      getBoundingClientRect: () => ({ left: 188, right: 244, top: 150, bottom: 170, width: 56, height: 20 }),
    }
    if (typeof props.ref === 'function') props.ref(host)
    else if (props.ref && typeof props.ref === 'object') props.ref.current = host
    return host
  }
  function flush() {
    for (const { instance, index } of pending.splice(0)) {
      const slot = instance.hooks[index]
      if (!slot || !slot.run) continue
      slot.run = false
      if (typeof slot.cleanup === 'function') slot.cleanup()
      slot.cleanup = null
      const result = slot.effect()
      if (typeof result === 'function') slot.cleanup = result
      effects.push(() => { if (typeof slot.cleanup === 'function') slot.cleanup(); slot.cleanup = null; slot.initialized = false })
    }
  }
  function render() {
    for (let turn = 0; turn < 20; turn++) {
      dirty = false
      rendered = paint(root, 'root')
      flush()
      if (!dirty) return rendered
    }
    throw new Error('test renderer did not settle')
  }
  return {
    React,
    mount(element) { root = element; return render() },
    rerender() { return render() },
    get tree() { return rendered },
    unmount() { for (const cleanup of effects.splice(0)) cleanup(); instances.clear(); rendered = null },
  }
}

function createSessionHarness(language = 'zh') {
  const runtime = createReactRuntime()
  const watchers = []
  const watch = (sid, timer, publish, fail) => {
    const record = { sid, timer, publish, fail, stopped: false }
    watchers.push(record)
    return () => { record.stopped = true }
  }
  const aggregate = (rows, view, unknownProvider, unknownModel) => {
    const grouped = new Map()
    for (const row of rows) {
      const model = row.model || unknownModel
      let item = grouped.get(model)
      if (!item) {
        item = { model, provider: row.provider || unknownProvider, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, iconKey: null }
        grouped.set(model, item)
      }
      for (const key of ['calls', 'input', 'output', 'cacheRead', 'cacheWrite', 'reasoning']) item[key] += Number(row[key]) || 0
      const icon = row.iconKey === undefined ? ({ 'deepseek-v4': 'deepseek', 'claude-sonnet': 'anthropic', 'gpt-4o': 'openai', 'gemini-pro': 'google' }[model] ?? null) : row.iconKey
      if (item.iconKey === null) item.iconKey = icon
      else if (item.iconKey !== icon) item.iconKey = null
    }
    return [...grouped.values()]
  }
  const format = (template, values) => template.replace(/\{([a-z]+)\}/g, (whole, key) => key in values ? String(values[key]) : whole)
  const labels = { input: ['输入', 'Input'], cacheRead: ['缓存命中', 'Cache hits'], cacheWrite: ['缓存写入', 'Cache writes'], output: ['输出', 'Output'], reasoning: ['推理', 'Reasoning'] }
  const colors = { input: 'input-color', cacheRead: 'read-color', cacheWrite: 'write-color', output: 'output-color', reasoning: 'reasoning-color' }
  const windowValue = { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} }
  const api = new Function(
    'React', 'useUsageLanguage', 'watchSessionUsage', 'aggregateModelRows', 'processedTokensOf', 'rateOf', 'pick', 'pickFormat',
    'fmtCompact', 'fmtCount', 'tokenDisplay', 'trendSeriesLabel', 'TREND_COLORS', 'MemoModelIcon', 'LineIcon', 'uhFixedLayer', 'window',
    componentSource + '\nreturn { sessionTokenBreakdown, sessionTokenTotalLabel, sessionModels, SessionModels, SessionUsage, SESSION_TOKEN_KEYS }',
  )(
    runtime.React,
    () => [language, () => {}],
    watch,
    aggregate,
    tokenMath.processedTokensOf,
    tokenMath.rateOf,
    (lang, zh, en) => lang === 'zh' ? zh : en,
    (lang, zh, en, params) => format(lang === 'zh' ? zh : en, params),
    value => value >= 1000 ? (Math.round(value / 100) / 10) + 'k' : String(value),
    value => Math.round(value).toLocaleString('en-US'),
    (value, lang) => (value >= 1000 ? (Math.round(value / 100) / 10) + 'k' : String(value)) + (lang === 'zh' ? ' Token' : ' tokens'),
    key => labels[key][language === 'zh' ? 0 : 1],
    colors,
    'MODEL_ICON',
    'LINE_ICON',
    node => node,
    windowValue,
  )
  const e = runtime.React.createElement
  return { ...api, runtime, watchers, e }
}

function walk(node, visit) {
  if (!node || typeof node === 'string') return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  visit(node)
  for (const child of node.children || []) walk(child, visit)
}
function nodes(tree, predicate) {
  const found = []
  walk(tree, node => { if (predicate(node)) found.push(node) })
  return found
}
function hasClass(tree, className) {
  return nodes(tree, node => (' ' + (node.props?.className || '') + ' ').includes(' ' + className + ' '))
}
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return (node.children || []).map(textOf).join(' ')
}

const sample = {
  sid: 'session-a',
  totals: { calls: 8, input: 1000, output: 1000, cacheRead: 2500, cacheWrite: 500, reasoning: 500 },
  perModel: [
    { model: 'gpt-4o', provider: 'openai', calls: 2, input: 300, output: 300, cacheRead: 500, cacheWrite: 100, reasoning: 200 },
    { model: 'claude-sonnet', provider: 'anthropic', calls: 3, input: 400, output: 500, cacheRead: 1000, cacheWrite: 200, reasoning: 300 },
    { model: 'deepseek-v4', provider: 'deepseek', calls: 2, input: 200, output: 100, cacheRead: 600, cacheWrite: 200, reasoning: 0 },
    { model: 'gemini-pro', provider: 'google', calls: 1, input: 100, output: 100, cacheRead: 400, cacheWrite: 0, reasoning: 0 },
  ],
}

test('the five segments split inclusive output and conserve the processed total', () => {
  const h = createSessionHarness()
  const b = h.sessionTokenBreakdown(sample.totals)
  assert.equal(b.total, 5000)
  assert.deepEqual(b.parts.map(part => part.key), ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning'])
  assert.deepEqual(b.parts.map(part => part.value), [1000, 2500, 500, 500, 500])
  assert.ok(Math.abs(b.parts.reduce((sum, part) => sum + part.share, 0) - 100) < 1e-9)
  assert.equal(b.parts[0].share, 20)
  assert.equal(b.parts[1].share, 50)
  assert.equal(h.sessionTokenBreakdown({ input: -12, cacheRead: NaN, output: '100', reasoning: 7 }).total, 0)
  assert.deepEqual(h.sessionTokenBreakdown({ output: 4, reasoning: 7 }).parts, [{ key: 'reasoning', value: 4, share: 100 }])
  assert.equal(h.sessionTokenBreakdown(null).parts.length, 0)
})

test('summary formats compact processed tokens and the cache hit rate', () => {
  const h = createSessionHarness('zh')
  assert.equal(h.sessionTokenTotalLabel(2_000_000), '2.0M Token')
  assert.equal(h.sessionTokenTotalLabel(205_000), '205.0k Token')
  assert.equal(h.sessionTokenTotalLabel(999_949), '999.9k Token')
  assert.equal(h.sessionTokenTotalLabel(999_950), '1.0M Token')
  assert.equal(h.sessionTokenTotalLabel(1_260_000_000), '1.3B Token')
  assert.equal(h.sessionTokenTotalLabel(999), '999 Token')
  assert.equal(h.sessionTokenTotalLabel(0), '0 Token')
})

test('hover and focus reveal only the active token category; leaving hides it and no token toggle exists', () => {
  const h = createSessionHarness('zh')
  const view = h.runtime.mount(h.e(h.SessionUsage, { sid: 'session-a', timer: { id: 'timer' } }))
  assert.match(textOf(view), /正在加载会话用量/)
  assert.equal(h.watchers.length, 1)
  assert.equal(h.watchers[0].sid, 'session-a')
  h.watchers[0].publish(sample)
  const ready = h.runtime.rerender()
  assert.equal(hasClass(ready, 'uh-session-tip').length, 0, 'no tooltip is present before a segment is hovered')
  const segments = hasClass(ready, 'uh-session-segment')
  assert.deepEqual(segments.map(node => node.props['data-token']), ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning'])
  assert.equal(nodes(ready, node => node.props?.['aria-expanded'] !== undefined).length, 1, 'only the model list has a fold control')
  assert.match(textOf(ready), /Token 分布/)
  assert.match(textOf(hasClass(ready, 'uh-session-summary')[0]), /5\.0k Token/)
  assert.match(textOf(hasClass(ready, 'uh-session-summary')[0]), /缓存命中率 62\.5%/)
  assert.equal(segments[0].props.style.backgroundColor, 'input-color')
  assert.equal(segments[0].props.style['--session-tone'], undefined)

  segments[1].props.onPointerEnter({ currentTarget: segments[1], pointerType: 'mouse' })
  const readTip = h.runtime.rerender()
  const readTooltip = hasClass(readTip, 'uh-session-tip')
  assert.equal(readTooltip.length, 1)
  assert.equal(readTooltip[0].props.role, 'tooltip')
  assert.match(textOf(readTooltip[0]), /缓存命中/)
  assert.match(textOf(readTooltip[0]), /2\.5k Token/)
  assert.match(textOf(readTooltip[0]), /50%/)
  assert.equal(hasClass(readTip, 'uh-session-segment')[1].props['aria-describedby'], readTooltip[0].props.id)
  assert.equal(hasClass(readTip, 'uh-session-segment')[0].props['aria-describedby'], undefined)

  hasClass(readTip, 'uh-session-segment')[3].props.onFocus({ currentTarget: segments[3] })
  const outTip = hasClass(h.runtime.rerender(), 'uh-session-tip')[0]
  assert.match(textOf(outTip), /输出/)
  assert.match(textOf(outTip), /500 Token/)
  assert.match(textOf(outTip), /10%/)
  assert.doesNotMatch(textOf(outTip), /缓存命中/)

  const bar = hasClass(h.runtime.tree, 'uh-session-bar')[0]
  bar.props.onPointerLeave()
  assert.equal(hasClass(h.runtime.rerender(), 'uh-session-tip').length, 0)
  hasClass(h.runtime.tree, 'uh-session-segment')[0].props.onFocus({ currentTarget: segments[0] })
  assert.equal(hasClass(h.runtime.rerender(), 'uh-session-tip').length, 1)
  hasClass(h.runtime.tree, 'uh-session-segment')[0].props.onKeyDown({ key: 'Escape', stopPropagation() {} })
  assert.equal(hasClass(h.runtime.rerender(), 'uh-session-tip').length, 0)
})

test('models show the top three with leading icons and expand to the remaining ones', () => {
  const h = createSessionHarness('zh')
  const view = h.runtime.mount(h.e(h.SessionUsage, { sid: 'session-a', timer: { id: 'timer' } }))
  h.watchers[0].publish(sample)
  let tree = h.runtime.rerender()
  let rows = hasClass(tree, 'uh-session-model')
  assert.deepEqual(rows.map(row => textOf(row).trim().split(/\s+/)[0]), ['claude-sonnet', 'gpt-4o', 'deepseek-v4'])
  assert.equal(rows.length, 3)
  assert.equal(textOf(tree).includes('gemini-pro'), false)
  for (const [index, key] of [[0, 'anthropic'], [1, 'openai'], [2, 'deepseek']]) {
    const icons = nodes(rows[index], child => child.tag === 'MODEL_ICON')
    assert.equal(icons.length, 1)
    assert.equal(icons[0].props.iconKey, key)
    assert.equal(icons[0].props.size, 16)
  }
  const hitNodes = rows.map(row => hasClass(row, 'uh-session-model-hit')[0])
  assert.deepEqual(hitNodes.map(textOf), ['62.5%', '55.6%', '60.0%'], 'each model includes cache writes in the prompt denominator')
  assert.deepEqual(hitNodes.map(node => node.props['aria-label']), ['缓存命中率 62.5%', '缓存命中率 55.6%', '缓存命中率 60.0%'])
  for (const [index, row] of rows.entries()) {
    const main = hasClass(row, 'uh-session-model-main')[0]
    assert.ok(main.children.includes(hitNodes[index]), 'hit rate shares the main row with model name and token count')
    assert.ok(main.children.includes(hasClass(row, 'uh-session-count')[0]), 'token count and hit rate are sibling columns')
    assert.equal(hasClass(row, 'uh-session-model-rate').length, 0, 'no extra labeled hit-rate line is rendered')
  }
  const fills = rows.map(row => hasClass(row, 'uh-session-model-fill')[0])
  assert.equal(fills[0].props.style.width, '100%', 'the most-used model fills the reference line')
  assert.ok(Math.abs(parseFloat(fills[1].props.style.width) - 1200 / 2100 * 100) < 1e-9, 'gpt line is proportional to the max model')
  assert.ok(Math.abs(parseFloat(fills[2].props.style.width) - 1100 / 2100 * 100) < 1e-9, 'deepseek line is proportional to the max model')
  const meters = rows.map(row => hasClass(row, 'uh-session-model-meter')[0])
  assert.deepEqual(meters.map(meter => meter.props.role), ['meter', 'meter', 'meter'])
  assert.deepEqual(meters.map(meter => meter.props['aria-valuenow']), [100, 57.1, 52.4])
  assert.deepEqual(meters.map(meter => meter.props['aria-valuetext']), ['100.0%', '57.1%', '52.4%'])
  assert.equal(meters[0].props['aria-label'], 'claude-sonnet')
  let fold = hasClass(tree, 'uh-session-fold')[0]
  assert.equal(fold.props['aria-expanded'], false)
  assert.equal(fold.props['aria-controls'], hasClass(tree, 'uh-session-models')[0].props.id)
  assert.match(textOf(fold), /展开其余 1 个/)
  fold.props.onClick()
  tree = h.runtime.rerender()
  rows = hasClass(tree, 'uh-session-model')
  assert.equal(rows.length, 4)
  assert.match(textOf(rows[3]), /gemini-pro/)
  const extraHit = hasClass(rows[3], 'uh-session-model-hit')[0]
  assert.equal(textOf(extraHit), '80.0%', 'extra models also show cache hit rate inline')
  assert.equal(extraHit.props['aria-label'], '缓存命中率 80.0%')
  const extraFill = hasClass(rows[3], 'uh-session-model-fill')[0]
  assert.ok(Math.abs(parseFloat(extraFill.props.style.width) - 600 / 2100 * 100) < 1e-9, 'expanded rows use the same session max as reference')
  assert.equal(hasClass(tree, 'uh-session-model-fill')[0].props.style.width, '100%', 'expanding does not change the reference model')
  fold = hasClass(tree, 'uh-session-fold')[0]
  assert.equal(fold.props['aria-expanded'], true)
  assert.match(textOf(fold), /收起/)
  fold.props.onClick()
  tree = h.runtime.rerender()
  assert.equal(hasClass(tree, 'uh-session-model').length, 3)
  h.runtime.unmount()
  assert.equal(h.watchers[0].stopped, true)
})

test('three models need no fold; duplicates are merged before ranking and zero-token models are omitted', () => {
  const h = createSessionHarness('en')
  const rows = h.sessionModels([
    { model: 'deepseek-v4', provider: 'one', input: 300, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    { model: 'deepseek-v4', provider: 'two', input: 400, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
    { model: 'gpt-4o', input: 500 },
    { model: 'claude-sonnet', input: 450 },
    { model: 'gemini-pro', input: 0 },
    { model: 'unknown-small', input: 100 },
  ], 'en')
  assert.deepEqual(rows.map(row => [row.model, row.tokens]), [['deepseek-v4', 800], ['gpt-4o', 500], ['claude-sonnet', 450], ['unknown-small', 100]])
  assert.deepEqual(rows.map(row => row.usageShare), [100, 62.5, 56.25, 12.5])
  assert.deepEqual(rows.map(row => row.hitRate), [0, 0, 0, 0], 'no cache history yields 0.0%')
  const ranked = h.sessionModels(sample.perModel, 'zh')
  assert.deepEqual(ranked.map(row => row.tokens), [2100, 1200, 1100, 600])
  assert.deepEqual(ranked.map(row => Number(row.hitRate.toFixed(1))), [62.5, 55.6, 60, 80])
  assert.ok(ranked.every(row => row.usageShare <= 100) && ranked[0].usageShare === 100)
  const view = h.runtime.mount(h.e(h.SessionModels, { rows: sample.perModel.slice(0, 3), language: 'en' }))
  assert.equal(hasClass(view, 'uh-session-model').length, 3)
  assert.equal(hasClass(view, 'uh-session-fold').length, 0)
  const englishHit = hasClass(view, 'uh-session-model-hit')[0]
  assert.equal(textOf(englishHit), '62.5%')
  assert.equal(englishHit.props.title, 'Cache Hit Rate')
  assert.equal(englishHit.props['aria-label'], 'Cache Hit Rate 62.5%')
})

test('empty, failed, and retry states keep the session panel informative', () => {
  const h = createSessionHarness('zh')
  h.runtime.mount(h.e(h.SessionUsage, { sid: 'empty', timer: {} }))
  h.watchers[0].publish({ sid: 'empty', totals: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }, perModel: [] })
  let tree = h.runtime.rerender()
  assert.match(textOf(tree), /此会话暂无 Token 用量/)
  assert.equal(hasClass(tree, 'uh-session-segment').length, 0)
  h.runtime.unmount()

  const failed = createSessionHarness('zh')
  failed.runtime.mount(failed.e(failed.SessionUsage, { sid: 'error', timer: {} }))
  failed.watchers[0].fail()
  tree = failed.runtime.rerender()
  assert.match(textOf(tree), /会话用量加载失败/)
  const retry = hasClass(tree, 'uh-session-retry')[0]
  retry.props.onClick()
  failed.runtime.rerender()
  assert.equal(failed.watchers.length, 2)
  assert.equal(failed.watchers[0].stopped, true)
  assert.match(textOf(failed.runtime.tree), /正在加载会话用量/)
})

test('session polling encodes the id, ignores stale or mismatched replies, and cleans up its transport', async () => {
  const start = source.indexOf('    // Each mounted session owns its pending request')
  const end = source.indexOf('    const SESSION_MODEL_LIMIT = 3', start)
  assert.ok(start >= 0 && end > start)
  const watchSource = source.slice(start, end)
  const requests = [], listeners = new Map()
  let interval = null, stopped = 0
  const documentValue = {
    hidden: false,
    addEventListener(name, listener) { listeners.set(name, listener) },
    removeEventListener(name, listener) { if (listeners.get(name) === listener) listeners.delete(name) },
  }
  const fetch = (url, options) => {
    let resolve
    const promise = new Promise(done => { resolve = done })
    requests.push({ url, options, resolve })
    return promise
  }
  const factory = new Function('fetch', 'document', watchSource + '\nreturn watchSessionUsage')
  const watchSessionUsage = factory(fetch, documentValue)
  const timer = { interval(callback, ms) { interval = { callback, ms }; return () => { stopped++; interval.stopped = true } } }
  const published = [], failures = [], sid = 's 1/&'
  const stop = watchSessionUsage(sid, timer, data => published.push(data), () => failures.push('fail'))
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/all-usage/session?sid=s%201%2F%26')
  assert.equal(requests[0].options.signal.aborted, false)
  assert.equal(interval.ms, 15000)
  assert.equal(listeners.size, 1)
  const reply = { ok: true, json: async () => ({ ...sample, sid }) }
  requests[0].resolve(reply)
  const settle = () => new Promise(resolve => setImmediate(resolve))
  await settle(); await settle()
  assert.deepEqual(published.map(data => data.sid), [sid])
  assert.equal(failures.length, 0)
  interval.callback()
  assert.equal(requests.length, 2, 'the interval polls when no request is pending')
  requests[1].resolve({ ok: true, json: async () => ({ ...sample, sid: 'other' }) })
  await settle(); await settle()
  assert.equal(published.length, 1, 'a response for another session never replaces the view')
  assert.equal(failures.length, 1)
  stop()
  assert.equal(requests[1].options.signal.aborted, true)
  assert.equal(stopped, 1)
  assert.equal(listeners.size, 0)
  requests[0].resolve(reply)
  await settle(); await settle()
  assert.equal(published.length, 1, 'an already-aborted response cannot publish')
})

test('session styles use host tokens and a pointer-transparent fixed tooltip', () => {
  assert.match(source, /\.uh-session-bar \{[^\n]*position:relative;[^\n]*display:flex;[^\n]*gap:0;[^\n]*height:10px;[^\n]*border-radius:5px;[^\n]*background:color-mix\(/)
  assert.match(source, /body\[data-ds-dark-theme\] \.uh-session-bar \{[^\n]*32%, transparent\)/)
  assert.match(source, /\.uh-session-segment \{[^\n]*height:100%;[^\n]*border-radius:0;[^\n]*transition:filter \.2s ease-in-out, opacity \.2s ease-in-out;/)
  assert.match(source, /\.uh-session-segment:first-child \{ border-radius:5px 0 0 5px; \}/)
  assert.match(source, /\.uh-session-segment:last-child \{ border-radius:0 5px 5px 0; \}/)
  assert.match(source, /\.uh-session-segment:only-child \{ border-radius:5px; \}/)
  assert.match(source, /\.uh-session-segment:hover, \.uh-session-segment\[data-active="true"\] \{ filter:brightness\(1\.18\); \}/)
  assert.match(source, /\.uh-session-summary \{[^\n]*display:flex[^\n]*justify-content:space-between/)
  assert.match(source, /\.uh-session-rate strong \{[^\n]*color:var\(--uh-series-cache-read\)/)
  assert.match(source, /\.uh-session-tip \{[^\n]*position:fixed[^\n]*pointer-events:none/)
  assert.ok(source.includes('background:linear-gradient(color-mix(in srgb, var(--dsw-alias-bg-base) 94%, transparent), color-mix(in srgb, var(--dsw-alias-bg-base) 94%, transparent)), var(--dsw-alias-bg-layer-1, #1a1c20);'), 'session tooltip uses the deeper host surface instead of bright overlay')
  assert.match(source, /--uh-series-input:#018dfc; --uh-series-cache-read:#03c46e; --uh-series-cache-write:#c94aff; --uh-series-output:#fd5a16; --uh-series-reasoning:#7d99c7;/)
  assert.match(source, /\.uh-session-fold\[aria-expanded="true"\] \.uh-session-chevron \{ transform:rotate\(180deg\); \}/)
  assert.match(source, /\.uh-session-model \{ display:flex; flex-direction:column;/)
  assert.match(source, /\.uh-session \{ display:flex; flex-direction:column; gap:8px; padding:2px 6px 3px;/)
  assert.match(source, /\.uh-session-tokens, \.uh-session-models-wrap \{ display:flex; flex-direction:column; gap:6px; min-width:0; \}/)
  assert.match(source, /\.uh-session-models \{ display:flex; flex-direction:column; gap:1px; margin:0 -6px; \}/)
  assert.match(source, /\.uh-session-model \{ display:flex; flex-direction:column; gap:1px; min-width:0; padding:3px 6px 4px;/)
  assert.match(source, /\.uh-session-model-meter \{[^\n]*margin:1px 0 0 24px;/)
  assert.match(source, /\.uh-session-count, \.uh-session-model-hit \{[^\n]*font-variant-numeric:tabular-nums; white-space:nowrap; \}/)
  assert.match(source, /\.uh-session-model-hit \{ width:44px; text-align:right; \}/)
  assert.match(source, /\.uh-session-model-meter \{[^\n]*height:3px;[^\n]*border-radius:999px;[^\n]*overflow:hidden;/)
  assert.match(source, /\.uh-session-model-fill \{ height:100%; border-radius:inherit; background:var\(--uh-series-cache-read\); \}/)
  assert.match(source, /\.uh-session-segment::after \{ content:''; position:absolute; inset:-7px -6px; \}/, '10px bar keeps a 24px high invisible hit target')
  assert.match(source, /background:transparent; color:var\(--dsw-alias-label-secondary\); font:inherit; font-size:12px/, 'the fold discoverability label must use secondary ink')
  assert.match(source, /@media \(prefers-reduced-motion: reduce\) \{ \.uh-session-chevron, \.uh-session-segment \{ transition:none !important; \} \}/)
})
