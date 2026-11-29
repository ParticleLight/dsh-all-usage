import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { localeHelperSource } from './support/locale-helpers.js'

const source = await readFile(new URL('../src/client.js', import.meta.url), 'utf8')
function between(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from)
  assert.ok(from >= 0 && to > from, 'real display-menu boundaries must exist')
  return source.slice(from, to)
}
const component = between('    function UsageLocationMenu(props) {', '    const USAGE_UI_STATE_KEY')
const helpers = between('    const DISPLAY_LOCATION_IDS', '    function currentDisplayLocation')

function eventTarget() {
  const listeners = new Map()
  const captureOf = (options) => options === true || options?.capture === true
  return {
    addEventListener(name, listener, options) {
      const capture = captureOf(options)
      if (!listeners.has(name)) listeners.set(name, new Map())
      if (!listeners.get(name).has(capture)) listeners.get(name).set(capture, new Set())
      listeners.get(name).get(capture).add(listener)
    },
    removeEventListener(name, listener, options) { listeners.get(name)?.get(captureOf(options))?.delete(listener) },
    emit(name, event = {}) {
      for (const callbacks of listeners.get(name)?.values() || []) for (const listener of [...callbacks]) listener(event)
    },
    count(name, capture) {
      const groups = listeners.get(name)
      if (capture !== undefined) return groups?.get(capture)?.size || 0
      return [...(groups?.values() || [])].reduce((sum, callbacks) => sum + callbacks.size, 0)
    },
  }
}

function ancestor({ left = 0, clientLeft = 0, clientWidth = 800, width = clientLeft + clientWidth, overflowX = 'visible', parentElement = null } = {}) {
  return {
    left, clientLeft, clientWidth, width, overflowX, parentElement,
    getBoundingClientRect() { return { left: this.left, right: this.left + this.width, width: this.width } },
  }
}

function styleDeclaration() {
  const values = new Map()
  return {
    setProperty(name, value) { values.set(name, String(value)) },
    getPropertyValue(name) { return values.get(name) || '' },
  }
}

// Refs survive render, then attach to committed nodes before effects run. The
// double implements DOM focus/query/event operations only; menu decisions come
// from the component read above, so the suite also runs without a host React.
function menuHarness({
  language = 'en', location = 'panel', open = false, documentAvailable = true,
  viewportWidth = 800, anchorRight = 260, menuWidth = 176, parentElement = null,
} = {}) {
  const document = Object.assign(eventTarget(), { activeElement: null, documentElement: { clientWidth: viewportWidth } })
  const window = Object.assign(eventTarget(), { getComputedStyle: (element) => ({ overflowX: element.overflowX ?? 'visible' }) })
  const geometry = { right: anchorRight, width: menuWidth }
  const events = [], hooks = [], nodes = new Map()
  let hookIndex, effects, root, pending
  const callbacks = {
    onOpenChange(value) { events.push(['open', value]); pending = { ...pending, open: value } },
    onChange(value) { events.push(['change', value]); pending = { ...pending, location: value } },
  }
  pending = { language, location, open, ...callbacks }
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined) }),
    useRef(initial) {
      const index = hookIndex++
      if (!hooks[index]) hooks[index] = { current: initial }
      return hooks[index]
    },
    useEffect(callback, dependencies) {
      const index = hookIndex++
      const previous = hooks[index]
      if (!previous || dependencies.some((value, offset) => !Object.is(value, previous.dependencies[offset]))) {
        effects.push({ index, callback, dependencies })
      }
    },
  }
  const Menu = new Function('React', 'LineIcon', 'document', 'window',
    localeHelperSource(source) + '\n' + helpers + '\n' + component + '\nreturn UsageLocationMenu')(
    React, () => null, documentAvailable ? document : undefined, window)
  function commit(element, path, parent) {
    if (typeof element !== 'object') return element
    let node = nodes.get(path)
    if (!node || node.type !== element.type) {
      node = {
        type: element.type, style: styleDeclaration(), children: [], clientLeft: 0, clientWidth: 0,
        contains(target) { return this === target || this.children.some((child) => typeof child === 'object' && child.contains(target)) },
        querySelectorAll(selector) {
          const [, attribute, value] = /^\[([^=]+)="([^"]+)"\]$/.exec(selector) || []
          assert.ok(attribute, 'the test DOM must implement the selector it receives: ' + selector)
          const found = []
          const visit = (parent) => {
            for (const child of parent.children) {
              if (typeof child !== 'object') continue
              if (String(child.props[attribute]) === value) found.push(child)
              visit(child)
            }
          }
          visit(this)
          return found
        },
        querySelector(selector) { return this.querySelectorAll(selector)[0] || null },
        focus() { document.activeElement = this },
        getBoundingClientRect: () => ({ right: geometry.right }),
        // This is the browser's max-width clamp, not the component's placement decision.
        get offsetWidth() {
          const limit = Number.parseFloat(this.style.getPropertyValue('--uh-location-max-width'))
          return Number.isFinite(limit) ? Math.min(geometry.width, limit) : geometry.width
        },
        get textContent() { return this.children.map((child) => typeof child === 'object' ? child.textContent : String(child)).join('') },
      }
      nodes.set(path, node)
    }
    node.props = element.props
    node.parentElement = parent
    node.children = element.children.map((child, index) => commit(child, path + '/' + (child?.props?.key ?? index), node))
    if (node.props.ref) node.props.ref.current = node
    return node
  }
  function render(patch = {}) {
    pending = { ...pending, ...patch }
    hookIndex = 0
    effects = []
    root = commit(Menu(pending), 'root', parentElement)
    for (const { index } of effects) hooks[index]?.cleanup?.()
    for (const { index, callback, dependencies } of effects) hooks[index] = { dependencies, cleanup: callback() }
    return root
  }
  function key(name, extra = {}) {
    const event = {
      key: name, target: document.activeElement, currentTarget: root, defaultPrevented: false, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.propagationStopped = true }, ...extra,
    }
    root.props.onKeyDown(event)
    return event
  }
  function unmount() {
    for (const hook of hooks) {
      hook?.cleanup?.()
      if (hook && 'current' in hook) hook.current = null
    }
  }
  render()
  return {
    document, window, geometry, events, render, key, unmount,
    get open() { return pending.open },
    get root() { return root },
    get trigger() { return root.children[0] },
    get menu() { return root.querySelector('[role="menu"]') },
    get menuBounds() {
      const menu = root.querySelector('[role="menu"]')
      if (menu === null) return null
      const right = geometry.right - Number.parseFloat(menu.style.right || '0')
      return { left: right - menu.offsetWidth, right, width: menu.offsetWidth }
    },
    get items() { return root.querySelectorAll('[role="menuitemradio"]') },
  }
}

for (const [language, label, labels] of [
  ['en', 'Display Location', ['Bottom Sidebar', 'Left Sidebar', 'Show in Both']],
  ['zh', '显示位置', ['底侧边栏', '左侧边栏', '均显示']],
]) {
  test(language + ' menu exposes one checked radio and the three display locations', () => {
    const h = menuHarness({ language, location: 'panel', open: true })
    assert.equal(h.trigger.type, 'button')
    assert.equal(h.trigger.props.type, 'button')
    assert.equal(h.trigger.props['aria-haspopup'], 'menu')
    assert.equal(h.trigger.props['aria-expanded'], true)
    assert.equal(h.trigger.props['aria-label'], label)
    assert.equal(h.menu.props['aria-label'], label)
    assert.deepEqual(h.items.map((item) => item.textContent), labels)
    assert.deepEqual(h.items.map((item) => item.props['aria-checked']), [false, true, false])
    assert.ok(h.items.every((item) => item.props.type === 'button' && item.props.tabIndex === -1))
    h.unmount()
  })
}

for (const [location, selected] of [['footer', 0], ['panel', 1], ['both', 2], ['future-value', 0]]) {
  test('opening ' + location + ' focuses its checked radio without changing the preference', () => {
    const h = menuHarness({ location, open: true })
    assert.deepEqual(h.items.map((item) => item.props['aria-checked']), [0, 1, 2].map((index) => index === selected))
    assert.equal(h.document.activeElement, h.items[selected])
    assert.deepEqual(h.events, [])
    h.unmount()
  })
}

test('a controlled location update refreshes checked radios without closing the menu', () => {
  const h = menuHarness({ location: 'panel', open: true })
  for (const [location, selected] of [['both', 2], ['footer', 0], ['panel', 1], ['future-value', 0]]) {
    h.render({ location })
    assert.deepEqual(h.items.map((item) => item.props['aria-checked']), [0, 1, 2].map((index) => index === selected), location)
    assert.equal(h.trigger.props['aria-expanded'], true)
  }
  assert.deepEqual(h.events, [], 'receiving controlled props must not choose a location or close the menu')
  h.unmount()
})

test('the trigger toggles the controlled menu without choosing a location', () => {
  const h = menuHarness()
  assert.equal(h.menu, null)
  assert.equal(h.trigger.props['aria-expanded'], false)
  assert.equal(h.document.count('pointerdown'), 0)
  assert.equal(h.window.count('resize'), 0)
  h.trigger.props.onClick()
  assert.deepEqual(h.events, [['open', true]])
  h.render()
  assert.equal(h.trigger.props['aria-expanded'], true)
  assert.equal(h.document.activeElement, h.items[1])
  h.trigger.props.onClick()
  h.render()
  assert.equal(h.menu, null)
  assert.deepEqual(h.events, [['open', true], ['open', false]])
  h.unmount()
})

for (const key of ['ArrowDown', 'ArrowUp']) {
  test(key + ' opens a closed menu and focuses the selected location', () => {
    const h = menuHarness({ location: 'both' })
    h.trigger.focus()
    assert.equal(h.key(key).defaultPrevented, true)
    h.render()
    assert.equal(h.open, true)
    assert.equal(h.document.activeElement, h.items[2])
    assert.deepEqual(h.events, [['open', true]])
    h.unmount()
  })
}

test('arrows cycle through radios while Home and End reach the boundaries', () => {
  const h = menuHarness({ open: true })
  for (const [key, index] of [['ArrowDown', 2], ['ArrowDown', 0], ['ArrowUp', 2], ['Home', 0], ['End', 2], ['ArrowUp', 1]]) {
    assert.equal(h.key(key).defaultPrevented, true, key + ' must not scroll the dashboard')
    assert.equal(h.document.activeElement, h.items[index], key + ' must move focus')
  }
  assert.deepEqual(h.events, [], 'moving focus must not choose a location or close the menu')
  assert.deepEqual(h.items.map((item) => item.props['aria-checked']), [false, true, false])
  h.unmount()
})

test('Escape closes only the menu and restores its trigger focus', () => {
  const h = menuHarness({ open: true })
  const event = h.key('Escape')
  assert.equal(event.defaultPrevented, true)
  assert.equal(event.propagationStopped, true, 'Escape must not reach the usage sheet close handler')
  assert.equal(h.document.activeElement, h.trigger)
  h.render()
  assert.equal(h.menu, null)
  assert.deepEqual(h.events, [['open', false]])
  assert.equal(h.key('Escape').propagationStopped, false, 'a closed menu must leave Escape to its parent')
  h.unmount()
})

for (const shiftKey of [false, true]) {
  test((shiftKey ? 'Shift+Tab' : 'Tab') + ' closes the menu and preserves native focus navigation', () => {
    const h = menuHarness({ open: true })
    const event = h.key('Tab', { shiftKey })
    assert.equal(event.defaultPrevented, false)
    assert.equal(event.propagationStopped, false)
    assert.equal(h.document.activeElement, h.trigger, 'native Tab starts from the trigger once the radio menu closes')
    h.render()
    assert.equal(h.menu, null)
    assert.deepEqual(h.events, [['open', false]])
    h.unmount()
  })
}

for (const [index, location] of [[0, 'footer'], [1, 'panel'], [2, 'both']]) {
  test('choosing ' + location + ' publishes once before closing and restores the trigger', () => {
    const h = menuHarness({ location: 'both', open: true })
    h.items[index].props.onClick()
    assert.deepEqual(h.events, [['change', location], ['open', false]])
    assert.equal(h.document.activeElement, h.trigger)
    h.render()
    assert.equal(h.menu, null)
    h.render({ open: true })
    assert.equal(h.items[index].props['aria-checked'], true)
    assert.equal(h.document.activeElement, h.items[index])
    h.unmount()
  })
}

test('inside pointers keep the menu open and outside pointers close without taking focus', () => {
  const h = menuHarness({ open: true })
  h.document.emit('pointerdown', { target: h.items[0] })
  assert.deepEqual(h.events, [])
  const outside = { name: 'outside control' }
  h.document.activeElement = outside
  h.document.emit('pointerdown', { target: outside })
  assert.deepEqual(h.events, [['open', false]])
  assert.equal(h.document.activeElement, outside)
  h.render()
  assert.equal(h.menu, null)
  h.unmount()
})

test('focus leaving the menu closes it while movement within the menu keeps it open', () => {
  const h = menuHarness({ open: true })
  h.root.props.onBlur({ currentTarget: h.root, relatedTarget: h.trigger })
  assert.deepEqual(h.events, [])
  const outside = { name: 'next control' }
  h.document.activeElement = outside
  h.root.props.onBlur({ currentTarget: h.root, relatedTarget: outside })
  assert.deepEqual(h.events, [['open', false]])
  assert.equal(h.document.activeElement, outside)
  h.render()
  assert.equal(h.menu, null)
  h.unmount()
})

test('viewport positioning responds to resize and listeners leave on close or unmount', () => {
  const h = menuHarness({ open: true })
  const menu = h.menu
  assert.equal(menu.style.right, '0px')
  assert.equal(h.document.count('pointerdown'), 1)
  assert.equal(h.window.count('resize'), 1)
  h.geometry.right = 140
  h.window.emit('resize')
  assert.equal(menu.style.right, '-44px', 'left clipping is corrected to an 8px margin')
  h.geometry.right = 450
  h.document.documentElement.clientWidth = 320
  h.window.emit('resize')
  assert.equal(menu.style.right, '138px', 'right clipping follows the current viewport width')
  h.render({ language: 'zh' })
  assert.equal(h.document.count('pointerdown'), 1, 'an unchanged open state must not add another listener')
  assert.equal(h.window.count('resize'), 1)
  h.render({ open: false })
  assert.equal(h.document.count('pointerdown'), 0)
  assert.equal(h.window.count('resize'), 0)
  h.render({ open: true })
  assert.equal(h.document.count('pointerdown'), 1)
  assert.equal(h.window.count('resize'), 1)
  h.unmount()
  assert.equal(h.document.count('pointerdown'), 0)
  assert.equal(h.window.count('resize'), 0)
  const right = menu.style.right
  h.geometry.right = 100
  h.window.emit('resize')
  h.document.emit('pointerdown', { target: {} })
  assert.equal(menu.style.right, right, 'a detached menu must not be repositioned')
  assert.deepEqual(h.events, [], 'an unmounted menu must not publish an outside-close callback')
})

test('footer placement excludes the scrollbar from its clipping ancestor', () => {
  const scrollport = ancestor({ left: 8, clientWidth: 289, width: 304, overflowX: 'auto' })
  const h = menuHarness({ open: true, viewportWidth: 320, anchorRight: 312, parentElement: scrollport })
  assert.equal(h.menu.style.getPropertyValue('--uh-location-max-width'), '273px')
  assert.deepEqual(h.menuBounds, { left: 113, right: 289, width: 176 }, 'the menu stays 8px inside the client area, before the scrollbar')
  assert.equal(h.menu.style.right, '23px')
  assert.equal(h.document.count('scroll', true), 1, 'non-bubbling ancestor scrolls need a capture listener')
  assert.equal(h.document.count('scroll', false), 0)
  h.unmount()
})

test('panel placement respects the inset left edge instead of only the viewport', () => {
  const panel = ancestor({ left: 44, clientWidth: 261, overflowX: 'scroll' })
  const h = menuHarness({ open: true, viewportWidth: 320, anchorRight: 160, parentElement: panel })
  assert.equal(h.menu.style.getPropertyValue('--uh-location-max-width'), '245px')
  assert.deepEqual(h.menuBounds, { left: 52, right: 228, width: 176 })
  assert.equal(h.menu.style.right, '-68px', 'the menu shifts right from its trigger to clear the host panel edge')
  h.unmount()
})

test('nested clipping ancestors intersect client edges while visible ancestors do not clip', () => {
  const outer = ancestor({ left: 40, clientLeft: 4, clientWidth: 220, width: 250, overflowX: 'clip' })
  const inner = ancestor({ left: 20, clientLeft: 3, clientWidth: 240, width: 270, overflowX: 'hidden', parentElement: outer })
  const visible = ancestor({ left: 140, clientWidth: 20, parentElement: inner })
  const h = menuHarness({ open: true, viewportWidth: 320, anchorRight: 300, parentElement: visible })
  assert.equal(h.menu.style.getPropertyValue('--uh-location-max-width'), '203px')
  assert.deepEqual(h.menuBounds, { left: 79, right: 255, width: 176 }, 'both clipping ancestors contribute their client border and width')
  assert.deepEqual(h.events, [], 'positioning must preserve the location preference and open state')
  h.unmount()
})

test('an ancestor narrower than the preferred menu reduces its width before positioning', () => {
  const panel = ancestor({ left: 44, clientLeft: 2, clientWidth: 130, width: 145, overflowX: 'hidden' })
  const h = menuHarness({ open: true, viewportWidth: 320, anchorRight: 210, menuWidth: 250, parentElement: panel })
  assert.equal(h.menu.style.getPropertyValue('--uh-location-max-width'), '114px')
  assert.deepEqual(h.menuBounds, { left: 54, right: 168, width: 114 }, 'the visible 114px is used even when both the 176px minimum and content width are larger')
  h.unmount()
})

test('a sub-176px viewport narrows the menu without a clipping ancestor', () => {
  const h = menuHarness({ open: true, viewportWidth: 160, anchorRight: 152 })
  assert.equal(h.menu.style.getPropertyValue('--uh-location-max-width'), '144px')
  assert.deepEqual(h.menuBounds, { left: 8, right: 152, width: 144 })
  h.unmount()
})

test('captured scroll and resize recompute current ancestor bounds and leave no listeners', () => {
  const scrollport = ancestor({ left: 8, clientWidth: 289, width: 304, overflowX: 'auto' })
  const h = menuHarness({ open: true, viewportWidth: 320, anchorRight: 312, parentElement: scrollport })
  scrollport.left = 28
  scrollport.clientWidth = 200
  h.geometry.right = 240
  h.document.emit('scroll', { target: scrollport })
  assert.equal(h.menu.style.getPropertyValue('--uh-location-max-width'), '184px')
  assert.deepEqual(h.menuBounds, { left: 44, right: 220, width: 176 })
  scrollport.left = 0
  scrollport.clientWidth = 140
  h.document.documentElement.clientWidth = 200
  h.window.emit('resize')
  assert.equal(h.menu.style.getPropertyValue('--uh-location-max-width'), '124px')
  assert.deepEqual(h.menuBounds, { left: 8, right: 132, width: 124 })
  h.render({ open: false })
  assert.equal(h.document.count('scroll'), 0, 'closing removes the captured scroll listener with matching options')
  assert.equal(h.window.count('resize'), 0)
  h.render({ open: true })
  assert.equal(h.document.count('scroll', true), 1)
  assert.equal(h.window.count('resize'), 1)
  const menu = h.menu
  const right = menu.style.right
  const maxWidth = menu.style.getPropertyValue('--uh-location-max-width')
  h.unmount()
  assert.equal(h.document.count('scroll'), 0)
  assert.equal(h.window.count('resize'), 0)
  scrollport.clientWidth = 40
  h.geometry.right = 100
  h.document.emit('scroll', { target: scrollport })
  h.window.emit('resize')
  assert.equal(menu.style.right, right, 'an unmounted menu must ignore later scroll and resize')
  assert.equal(menu.style.getPropertyValue('--uh-location-max-width'), maxWidth)
  assert.deepEqual(h.events, [])
})

test('changing language while open remeasures translated content and replaces listeners', () => {
  const scrollport = ancestor({ left: 8, clientWidth: 289, width: 304, overflowX: 'auto' })
  const h = menuHarness({ open: true, viewportWidth: 320, anchorRight: 160, parentElement: scrollport })
  assert.deepEqual(h.menuBounds, { left: 16, right: 192, width: 176 })
  h.geometry.width = 240
  h.render({ language: 'zh' })
  assert.deepEqual(h.menuBounds, { left: 16, right: 256, width: 240 }, 'the still-open menu must be repositioned at the left edge for the new label width')
  assert.deepEqual(h.items.map((item) => item.textContent), ['底侧边栏', '左侧边栏', '均显示'])
  assert.equal(h.document.count('pointerdown'), 1)
  assert.equal(h.document.count('scroll', true), 1)
  assert.equal(h.window.count('resize'), 1)
  h.geometry.width = 176
  h.render({ language: 'en' })
  assert.deepEqual(h.menuBounds, { left: 16, right: 192, width: 176 })
  assert.equal(h.document.count('scroll', true), 1, 'changing language must not accumulate capture listeners')
  h.unmount()
  assert.equal(h.document.count('pointerdown'), 0)
  assert.equal(h.document.count('scroll'), 0)
  assert.equal(h.window.count('resize'), 0)
})

test('location CSS can shrink below its preferred width inside a clipping ancestor', () => {
  const locationRule = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) => match[1].trim() === '.uh-location-options')
  assert.ok(locationRule, 'the placement menu must have a dedicated sizing rule')
  assert.match(locationRule[2], /(?:^|;)\s*min-width\s*:\s*min\(176px,\s*var\(--uh-location-max-width,\s*calc\(100vw - 16px\)\)\)\s*(?:;|$)/)
  assert.match(locationRule[2], /(?:^|;)\s*max-width\s*:\s*var\(--uh-location-max-width,\s*calc\(100vw - 16px\)\)\s*(?:;|$)/)
  assert.match(locationRule[2], /(?:^|;)\s*box-sizing\s*:\s*border-box\s*(?:;|$)/, 'border and padding must remain inside the measured width')
})

test('reduced motion disables the real location menu entrance animation', () => {
  const media = [...source.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)]
  const locationRules = media.flatMap((block) => [...block[1].matchAll(/([^{}]+)\{([^{}]*)\}/g)])
    .filter((rule) => rule[1].split(',').some((selector) => selector.trim() === '.uh-location-options'))
  assert.ok(locationRules.length > 0, 'the reduced-motion media block must include the location options')
  assert.ok(locationRules.some((rule) => /(?:^|;)\s*animation\s*:\s*none\s*!important\s*(?:;|$)/.test(rule[2])), 'the reduced-motion override must disable the menu animation')
  const transitionRules = media.flatMap((block) => [...block[1].matchAll(/([^{}]+)\{([^{}]*)\}/g)])
  const selectors = new Set(transitionRules.flatMap((rule) => rule[1].split(',').map((selector) => selector.trim())))
  for (const selector of ['.uh-location-trigger', '.uh-location-caret', '.uh-location-option']) {
    assert.ok(selectors.has(selector), selector + ' must disable hover/focus transitions for reduced motion')
    assert.ok(transitionRules.some((rule) => rule[1].split(',').some((candidate) => candidate.trim() === selector) && /(?:^|;)\s*transition\s*:\s*none\s*!important\s*(?:;|$)/.test(rule[2])), selector + ' must receive the reduced-motion transition override')
  }
})

test('rendering without a document does not attach browser listeners', () => {
  const h = menuHarness({ open: true, documentAvailable: false })
  assert.equal(h.items.length, 3)
  assert.equal(h.document.count('pointerdown'), 0)
  assert.equal(h.window.count('resize'), 0)
  h.unmount()
})

test('the real toolbar wiring keeps language and location menus mutually exclusive', () => {
  const locationElement = between('            React.createElement(UsageLocationMenu, {', "            React.createElement('div', {").trim().replace(/,$/, '')
  const languageStart = source.indexOf("              React.createElement('button', {", source.indexOf("className: 'uh-language-menu' +"))
  const languageEnd = source.indexOf('              languageMenuOpen ?', languageStart)
  assert.ok(languageStart >= 0 && languageEnd > languageStart, 'the real language trigger must follow the location menu')
  const languageElement = source.slice(languageStart, languageEnd).trim().replace(/,$/, '')
  const chooser = between('      const displayLocation = normalizeDisplayLocation(props.displayLocation)', '      React.useEffect(() => { persistUsageUiState({ detailView })')
  const build = new Function('React', 'UsageLocationMenu', 'LineIcon', 'props', 'language', 'locationMenuOpen', 'languageMenuOpen', 'setLocationMenuOpen', 'setLanguageMenuOpen', 'tr',
    localeHelperSource(source) + '\n' + helpers + '\n' + chooser + '\nreturn { location: ' + locationElement + ', language: ' + languageElement + ' }')
  const state = { location: false, language: true }
  const changes = []
  const setter = (name) => (value) => { state[name] = typeof value === 'function' ? value(state[name]) : value }
  const render = () => build(
    { createElement: (type, props, ...children) => ({ type, props, children }) }, () => null, () => null,
    { displayLocation: 'panel', onDisplayLocationChange: (value) => changes.push(value) }, 'en', state.location, state.language,
    setter('location'), setter('language'), (zh, en) => en)
  let toolbar = render()
  assert.equal(toolbar.location.props.language, 'en')
  assert.equal(toolbar.location.props.location, 'panel')
  assert.equal(toolbar.location.props.open, false)
  toolbar.location.props.onOpenChange(true)
  assert.deepEqual(state, { location: true, language: false })
  toolbar = render()
  assert.equal(toolbar.location.props.open, true)
  toolbar.language.props.onClick()
  assert.deepEqual(state, { location: false, language: true })
  render().location.props.onOpenChange(false)
  assert.equal(state.language, true, 'a late outside-close must preserve a newly opened language menu')
  render().language.props.onClick()
  assert.deepEqual(state, { location: false, language: false })
  render().location.props.onOpenChange(true)
  render().location.props.onChange('both')
  assert.deepEqual(changes, ['both'])
  assert.deepEqual(state, { location: false, language: false })
  render().location.props.onChange('unknown-location')
  assert.deepEqual(changes, ['both', 'footer'], 'the parent must normalize before updating the shared preference')
})
