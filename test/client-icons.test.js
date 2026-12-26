import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { localeHelperSource } from './support/locale-helpers.js'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')

function sourceIndex(marker, from = 0) {
  const index = source.indexOf(marker, from)
  assert.notEqual(index, -1, 'source marker must exist: ' + marker)
  return index
}

function section(start, end) {
  const from = sourceIndex(start)
  return source.slice(from, sourceIndex(end, from + start.length))
}

// Extract an enclosing production call, skipping parentheses inside strings and
// comments. Assertions below execute its actual conditionals and icon props.
function callContaining(marker, { from = 0, callee = 'React.createElement(' } = {}) {
  const at = sourceIndex(marker, from)
  for (let start = source.lastIndexOf(callee, at); start >= from; start = source.lastIndexOf(callee, start - 1)) {
    let depth = 1, quote = '', comment = ''
    for (let index = start + callee.length; index < source.length; index += 1) {
      const char = source[index], next = source[index + 1]
      if (comment === '//') { if (char === '\n') comment = ''; continue }
      if (comment === '/*') { if (char === '*' && next === '/') { comment = ''; index += 1 }; continue }
      if (quote !== '') { if (char === '\\') index += 1; else if (char === quote) quote = ''; continue }
      if (char === '/' && (next === '/' || next === '*')) { comment = '/' + next; index += 1; continue }
      if (char === "'" || char === '"' || char === '`') { quote = char; continue }
      if (char === '(') depth += 1
      if (char === ')') depth -= 1
      if (depth === 0) {
        if (index >= at + marker.length) return source.slice(start, index + 1)
        break
      }
    }
  }
  assert.fail('a complete production call must contain: ' + marker)
}

function createElement(type, config, ...children) {
  const { key, ...props } = config || {}
  return { type, key, props, children: children.flat(Infinity) }
}

const React = {
  Fragment: Symbol.for('react.fragment'),
  createElement,
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useRef: (initial) => ({ current: initial }),
  useEffect: () => {},
}
const locale = new Function(localeHelperSource(source) + '\nreturn { pick, pickFormat }')()
const { LineIcon, geometry } = new Function('React',
  section('    const LINE_ICON_GEOMETRY =', '    const MODEL_ICONS =') + '\nreturn { LineIcon, geometry: LINE_ICON_GEOMETRY }',
)(React)
const components = new Function('React', 'LineIcon', 'useUsageLanguage', 'useDisplayLocation', 'setDisplayLocation', 'uhWindowControlsInset',
  localeHelperSource(source) + '\n' +
  section('    const DISPLAY_LOCATION_IDS =', '    function currentDisplayLocation') + '\n' +
  section('    function UsageLocationMenu(props)', '    const USAGE_UI_STATE_KEY') + '\n' +
  section('    function UsageFilterMenu(props)', '    // Memoised so an unrelated page render') + '\n' +
  section('    function UsageSidebarEntry(props)', '    // The left-panel surface') +
  '\nreturn { UsageLocationMenu, UsageFilterMenu, UsageSidebarEntry, UsagePanelIcon }',
)(React, LineIcon, () => ['en', () => {}], () => 'footer', () => {}, () => 0)

function evaluate(expression, context = {}) {
  const environment = { React, LineIcon, language: 'en', tr: (zh, en) => en, pickFormat: locale.pickFormat, ...context }
  return new Function(...Object.keys(environment), 'return (' + expression + ')')(...Object.values(environment))
}

function nodes(tree) {
  if (tree === null || typeof tree !== 'object') return []
  return [tree, ...(tree.children || []).flatMap(nodes)]
}
function iconElements(tree) { return nodes(tree).filter((node) => node.type === LineIcon) }
function text(tree) {
  if (tree === null || tree === undefined || typeof tree === 'boolean') return ''
  return typeof tree === 'object' ? (tree.children || []).map(text).join('') : String(tree)
}
function onlyIcon(tree, name, size) {
  const icons = iconElements(tree)
  assert.equal(icons.length, 1, 'the semantic label carries one icon')
  assert.equal(icons[0].props.name, name)
  assert.equal(icons[0].props.size, size)
  return icons[0].type(icons[0].props)
}

const SEMANTIC_ICONS = ['chart', 'display', 'panelBottom', 'panelLeft', 'panelBoth', 'provider', 'model', 'requests', 'maintenance', 'preview']

test('semantic icons have distinct registered geometry rather than the chart fallback', () => {
  const shapes = SEMANTIC_ICONS.map((name) => {
    assert.ok(Object.hasOwn(geometry, name), name + ' has its own geometry')
    return JSON.stringify(LineIcon({ name }).children.map(({ type, props }) => ({ type, d: props.d, cx: props.cx, cy: props.cy, r: props.r })))
  })
  assert.equal(new Set(shapes).size, SEMANTIC_ICONS.length, 'different meanings retain different rendered shapes')
})

test('every registered line icon is a decorative 24-unit SVG that inherits the text color', () => {
  for (const name of Object.keys(geometry)) {
    const svg = LineIcon({ name })
    assert.equal(svg.type, 'svg', name)
    assert.equal(svg.props.viewBox, '0 0 24 24', name)
    assert.equal(svg.props.width, 16, name)
    assert.equal(svg.props.height, 16, name)
    assert.equal(svg.props['aria-hidden'], true, name)
    assert.ok(svg.props.className.split(/\s+/).includes('uh-line-icon'), name)
    assert.equal(svg.props.role, undefined, 'decorative icons add no image announcement')
    assert.equal(svg.props.color, undefined, 'the surrounding control owns its color')
    assert.equal(svg.props.style?.color, undefined, 'the SVG does not override its surrounding text color')
    assert.ok(svg.children.length > 0, name)
    for (const shape of svg.children) {
      assert.ok(['path', 'circle'].includes(shape.type), name)
      if (shape.type === 'path') assert.ok(typeof shape.props.d === 'string' && shape.props.d.trim() !== '', name)
      else assert.ok(shape.props.r > 0 && Number.isFinite(shape.props.cx) && Number.isFinite(shape.props.cy), name)
      assert.equal(shape.props.fill, 'none', name)
      assert.equal(shape.props.stroke, 'currentColor', name)
      assert.equal(shape.props.strokeWidth, 1.8, name)
      assert.equal(shape.props.strokeLinecap, 'round', name)
      assert.equal(shape.props.strokeLinejoin, 'round', name)
      assert.equal(shape.props.style, undefined, 'no private palette overrides the inherited stroke')
    }
  }
})

test('line icons preserve caller size and classes and fall back to chart for missing names', () => {
  const svg = LineIcon({ name: 'model', size: 23, className: 'extra' })
  assert.equal(svg.props.width, 23)
  assert.equal(svg.props.height, 23)
  assert.ok(svg.props.className.split(/\s+/).includes('extra'))
  assert.deepEqual(LineIcon({}), LineIcon({ name: 'chart' }))
  assert.deepEqual(LineIcon({ name: 'not-a-registered-icon' }), LineIcon({ name: 'chart' }))
})

test('both statistics entry points carry the chart icon rather than a placement icon', () => {
  for (const wide of [false, true]) {
    const entry = components.UsageSidebarEntry({ timerCtx: {}, wide })
    const button = nodes(entry).find((node) => node.props.className === 'uh-side-entry')
    assert.equal(button.props['aria-label'], 'Usage Statistics')
    onlyIcon(button, 'chart', 17)
    assert.equal(text(button), wide ? 'Usage Statistics' : '')
  }
  for (const size of [undefined, 17, 24]) {
    const element = components.UsagePanelIcon({ size })
    const svg = onlyIcon(element, 'chart', size)
    assert.equal(svg.props.width, size || 16)
    assert.equal(svg.props.height, size || 16)
  }
})

test('the display menu pairs each location label with its own layout icon', () => {
  const menu = components.UsageLocationMenu({ language: 'en', location: 'panel', open: true, onOpenChange: () => {}, onChange: () => {} })
  const trigger = nodes(menu).find((node) => node.props['aria-haspopup'] === 'menu')
  assert.equal(trigger.props['aria-label'], 'Display Location')
  assert.deepEqual(iconElements(trigger).map((icon) => icon.props.name), ['display', 'chevron'])
  const options = nodes(menu).filter((node) => node.props.role === 'menuitemradio')
  assert.deepEqual(options.map(text), ['Bottom Sidebar', 'Left Sidebar', 'Show in Both'])
  assert.deepEqual(options.map((option) => iconElements(option)[0].props.name), ['panelBottom', 'panelLeft', 'panelBoth'])
  assert.deepEqual(options.map((option) => iconElements(option).map((icon) => icon.props.name)), [['panelBottom'], ['panelLeft', 'check'], ['panelBoth']])
  assert.ok(options.every((option) => iconElements(option).every((icon) => icon.props.size === 14)))
})

test('provider and model filter descriptors feed their own icons into the real filter trigger', () => {
  for (const [kind, label] of [['provider', 'Provider filter'], ['model', 'Model filter']]) {
    const element = evaluate(callContaining("className: 'uh-filter-" + kind + "'"), {
      MemoUsageFilterMenu: components.UsageFilterMenu,
      providerFilter: null, providerFilterOptions: [], chooseProvider: () => {},
      modelFilter: null, modelFilterOptions: [], chooseModel: () => {},
    })
    assert.equal(element.props.ariaLabel, label)
    assert.equal(element.props.icon, kind)
    const tree = element.type(element.props)
    const trigger = nodes(tree).find((node) => node.props['aria-haspopup'] === 'listbox')
    assert.deepEqual(iconElements(trigger).map((icon) => icon.props.name), [kind, 'chevron'])
  }
})

test('the model donut title follows each mode’s grouping semantics', () => {
  for (const [modelView, name, label] of [['route', 'model', 'Model Usage'], ['model', 'model', 'Model Usage'], ['provider', 'provider', 'Provider Usage'], ['vendor', 'model', 'Model Vendor Usage']]) {
    const element = evaluate(callContaining('MemoUsageDonutChart, {', { from: sourceIndex('      const modelDonutChart =') }), {
      MemoUsageDonutChart: Symbol('donut'), detailView: 'model', queryKey: 'q', liveQueryVersion: null, modelView, modelDonutItems: [], costDisplayOptions: { currency: 'USD', exchangeRate: null },
    })
    assert.equal(element.props.icon, name)
    assert.equal(element.props.title, label)
    const title = evaluate(callContaining("className: 'uh-donut-title'"), { props: element.props })
    onlyIcon(title, name, 16)
    assert.equal(text(title), label)
  }
})

test('the fourth model view is discoverable and selects the vendor mode', () => {
  const chosen = []
  const controls = evaluate(callContaining("className: 'uh-range uh-model-views'"), { modelView: 'vendor', setModelView: (value) => chosen.push(value) })
  assert.equal(controls.props.role, 'group')
  assert.equal(controls.props['aria-label'], 'Model View Mode')
  const buttons = nodes(controls).filter((node) => node.type === 'button')
  assert.deepEqual(buttons.map(text), ['Combined View', 'By Model', 'By Provider', 'By Model Vendor'])
  assert.deepEqual(buttons.map((button) => button.props['aria-pressed']), [false, false, false, true])
  for (const button of buttons) button.props.onClick()
  assert.deepEqual(chosen, ['route', 'model', 'provider', 'vendor'])
})

test('the model tab, detail title and official-model option all use the model icon', () => {
  const tabs = evaluate(callContaining("className: 'uh-detail-tabs'"), { detailView: 'model', setDetailView: () => {} })
  const modelTab = nodes(tabs).find((node) => node.props.role === 'tab' && node.key === 'model')
  assert.equal(text(modelTab), 'Model Stats')
  onlyIcon(modelTab, 'model', 14)
  const heading = evaluate(callContaining("className: 'uh-tbl-title uh-title-with-icon', style: { margin: 0 }"), { rangeLabel: 'This Month' })
  assert.equal(text(heading), 'Model Usage Details (This Month)')
  onlyIcon(heading, 'model', 16)
  const option = evaluate(callContaining("className: 'uh-language-option uh-pricing-model-option'"), { option: { value: 'model-1', label: 'Model One' } })
  assert.ok(text(option).startsWith('Model One'))
  onlyIcon(option, 'model', 14)
})

test('request totals and use-count cards carry requests rather than time or chart icons', () => {
  const requests = evaluate(callContaining("tr('总请求数', 'Total Requests')"))
  assert.equal(text(requests), 'Total Requests')
  onlyIcon(requests, 'requests', 16)
  const card = new Function('React', 'LineIcon',
    section('      const card =', '      const summaryRateMetric =') + '\nreturn card',
  )(React, LineIcon)
  for (const scopedCountIsCalls of [false, true]) {
    const counter = evaluate(callContaining("tr('匹配调用次数', 'Matching Calls')", { callee: 'card(' }), {
      card, scopedCountIsCalls, fmtCompact: String, animatedTurns: 4, range: 'all', agg: { totals: { sessions: 2 } }, rangeLabel: 'All Time',
    })
    assert.equal(text(nodes(counter).find((node) => node.props.className === 'uh-card-label')), scopedCountIsCalls ? 'Matching Calls' : 'Total Uses')
    onlyIcon(counter, 'requests', 14)
  }
})

test('maintenance has matching title and toolbar icons while preview changes only when busy', () => {
  const heading = evaluate(callContaining("className: 'uh-title-with-icon'", { from: sourceIndex('      const archivePanel =') }))
  assert.equal(text(heading), 'Maintenance')
  onlyIcon(heading, 'maintenance', 16)
  const toolbar = evaluate(callContaining("title: tr('压缩归档旧记录', 'Archive old records')"), {
    archiveBusy: false, pricingSaving: false, pricingSyncing: false, pricingSyncSaving: false,
  })
  assert.equal(text(toolbar), 'Maintenance')
  onlyIcon(toolbar, 'maintenance', 14)
  const previewArchive = () => {}
  for (const archiveBusy of [false, true]) {
    const preview = evaluate(callContaining('onClick: previewArchive'), { archiveBusy, previewArchive })
    assert.equal(preview.props.onClick, previewArchive)
    assert.equal(preview.props.disabled, archiveBusy)
    assert.equal(text(preview), archiveBusy ? 'Planning…' : 'Preview')
    onlyIcon(preview, archiveBusy ? 'refresh' : 'preview', 14)
  }
})
