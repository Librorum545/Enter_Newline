import { readFileSync } from 'node:fs'
import assert from 'node:assert'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

// Minimal React stand-in: elements become plain descriptor objects, and useState
// keeps a per-component hook store so the Settings page can be driven like a
// real render (change a preset, edit a select, click Save, render again).
const hooks = { index: 0, store: [], effects: new Set(), cleanups: [] }
const React = {
  createElement(type, props, ...children) {
    return { type, props: { ...(props ?? {}), children: children.filter(c => c !== undefined && c !== null) } }
  },
  useState(initial) {
    const slot = hooks.index++
    if (!(slot in hooks.store)) hooks.store[slot] = typeof initial === 'function' ? initial() : initial
    const set = value => {
      hooks.store[slot] = typeof value === 'function' ? value(hooks.store[slot]) : value
    }
    return [hooks.store[slot], set]
  },
  // The page subscribes to the side-chat store; a stand-in runs the effect once
  // per mount (the harness re-renders by calling the component again).
  useRef(initial) {
    const slot = `ref-${hooks.index++}`
    if (!(slot in hooks.store)) hooks.store[slot] = { current: initial }
    return hooks.store[slot]
  },
  useEffect(fn) {
    const slot = `effect-${hooks.index++}`
    if (hooks.effects.has(slot)) return
    hooks.effects.add(slot)
    const dispose = fn()
    if (typeof dispose === 'function') hooks.cleanups.push(dispose)
  },
}

class FakeElement {
  constructor() {
    this.rects = [{}]
    this.connected = true
  }

  getClientRects() {
    return this.rects
  }

  get isConnected() {
    return this.connected
  }

  /** No attributes unless a stub overrides this (menus read the highlight here). */
  getAttribute() {
    return null
  }

  /** Only the popup listbox claims a role; everything else matches nothing. */
  matches() {
    return false
  }

  /** No children unless a stub overrides this. */
  querySelectorAll() {
    return []
  }
}

class FakeKeyboardEvent {
  constructor(type, init = {}) {
    this.type = type
    this.defaultPrevented = false
    this.propagationStopped = false
    this.repeat = false
    Object.assign(this, init)
  }

  preventDefault() { this.defaultPrevented = true }
  stopImmediatePropagation() { this.propagationStopped = true }
  getModifierState() { return false }
}

const storage = new Map()
const fakeDocument = {
  composers: [],
  menus: [],
  querySelectorAll(selector) {
    return selector === '[data-composer-input]' ? this.composers : this.menus
  },
}

let listeners = []
const disposers = []
const fakeWindow = {
  __ModuleLoader__: {
    load(registration) { fakeWindow.registration = registration },
  },
  navigator: { languages: ['zh-CN', 'zh', 'en-US', 'en'], language: 'zh-CN' },
  // The recorder installs and removes a capture listener on demand, so removal
  // has to really work here (the plugin relies on it to stay modal-free).
  addEventListener(type, fn) { listeners.push({ type, fn }) },
  removeEventListener(type, fn) {
    listeners = listeners.filter(listener => !(listener.type === type && listener.fn === fn))
  },
  localStorage: {
    getItem: key => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)) },
  },
}

const run = new Function('window', 'document', 'Element', 'KeyboardEvent', source)
run(fakeWindow, fakeDocument, FakeElement, FakeKeyboardEvent)

const registration = fakeWindow.registration
assert.equal(registration.id, 'dsh-enter-newline')

const CONFIG_KEY = 'composer-enter-newline:config'
const LEGACY_BINDINGS_KEY = 'composer-enter-newline:bindings:v1'
const LEGACY_PRESET_KEY = 'composer-enter-newline:preset'
const SIDE_CHAT_KEY = 'composer-enter-newline:sidechat-sync'
const LANGUAGE_KEY = 'composer-enter-newline:language'

/** @returns the stored document, parsed. */
const storedConfig = () => JSON.parse(storage.get(CONFIG_KEY))

// Capture the plugin's console diagnostics instead of printing them.
const logs = { info: [], warn: [] }
const realInfo = console.info
const realWarn = console.warn
console.info = (...args) => { logs.info.push(args) }
console.warn = (...args) => { logs.warn.push(args) }
process.on('exit', () => {
  console.info = realInfo
  console.warn = realWarn
})

const createPlugin = () => registration.factory(name => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})

const mount = ({
  bindings, preset, disabled, extras, config, legacy, busyEnter, sidebar, sidebarVersion, sidechatFollow, host,
  languages = ['zh-CN', 'zh', 'en-US', 'en'], clipboard, language,
  sidebarRight, desktopFiles, fetch: fetchStub,
} = {}) => {
  listeners = []
  disposers.length = 0
  hooks.index = 0
  hooks.store.length = 0
  hooks.effects.clear()
  hooks.cleanups.length = 0
  fakeDocument.composers = []
  fakeDocument.menus = []
  storage.delete(CONFIG_KEY)
  storage.delete(LEGACY_BINDINGS_KEY)
  storage.delete(LEGACY_PRESET_KEY)
  storage.delete(LANGUAGE_KEY)
  fakeWindow.navigator = {
    languages: [...languages],
    language: languages[0] ?? '',
    ...(clipboard === undefined ? {} : { clipboard }),
  }
  // Every mount starts from an explicit HTTP stand-in; tests that care about
  // the changelog endpoint replace it instead of reaching the real network.
  fakeWindow.fetch = fetchStub ?? (async () => ({ ok: false, status: 404, json: async () => ({}) }))
  if (config !== undefined) {
    storage.set(CONFIG_KEY, JSON.stringify(config))
  } else if (legacy !== undefined) {
    // The pre-1.6 shape: what an upgrade finds on the first boot.
    if (legacy.bindings !== undefined) storage.set(LEGACY_BINDINGS_KEY, JSON.stringify(legacy.bindings))
    if (legacy.preset !== undefined) storage.set(LEGACY_PRESET_KEY, legacy.preset)
  } else if (bindings !== undefined || preset !== undefined || disabled !== undefined || extras !== undefined) {
    storage.set(CONFIG_KEY, JSON.stringify({
      preset: preset ?? 'plugin',
      bindings: bindings ?? { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' },
      disabled: disabled ?? { enter: false, ctrlEnter: false, shiftEnter: false },
      extras: extras ?? { enter: [], ctrlEnter: [], shiftEnter: [] },
    }))
  }
  if (sidechatFollow === undefined) storage.delete(SIDE_CHAT_KEY)
  else storage.set(SIDE_CHAT_KEY, sidechatFollow ? 'on' : 'off')
  if (language !== undefined) storage.set(LANGUAGE_KEY, language)

  const plugin = createPlugin()
  const registrations = []
  const dictionaries = []
  const conversationForm = {
    getSnapshot: () => ({ value: busyEnter === undefined ? undefined : { busyEnter } }),
  }
  const sidebarForm = sidebar === undefined
    ? null
    : makeForm({ value: { pluginSettings: { sidechat: { submitKey: sidebar } } } })
  // This plugin's own settings row: present only when a test asks for a Host.
  const hostForm = host === undefined ? null : makeForm(host)
  const held = {
    form: sidebarForm,
    namespaces: sidebarForm === null
      ? []
      : [{
        ns: 'better-sidebar',
        // The wire schema is schemastery's compressed envelope: the root node
        // lives at refs[uid], not on the envelope.
        schema: {
          uid: 15,
          refs: {
            15: { type: 'object', dict: { pluginSettings: 13, tabsEnabled: 14 } },
            13: { type: 'dict', inner: 1 },
            14: { type: 'dict', inner: 6 },
          },
        },
      }],
  }
  const mirrorListeners = new Set()
  const mirror = {
    getSnapshot: () => ({ status: 'ready', view: { namespaces: held.namespaces, writable: true, hasDocument: true }, error: null }),
    subscribe(fn) { mirrorListeners.add(fn); return () => mirrorListeners.delete(fn) },
    ensure: async () => {},
    acceptView() {},
    setNamespaces(namespaces) {
      held.namespaces = namespaces
      for (const fn of [...mirrorListeners]) fn()
    },
  }
  const configForms = {
    get(namespace) {
      if (namespace === 'ui-conversation') return conversationForm
      if (namespace === 'composer-enter-newline' && hostForm !== null) return hostForm
      if (namespace === 'better-sidebar' && sidebarForm !== null) return sidebarForm
      throw new Error(`unexpected namespace: ${namespace}`)
    },
    describe: () => mirror,
  }
  const ctx = {
    // Keep the disposers instead of running them at once: the real ctx.effect()
    // returns a teardown that DSH calls on disable/reload, and one test below
    // exercises that teardown (the diagnostics API must disappear with it).
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
    inject(deps, callback) {
      const scopedEffect = (fn) => {
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose)
      }
      if (deps.includes('configForms')) callback({ configForms, effect: scopedEffect })
      else if (deps.includes('betterSidebar') && sidebarVersion !== undefined) {
        callback({ betterSidebar: { version: sidebarVersion }, effect: scopedEffect })
      } else if (deps.includes('sidebarRight') && sidebarRight !== undefined && sidebarRight !== null) {
        callback({ sidebarRight, effect: scopedEffect })
      } else if (deps.includes('remote') && desktopFiles !== undefined && desktopFiles !== null) {
        callback({ remote: { desktopFiles }, effect: scopedEffect })
      }
    },
    get(name) {
      if (name === 'betterSidebar' && sidebarVersion !== undefined) return { version: sidebarVersion }
      return undefined
    },
    locale: {
      register(ns, dicts) {
        assert.equal(ns, 'composer-enter-newline')
        assert.ok(dicts.zh && dicts.en)
        dictionaries.push(dicts)
        return () => {}
      },
      bind: () => key => dictionaries[0].zh[key] ?? `!!${key}`,
    },
    slots: {
      inject(name, fn) { fn() },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  return { plugin, registrations, dictionaries, disposers, sidebarForm, mirror, hostForm }
}

/** Apply one settings path op the way the Host does (creating maps as needed). */
const applySet = (value, path, next) => {
  if (path.length === 0) return next
  const [head, ...rest] = path
  const base = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  return { ...base, [head]: applySet(base[head], rest, next) }
}

/** A settings form stand-in: snapshots, subscriptions, and Host-like echoes. */
const makeForm = ({ status = 'ready', value = undefined, user = {}, revision = 1 } = {}) => {
  const subscribers = new Set()
  const form = {
    calls: [],
    accept: true,
    fail: false,
    hold: null,
    snapshot: { status, value, base: {}, user, revision, writable: true },
    getSnapshot: () => form.snapshot,
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn) },
    emit(patch) {
      form.snapshot = { ...form.snapshot, ...patch }
      for (const fn of [...subscribers]) fn()
    },
    async mutate(ops) {
      form.calls.push(ops)
      if (form.hold !== null) await form.hold
      if (form.fail) throw new Error('settings transport is offline')
      if (!form.accept) return false
      let next = form.snapshot.value
      for (const op of ops) next = applySet(next, op.path, op.value)
      // The real Host answers with the accepted namespace view.
      form.emit({ value: next, revision: form.snapshot.revision + 1 })
      return true
    },
  }
  return form
}

/** One popup: a shell that contains a listbox carrying (or not) the highlight. */
const makeMenu = ({ highlight = false } = {}) => {
  const listbox = Object.assign(new FakeElement(), {
    matches: selector => selector === '[role="listbox"]',
    getAttribute: name => (name === 'aria-activedescendant' && highlight ? 'dsh-slash-option-commands-0' : null),
  })
  return Object.assign(new FakeElement(), {
    querySelectorAll: selector => (selector === '[role="listbox"]' ? [listbox] : []),
  })
}

const makeCard = (menus = []) => ({
  querySelectorAll: () => menus,
})

const makeComposer = ({ card = null, phase = 'plain', editable = true } = {}) => {
  const composer = Object.assign(new FakeElement(), {
    isContentEditable: editable,
    hasAttribute: () => false,
    getAttribute: name => (name === 'data-phase' ? phase : null),
    events: [],
    dispatchEvent(event) { this.events.push(event); return true },
    closest(selector) {
      if (selector === '[data-composer-input]') return composer
      if (selector === '[data-composer-card]') return card
      return null
    },
  })
  return composer
}

const makeTarget = composer => Object.assign(new FakeElement(), {
  closest(selector) {
    if (selector === '[data-composer-input]') return composer
    if (selector === '[data-composer-card]') return composer.closest('[data-composer-card]')
    return null
  },
})

const fire = type => {
  for (const listener of listeners.filter(l => l.type === type)) listener.fn()
}

const press = (composer, init = {}, target = null) => {
  composer.events.length = 0
  const event = new FakeKeyboardEvent('keydown', {
    key: 'Enter',
    keyCode: 13,
    target: target ?? makeTarget(composer),
    ...init,
  })
  for (const listener of listeners.filter(l => l.type === 'keydown')) listener.fn(event)
  return { event, replay: composer.events[0] }
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Flatten a React stand-in tree to elements and text. */
const flatten = (node, out = []) => {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { node.forEach(child => flatten(child, out)); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (typeof node.type === 'function') {
    const rendered = node.type({ ...node.props, children: undefined })
    flatten(rendered, out)
    return out
  }
  out.push(node)
  flatten(node.props?.children, out)
  return out
}
const textOf = node => flatten(node).filter(item => typeof item === 'string').join('')
const elementsOf = (node, type) => flatten(node).filter(item => typeof item === 'object' && item.type === type)

// --- registration ----------------------------------------------------------
const first = mount()
assert.deepEqual([...first.plugin.inject], ['slots', 'locale'])
const section = first.registrations.find(r => r.options.name === 'settings.section')
const icon = first.registrations.find(r => r.options.name === 'settings.section.icon')
assert.ok(section, 'registers a settings.section')
assert.ok(icon, 'registers a settings.section.icon')
assert.equal(section.options.id, 'composer-enter-newline')
assert.equal(icon.options.id, 'composer-enter-newline')
assert.equal(section.options.locale, 'composer-enter-newline')
assert.equal(section.options.order, 5)
assert.equal(section.options.label(), 'Enter 换行')

// The page configures these three gestures in this order, with these defaults.
const t = first.plugin.__test
const {
  DEFAULT_BINDINGS, DEFAULT_DISABLED, GESTURES, ORIGINAL_CHORDS,
  normalizeBindings, normalizeConfig, sameConfig, validateConfig, defaultConfig,
  chordOf, canonicalChord, formatChord, chordProblem, chordWarning, ownerIn,
} = t
assert.deepEqual(GESTURES.map(g => g.keyCap), ['Enter', 'Ctrl/Cmd+Enter', 'Shift+Enter'])
assert.deepEqual(DEFAULT_BINDINGS, { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' })
assert.deepEqual(DEFAULT_DISABLED, { enter: false, ctrlEnter: false, shiftEnter: false })
assert.deepEqual(ORIGINAL_CHORDS, { enter: 'Enter', ctrlEnter: 'Ctrl+Enter', shiftEnter: 'Shift+Enter' })
assert.equal(t.CONFIG_KEY, CONFIG_KEY, 'one storage key')
assert.equal(t.LEGACY_BINDINGS_KEY, LEGACY_BINDINGS_KEY)
assert.equal(t.LEGACY_PRESET_KEY, LEGACY_PRESET_KEY)

/** @returns a whole document with the given parts, defaults filled. */
const doc = (patch = {}) => ({ ...defaultConfig(), ...patch })

// Save-time rule: keep at least one line break and one send, across the
// enabled original keys and every recorded chord.
assert.equal(validateConfig(doc({ bindings: { enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'queue' } })), 'error.noNewline')
assert.equal(validateConfig(doc({ bindings: { enter: 'newline', ctrlEnter: 'newline', shiftEnter: 'newline' } })), 'error.allNewline')
assert.equal(validateConfig(doc({ bindings: { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'steer' } })), null)
assert.equal(validateConfig(doc({ bindings: { enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'newline' } })), null)
// A disabled key contributes nothing: all three off with no extras is refused.
assert.equal(
  validateConfig(doc({ disabled: { enter: true, ctrlEnter: true, shiftEnter: true } })),
  'error.noNewline',
  'disabling every key leaves nothing to break the line',
)
// A recorded chord still works on a disabled row, so it can carry the action.
assert.equal(
  validateConfig(doc({
    disabled: { enter: true, ctrlEnter: true, shiftEnter: true },
    extras: { enter: ['Alt+Enter'], ctrlEnter: ['Alt+S'], shiftEnter: [] },
  })),
  null,
  'recorded chords carry the line break and the send even with every original key off',
)
// Illegal chords never survive normalization, so they cannot reach a save.
assert.equal(
  validateConfig(doc({ extras: { enter: ['q'], ctrlEnter: [], shiftEnter: [] } })),
  'error.printable',
  'a bare printable chord is refused',
)

// A partial or malformed map completes from the defaults.
assert.deepEqual(normalizeBindings({ enter: 'queue' }), { enter: 'queue', ctrlEnter: 'steer', shiftEnter: 'queue' })
assert.deepEqual(normalizeBindings(null), { ...DEFAULT_BINDINGS })

// A malformed document is repaired, not trusted: bad chords and duplicates are
// dropped (a hand-edited YAML must never break the keydown path).
assert.deepEqual(normalizeConfig(null), defaultConfig())
assert.deepEqual(
  normalizeConfig({ preset: 'dsh', bindings: { enter: 'explode' }, disabled: { enter: 1 } }).bindings,
  { ...DEFAULT_BINDINGS },
)
assert.deepEqual(
  normalizeConfig({ extras: { enter: ['Alt+Enter', 'alt+enter', 'q', 'Enter'] } }).extras,
  { enter: ['Alt+Enter'], ctrlEnter: [], shiftEnter: [] },
  'duplicates, illegal chords and original keys are dropped',
)
assert.deepEqual(
  normalizeConfig({ extras: { enter: ['Ctrl+E'], ctrlEnter: ['CTRL+e'] } }).extras,
  { enter: ['Ctrl+E'], ctrlEnter: [], shiftEnter: [] },
  'canonicalization collapses two spellings of one chord',
)

// Chord normalization: modifier order, aliases, letters, named keys.
const key = (k, extra = {}) => ({ key: k, ...extra })
assert.equal(chordOf(key('j', { ctrlKey: true })), 'Ctrl+J')
assert.equal(chordOf(key('j', { shiftKey: true, ctrlKey: true, altKey: true })), 'Ctrl+Alt+Shift+J')
assert.equal(chordOf(key('Enter', { altKey: true })), 'Alt+Enter')
assert.equal(chordOf(key('Enter', { metaKey: true })), 'Ctrl+Enter', 'Cmd/Meta is the primary modifier')
assert.equal(chordOf(key(' ')), 'Space')
assert.equal(chordOf(key('ArrowUp', { ctrlKey: true })), 'Ctrl+ArrowUp')
assert.equal(chordOf(key('F7')), 'F7')
assert.equal(chordOf(key('Control', { ctrlKey: true })), null, 'a bare modifier is not a chord')
assert.equal(chordOf(key('Shift', { shiftKey: true })), null)
assert.equal(chordOf({ code: 'KeyQ', ctrlKey: true }), 'Ctrl+Q', 'falls back to the physical key')
assert.equal(canonicalChord('shift+ctrl+j'), 'Ctrl+Shift+J')
assert.equal(canonicalChord('cmd+enter'), 'Ctrl+Enter')
assert.equal(canonicalChord('alt + enter'), 'Alt+Enter')
assert.equal(canonicalChord('f7'), 'F7')
assert.equal(canonicalChord('Ctrl+'), null)
assert.equal(canonicalChord('Enter+J'), null)
assert.equal(formatChord('Ctrl+Shift+J'), 'Ctrl+Shift+J')

// The legality rules: what the recorder refuses, and why.
assert.equal(chordProblem('Ctrl+W'), 'error.reserved', 'the browser closes the tab first')
assert.equal(chordProblem('F5'), 'error.reserved')
assert.equal(chordProblem('Ctrl+Shift+J'), 'error.reserved', 'devtools')
assert.equal(chordProblem('Alt+F4'), 'error.reserved')
assert.equal(chordProblem('Escape'), 'error.escape')
assert.equal(chordProblem('Ctrl+Escape'), 'error.escape')
assert.equal(chordProblem('q'), 'error.printable')
assert.equal(chordProblem('Shift+Q'), 'error.printable', 'Shift is not a real modifier for typing')
assert.equal(chordProblem('Tab'), 'error.printable')
assert.equal(chordProblem('Space'), 'error.printable')
assert.equal(chordProblem('Enter'), null)
assert.equal(chordProblem('Shift+Enter'), null)
assert.equal(chordProblem('Alt+Enter'), null)
assert.equal(chordProblem('Ctrl+Alt+E'), null, 'AltGr-risky, but allowed with a warning')
assert.equal(chordWarning('Ctrl+Alt+E'), 'warn.altgr')
assert.equal(chordWarning('Ctrl+E'), null)
assert.equal(chordProblem('F7'), null, 'a lone function key is usable')
assert.equal(chordProblem('Ctrl+F7'), null)

// Ownership sees originals (and their disabled state) before recorded chords.
assert.deepEqual(ownerIn(defaultConfig(), 'Enter'), { kind: 'original', gesture: 'enter' })
assert.deepEqual(
  ownerIn(doc({ disabled: { enter: true, ctrlEnter: false, shiftEnter: false } }), 'Enter'),
  { kind: 'disabled', gesture: 'enter' },
)
assert.deepEqual(
  ownerIn(doc({ extras: { enter: [], ctrlEnter: ['Alt+Enter'], shiftEnter: [] } }), 'Alt+Enter'),
  { kind: 'extra', gesture: 'ctrlEnter', index: 0 },
)
assert.equal(ownerIn(defaultConfig(), 'Ctrl+Q'), null)

// Dictionaries stay key-for-key balanced, and cover the page's copy.
const zh = first.dictionaries[0].zh
const en = first.dictionaries[0].en
assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
assert.deepEqual(Object.keys(zh).sort(), [
  'action.newline', 'action.queue', 'action.steer',
  'anchor.found', 'anchor.missing', 'anchor.unknown',
  'button.discard', 'button.restoreDefault', 'button.save',
  'changelog.closeFailed', 'changelog.previewFailed',
  'changelog.reason.closeUnavailable', 'changelog.reason.desktopChecking',
  'changelog.reason.desktopMissing', 'changelog.reason.desktopUnreachable',
  'changelog.reason.desktopUnsupported', 'changelog.reason.hostOffline',
  'changelog.reason.hostUnavailable', 'changelog.reason.loading',
  'changelog.reason.missing', 'changelog.reason.noSession',
  'changelog.reason.previewUnavailable', 'changelog.revealFailed', 'changelog.revealing',
  'chord.disable', 'chord.disableAria',
  'chord.record', 'chord.recording', 'chord.remove',
  'diagnostics.copy',
  'error.action', 'error.allNewline', 'error.conflict', 'error.dshConflict', 'error.duplicate',
  'error.escape', 'error.noNewline', 'error.printable', 'error.reserved',
  'io.badChord', 'io.badJson', 'io.badShape', 'io.copy', 'io.copyFailed', 'io.copied',
  'io.export', 'io.import', 'io.imported', 'io.title',
  'language.hint', 'language.system', 'language.title',
  'nav', 'page.title',
  'preset.dsh', 'preset.dsh.desc', 'preset.plugin', 'preset.plugin.desc', 'preset.title',
  'project.changelog', 'project.github', 'project.githubLink', 'project.info',
  'project.npm', 'project.npmLink', 'project.reveal',
  'row.ctrlEnter', 'row.enter', 'row.shiftEnter',
  'select.aria',
  'shortcuts.disabled', 'shortcuts.fallback', 'shortcuts.jump', 'shortcuts.title',
  'sideChat.conflict', 'sideChat.follow', 'sideChat.limit',
  'sideChat.loading', 'sideChat.missing', 'sideChat.mode.enter', 'sideChat.mode.modEnter',
  'sideChat.rejected', 'sideChat.synced', 'sideChat.title', 'sideChat.unsupported',
  'status.draft', 'status.dsh', 'status.none', 'status.plugin', 'status.saved',
  'storage.host', 'storage.hostOffline', 'storage.hostRejected', 'storage.hostWaiting',
  'storage.localOnly', 'storage.volatile',
  'warn.altgr',
  // 1.8.0 named key-scheme library copy.
  ...Object.keys(zh).filter(key => key.startsWith('schemes.')),
].sort())
assert.equal(zh['action.newline'], '换行', 'the action is called 换行, not 插入换行')
assert.equal(zh['nav'], 'Enter 换行')
assert.equal('shortcuts.hint' in zh, false, 'the recording hint paragraph was removed')
assert.equal('shortcuts.hint' in en, false, 'the English recording hint paragraph was removed')
assert.equal('schemes.state.empty' in zh, false, 'an empty scheme library shows no placeholder copy')
assert.equal('schemes.state.empty' in en, false, 'an empty scheme library shows no English placeholder copy')
for (const [key, value] of Object.entries(zh)) {
  assert.equal(/[，。；：（）]/.test(value), false, `${key} uses half-width punctuation: ${value}`)
  assert.equal(/[,;:](?=\S)/.test(value), false, `${key} has a space after punctuation: ${value}`)
  assert.equal(/\)(?=[\u4e00-\u9fffA-Za-z0-9])/.test(value), false, `${key} has a space after a closing parenthesis: ${value}`)
  assert.equal(value.endsWith('。'), false, `${key} has no sentence-final full stop: ${value}`)
}

// --- activation log --------------------------------------------------------
const activeLog = logs.info.find(args => args[0] === '[dsh-enter-newline]' && args[1] === 'active')
assert.ok(activeLog, 'apply logs an active line with the package prefix')
assert.equal(activeLog[2].preset, 'plugin')
assert.deepEqual(activeLog[2].bindings, { ...DEFAULT_BINDINGS })

// --- default bindings ------------------------------------------------------
mount({ busyEnter: undefined })

let { event, replay } = press(makeComposer())
assert.ok(event.defaultPrevented, 'Enter is intercepted')
assert.equal(replay.shiftKey, true, 'Enter (newline) replays as Shift+Enter')

;({ event, replay } = press(makeComposer(), { ctrlKey: true }))
assert.ok(event.defaultPrevented, 'Ctrl+Enter is intercepted')
assert.equal(replay.ctrlKey, true, 'Ctrl+Enter (steer) replays the accelerated chord')
assert.equal(replay.shiftKey, false)

;({ event, replay } = press(makeComposer(), { shiftKey: true }))
assert.ok(event.defaultPrevented, 'Shift+Enter (queue) is intercepted')
assert.equal(replay.ctrlKey, false, 'Shift+Enter (queue) replays plain Enter')
assert.equal(replay.shiftKey, false)

;({ event, replay } = press(makeComposer(), { ctrlKey: true, shiftKey: true }))
assert.ok(!event.defaultPrevented, 'Ctrl+Shift+Enter stays untouched')
assert.equal(replay, undefined)

// Cmd is the same primary modifier as Ctrl, so both primaries together are
// still the Ctrl+Enter row (there is no separate "both" gesture any more).
;({ event, replay } = press(makeComposer(), { ctrlKey: true, metaKey: true }))
assert.ok(event.defaultPrevented, 'Ctrl+Cmd+Enter resolves to Ctrl+Enter')
assert.equal(replay.ctrlKey, true)

;({ event } = press(makeComposer(), { isComposing: true }))
assert.ok(!event.defaultPrevented, 'IME composition Enter stays untouched')

// An unbound chord is left completely alone: no preventDefault, no decision.
mount({ busyEnter: 'queue' })
;({ event } = press(makeComposer(), { altKey: true }))
assert.ok(!event.defaultPrevented, 'Alt+Enter is unbound by default and left to DSH')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().lastKey, null, 'an unbound chord is not recorded')

// --- steering preference flips the chord -----------------------------------
mount({ busyEnter: 'steer' })
;({ replay } = press(makeComposer(), { ctrlKey: true }))
assert.equal(replay.ctrlKey, false, 'with steer preferred, a steer action uses plain Enter')
;({ replay } = press(makeComposer(), { shiftKey: true }))
assert.equal(replay.ctrlKey, true, 'with steer preferred, a queue action uses the chord')

// --- a saved map drives the gestures --------------------------------------
mount({ bindings: { enter: 'queue', ctrlEnter: 'newline', shiftEnter: 'newline' }, busyEnter: 'queue' })
;({ replay } = press(makeComposer()))
assert.equal(replay.ctrlKey, false, 'saved Enter=queue replays plain Enter')
;({ replay } = press(makeComposer(), { ctrlKey: true }))
assert.equal(replay.shiftKey, true, 'saved Ctrl+Enter=newline replays Shift+Enter')
;({ event } = press(makeComposer(), { shiftKey: true }))
assert.ok(!event.defaultPrevented, 'Shift+Enter mapped to a line break keeps the native path')

// An invalid stored map falls back to the defaults instead of breaking input.
mount({ bindings: { enter: 'explode', ctrlEnter: 42 } })
;({ replay } = press(makeComposer()))
assert.equal(replay.shiftKey, true, 'unknown actions fall back to the defaults')

// --- recorded equivalent keys ---------------------------------------------
const queueComposer = makeComposer()
mount({
  extras: { enter: [], ctrlEnter: [], shiftEnter: ['Alt+Enter'] },
  busyEnter: 'queue',
})
assert.equal(storedConfig().extras.shiftEnter.length, 1, 'the document holds the recorded chord')
let pressed = press(queueComposer, { altKey: true })
assert.ok(pressed.event.defaultPrevented, 'a recorded chord is intercepted')
assert.equal(pressed.replay.key, 'Enter', 'it replays the composer gesture, not itself')
assert.equal(pressed.replay.altKey, false)
assert.equal(pressed.replay.ctrlKey, false, 'Shift+Enter=queue means a plain Enter replay')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().lastKey.chord, 'Alt+Enter', 'the actual chord is recorded')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().lastKey.gesture, 'shiftEnter', 'its row is recorded')
// The original key keeps working next to the recorded one.
pressed = press(queueComposer, { shiftKey: true })
assert.ok(pressed.event.defaultPrevented, 'the original key still works')
assert.equal(pressed.replay.ctrlKey, false)

// A chord recorded on the Enter row carries the Enter row's action.
mount({ extras: { enter: ['Ctrl+E'], ctrlEnter: [], shiftEnter: [] } })
pressed = press(makeComposer(), { ctrlKey: true, key: 'e' })
assert.ok(pressed.event.defaultPrevented, 'Ctrl+E on the Enter row is intercepted')
assert.equal(pressed.replay.shiftKey, true, 'it inserts a line break')
assert.equal(pressed.replay.key, 'Enter')

// --- a disabled original key ----------------------------------------------
mount({ disabled: { enter: true, ctrlEnter: false, shiftEnter: false }, busyEnter: 'queue' })
const disabledComposer = makeComposer()
pressed = press(disabledComposer)
assert.ok(pressed.event.defaultPrevented, 'a disabled key is swallowed')
assert.ok(pressed.event.propagationStopped, 'and never reaches the composer keymap')
assert.equal(pressed.replay, undefined, 'nothing is replayed: no send, no line break')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().lastKey.decision, 'disabled')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().lastKey.chord, 'Enter')
// The other rows are untouched.
pressed = press(disabledComposer, { ctrlKey: true })
assert.equal(pressed.replay.ctrlKey, true, 'the steer row still sends')

// A disabled key with a recorded chord on the same row: the chord still works.
mount({
  disabled: { enter: true, ctrlEnter: false, shiftEnter: false },
  extras: { enter: ['Alt+Enter'], ctrlEnter: [], shiftEnter: [] },
  busyEnter: 'queue',
})
pressed = press(makeComposer(), { altKey: true })
assert.ok(pressed.event.defaultPrevented, 'the recorded chord is still live')
assert.equal(pressed.replay.shiftKey, true, 'and still breaks the line')
pressed = press(makeComposer())
assert.equal(pressed.replay, undefined, 'while the original key stays off')

// --- default preset (follow DSH) ------------------------------------------
mount({ preset: 'dsh' })
for (const init of [{}, { ctrlKey: true }, { shiftKey: true }]) {
  ;({ event, replay } = press(makeComposer(), init))
  assert.ok(!event.defaultPrevented, 'default preset lets every gesture through')
  assert.equal(replay, undefined, 'default preset dispatches nothing')
}
// Under the default preset a disabled key and a recorded chord are native too.
mount({
  preset: 'dsh',
  disabled: { enter: true, ctrlEnter: false, shiftEnter: false },
  extras: { enter: [], ctrlEnter: [], shiftEnter: ['Alt+Enter'] },
})
for (const init of [{}, { altKey: true }]) {
  ;({ event, replay } = press(makeComposer(), init))
  assert.ok(!event.defaultPrevented, 'the default preset ignores the whole document')
  assert.equal(replay, undefined)
}
assert.equal(fakeWindow.__dshEnterNewline.getStatus().lastKey.decision, 'preset-dsh')

// --- menu arbitration (three states) ---------------------------------------
// A visible listbox elsewhere on the page no longer disables the composer.
mount()
const ownCard = makeCard()
const scoped = makeComposer({ card: ownCard })
fakeDocument.menus = [new FakeElement()]
;({ event, replay } = press(scoped))
assert.ok(event.defaultPrevented, 'a listbox outside the composer card does not block the keys')
assert.equal(replay.shiftKey, true)

// A highlight means the popup owns Enter: the key passes through untouched.
ownCard.querySelectorAll = () => [makeMenu({ highlight: true })]
;({ event, replay } = press(scoped))
assert.ok(!event.defaultPrevented, 'a highlighted candidate keeps Enter')
assert.equal(replay, undefined)

// A popup without a highlight would fall through to DSH's submit, so the
// plugin swallows the gesture: no send, no line break.
ownCard.querySelectorAll = () => [makeMenu()]
;({ event, replay } = press(scoped))
assert.ok(event.defaultPrevented, 'a popup without a highlight swallows Enter')
assert.ok(event.propagationStopped, 'the swallowed Enter never reaches the composer keymap')
assert.equal(replay, undefined, 'nothing is replayed while the popup has no highlight')

// The same popup state swallows the accelerated send chord too.
;({ event, replay } = press(scoped, { ctrlKey: true }))
assert.ok(event.defaultPrevented, 'a popup without a highlight swallows Ctrl+Enter')
assert.equal(replay, undefined)

// Shift+Enter never sends, so it keeps the native line break.
;({ event, replay } = press(scoped, { shiftKey: true }))
assert.ok(!event.defaultPrevented, 'Shift+Enter keeps the native line break in a highlight-less popup')
assert.equal(replay, undefined)

// Highlight appearing later flips the decision back to "popup owns it".
ownCard.querySelectorAll = () => [makeMenu({ highlight: true })]
;({ event, replay } = press(scoped))
assert.ok(!event.defaultPrevented, 'the highlight state is read per keystroke')

// A skin that exposes the listbox itself as the popup is read directly.
const directListbox = Object.assign(new FakeElement(), {
  matches: selector => selector === '[role="listbox"]',
  getAttribute: name => (name === 'aria-activedescendant' ? 'dsh-slash-option-commands-0' : null),
})
ownCard.querySelectorAll = () => [directListbox]
;({ event, replay } = press(scoped))
assert.ok(!event.defaultPrevented, 'a bare listbox with a highlight keeps Enter')
directListbox.getAttribute = () => null
;({ event } = press(scoped))
assert.ok(event.defaultPrevented, 'a bare listbox without a highlight swallows Enter')

// The block decision is observable through the diagnostics API.
ownCard.querySelectorAll = () => [makeMenu()]
press(scoped)
let api = fakeWindow.__dshEnterNewline
assert.equal(api.getStatus().lastKey.decision, 'menu-blocked')
assert.ok(api.getStatus().menuBlocks >= 1, 'swallowed menu gestures are counted')

// Without a card (layout change) the old page-wide fallback survives.
mount()
fakeDocument.menus = [new FakeElement()]
;({ event } = press(makeComposer({ card: null })))
assert.ok(!event.defaultPrevented, 'page-wide fallback still yields to a visible listbox')
fakeDocument.menus = []
;({ event } = press(makeComposer({ card: null })))
assert.ok(event.defaultPrevented, 'page-wide fallback intercepts when no popup is visible')

// --- IME grace -------------------------------------------------------------
mount({ busyEnter: 'queue' })
const composer = makeComposer()
fire('compositionstart')
;({ event, replay } = press(composer, { ctrlKey: true }))
assert.ok(!event.defaultPrevented, 'Enter during a composition stays with the IME')
assert.equal(replay, undefined)

fire('compositionend')
;({ event, replay } = press(composer, { ctrlKey: true }))
assert.ok(event.defaultPrevented, 'a post-composition send is intercepted')
assert.equal(replay, undefined, 'the send is deferred until DSH has passed its 10ms window')
await wait(30)
assert.equal(composer.events.length, 1, 'exactly one deferred send is dispatched')
assert.equal(composer.events[0].ctrlKey, true, 'the deferred send keeps the chord')
assert.equal(composer.events[0].key, 'Enter')

// A line break is safe inside the same window and stays immediate.
const lineComposer = makeComposer()
fire('compositionstart')
fire('compositionend')
;({ replay } = press(lineComposer))
assert.equal(replay?.shiftKey, true, 'a line break is replayed immediately after compositionend')

// Esc calls the deferred send off; any other key leaves it queued.
const escComposer = makeComposer()
fire('compositionstart')
fire('compositionend')
;({ event } = press(escComposer, { ctrlKey: true }))
assert.ok(event.defaultPrevented, 'the post-composition send is held inside the window')
press(escComposer, { key: 'Escape', keyCode: 27 })
await wait(30)
assert.equal(escComposer.events.length, 0, 'Escape cancels the deferred send')
assert.equal(logs.info.some(args => args[1] === 'deferred send cancelled by Escape'), true, 'the cancel is logged')

const keepComposer = makeComposer()
fire('compositionstart')
fire('compositionend')
;({ event } = press(keepComposer, { ctrlKey: true }))
press(keepComposer, { key: 'a', keyCode: 65 })
await wait(30)
assert.equal(keepComposer.events.length, 1, 'an unrelated key does not cancel the deferred send')

// --- diagnostics API --------------------------------------------------------
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
mount()
api = fakeWindow.__dshEnterNewline
assert.ok(api, 'apply installs window.__dshEnterNewline')
assert.equal(api.version, pkg.version, 'the API version matches package.json')
assert.equal(first.plugin.__test.VERSION, pkg.version, 'the bundled VERSION constant matches package.json')
assert.deepEqual(Object.keys(api.getStatus()).sort(), [
  'anchor', 'bindings', 'busyEnter', 'composers', 'disabled', 'extras', 'host', 'hostRevision',
  'language', 'lastKey', 'menuBlocks', 'plugin', 'preset', 'schemes', 'sideChat', 'storage', 'version',
])
assert.deepEqual(api.getStatus().language, {
  preference: 'system', resolved: 'zh', system: 'zh',
}, 'the default follows the simulated Chinese system language')
assert.deepEqual(api.getStatus().sideChat, {
  present: false,
  mode: null,
  follow: false,
  namespaces: 0,
  unsupported: false,
  sync: 'off',
})
assert.equal(api.getStatus().preset, 'plugin')
assert.equal(api.getStatus().busyEnter, 'unknown', 'no settings service means unknown')
assert.deepEqual(api.getStatus().disabled, { enter: false, ctrlEnter: false, shiftEnter: false })
assert.deepEqual(api.getStatus().extras, { enter: [], ctrlEnter: [], shiftEnter: [] })
// Every mount is a fresh factory closure, so nothing has been seen yet.
assert.equal(api.getStatus().anchor, 'unknown')
assert.equal(api.getStatus().lastKey, null)
assert.equal(api.getStatus().storage, 'local')

// The returned copy must not be a live reference.
const copy = api.getBindings()
copy.bindings.enter = 'steer'
copy.disabled.enter = true
copy.extras.shiftEnter.push('Alt+Enter')
assert.equal(api.getBindings().bindings.enter, 'newline', 'getBindings returns a snapshot')
assert.equal(api.getBindings().disabled.enter, false)
assert.deepEqual(api.getBindings().extras.shiftEnter, [])
assert.ok(api.inspect().includes('"version"'))
assert.equal(JSON.parse(api.inspect()).plugin, 'dsh-enter-newline')

// Every exit records its decision for the shared bug-report snapshot.
press(makeComposer())
assert.equal(api.getStatus().anchor, 'found', 'a composer press marks the anchor as found')
assert.equal(api.getStatus().lastKey.decision, 'newline', 'a line break replay is recorded')
assert.equal(api.getStatus().lastKey.gesture, 'enter')
assert.equal(api.getStatus().lastKey.chord, 'Enter')
press(makeComposer(), { ctrlKey: true })
assert.equal(api.getStatus().lastKey.decision, 'steer')
press(makeComposer(), { shiftKey: true })
assert.equal(api.getStatus().lastKey.decision, 'queue')
press(makeComposer({ editable: false }))
assert.equal(api.getStatus().lastKey.decision, 'readonly')
assert.equal(api.getStatus().composers, 0, 'no composer in the stub document')
mount({ preset: 'dsh' })
press(makeComposer())
assert.equal(fakeWindow.__dshEnterNewline.getStatus().lastKey.decision, 'preset-dsh')

// A disabled key is visible as its own decision.
mount({ disabled: { enter: true, ctrlEnter: false, shiftEnter: false } })
press(makeComposer())
assert.equal(fakeWindow.__dshEnterNewline.getStatus().lastKey.decision, 'disabled')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().disabled.enter, true)

// Disabling the plugin removes the API again.
const disposed = mount()
assert.ok(fakeWindow.__dshEnterNewline, 'the API is installed by apply')
for (const fn of [...disposed.disposers].reverse()) fn()
assert.equal(fakeWindow.__dshEnterNewline, undefined, 'dispose removes the API')

// --- anchor diagnostic and fail-safe --------------------------------------
mount()
const editableCard = makeCard()
const editableTarget = Object.assign(new FakeElement(), {
  isContentEditable: true,
  closest(selector) {
    if (selector === '[data-composer-card]') return editableCard
    if (selector === '[contenteditable]') return editableTarget
    return null
  },
})
logs.warn.length = 0
press(makeComposer(), {}, editableTarget)
assert.equal(logs.warn.length, 1, 'a missing anchor warns once')
assert.ok(String(logs.warn[0][0]).includes('composer anchor missing'))
press(makeComposer(), {}, editableTarget)
assert.equal(logs.warn.length, 1, 'the anchor warning is not repeated')

// Fail safe: with the anchor gone, a send must never reach the host.
const missingPress = (init = {}, target = editableTarget) => {
  const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', keyCode: 13, target, ...init })
  for (const listener of listeners.filter(l => l.type === 'keydown')) listener.fn(ev)
  return ev
}
let missing = missingPress()
assert.ok(missing.defaultPrevented, 'a send Enter on a renamed anchor is swallowed')
assert.ok(missing.propagationStopped, 'and never reaches the host keymap')
missing = missingPress({ ctrlKey: true })
assert.ok(missing.defaultPrevented, 'the accelerated send is swallowed as well')
missing = missingPress({ shiftKey: true })
assert.ok(!missing.defaultPrevented, 'Shift+Enter keeps the native line break')
missing = missingPress({ altKey: true })
assert.ok(!missing.defaultPrevented, 'Alt+Enter stays with the composer')

// A non-editable card target (workspace trigger) is not touched.
const readonlyTarget = Object.assign(new FakeElement(), {
  isContentEditable: false,
  closest(selector) {
    if (selector === '[data-composer-card]') return editableCard
    if (selector === '[contenteditable]') return readonlyTarget
    return null
  },
})
missing = missingPress({}, readonlyTarget)
assert.ok(!missing.defaultPrevented, 'a read-only card does not swallow Enter')

// Outside a composer card nothing is swallowed.
const outsideTarget = Object.assign(new FakeElement(), {
  isContentEditable: true,
  closest: () => null,
})
missing = missingPress({}, outsideTarget)
assert.ok(!missing.defaultPrevented, 'an editable outside a composer card is left alone')

// A highlighted popup inside the missing-anchor card still owns Enter.
editableCard.querySelectorAll = () => [makeMenu({ highlight: true })]
missing = missingPress()
assert.ok(!missing.defaultPrevented, 'the popup highlight wins even on a renamed anchor')
editableCard.querySelectorAll = () => []

// The default preset never intervenes, even with a missing anchor.
mount({ preset: 'dsh' })
missing = missingPress()
assert.ok(!missing.defaultPrevented, 'the default preset does not swallow anything')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().anchor, 'missing', 'the status reports the broken anchor')

// --- settings page harness -------------------------------------------------
const mountPage = (options = {}) => {
  const mounted = mount(options)
  const page = mounted.registrations.find(r => r.options.name === 'settings.section').component
  const dict = mounted.dictionaries[0].zh
  const en = mounted.dictionaries[0].en
  const render = (props = {}) => {
    hooks.index = 0
    const t = (key, params) => (dict[key] ?? `!!${key}`)
      .replace(/\{(\w+)\}/g, (match, name) => (params?.[name] === undefined ? match : String(params[name])))
    return page({ t, close: options.close, ...props })
  }
  return { ...mounted, page, dict, en, render }
}
const LANGUAGE_SELECT_ID = 'composer-enter-newline-language'
const allSelects = tree => elementsOf(tree, 'select')
// The action rows are the three gesture selects; the language picker is its own control.
const selects = tree => allSelects(tree).filter(el => el.props.id !== LANGUAGE_SELECT_ID)
const languageSelect = tree => allSelects(tree).find(el => el.props.id === LANGUAGE_SELECT_ID)
const buttons = tree => elementsOf(tree, 'button')
const button = (tree, label) => buttons(tree).find(el => textOf(el) === label)
const radio = (tree, label) => buttons(tree).find(el => el.props.role === 'radio' && textOf(el).includes(label))
const statusTexts = tree => elementsOf(tree, 'span')
  .filter(el => el.props.role === 'status')
  .map(el => textOf(el))

// --- the settings page -----------------------------------------------------
let suite = mountPage({ busyEnter: 'queue' })
let tree = suite.render()
let dict = suite.dict
assert.equal(textOf(tree).includes('!!'), false, 'every rendered key exists')

// The preset cards, the one-line effective summary, and no extra copy.
let text = textOf(tree)
assert.ok(text.includes('当前生效: Enter = 换行 · Ctrl/Cmd+Enter = 插话发送 · Shift+Enter = 排队发送'))
assert.ok(text.includes('默认配置'))
assert.ok(text.includes('热关闭插件, 恢复当前DSH设置'))
assert.ok(text.includes('插件配置'))
assert.ok(text.includes('用户自定义配置, 可在下方逐键调整'))
assert.equal(text.includes('繁忙时 Enter'), false, 'the busy-Enter paragraph is gone')
assert.equal(text.includes('「导出」写入当前已保存的方案'), false, 'the export hint is gone')
assert.equal(text.includes('插话与排队只在智能体运行时不同'), false, 'the long trailing note is gone')
assert.equal(textOf(tree).includes('输入框锚点: 尚未检测到'), true)
assert.equal(radio(tree, '默认配置').props['aria-checked'], false)
assert.equal(radio(tree, '插件配置').props['aria-checked'], true)

// Defaults render in the requested order with the requested values.
const rows = selects(tree)
assert.deepEqual(rows.map(el => el.props['aria-label']), ['Enter 按键行为', 'Ctrl/Cmd+Enter 按键行为', 'Shift+Enter 按键行为'])
assert.deepEqual(rows.map(el => el.props.value), ['newline', 'steer', 'queue'])
assert.deepEqual(rows.map(el => elementsOf(el, 'option').map(option => textOf(option))), [
  ['换行', '插话发送', '排队发送'],
  ['换行', '插话发送', '排队发送'],
  ['换行', '插话发送', '排队发送'],
])

// Each row carries its own key, a disable switch, and a record button.
const checkboxes = pageTree => elementsOf(pageTree, 'input').filter(el => el.props.type === 'checkbox')
const recordButtons = pageTree => buttons(pageTree).filter(el => textOf(el) === '录制' || textOf(el) === '请按键… (Esc 取消)')
assert.equal(checkboxes(tree).length, 3, 'one disable switch per row')
assert.deepEqual(checkboxes(tree).map(el => el.props.checked), [false, false, false])
assert.equal(recordButtons(tree).length, 3, 'one record button per row')
assert.ok(textOf(tree).includes('Enter'), 'the row shows its own key')
assert.equal(textOf(tree).includes('已停用'), false, 'nothing is off by default')

// Save starts disabled and grey while the draft equals the saved document.
const saveButton = pageTree => button(pageTree, '保存')
assert.equal(saveButton(tree).props.disabled, true, 'save is disabled without changes')
assert.equal(saveButton(tree).props.style.background, 'var(--dsw-alias-bg-module-platform)', 'disabled save is grey')

// Any change arms the button with the brand colour.
rows[0].props.onChange({ target: { value: 'steer' } })
tree = suite.render()
assert.equal(saveButton(tree).props.disabled, false, 'save is enabled after a change')
assert.ok(
  textOf(tree).includes('当前生效: Enter = 换行 · Ctrl/Cmd+Enter = 插话发送 · Shift+Enter = 排队发送'),
  'the in-effect line keeps describing the saved document',
)
// The draft line groups by action: both rows that now steer are named on the
// one "插话发送" segment, and nothing claims to break the line any more.
assert.ok(
  textOf(tree).includes('未保存: Enter, Ctrl/Cmd+Enter = 插话发送 · Shift+Enter = 排队发送 (保存后生效)'),
  'the draft line lists the keys of each action, comma separated',
)
rows[0].props.onChange({ target: { value: 'newline' } })
tree = suite.render()
assert.equal(textOf(tree).includes('未保存: '), false, 'reverting the draft drops the draft line')
assert.equal(saveButton(tree).props.disabled, true, 'reverting to the saved document disables save again')

// All-newline is refused on Save, and nothing is persisted.
for (const el of rows) el.props.onChange({ target: { value: 'newline' } })
tree = suite.render()
assert.equal(textOf(tree).includes(dict['error.allNewline']), false, 'no warning while editing')
button(tree, '保存').props.onClick()
tree = suite.render()
assert.ok(textOf(tree).includes(dict['error.allNewline']), 'the refusal survives the render')
assert.equal(storage.has(CONFIG_KEY), false, 'refused save writes nothing')

// A usable map saves, persists and reports success.
const valid = ['steer', 'queue', 'newline']
selects(tree).forEach((el, index) => { el.props.onChange({ target: { value: valid[index] } }) })
tree = suite.render()
assert.equal(saveButton(tree).props.disabled, false, 'dirty map arms save')
button(tree, '保存').props.onClick()
tree = suite.render()
assert.ok(statusTexts(tree).includes(dict['status.saved']), 'saved status appears')
assert.deepEqual(storedConfig(), {
  preset: 'plugin',
  bindings: { enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'newline' },
  disabled: { enter: false, ctrlEnter: false, shiftEnter: false },
  extras: { enter: [], ctrlEnter: [], shiftEnter: [] },
}, 'one document, one key')
assert.ok(textOf(tree).includes('当前生效: Shift+Enter = 换行 · Enter = 插话发送 · Ctrl/Cmd+Enter = 排队发送'))
assert.equal(textOf(tree).includes('未保存: '), false, 'saving clears the draft line')
assert.equal(saveButton(tree).props.disabled, true, 'a saved document disables save again')
assert.ok(logs.info.some(args => args[1] === 'configuration saved'), 'save logs the document')
assert.equal(storage.has(LEGACY_BINDINGS_KEY), false, 'the old keys are never written')

// Discard returns the draft to the saved document.
selects(tree)[0].props.onChange({ target: { value: 'newline' } })
tree = suite.render()
assert.equal(saveButton(tree).props.disabled, false, 'discard target is dirty')
button(tree, '放弃').props.onClick()
tree = suite.render()
assert.deepEqual(selects(tree).map(el => el.props.value), ['steer', 'queue', 'newline'])
assert.equal(statusTexts(tree).includes(dict['status.saved']), false, 'discard clears the saved status')

// --- the disable switch ----------------------------------------------------
checkboxes(tree)[0].props.onChange({ target: { checked: true } })
tree = suite.render()
assert.equal(saveButton(tree).props.disabled, false, 'disabling a key is a draft change')
const mutedKey = elementsOf(tree, 'kbd')[0]
assert.equal(mutedKey.props.style.textDecoration, 'line-through', 'the row strikes its own key through')
assert.equal(
  textOf(tree).includes('这个键在输入框内不再有任何作用'),
  false,
  'the switch states itself without a paragraph',
)
// The draft line groups by action and simply stops naming the disabled key:
// its steer row has no key left, and "queue" is carried by the Ctrl+Enter row.
assert.ok(
  textOf(tree).includes('未保存: Shift+Enter = 换行 · Ctrl/Cmd+Enter = 排队发送 (保存后生效)'),
  'a disabled key disappears from the summary instead of being listed as off',
)
button(tree, '保存').props.onClick()
tree = suite.render()
assert.equal(storedConfig().disabled.enter, true, 'the switch is saved in the document')
assert.equal(storedConfig().bindings.enter, 'steer', 'and the action is kept, so turning it back on restores it')
assert.ok(
  textOf(tree).includes('当前生效: Shift+Enter = 换行 · Ctrl/Cmd+Enter = 排队发送'),
  'the in-effect line reports the keys that actually work',
)
press(makeComposer())
assert.equal(fakeWindow.__dshEnterNewline.getStatus().lastKey.decision, 'disabled', 'and Enter does nothing')

// --- preset switching ------------------------------------------------------
radio(tree, '默认配置').props.onClick()
assert.equal(storedConfig().preset, 'dsh', 'switching preset persists immediately')
tree = suite.render()
assert.equal(selects(tree).length, 0, 'the plugin-preset selects are hidden')
assert.equal(button(tree, '保存'), undefined)
assert.ok(textOf(tree).includes('当前生效: Enter = 排队发送 · Ctrl/Cmd+Enter = 插话发送 · Shift+Enter = 换行'))
;({ event } = press(makeComposer()))
assert.ok(!event.defaultPrevented, 'the default preset takes effect without a save')

radio(tree, '插件配置').props.onClick()
assert.equal(storedConfig().preset, 'plugin')
tree = suite.render()
assert.deepEqual(selects(tree).map(el => el.props.value), ['steer', 'queue', 'newline'], 'the saved map returns')
assert.deepEqual(checkboxes(tree).map(el => el.props.checked), [true, false, false], 'and so does the switch')

// --- busy-Enter drives the default-configuration summary -------------------
suite = mountPage({ preset: 'dsh', busyEnter: 'steer' })
tree = suite.render()
dict = suite.dict
assert.ok(textOf(tree).includes('当前生效: Enter = 插话发送 · Ctrl/Cmd+Enter = 排队发送 · Shift+Enter = 换行'))
suite = mountPage({ preset: 'dsh', busyEnter: undefined })
tree = suite.render()
dict = suite.dict
assert.ok(textOf(tree).includes('当前生效: Enter = 排队发送 · Ctrl/Cmd+Enter = 插话发送 · Shift+Enter = 换行'))

// --- the status summary groups keys by action ------------------------------
// The rows are not translated one by one: the line names the keys that still
// work, grouped by what they do. This is the case from the report — Enter off,
// one recorded chord on that row.
suite = mountPage()
tree = suite.render()
dict = suite.dict
checkboxes(tree)[0].props.onChange({ target: { checked: true } })
tree = suite.render()
buttons(tree).filter(el => textOf(el) === '录制')[0].props.onClick()
tree = suite.render()
press(makeComposer(), { ctrlKey: true, shiftKey: true, key: 'q' })
tree = suite.render()
assert.ok(
  textOf(tree).includes('未保存: Ctrl+Shift+Q = 换行 · Ctrl/Cmd+Enter = 插话发送 · Shift+Enter = 排队发送 (保存后生效)'),
  'the draft line names the recorded chord in place of the disabled key',
)
assert.equal(textOf(tree).includes('已停用'), false, 'a disabled key is not spelled out in the summary')
assert.ok(textOf(tree).includes('当前生效: Enter = 换行'), 'the saved line is still shown above the draft')

// Two rows sharing an action are listed together, and a row with two keys uses
// a comma; the groups follow the action order, not the row order.
suite = mountPage({
  disabled: { enter: true, ctrlEnter: false, shiftEnter: false },
  extras: { enter: ['Ctrl+Shift+Q'], ctrlEnter: [], shiftEnter: ['Alt+Enter'] },
})
tree = suite.render()
dict = suite.dict
assert.ok(
  textOf(tree).includes('当前生效: Ctrl+Shift+Q = 换行 · Ctrl/Cmd+Enter = 插话发送 · Shift+Enter, Alt+Enter = 排队发送'),
  'keys sharing an action are comma separated, and a disabled key is omitted',
)

// A document with no usable key says so instead of rendering an empty line.
suite = mountPage({ disabled: { enter: true, ctrlEnter: true, shiftEnter: true } })
tree = suite.render()
dict = suite.dict
assert.ok(textOf(tree).includes(`当前生效: ${dict['status.none']}`), 'no keys at all is stated')

// --- restore the plugin default --------------------------------------------
suite = mountPage()
tree = suite.render()
dict = suite.dict
const restoreButton = pageTree => button(pageTree, '恢复插件预设')
assert.equal(restoreButton(tree).props.disabled, true, 'restore is disabled on the plugin default')
selects(tree)[0].props.onChange({ target: { value: 'queue' } })
tree = suite.render()
assert.equal(restoreButton(tree).props.disabled, false, 'a non-default draft arms restore')
restoreButton(tree).props.onClick()
tree = suite.render()
assert.deepEqual(selects(tree).map(el => el.props.value), ['newline', 'steer', 'queue'], 'restore writes the plugin default')
assert.deepEqual(storedConfig(), defaultConfig(), 'restore persists the whole factory document')
assert.deepEqual(checkboxes(tree).map(el => el.props.checked), [false, false, false], 'restore also turns the switches back on')
assert.equal(restoreButton(tree).props.disabled, true, 'restore disables again')
assert.ok(statusTexts(tree).includes(dict['status.saved']), 'restore reports saved')

suite = mountPage({
  bindings: { enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'newline' },
  disabled: { enter: true, ctrlEnter: false, shiftEnter: false },
  extras: { enter: [], ctrlEnter: ['Alt+Enter'], shiftEnter: [] },
})
tree = suite.render()
dict = suite.dict
assert.equal(restoreButton(tree).props.disabled, false, 'a non-default saved document arms restore')
restoreButton(tree).props.onClick()
tree = suite.render()
assert.deepEqual(storedConfig(), defaultConfig(), 'restore from a saved document clears chords and switches too')

// --- export / import -------------------------------------------------------
suite = mountPage({
  extras: { enter: [], ctrlEnter: [], shiftEnter: ['Alt+Enter'] },
  disabled: { enter: true, ctrlEnter: false, shiftEnter: false },
})
tree = suite.render()
dict = suite.dict
button(tree, '导出').props.onClick()
tree = suite.render()
const textareas = elementsOf(tree, 'textarea')
assert.equal(textareas.length, 1, 'the export textarea renders')
const exportedDoc = JSON.parse(textareas[0].props.value)
assert.deepEqual(exportedDoc, {
  preset: 'plugin',
  bindings: { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' },
  disabled: { enter: true, ctrlEnter: false, shiftEnter: false },
  extras: { enter: [], ctrlEnter: [], shiftEnter: ['Alt+Enter'] },
}, 'the export is the stored document itself: no envelope, no version field')

// Import the same document with another preset and map.
const imported = JSON.stringify({
  preset: 'dsh',
  bindings: { enter: 'queue', ctrlEnter: 'newline', shiftEnter: 'queue' },
  disabled: { enter: false, ctrlEnter: false, shiftEnter: true },
  extras: { enter: ['Ctrl+E'], ctrlEnter: [], shiftEnter: [] },
})
elementsOf(tree, 'textarea')[0].props.onChange({ target: { value: imported } })
tree = suite.render()
button(tree, '导入').props.onClick()
tree = suite.render()
assert.deepEqual(storedConfig(), JSON.parse(imported), 'import writes the document as it was given')
assert.ok(textOf(tree).includes(dict['io.imported']))
;({ event } = press(makeComposer()))
assert.ok(!event.defaultPrevented, 'the imported default preset is live')
radio(tree, '插件配置').props.onClick()
tree = suite.render()
assert.deepEqual(checkboxes(tree).map(el => el.props.checked), [false, false, true], 'the imported switches are visible')
assert.ok(textOf(tree).includes('Ctrl+E'), 'the imported chord is shown as a chip')

// Invalid imports are refused and write nothing.
const before = storage.get(CONFIG_KEY)
const refused = [
  ['not json', 'io.badJson'],
  ['[]', 'io.badJson'],
  // The 1.5 envelope is gone: this shape has no such fields.
  [JSON.stringify({ plugin: 'dsh-enter-newline', format: 1, preset: 'plugin', bindings: { enter: 'newline' } }), 'io.badShape'],
  // A bare map is no longer accepted either.
  [JSON.stringify({ enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' }), 'io.badShape'],
  // Missing a field, and an extra field.
  [JSON.stringify({ preset: 'plugin', bindings: { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' }, disabled: { enter: false, ctrlEnter: false, shiftEnter: false } }), 'io.badShape'],
  [JSON.stringify({ ...JSON.parse(imported), extra: 1 }), 'io.badShape'],
  // A wrong type inside a field.
  [JSON.stringify({ ...JSON.parse(imported), disabled: { enter: false, ctrlEnter: false, shiftEnter: 'no' } }), 'io.badShape'],
  // A chord the recorder would never allow.
  [JSON.stringify({ ...JSON.parse(imported), extras: { enter: ['q'], ctrlEnter: [], shiftEnter: [] } }), 'error.printable'],
  // The same chord twice.
  [JSON.stringify({ ...JSON.parse(imported), disabled: { enter: false, ctrlEnter: false, shiftEnter: false }, extras: { enter: ['Alt+Enter'], ctrlEnter: ['alt+enter'], shiftEnter: [] } }), 'error.duplicate'],
  // No line break left, and then no send left.
  [JSON.stringify({ ...JSON.parse(imported), bindings: { enter: 'steer', ctrlEnter: 'steer', shiftEnter: 'steer' }, disabled: { enter: false, ctrlEnter: false, shiftEnter: false }, extras: { enter: [], ctrlEnter: [], shiftEnter: [] } }), 'error.noNewline'],
  [JSON.stringify({ ...JSON.parse(imported), bindings: { enter: 'newline', ctrlEnter: 'newline', shiftEnter: 'newline' }, disabled: { enter: false, ctrlEnter: false, shiftEnter: false }, extras: { enter: [], ctrlEnter: [], shiftEnter: [] } }), 'error.allNewline'],
]
for (const [bad, key] of refused) {
  elementsOf(tree, 'textarea')[0].props.onChange({ target: { value: bad } })
  tree = suite.render()
  button(tree, '导入').props.onClick()
  tree = suite.render()
  assert.ok(textOf(tree).includes(dict[key]), `import reports ${key}`)
  assert.equal(storage.get(CONFIG_KEY), before, 'refused import writes nothing')
}

// Copy without a clipboard API reports the failure instead of lying.
button(tree, '复制').props.onClick()
tree = suite.render()
assert.ok(textOf(tree).includes(dict['io.copyFailed']), 'copy failure is surfaced')

// --- copy diagnostics ------------------------------------------------------
suite = mountPage()
tree = suite.render()
dict = suite.dict
button(tree, '复制诊断').props.onClick()
tree = suite.render()
const diagnostic = JSON.parse(elementsOf(tree, 'textarea')[0].props.value)
assert.equal(diagnostic.plugin, 'dsh-enter-newline', 'the diagnostics button writes the status JSON')
assert.equal(diagnostic.version, pkg.version)
assert.ok(textOf(tree).includes(dict['io.copyFailed']), 'no clipboard: the JSON lands in the box for manual copy')

// --- parse/build helpers ---------------------------------------------------
mount()
const exportedOnce = JSON.parse(t.buildExportDocument())
assert.deepEqual(exportedOnce, defaultConfig(), 'the export document is the stored shape')
assert.equal(JSON.stringify(exportedOnce).includes('format'), false, 'no format field')
assert.deepEqual(t.parseImportDocument('null'), { error: 'io.badJson' })
assert.deepEqual(t.parseImportDocument('[]'), { error: 'io.badJson' })
assert.deepEqual(
  t.parseImportDocument(JSON.stringify({ enter: 'newline' })),
  { error: 'io.badShape' },
  'the pre-1.6 bare map is refused',
)
assert.deepEqual(t.parseImportDocument(JSON.stringify(exportedOnce)).config, defaultConfig(), 'the export round-trips')
assert.deepEqual(
  t.parseImportDocument(JSON.stringify({
    ...defaultConfig(),
    disabled: { enter: false, ctrlEnter: false, shiftEnter: true },
    extras: { enter: [], ctrlEnter: ['Alt+Enter'], shiftEnter: [] },
  })).config.disabled,
  { enter: false, ctrlEnter: false, shiftEnter: true },
)
// Non-canonical spelling in a hand-written file is canonicalized, not refused.
assert.deepEqual(
  t.parseImportDocument(JSON.stringify({
    ...defaultConfig(),
    extras: { enter: [], ctrlEnter: ['alt+enter'], shiftEnter: [] },
  })).config.extras,
  { enter: [], ctrlEnter: ['Alt+Enter'], shiftEnter: [] },
)

// --- icon ------------------------------------------------------------------
const iconTree = icon.component({ size: 20, active: true })
assert.equal(iconTree.props.width, 20)
assert.equal(iconTree.props.stroke, 'currentColor')

// --- side chat (dsh-better-sidebar) ---------------------------------------
const switcher = pageTree => buttons(pageTree).find(el => el.props.role === 'switch')
const sideModeOf = () => fakeWindow.__dshEnterNewline.getStatus().sideChat

// Units: namespace discovery by schema shape, and the projection rule.
const {
  findSideChatNamespace, projectSideChatMode, readSideChatMode, sidebarSupportsSideChatSubmit,
} = first.plugin.__test
assert.equal(sidebarSupportsSideChatSubmit(undefined), true, 'unknown sidebar versions keep the legacy path')
assert.equal(sidebarSupportsSideChatSubmit('0.33.0'), true, '0.33 still owns its submit-key setting')
assert.equal(sidebarSupportsSideChatSubmit('0.34.0'), false, '0.34 moved side chats to the host composer')
assert.equal(sidebarSupportsSideChatSubmit('0.35.1'), false, '0.35.1 no longer reads submitKey')
assert.equal(sidebarSupportsSideChatSubmit('1.0.0'), false, 'a future major keeps the retired setting off')
assert.equal(findSideChatNamespace(undefined), null)
assert.equal(findSideChatNamespace({ namespaces: [{ ns: 'ui-chat', schema: { dict: { busyEnter: {} } } }] }), null)
// The Host sends schemastery's compressed envelope, so the root node is refs[uid].
assert.equal(
  findSideChatNamespace({
    namespaces: [
      { ns: 'ui-chat', schema: { uid: 1, refs: { 1: { type: 'object', dict: { busyEnter: 2 } } } } },
      {
        ns: 'web-ui-better-sidebar',
        schema: { uid: 15, refs: { 15: { type: 'object', dict: { pluginSettings: 13, tabsEnabled: 14 } } } },
      },
    ],
  }),
  'web-ui-better-sidebar',
  'the compressed envelope is read at refs[uid], and a re-mounted row id is still found',
)
// A plain (uncompressed) schema is still understood, for defensive parity.
assert.equal(
  findSideChatNamespace({ namespaces: [{ ns: 'better-sidebar', schema: { dict: { pluginSettings: {}, tabsEnabled: {} } } }] }),
  'better-sidebar',
)
assert.equal(findSideChatNamespace({ namespaces: [{ ns: 'x', schema: { uid: 9, refs: {} } }] }), null)
// Second pass: the resolved side-chat blob identifies the row even when the
// schema field names change.
assert.equal(
  findSideChatNamespace({
    namespaces: [
      { ns: 'ui-chat', schema: { dict: {} }, value: { busyEnter: 'queue' } },
      { ns: 'renamed-sidebar', schema: { dict: { other: 1 } }, value: { pluginSettings: { sidechat: { submitKey: 'enter' } } } },
    ],
  }),
  'renamed-sidebar',
)
assert.equal(readSideChatMode(undefined), null, 'an unresolved section reports nothing')
assert.equal(readSideChatMode({}), 'enter', 'the side card treats an absent value as enter')
assert.equal(readSideChatMode({ pluginSettings: { sidechat: { submitKey: 'mod-enter' } } }), 'mod-enter')
assert.equal(projectSideChatMode(), 'mod-enter', 'Enter=newline projects onto the chord mode')
assert.equal(first.plugin.__test.SIDE_CHAT_KEY, 'composer-enter-newline:sidechat-sync')

// Without the side card the section explains itself and offers no switch.
suite = mountPage()
tree = suite.render()
dict = suite.dict
assert.ok(textOf(tree).includes(dict['sideChat.missing']), 'a missing side card is stated')
assert.equal(switcher(tree), undefined, 'no switch without a side card')
assert.deepEqual(sideModeOf(), {
  present: false, mode: null, follow: false, namespaces: 0, unsupported: false, sync: 'off',
})

// A detected side card shows its own mode, read-only, while following is off.
suite = mountPage({ sidebar: 'enter' })
tree = suite.render()
dict = suite.dict
let sideForm = suite.sidebarForm
assert.equal(sideForm.calls.length, 0, 'a fresh page writes nothing')
assert.ok(textOf(tree).includes(dict['sideChat.mode.enter']), 'the side card mode is shown')
assert.ok(textOf(tree).includes(dict['sideChat.limit']), 'the third-key limitation is stated')
assert.equal(switcher(tree).props['aria-checked'], false, 'following starts off')
assert.equal(sideModeOf().present, true)
assert.equal(sideModeOf().mode, 'enter')

// Turning it on projects our Enter mapping into the side card's own mode.
switcher(tree).props.onClick()
await wait(0)
tree = suite.render()
assert.deepEqual(sideForm.calls[0], [
  { op: 'set', path: ['pluginSettings', 'sidechat', 'submitKey'], value: 'mod-enter' },
], 'enabling writes the projected mode through the declared settings seam')
assert.equal(sideModeOf().sync, 'on')
assert.equal(sideModeOf().mode, 'mod-enter')
assert.ok(textOf(tree).includes(dict['sideChat.mode.modEnter']), 'the read-only line follows the side card')
assert.ok(statusTexts(tree).includes(dict['sideChat.synced']))

// A change the user makes on the side card's own page stops following.
sideForm.emit({ value: { pluginSettings: { sidechat: { submitKey: 'enter' } } } })
await wait(0)
tree = suite.render()
assert.equal(sideModeOf().follow, false, 'a manual side-card change turns following off')
assert.equal(sideModeOf().sync, 'conflict')
assert.ok(textOf(tree).includes(dict['sideChat.conflict']))
assert.equal(sideForm.calls.length, 1, 'and it does not fight that choice')

// Our own mapping change re-projects instead of looking like a user edit.
suite = mountPage({ sidebar: 'mod-enter' })
tree = suite.render()
dict = suite.dict
sideForm = suite.sidebarForm
switcher(tree).props.onClick()
await wait(0)
assert.equal(sideForm.calls.length, 0, 'nothing to write when both sides already agree')
assert.equal(sideModeOf().follow, true)
selects(suite.render())[0].props.onChange({ target: { value: 'steer' } })
tree = suite.render()
selects(tree)[1].props.onChange({ target: { value: 'newline' } })
tree = suite.render()
button(tree, '保存').props.onClick()
await wait(0)
tree = suite.render()
assert.deepEqual(sideForm.calls.at(-1), [
  { op: 'set', path: ['pluginSettings', 'sidechat', 'submitKey'], value: 'enter' },
], 'Enter now sending re-projects onto the side card enter mode')
assert.equal(sideModeOf().follow, true, 'our own re-projection never turns following off')
assert.equal(sideModeOf().sync, 'on')

// The default preset means "native everywhere", so the side card sends with Enter.
suite = mountPage({ sidebar: 'mod-enter' })
tree = suite.render()
dict = suite.dict
sideForm = suite.sidebarForm
switcher(tree).props.onClick()
await wait(0)
radio(tree, '默认配置').props.onClick()
await wait(0)
tree = suite.render()
assert.deepEqual(sideForm.calls.at(-1), [
  { op: 'set', path: ['pluginSettings', 'sidechat', 'submitKey'], value: 'enter' },
], 'the default preset projects onto the side card enter mode')
assert.equal(sideModeOf().follow, true, 'a preset switch is our own change, not a conflict')
assert.equal(sideModeOf().mode, 'enter')

// A snapshot that arrives while the write is in flight is not a user edit.
suite = mountPage({ sidebar: 'enter' })
tree = suite.render()
dict = suite.dict
sideForm = suite.sidebarForm
let release = null
sideForm.hold = new Promise((resolve) => { release = resolve })
switcher(tree).props.onClick()
await wait(0)
assert.equal(sideModeOf().follow, true, 'an in-flight write keeps the switch on')
sideForm.emit({ value: { pluginSettings: { sidechat: { submitKey: 'enter' } } } })
await wait(0)
assert.equal(sideModeOf().follow, true, 'a stale snapshot during the write is not a user edit')
sideForm.hold = null
release()
await wait(0)
tree = suite.render()
assert.equal(sideModeOf().mode, 'mod-enter', 'the accepted write becomes the live mode')
assert.equal(sideModeOf().follow, true)
assert.equal(sideForm.calls.length, 1)

// A refused write keeps the local switch on and says so.
suite = mountPage({ sidebar: 'enter' })
tree = suite.render()
dict = suite.dict
sideForm = suite.sidebarForm
sideForm.accept = false
switcher(tree).props.onClick()
await wait(0)
tree = suite.render()
assert.equal(sideModeOf().sync, 'rejected')
assert.equal(sideModeOf().follow, true, 'a refusal does not silently disable following')
assert.ok(textOf(tree).includes(dict['sideChat.rejected']))
assert.equal(sideForm.calls.length, 1)

// A persisted "on" re-projects on the next boot.
suite = mountPage({ sidebar: 'enter', sidechatFollow: true })
tree = suite.render()
await wait(0)
assert.equal(suite.sidebarForm.calls.length, 1, 'booting with following on re-projects')
assert.equal(suite.sidebarForm.calls[0][0].value, 'mod-enter')
assert.equal(sideModeOf().follow, true)
assert.equal(sideModeOf().mode, 'mod-enter')

// dsh-better-sidebar 0.34 moved side chats onto the official host composer and
// dropped pluginSettings.sidechat.submitKey. The retired switch must disappear
// and nothing may be written; the main composer map already covers that composer.
suite = mountPage({ sidebar: 'mod-enter', sidebarVersion: '0.35.1', sidechatFollow: true })
tree = suite.render()
dict = suite.dict
assert.equal(sideModeOf().present, true, 'the sidebar is still detected')
assert.equal(sideModeOf().unsupported, true)
assert.equal(sideModeOf().mode, null)
assert.equal(sideModeOf().follow, false, 'the retired follow switch is turned off')
assert.equal(storage.get(SIDE_CHAT_KEY), 'off')
assert.equal(suite.sidebarForm.calls.length, 0, 'the retired setting is never written')
assert.equal(switcher(tree), undefined, 'no follow switch is offered')
assert.ok(textOf(tree).includes(dict['sideChat.unsupported']))
assert.ok(!textOf(tree).includes(dict['sideChat.mode.modEnter']), 'the stale submit key is not reported')

// An old sidebar that still owns the setting keeps the projection path.
suite = mountPage({ sidebar: 'enter', sidebarVersion: '0.33.0' })
tree = suite.render()
assert.equal(sideModeOf().unsupported, false)
assert.equal(sideModeOf().present, true)
assert.equal(switcher(tree).props['aria-checked'], false)

// --- Host settings (one shared configuration per profile) -------------------
assert.equal(first.plugin.__test.HOST_NS, 'composer-enter-newline', 'the namespace is the Loader entry id')

// The Host document is flat (the four fields since 1.5 plus the two added
// here); the browser cache and the export file nest the actions under
// `bindings`. One document, one key, no migration.
const hostValue = (patch = {}) => ({
  preset: 'plugin',
  enter: 'newline',
  ctrlEnter: 'steer',
  shiftEnter: 'queue',
  disabled: { enter: false, ctrlEnter: false, shiftEnter: false },
  extras: { enter: [], ctrlEnter: [], shiftEnter: [] },
  ...patch,
})

// A served row is the source of truth, and the browser copy becomes its cache.
let hosted = mountPage({
  bindings: { enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'newline' },
  host: {
    value: hostValue({
      enter: 'queue',
      ctrlEnter: 'newline',
      disabled: { enter: true, ctrlEnter: false, shiftEnter: false },
      extras: { enter: [], ctrlEnter: ['Alt+Enter'], shiftEnter: [] },
    }),
    user: { enter: 'queue' },
  },
})
await wait(0)
api = fakeWindow.__dshEnterNewline
tree = hosted.render()
dict = hosted.dict
assert.equal(api.getStatus().host, 'synced', 'a ready row is synced')
assert.equal(api.getStatus().storage, 'host', 'the Host holds the configuration now')
assert.deepEqual(api.getStatus().bindings, { enter: 'queue', ctrlEnter: 'newline', shiftEnter: 'queue' }, 'the Host map is live')
assert.deepEqual(api.getStatus().disabled, { enter: true, ctrlEnter: false, shiftEnter: false }, 'the Host switches are live')
assert.deepEqual(api.getStatus().extras.ctrlEnter, ['Alt+Enter'], 'the Host chords are live')
assert.equal(api.getStatus().hostRevision, 1, 'the snapshot revision is reported')
assert.deepEqual(storedConfig(), {
  preset: 'plugin',
  bindings: { enter: 'queue', ctrlEnter: 'newline', shiftEnter: 'queue' },
  disabled: { enter: true, ctrlEnter: false, shiftEnter: false },
  extras: { enter: [], ctrlEnter: ['Alt+Enter'], shiftEnter: [] },
}, 'the Host document is mirrored into the browser cache')
assert.equal(hosted.hostForm.calls.length, 0, 'adopting a document never writes one')
assert.ok(textOf(tree).includes(dict['storage.host']), 'the page says where the configuration lives')
// Enter is off in that document, so the key does nothing at all.
;({ event, replay } = press(makeComposer()))
assert.ok(event.defaultPrevented, 'the adopted disabled key is swallowed')
assert.equal(replay, undefined)
assert.equal(api.getStatus().lastKey.decision, 'disabled')
// Enter directly in a 1.5 document without the new fields: defaults fill in.
let legacyDoc = mountPage({
  host: {
    value: { preset: 'plugin', enter: 'queue', ctrlEnter: 'newline', shiftEnter: 'queue' },
    user: { enter: 'queue' },
  },
})
await wait(0)
assert.deepEqual(
  fakeWindow.__dshEnterNewline.getStatus().disabled,
  { enter: false, ctrlEnter: false, shiftEnter: false },
  'a four-field document resolves the switches to their defaults',
)
assert.deepEqual(
  fakeWindow.__dshEnterNewline.getStatus().extras,
  { enter: [], ctrlEnter: [], shiftEnter: [] },
  'and the chords to none',
)
assert.equal(legacyDoc.hostForm.calls.length, 0, 'reading an old document writes nothing')

// An unavailable row falls back to the browser copy.
let fallback = mountPage({
  bindings: { enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'newline' },
  host: { status: 'unavailable' },
})
await wait(0)
api = fakeWindow.__dshEnterNewline
tree = fallback.render()
dict = fallback.dict
assert.equal(api.getStatus().host, 'unavailable')
assert.equal(api.getStatus().storage, 'local')
assert.deepEqual(api.getStatus().bindings, { enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'newline' })
assert.ok(textOf(tree).includes(dict['storage.localOnly']), 'the page admits it is browser-local')
assert.equal(fallback.hostForm.calls.length, 0, 'no write is attempted without a served row')

// --- the one compatibility read: seeding the new key from the old ones -----
// `:config` absent + the two 1.5 keys present: derive the document once and
// write it under the new key. This is what keeps an upgrade showing the user's
// own configuration before the Host answers.
mount({ legacy: { bindings: { enter: 'queue', ctrlEnter: 'newline', shiftEnter: 'newline' }, preset: 'dsh' } })
assert.deepEqual(storedConfig(), {
  preset: 'dsh',
  bindings: { enter: 'queue', ctrlEnter: 'newline', shiftEnter: 'newline' },
  disabled: { enter: false, ctrlEnter: false, shiftEnter: false },
  extras: { enter: [], ctrlEnter: [], shiftEnter: [] },
}, 'the old keys seed the new document')
assert.deepEqual(fakeWindow.__dshEnterNewline.getStatus().bindings, { enter: 'queue', ctrlEnter: 'newline', shiftEnter: 'newline' })
assert.equal(fakeWindow.__dshEnterNewline.getStatus().preset, 'dsh')
assert.equal(storage.has(LEGACY_BINDINGS_KEY), true, 'the old keys are left alone')

// A corrupt cache falls back to the seed instead of the factory defaults.
storage.set(CONFIG_KEY, '{not json')
const seededAgain = mount({ legacy: { bindings: { enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'newline' } } })
assert.equal(
  fakeWindow.__dshEnterNewline.getStatus().bindings.enter,
  'steer',
  'a corrupt document is replaced by the seeded one',
)
assert.equal(seededAgain.hostForm, null)

// Once `:config` exists the old keys are ignored completely.
mount({
  config: {
    preset: 'plugin',
    bindings: { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' },
    disabled: { enter: false, ctrlEnter: false, shiftEnter: false },
    extras: { enter: [], ctrlEnter: [], shiftEnter: [] },
  },
  legacy: { bindings: { enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'newline' }, preset: 'dsh' },
})
assert.equal(fakeWindow.__dshEnterNewline.getStatus().bindings.enter, 'newline', 'the document wins over the seed')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().preset, 'plugin')

// Seeding never writes the Host, even when a row is served and ready.
let seededHost = mountPage({
  legacy: { bindings: { enter: 'queue', ctrlEnter: 'newline', shiftEnter: 'newline' } },
  host: { value: hostValue({ enter: 'queue' }), user: { enter: 'queue' } },
})
await wait(0)
assert.equal(seededHost.hostForm.calls.length, 0, 'a seed is local; the Host is only read')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().preset, 'plugin', 'the served document still wins once it arrives')

// The first snapshot may still be loading; the page says so instead of
// claiming either store.
let loading = mountPage({ host: { status: 'loading' } })
await wait(0)
tree = loading.render()
dict = loading.dict
assert.equal(fakeWindow.__dshEnterNewline.getStatus().host, 'local')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().storage, 'local')
assert.ok(textOf(tree).includes(dict['storage.hostWaiting']), 'the page reports the pending read')
loading.hostForm.emit({
  status: 'ready',
  value: hostValue({ preset: 'dsh' }),
  revision: 3,
})
tree = loading.render()
assert.equal(fakeWindow.__dshEnterNewline.getStatus().host, 'synced')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().preset, 'dsh', 'the ready snapshot is adopted')

// A save made before the first snapshot arrived still reaches the document
// instead of being overwritten by the older value the snapshot carries.
let early = mountPage({ bindings: { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' }, host: { status: 'loading' } })
await wait(0)
tree = early.render()
dict = early.dict
selects(tree)[1].props.onChange({ target: { value: 'queue' } })
tree = early.render()
button(tree, '保存').props.onClick()
await wait(0)
assert.equal(early.hostForm.calls.length, 0, 'nothing is written while the Host is still loading')
early.hostForm.emit({
  status: 'ready',
  value: hostValue({ enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' }),
  revision: 4,
})
await wait(0)
assert.equal(early.hostForm.calls.length, 1, 'the pre-answer save is written once the row is ready')
assert.deepEqual(
  early.hostForm.calls[0].map(op => op.path.join('.')),
  ['preset', 'enter', 'ctrlEnter', 'shiftEnter', 'disabled', 'extras'],
  '1.8.0: one mutation carries the four keymap parts only; language and the scheme library have their own intents',
)
assert.deepEqual(
  fakeWindow.__dshEnterNewline.getStatus().bindings,
  { enter: 'newline', ctrlEnter: 'queue', shiftEnter: 'queue' },
  'the earlier save is not undone by the stale snapshot',
)
assert.equal(fakeWindow.__dshEnterNewline.getStatus().host, 'synced')

// Saving writes the whole document: preset, three actions, switches, chords.
hosted = mountPage({
  host: {
    value: hostValue({ enter: 'newline' }),
    user: { enter: 'newline' },
  },
})
await wait(0)
tree = hosted.render()
dict = hosted.dict
selects(tree)[1].props.onChange({ target: { value: 'queue' } })
tree = hosted.render()
checkboxes(tree)[2].props.onChange({ target: { checked: true } })
tree = hosted.render()
const writesBeforeSave = hosted.hostForm.calls.length
button(tree, '保存').props.onClick()
await wait(0)
assert.equal(hosted.hostForm.calls.length, writesBeforeSave + 1, 'one mutation per save')
const saveOps = hosted.hostForm.calls.at(-1)
assert.deepEqual(saveOps.map(op => op.path.join('.')), ['preset', 'enter', 'ctrlEnter', 'shiftEnter', 'disabled', 'extras'])
assert.deepEqual(saveOps.map(op => op.value), [
  'plugin',
  'newline',
  'queue',
  'queue',
  { enter: false, ctrlEnter: false, shiftEnter: true },
  { enter: [], ctrlEnter: [], shiftEnter: [] },
])
assert.equal(fakeWindow.__dshEnterNewline.getStatus().host, 'synced')

// Switching presets reaches the document too, coalesced into one write.
radio(tree, '默认配置').props.onClick()
await wait(0)
assert.equal(hosted.hostForm.calls.at(-1)[0].value, 'dsh', 'the preset switch is written to the Host')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().preset, 'dsh')

// A refused Host write keeps the local value and says so; the optimistic
// "Saved" stays because the local save really did happen.
let rejecting = mountPage({
  host: { value: hostValue({ enter: 'newline' }), user: { enter: 'newline' } },
})
await wait(0)
rejecting.hostForm.accept = false
tree = rejecting.render()
dict = rejecting.dict
selects(tree)[1].props.onChange({ target: { value: 'queue' } })
tree = rejecting.render()
button(tree, '保存').props.onClick()
await wait(0)
tree = rejecting.render()
assert.equal(fakeWindow.__dshEnterNewline.getStatus().host, 'rejected')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().storage, 'local')
assert.deepEqual(
  fakeWindow.__dshEnterNewline.getStatus().bindings,
  { enter: 'newline', ctrlEnter: 'queue', shiftEnter: 'queue' },
  'a refused write does not roll the local value back',
)
assert.equal(storedConfig().bindings.ctrlEnter, 'queue', 'the browser copy keeps it')
assert.ok(textOf(tree).includes(dict['storage.hostRejected']), 'the page reports the refusal')

// A transport failure is reported as offline, not as a refusal.
rejecting.hostForm.accept = true
rejecting.hostForm.fail = true
selects(tree)[2].props.onChange({ target: { value: 'newline' } })
tree = rejecting.render()
button(tree, '保存').props.onClick()
await wait(0)
tree = rejecting.render()
assert.equal(fakeWindow.__dshEnterNewline.getStatus().host, 'offline')
assert.ok(textOf(tree).includes(dict['storage.hostOffline']), 'the page distinguishes an unreachable Host')
rejecting.hostForm.fail = false

// Another browser's change is adopted live, without wiping an unsaved draft.
let external = mountPage({
  host: { value: hostValue({ enter: 'newline' }), user: { enter: 'newline' } },
})
await wait(0)
tree = external.render()
dict = external.dict
selects(tree)[0].props.onChange({ target: { value: 'steer' } })
tree = external.render()
external.hostForm.emit({
  value: hostValue({ ctrlEnter: 'queue' }),
  revision: 2,
})
tree = external.render()
assert.deepEqual(
  fakeWindow.__dshEnterNewline.getStatus().bindings,
  { enter: 'newline', ctrlEnter: 'queue', shiftEnter: 'queue' },
  'the external change is live',
)
assert.equal(selects(tree)[0].props.value, 'steer', 'the unsaved draft survives the adoption')
assert.ok(textOf(tree).includes('未保存: '), 'the draft line still marks the unsaved edit')

// Importing a document reaches the Host as ONE mutation.
let importing = mountPage({
  host: { value: hostValue({ enter: 'newline' }), user: { enter: 'newline' } },
})
await wait(0)
tree = importing.render()
const writesBeforeImport = importing.hostForm.calls.length
elementsOf(tree, 'textarea')[0].props.onChange({
  target: {
    value: JSON.stringify({
      preset: 'dsh',
      bindings: { enter: 'newline', ctrlEnter: 'queue', shiftEnter: 'steer' },
      disabled: { enter: false, ctrlEnter: true, shiftEnter: false },
      extras: { enter: [], ctrlEnter: [], shiftEnter: ['Alt+Enter'] },
    }),
  },
})
tree = importing.render()
button(tree, '导入').props.onClick()
await wait(0)
assert.equal(importing.hostForm.calls.length, writesBeforeImport + 1, 'the import is one write, not two')
assert.deepEqual(importing.hostForm.calls.at(-1).map(op => op.value), [
  'dsh',
  'newline',
  'queue',
  'steer',
  { enter: false, ctrlEnter: true, shiftEnter: false },
  { enter: [], ctrlEnter: [], shiftEnter: ['Alt+Enter'] },
])

// --- the chord recorder ----------------------------------------------------
// Recording is driven from the page: click a row's Record button, then the next
// keydown anywhere becomes that row's chord. The plugin's own handler stands
// down while the recorder is armed, so nothing is replayed or inserted.
suite = mountPage({ busyEnter: 'queue' })
tree = suite.render()
dict = suite.dict
const rowRecordButtons = pageTree => buttons(pageTree).filter(el => el.props.role !== 'radio'
  && (textOf(el) === dict['chord.record'] || textOf(el) === dict['chord.recording']))
assert.equal(rowRecordButtons(tree).length, 3)

// Arm the Shift+Enter row and record Alt+Enter.
rowRecordButtons(tree)[2].props.onClick()
tree = suite.render()
assert.equal(textOf(rowRecordButtons(tree)[2]), dict['chord.recording'], 'the armed row asks for a key')
assert.equal(rowRecordButtons(tree)[0].props.disabled, undefined, 'other rows are not armed')
const recordComposer = makeComposer()
pressed = press(recordComposer, { altKey: true })
assert.equal(recordComposer.events.length, 0, 'a captured chord never runs an action')
assert.ok(pressed.event.defaultPrevented, 'the recorder swallows the keydown')
assert.ok(pressed.event.propagationStopped)
tree = suite.render()
assert.ok(textOf(tree).includes('Alt+Enter'), 'the chord appears as a chip')
assert.equal(textOf(rowRecordButtons(tree)[2]), dict['chord.record'], 'the recorder left the armed state')
assert.equal(saveButton(tree).props.disabled, false, 'recording is a draft change')
button(tree, '保存').props.onClick()
tree = suite.render()
assert.deepEqual(storedConfig().extras.shiftEnter, ['Alt+Enter'], 'the chord is saved in the row')
// And it is live immediately after the save.
pressed = press(makeComposer(), { altKey: true })
assert.ok(pressed.event.defaultPrevented, 'the recorded chord is live')
assert.equal(pressed.replay.key, 'Enter')

// A second chord on the same row is appended in recording order.
rowRecordButtons(tree)[2].props.onClick()
tree = suite.render()
press(makeComposer(), { ctrlKey: true, key: 'm' })
tree = suite.render()
assert.deepEqual(storedConfig().extras.shiftEnter, ['Alt+Enter'], 'the second chord is still a draft')
button(tree, '保存').props.onClick()
assert.deepEqual(storedConfig().extras.shiftEnter, ['Alt+Enter', 'Ctrl+M'], 'chords keep their order')

// An already-used chord is refused, naming the row that owns it.
rowRecordButtons(tree)[0].props.onClick()
tree = suite.render()
pressed = press(makeComposer(), { altKey: true })
assert.ok(pressed.event.defaultPrevented)
tree = suite.render()
assert.ok(
  textOf(tree).includes(dict['error.conflict'].replace('{row}', 'Shift+Enter')),
  'a used chord is refused with the owning row',
)
assert.equal(textOf(rowRecordButtons(tree)[0]), dict['chord.record'], 'a refusal leaves the armed state')
assert.equal(saveButton(tree).props.disabled, true, 'a refused recording changes no draft')
assert.deepEqual(storedConfig().extras.enter, [], 'and writes nothing')

// The browser-reserved chords are refused, with the reason.
const refusedRecording = (init, key) => {
  rowRecordButtons(tree)[0].props.onClick()
  tree = suite.render()
  press(makeComposer(), init)
  tree = suite.render()
  assert.ok(textOf(tree).includes(dict[key].replace('{chord}', formatChord(chordOf(init)))), `recording reports ${key}`)
  assert.equal(textOf(rowRecordButtons(tree)[0]), dict['chord.record'], 'the refusal leaves the armed state')
}
refusedRecording({ ctrlKey: true, key: 'w' }, 'error.reserved')
refusedRecording({ key: 'F5' }, 'error.reserved')
refusedRecording({ key: 'q' }, 'error.printable')

// Esc cancels silently: no error, no chord, and the recorder disarms.
rowRecordButtons(tree)[1].props.onClick()
tree = suite.render()
press(makeComposer(), { key: 'Escape', keyCode: 27 })
tree = suite.render()
assert.equal(textOf(rowRecordButtons(tree)[1]), dict['chord.record'], 'Esc cancels the recording')
assert.equal(textOf(tree).includes(dict['error.escape']), false, 'cancelling is not an error')
assert.deepEqual(storedConfig().extras.ctrlEnter, [])

// A Ctrl+Alt chord is allowed but warns about AltGr.
rowRecordButtons(tree)[1].props.onClick()
tree = suite.render()
press(makeComposer(), { ctrlKey: true, altKey: true, key: 'e' })
tree = suite.render()
assert.ok(textOf(tree).includes(dict['warn.altgr'].replace('{chord}', 'Ctrl+Alt+E')), 'the AltGr risk is stated once')
assert.equal(textOf(rowRecordButtons(tree)[1]), dict['chord.record'])
button(tree, '保存').props.onClick()
assert.deepEqual(storedConfig().extras.ctrlEnter, ['Ctrl+Alt+E'], 'the warned chord is still saved')

// A removed chip is a draft change, and the key stops working after saving.
tree = suite.render()
const chipRemovers = pageTree => buttons(pageTree).filter(el => String(textOf(el)) === '×')
assert.equal(chipRemovers(tree).length, 3, 'one remove button per recorded chord')
const altGrChip = chipRemovers(tree).find(el => el.props['aria-label'] === '移除 Ctrl+Alt+E')
assert.ok(altGrChip, 'the chip names the chord it removes')
altGrChip.props.onClick()
tree = suite.render()
assert.equal(saveButton(tree).props.disabled, false, 'removing a chip is a draft change')
button(tree, '保存').props.onClick()
assert.deepEqual(storedConfig().extras.ctrlEnter, [], 'the removed chord is gone')
pressed = press(makeComposer(), { ctrlKey: true, altKey: true, key: 'e' })
assert.ok(!pressed.event.defaultPrevented, 'the removed chord is no longer intercepted')

// A page that unmounts while armed leaves no capture listener behind.
const armed = mountPage()
let armedTree = armed.render()
rowRecordButtons(armedTree)[0].props.onClick()
armedTree = armed.render()
assert.equal(listeners.filter(l => l.type === 'keydown').length, 2, 'the recorder adds its capture listener')
for (const cleanup of [...hooks.cleanups].reverse()) cleanup()
assert.equal(listeners.filter(l => l.type === 'keydown').length, 1, 'unmounting removes it again')
assert.equal(hooks.cleanups.length > 0, true)

// A chord recorded in this draft — not saved yet — already blocks other rows.
suite = mountPage()
tree = suite.render()
dict = suite.dict
rowRecordButtons(tree)[0].props.onClick()
tree = suite.render()
press(makeComposer(), { ctrlKey: true, key: 'e' })
tree = suite.render()
assert.equal(saveButton(tree).props.disabled, false, 'the draft chord is waiting to be saved')
rowRecordButtons(tree)[1].props.onClick()
tree = suite.render()
press(makeComposer(), { ctrlKey: true, key: 'e' })
tree = suite.render()
assert.ok(
  textOf(tree).includes(dict['error.conflict'].replace('{row}', 'Enter')),
  'an unsaved draft chord already owns its key',
)
assert.equal(storage.has(CONFIG_KEY), false, 'and nothing reached storage')

// Save, discard, restore and import all disarm a waiting recorder.
rowRecordButtons(tree)[0].props.onClick()
tree = suite.render()
assert.equal(listeners.filter(l => l.type === 'keydown').length, 2, 'armed')
button(tree, '放弃').props.onClick()
tree = suite.render()
assert.equal(listeners.filter(l => l.type === 'keydown').length, 1, 'discard disarms the recorder')
assert.equal(textOf(rowRecordButtons(tree)[0]), dict['chord.record'])

// --- interface language -----------------------------------------------------
{
  const pickLanguage = pageTree => allSelects(pageTree).find(el => el.props.id === LANGUAGE_SELECT_ID)
  const optionLabels = select => elementsOf(select, 'option').map(option => textOf(option))
  const pageSection = mounted => mounted.registrations.find(r => r.options.name === 'settings.section')

  // Pure normalization and system-language resolution.
  assert.equal(t.DEFAULT_LANGUAGE, 'system')
  assert.deepEqual(t.LANGUAGE_OPTIONS, ['system', 'zh', 'en'])
  for (const valid of ['system', 'zh', 'en']) assert.equal(t.normalizeLanguagePreference(valid), valid)
  for (const invalid of [undefined, null, '', 'fr', 'zh-CN', 42]) {
    assert.equal(t.normalizeLanguagePreference(invalid), 'system', `invalid preference ${String(invalid)} follows system`)
  }
  assert.equal(t.resolveSystemLanguage('zh-CN'), 'zh')
  assert.equal(t.resolveSystemLanguage(['zh-Hant-TW']), 'zh')
  assert.equal(t.resolveSystemLanguage(['ZH_cn']), 'zh')
  assert.equal(t.resolveSystemLanguage(['en-GB']), 'en')
  assert.equal(t.resolveSystemLanguage(['fr-FR', 'ja-JP', 'zh-CN', 'en-US']), 'zh', 'first supported system preference wins')
  assert.equal(t.resolveSystemLanguage(['ja-JP', 'zh-CN', 'en-US']), 'zh')
  assert.equal(t.resolveSystemLanguage(['fr-FR', 42, 'en-US']), 'en')
  assert.equal(t.resolveSystemLanguage(['fr-FR']), 'en', 'unsupported system languages fall back to English')
  assert.equal(t.resolveSystemLanguage([]), 'en')
  assert.equal(t.resolveSystemLanguage(null), 'en')
  assert.equal(t.resolveSystemLanguage(undefined), 'en')

  // Both dictionaries are complete, non-empty, placeholder-balanced, and the
  // English side contains no leftover Chinese or stale side-chat wording.
  for (const [key, value] of Object.entries(dict)) {
    assert.equal(typeof value, 'string', `zh ${key} is a string`)
    assert.notEqual(value.trim(), '', `zh ${key} is not empty`)
  }
  for (const [key, value] of Object.entries(en)) {
    assert.equal(typeof value, 'string', `en ${key} is a string`)
    assert.notEqual(value.trim(), '', `en ${key} is not empty`)
    assert.equal(/[\u3400-\u9fff]/.test(value), false, `en ${key} has no untranslated Chinese`)
    const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
    assert.deepEqual(placeholders(value), placeholders(dict[key]), `${key} keeps the same placeholders in both languages`)
  }
  assert.equal(en['sideChat.mode.enter'].includes('read-only'), false, 'the old English side-chat note is gone')
  assert.equal(en['sideChat.mode.modEnter'].includes('read-only'), false)
  assert.equal(en['language.title'], 'Interface language')
  assert.equal(en['language.system'], 'Follow system')

  // Default: the selector is below export/import, follows a Chinese system,
  // and persists no explicit language preference.
  suite = mountPage({ languages: ['zh-CN', 'en-US'] })
  tree = suite.render()
  let picker = pickLanguage(tree)
  assert.ok(picker, 'the page renders the language selector')
  assert.equal(picker.props.value, 'system', 'the default is follow system')
  assert.deepEqual(optionLabels(picker), ['跟随系统', '中文', 'English'])
  assert.ok(textOf(tree).includes(dict['language.title']))
  assert.ok(textOf(tree).includes(dict['language.hint']))
  const linear = flatten(tree)
  const languageIndex = linear.indexOf(picker)
  const importIndex = linear.indexOf(button(tree, '导入'))
  assert.ok(languageIndex > importIndex, 'the language selector sits below the export/import controls')
  assert.equal(importIndex > linear.indexOf(elementsOf(tree, 'textarea')[0]), true)
  assert.deepEqual(fakeWindow.__dshEnterNewline.getStatus().language, {
    preference: 'system', resolved: 'zh', system: 'zh',
  })
  assert.equal(storage.has(LANGUAGE_KEY), false, 'following the system writes no explicit language')

  // Choosing English switches every settings-page string immediately, leaves
  // the preference in browser storage, and updates the section label callback.
  picker.props.onChange({ target: { value: 'en' } })
  tree = suite.render()
  picker = pickLanguage(tree)
  const englishText = textOf(tree)
  assert.equal(picker.props.value, 'en')
  assert.equal(storage.get(LANGUAGE_KEY), 'en')
  assert.deepEqual(optionLabels(picker), ['Follow system', '中文', 'English'])
  for (const key of [
    'page.title', 'action.newline', 'action.steer', 'action.queue', 'preset.title', 'preset.dsh',
    'preset.plugin', 'button.save', 'button.restoreDefault', 'button.discard', 'io.title',
    'io.export', 'io.copy', 'io.import', 'diagnostics.copy', 'sideChat.title', 'language.title',
    'language.hint',
  ]) assert.ok(englishText.includes(en[key]), `English page shows ${key}`)
  assert.ok(englishText.includes('Active: Enter = Line break · Ctrl/Cmd+Enter = Steer · Shift+Enter = Queue'))
  assert.ok(englishText.includes('中文'), 'the native language names stay selectable in English')
  for (const chinese of [dict['page.title'], dict['preset.title'], dict['button.save'], dict['io.title'], dict['diagnostics.copy']]) {
    assert.equal(englishText.includes(chinese), false, `English page does not retain ${chinese}`)
  }
  assert.equal(englishText.includes('!!'), false, 'no missing English keys')
  assert.equal(pageSection(suite).options.label(), 'Enter newline', 'the navigation label follows the plugin language')
  assert.deepEqual(fakeWindow.__dshEnterNewline.getStatus().language, {
    preference: 'en', resolved: 'en', system: 'zh',
  })
  assert.equal(storage.has(LANGUAGE_KEY), true)

  // Choosing Chinese again is immediate, including from an English system.
  picker.props.onChange({ target: { value: 'zh' } })
  tree = suite.render()
  assert.equal(pickLanguage(tree).props.value, 'zh')
  assert.equal(storage.get(LANGUAGE_KEY), 'zh')
  assert.ok(textOf(tree).includes('界面语言'))
  assert.ok(textOf(tree).includes(dict['status.plugin'].replace('{map}', 'Enter = 换行 · Ctrl/Cmd+Enter = 插话发送 · Shift+Enter = 排队发送')))
  assert.equal(pageSection(suite).options.label(), 'Enter 换行')
  assert.equal(textOf(tree).includes(en['language.title']), false)

  // Explicit Chinese overrides an English system; explicit English overrides
  // a Chinese one. Switching language preserves an unsaved keymap draft.
  let draftSuite = mountPage({ languages: ['en-US', 'en'], busyEnter: 'queue' })
  let draftTree = draftSuite.render()
  assert.ok(textOf(draftTree).includes('Interface language'), 'an English system starts in English by default')
  assert.equal(pickLanguage(draftTree).props.value, 'system')
  assert.equal(pageSection(draftSuite).options.label(), 'Enter newline')
  selects(draftTree)[0].props.onChange({ target: { value: 'steer' } })
  selects(draftTree)[1].props.onChange({ target: { value: 'newline' } })
  draftTree = draftSuite.render()
  pickLanguage(draftTree).props.onChange({ target: { value: 'zh' } })
  draftTree = draftSuite.render()
  assert.ok(textOf(draftTree).includes('界面语言'), 'explicit Chinese overrides an English system')
  assert.equal(selects(draftTree)[0].props.value, 'steer', 'the unsaved draft survives the language switch')
  assert.ok(textOf(draftTree).includes('未保存: Ctrl/Cmd+Enter = 换行 · Enter = 插话发送 · Shift+Enter = 排队发送 (保存后生效)'))
  assert.deepEqual(fakeWindow.__dshEnterNewline.getStatus().language, {
    preference: 'zh', resolved: 'zh', system: 'en',
  })
  pickLanguage(draftTree).props.onChange({ target: { value: 'en' } })
  draftTree = draftSuite.render()
  assert.ok(textOf(draftTree).includes('Unsaved: Ctrl/Cmd+Enter = Line break · Enter = Steer · Shift+Enter = Queue (applies after saving)'))
  button(draftTree, 'Save').props.onClick()
  draftTree = draftSuite.render()
  assert.deepEqual(storedConfig(), {
    preset: 'plugin',
    bindings: { enter: 'steer', ctrlEnter: 'newline', shiftEnter: 'queue' },
    disabled: { enter: false, ctrlEnter: false, shiftEnter: false },
    extras: { enter: [], ctrlEnter: [], shiftEnter: [] },
  }, 'saving after a language switch writes only the keymap to its document')
  assert.equal(storage.get(LANGUAGE_KEY), 'en')
  // Export/import remains the exact four-field keymap, and restoring plugin
  // defaults does not reset the chosen interface language.
  button(draftTree, 'Export').props.onClick()
  draftTree = draftSuite.render()
  const exportedWithLanguage = JSON.parse(elementsOf(draftTree, 'textarea')[0].props.value)
  assert.deepEqual(Object.keys(exportedWithLanguage).sort(), ['bindings', 'disabled', 'extras', 'preset'])
  assert.equal(Object.hasOwn(exportedWithLanguage, 'language'), false)
  assert.equal(t.parseImportDocument(JSON.stringify(defaultConfig())).error, undefined, 'a keymap without a language field still imports')
  elementsOf(draftTree, 'textarea')[0].props.onChange({ target: { value: JSON.stringify(defaultConfig()) } })
  draftTree = draftSuite.render()
  button(draftTree, 'Import').props.onClick()
  draftTree = draftSuite.render()
  assert.ok(textOf(draftTree).includes('Imported'))
  assert.equal(pickLanguage(draftTree).props.value, 'en', 'importing a keymap leaves the interface language alone')
  button(draftTree, 'Restore plugin default').props.onClick()
  draftTree = draftSuite.render()
  assert.ok(textOf(draftTree).includes('Interface language'), 'restoring defaults leaves the interface language alone')
  assert.equal(storage.get(LANGUAGE_KEY), 'en')

  // A reload restores an explicit choice even on another system language;
  // a corrupt stored preference falls back to follow-system.
  let restoredSuite = mountPage({ language: 'en', languages: ['zh-CN', 'en-US'] })
  let restoredTree = restoredSuite.render()
  assert.ok(textOf(restoredTree).includes('Interface language'))
  assert.equal(pickLanguage(restoredTree).props.value, 'en')
  assert.equal(storage.get(LANGUAGE_KEY), 'en', 'loading does not overwrite the saved preference')
  let badPreferenceSuite = mountPage({ language: 'fr', languages: ['zh-CN'] })
  let badPreferenceTree = badPreferenceSuite.render()
  assert.ok(textOf(badPreferenceTree).includes('界面语言'))
  assert.equal(pickLanguage(badPreferenceTree).props.value, 'system')

  // Changing the system language drives follow-system live; explicit choices
  // ignore that event.
  let systemSuite = mountPage({ languages: ['zh-CN'] })
  let systemTree = systemSuite.render()
  assert.ok(textOf(systemTree).includes('界面语言'))
  fakeWindow.navigator.languages = ['en-US', 'en']
  fire('languagechange')
  systemTree = systemSuite.render()
  assert.ok(textOf(systemTree).includes('Interface language'), 'follow-system reacts to a system language change')
  assert.equal(storage.has(LANGUAGE_KEY), false)
  pickLanguage(systemTree).props.onChange({ target: { value: 'zh' } })
  systemTree = systemSuite.render()
  fakeWindow.navigator.languages = ['en-US', 'en']
  fire('languagechange')
  systemTree = systemSuite.render()
  assert.ok(textOf(systemTree).includes('界面语言'), 'an explicit language ignores system changes')
  assert.deepEqual(fakeWindow.__dshEnterNewline.getStatus().language, {
    preference: 'zh', resolved: 'zh', system: 'en',
  })

  // Messages already on screen store translation keys, so a later language
  // change re-renders them instead of leaving stale Chinese/English behind.
  suite = mountPage()
  tree = suite.render()
  elementsOf(tree, 'textarea')[0].props.onChange({ target: { value: 'not json' } })
  tree = suite.render()
  button(tree, '导入').props.onClick()
  tree = suite.render()
  assert.ok(textOf(tree).includes(dict['io.badJson']))
  pickLanguage(tree).props.onChange({ target: { value: 'en' } })
  tree = suite.render()
  assert.ok(textOf(tree).includes(en['io.badJson']), 'an existing import error switches language')
  assert.equal(textOf(tree).includes(dict['io.badJson']), false)
  elementsOf(tree, 'textarea')[0].props.onChange({ target: { value: JSON.stringify(defaultConfig()) } })
  tree = suite.render()
  button(tree, 'Import').props.onClick()
  tree = suite.render()
  assert.ok(textOf(tree).includes(en['io.imported']))
  pickLanguage(tree).props.onChange({ target: { value: 'zh' } })
  tree = suite.render()
  assert.ok(textOf(tree).includes(dict['io.imported']), 'an existing import status switches language')
  assert.equal(textOf(tree).includes(en['io.imported']), false)

  // Async clipboard feedback uses the language active when it resolves.
  let resolveCopy
  const pendingClipboard = { writeText: () => new Promise(resolve => { resolveCopy = resolve }) }
  let copySuite = mountPage({ clipboard: pendingClipboard })
  let copyTree = copySuite.render()
  button(copyTree, '复制').props.onClick()
  pickLanguage(copyTree).props.onChange({ target: { value: 'en' } })
  copyTree = copySuite.render()
  assert.equal(textOf(copyTree).includes(dict['io.copied']), false, 'pending copy shows no stale success text')
  resolveCopy()
  await wait(0)
  copyTree = copySuite.render()
  assert.ok(textOf(copyTree).includes('Copied'), 'a late clipboard result uses the current language')
  assert.equal(textOf(copyTree).includes(dict['io.copied']), false)

  // Copying diagnostics succeeds without leaving a phantom error behind in
  // the export/import area; its status also follows language changes.
  let diagnosticSuite = mountPage({ clipboard: { writeText: async () => {} } })
  let diagnosticTree = diagnosticSuite.render()
  button(diagnosticTree, '复制诊断').props.onClick()
  await wait(0)
  diagnosticTree = diagnosticSuite.render()
  assert.ok(textOf(diagnosticTree).includes(dict['io.copied']))
  assert.equal(elementsOf(diagnosticTree, 'p').some(p => p.props.role === 'alert'), false)
  pickLanguage(diagnosticTree).props.onChange({ target: { value: 'en' } })
  diagnosticTree = diagnosticSuite.render()
  assert.ok(textOf(diagnosticTree).includes('Copied'))

  // Host persistence: a stored language is adopted as the source of truth;
  // choosing another language writes exactly one coalesced language field op;
  // an external change is adopted live without a write-back.
  let hostLanguage = mountPage({
    languages: ['zh-CN'],
    host: { value: hostValue({ language: 'en' }), user: { language: 'en' } },
  })
  await wait(0)
  let hostLanguageTree = hostLanguage.render()
  assert.ok(textOf(hostLanguageTree).includes('Interface language'), 'the Host language is adopted on boot')
  assert.equal(pickLanguage(hostLanguageTree).props.value, 'en')
  assert.equal(storage.get(LANGUAGE_KEY), 'en', 'the Host language is mirrored into the browser cache')
  assert.equal(hostLanguage.hostForm.calls.length, 0, 'adoption writes nothing')
  assert.deepEqual(fakeWindow.__dshEnterNewline.getStatus().language, {
    preference: 'en', resolved: 'en', system: 'zh',
  })
  assert.deepEqual(storedConfig(), defaultConfig(), 'language is stored separately from the exportable keymap')
  pickLanguage(hostLanguageTree).props.onChange({ target: { value: 'zh' } })
  hostLanguageTree = hostLanguage.render()
  assert.ok(textOf(hostLanguageTree).includes('界面语言'))
  assert.equal(hostLanguage.hostForm.calls.length, 0, 'the Host write is coalesced to a microtask')
  await wait(0)
  assert.equal(hostLanguage.hostForm.calls.length, 1, 'changing the language writes once')
  const languageOps = hostLanguage.hostForm.calls.at(-1)
  assert.deepEqual(
    languageOps.map(op => op.path.join('.')),
    ['language'],
    '1.8.0: the language has its own single-field mutation and never restates the keymap or the scheme library',
  )
  assert.deepEqual(languageOps[0], { op: 'set', path: ['language'], value: 'zh' })
  assert.equal(fakeWindow.__dshEnterNewline.getStatus().host, 'synced')
  assert.equal(hostLanguage.hostForm.snapshot.value.language, 'zh')
  hostLanguage.hostForm.emit({
    value: { ...hostLanguage.hostForm.snapshot.value, language: 'en' },
    revision: hostLanguage.hostForm.snapshot.revision + 1,
  })
  hostLanguageTree = hostLanguage.render()
  assert.ok(textOf(hostLanguageTree).includes('Interface language'), 'a language changed elsewhere is adopted live')
  assert.equal(pickLanguage(hostLanguageTree).props.value, 'en')
  assert.equal(storage.get(LANGUAGE_KEY), 'en')
  assert.equal(hostLanguage.hostForm.calls.length, 1, 'adopting an external language does not write it back')

  // A Host document written before 1.7.1 has no language field and resolves to
  // follow-system without a migration or write.
  let oldHostLanguage = mountPage({
    languages: ['en-US', 'en'],
    host: { value: hostValue(), user: { preset: 'plugin' } },
  })
  await wait(0)
  let oldHostTree = oldHostLanguage.render()
  assert.ok(textOf(oldHostTree).includes('Interface language'), 'an old Host document follows the English system by default')
  assert.equal(pickLanguage(oldHostTree).props.value, 'system')
  assert.equal(oldHostLanguage.hostForm.calls.length, 0, 'reading a pre-1.7.1 document writes nothing')
  assert.equal(storage.get(LANGUAGE_KEY), 'system')
  assert.deepEqual(fakeWindow.__dshEnterNewline.getStatus().language, {
    preference: 'system', resolved: 'en', system: 'en',
  })
}

// --- project header, changelog actions and optional-service degradation ----
{
  const GITHUB_URL = 'https://github.com/Librorum545/Enter_Newline'
  const NPM_URL = 'https://www.npmjs.com/package/dsh-enter-newline'
  const HOST_PATH = 'C:\\Test Install\\dsh-enter-newline\\CHANGELOG.md'
  const EXPECTED_ADDRESS = 'dsh-resource://file/session/session-test/C:/Test%20Install/dsh-enter-newline/CHANGELOG.md'

  const makeFetch = (payload, { status = 200 } = {}) => {
    const calls = []
    const fn = async (url, init) => {
      calls.push({ url, init })
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => payload,
      }
    }
    fn.calls = calls
    return fn
  }
  const makeSidebarRight = ({ session = 'session-test' } = {}) => {
    const mountedListeners = new Set()
    let current = session
    const service = {
      calls: [],
      openResource(address) {
        service.calls.push({ address, argc: arguments.length })
      },
      mounted: {
        getSnapshot: () => current,
        subscribe(fn) { mountedListeners.add(fn); return () => mountedListeners.delete(fn) },
      },
      setSession(next) {
        current = next
        for (const fn of [...mountedListeners]) fn()
      },
    }
    return service
  }
  const makeDesktopFiles = ({
    canOpen = { ok: true, value: true },
    open = async () => ({ ok: true, value: { opened: true } }),
  } = {}) => {
    const service = {
      canOpenCalls: 0,
      openCalls: [],
      async canOpen() {
        service.canOpenCalls += 1
        return typeof canOpen === 'function' ? canOpen() : canOpen
      },
      async open(request) {
        service.openCalls.push(request)
        return typeof open === 'function' ? open(request) : open
      },
    }
    return service
  }
  const partsOf = (pageTree) => {
    const header = pageTree.props.children[0]
    const headerRow = header.props.children[0]
    const [title, group] = headerRow.props.children
    const [github, npm, version, segmented] = group.props.children
    const [preview, reveal] = segmented.props.children
    const tooltip = elementsOf(pageTree, 'span').find(el => el.props.role === 'tooltip')
    return { header, headerRow, title, group, github, npm, segmented, version, preview, reveal, tooltip }
  }
  const readyPage = async (overrides = {}) => {
    let closed = 0
    const requestedClose = Object.hasOwn(overrides, 'close')
      ? overrides.close
      : () => {}
    const close = typeof requestedClose === 'function'
      ? (...args) => {
          closed += 1
          return requestedClose(...args)
        }
      : undefined
    const fetchStub = Object.hasOwn(overrides, 'fetch')
      ? overrides.fetch
      : makeFetch({ available: true, path: HOST_PATH })
    const sidebarRight = Object.hasOwn(overrides, 'sidebarRight')
      ? overrides.sidebarRight
      : makeSidebarRight()
    const desktopFiles = Object.hasOwn(overrides, 'desktopFiles')
      ? overrides.desktopFiles
      : makeDesktopFiles()
    const mounted = mountPage({
      sidebarRight,
      desktopFiles,
      fetch: fetchStub,
      close,
      languages: ['zh-CN', 'en-US'],
      ...(overrides.host === undefined ? {} : { host: overrides.host }),
    })
    let pageTree = mounted.render()
    await wait(0)
    pageTree = mounted.render()
    return {
      mounted,
      fetchStub,
      sidebarRight,
      desktopFiles,
      close,
      closed: () => closed,
      tree: () => mounted.render(),
      parts: () => partsOf(mounted.render()),
      initialTree: pageTree,
    }
  }

  // Pure address grammar: the browser only encodes the path the Host reported.
  assert.equal(
    t.sessionFileAddress('session-test', HOST_PATH),
    EXPECTED_ADDRESS,
    'backslashes normalize, spaces encode and the drive colon stays literal',
  )
  assert.equal(
    t.sessionFileAddress('session a/b', 'D:\\Reports #1\\中文\\CHANGELOG.md'),
    'dsh-resource://file/session/session%20a%2Fb/D:/Reports%20%231/%E4%B8%AD%E6%96%87/CHANGELOG.md',
  )
  assert.equal(t.CHANGELOG_ROUTE, '/dsh-enter-newline/changelog')
  assert.equal(t.CHANGELOG_FETCH_ROUTE, 'dsh-enter-newline/changelog')
  assert.equal(t.GITHUB_URL, GITHUB_URL)
  assert.equal(t.NPM_URL, NPM_URL)
  assert.equal(source.includes('documentPreviews.register'), false, 'the plugin never registers or replaces a document renderer')
  assert.equal(source.includes('explorer.exe'), false, 'the browser half never builds a native shell command')
  assert.equal(source.includes('child_process'), false, 'the browser half never launches a process')

  // A ready header: public metadata is always present and independent of the
  // saved configuration or the Host settings sync state.
  let ready = await readyPage()
  let pageTree = ready.initialTree
  let parts = partsOf(pageTree)
  let dictNow = ready.mounted.dict
  let enNow = ready.mounted.en
  assert.equal(ready.fetchStub.calls.length, 1, 'opening the page asks the Host once for its file')
  assert.equal(ready.fetchStub.calls[0].url, 'dsh-enter-newline/changelog', 'a document-relative route works under the app base')
  assert.match(ready.fetchStub.calls[0].init.credentials, /same-origin/)
  assert.equal(ready.fetchStub.calls[0].init.cache, 'no-store')
  assert.equal(ready.desktopFiles.canOpenCalls, 1, 'desktop availability is checked through the official service')

  const rootChildren = pageTree.props.children
  assert.equal(rootChildren[0], parts.header, 'the header is the first thing on the page')
  assert.equal(rootChildren[1].props.role, 'status', 'the existing status card still follows the header directly')
  const titleStyle = parts.title.props.style
  assert.equal(parts.title.type, 'h2')
  assert.equal(textOf(parts.title), dictNow['page.title'])
  assert.equal(parts.title.props.children.length, 1, 'the project group is not inside the heading')
  assert.equal(titleStyle.fontSize, '18px')
  assert.equal(titleStyle.fontWeight, '600')
  assert.equal(titleStyle.lineHeight, '26px')
  assert.equal(titleStyle.color, 'var(--dsw-alias-label-primary)')
  assert.equal(titleStyle.flex, 'none', 'the title never shrinks or truncates')
  assert.equal(titleStyle.whiteSpace, 'nowrap')

  const rowStyle = parts.headerRow.props.style
  assert.equal(rowStyle.display, 'flex')
  assert.equal(rowStyle.alignItems, 'center')
  assert.equal(rowStyle.flexWrap, 'wrap', 'the group wraps inside the whole title bar')
  const groupStyle = parts.group.props.style
  assert.equal(parts.group.props.role, 'group')
  assert.equal(parts.group.props['aria-label'], dictNow['project.info'])
  assert.equal(groupStyle.display, 'flex')
  assert.equal(groupStyle.flexWrap, 'wrap')
  assert.equal(groupStyle.justifyContent, 'flex-end')
  assert.equal(groupStyle.marginLeft, 'auto', 'the project information stays at the right end')
  assert.equal(groupStyle.minWidth, 0)
  assert.ok(flatten(pageTree).indexOf(parts.group) < flatten(pageTree).indexOf(rootChildren[1]), 'the project group never falls below the status card')

  // Order: GitHub, npm, the plain version, then the segmented changelog entry.
  assert.equal(parts.group.props.children.length, 4)
  assert.equal(parts.group.props.children[0], parts.github)
  assert.equal(parts.group.props.children[1], parts.npm)
  assert.equal(parts.group.props.children[2], parts.version)
  assert.equal(parts.group.props.children[3], parts.segmented)
  assert.equal(parts.github.type, 'a')
  assert.equal(parts.npm.type, 'a')
  assert.equal(parts.segmented.type, 'div')
  assert.equal(parts.version.type, 'span')
  assert.equal(parts.github.props.href, GITHUB_URL)
  assert.equal(parts.npm.props.href, NPM_URL)
  for (const link of [parts.github, parts.npm]) {
    assert.equal(link.props.target, '_blank', 'external links open a new tab')
    const rel = String(link.props.rel).split(/\s+/)
    assert.ok(rel.includes('noopener'), 'the new tab cannot reach the opener')
    assert.ok(rel.includes('noreferrer'))
    assert.equal(link.props.onClick, undefined, 'no script navigation replaces the settings page')
  }
  assert.equal(textOf(parts.github), 'GitHub')
  assert.equal(textOf(parts.npm), 'npm')
  assert.equal(parts.github.props.title, dictNow['project.githubLink'])
  assert.equal(parts.github.props['aria-label'], dictNow['project.githubLink'])
  assert.equal(parts.npm.props.title, dictNow['project.npmLink'])
  assert.equal(parts.npm.props['aria-label'], dictNow['project.npmLink'])
  const ghIcon = elementsOf(parts.github, 'svg')[0]
  const npmIcon = elementsOf(parts.npm, 'svg')[0]
  assert.ok(ghIcon && npmIcon, 'both external links carry their inline brand icon')
  for (const icon of [ghIcon, npmIcon]) {
    assert.equal(icon.props['aria-hidden'], 'true', 'the icon is decorative, never the only name')
    assert.equal(icon.props.focusable, 'false')
    assert.equal(icon.props.fill, 'currentColor', 'the inline SVG follows the text colour')
    assert.equal(icon.props.width, 14)
  }
  assert.equal(parts.github.props.style.whiteSpace, 'nowrap')
  assert.equal(parts.github.props.style.flex, 'none')
  assert.equal(parts.npm.props.style.whiteSpace, 'nowrap')
  assert.equal(parts.npm.props.style.flex, 'none')

  // Version: plain, ordinary body-level grey text; it is not a heading, link or button.
  assert.equal(textOf(parts.version), 'v1.8.0')
  assert.equal(textOf(parts.version), `v${t.VERSION}`)
  assert.equal(parts.version.props.style.fontSize, '13px')
  assert.equal(parts.version.props.style.fontWeight, 400)
  assert.equal(parts.version.props.style.lineHeight, '20px')
  assert.equal(parts.version.props.style.color, 'var(--dsw-alias-label-tertiary)')
  assert.equal(parts.version.props.style.flex, 'none')
  assert.equal(parts.version.props.style.whiteSpace, 'nowrap')
  assert.equal(parts.version.props.tabIndex, undefined)
  assert.equal(parts.version.props.href, undefined)
  assert.equal(parts.version.props.onClick, undefined)
  assert.equal(parts.version.props.role, undefined)
  assert.equal(parts.version.props.style.border, undefined)
  assert.equal(parts.version.props.style.background, undefined)
  assert.equal(parts.version.props.style.textDecoration, undefined)
  assert.equal(elementsOf(parts.version, 'svg').length, 0)
  assert.notEqual(parts.version.props.style.fontSize, titleStyle.fontSize)
  assert.notEqual(parts.version.props.style.fontWeight, titleStyle.fontWeight)
  assert.notEqual(parts.version.props.style.color, titleStyle.color)

  // One segmented shell with two independent native buttons.
  assert.equal(parts.segmented.props.children.length, 2)
  assert.equal(parts.preview.type, 'button')
  assert.equal(parts.reveal.type, 'button')
  assert.equal(parts.preview.props.type, 'button')
  assert.equal(parts.reveal.props.type, 'button')
  assert.equal(parts.preview.props['aria-label'], undefined, 'the visible text is the preview button name')
  assert.equal(textOf(parts.preview), dictNow['project.changelog'])
  assert.equal(dictNow['project.changelog'], '变更日志')
  assert.equal(textOf(parts.reveal), '', 'the right segment has no visible text, only its folder icon')
  assert.equal(parts.reveal.props['aria-label'], '在文件夹显示')
  assert.equal(dictNow['project.reveal'], '在文件夹显示')
  assert.equal(parts.reveal.props['aria-describedby'], t.REVEAL_HINT_ID)
  assert.equal(parts.preview.props.disabled, false)
  assert.equal(parts.reveal.props.disabled, false)
  assert.equal(parts.segmented.props.style.display, 'inline-flex')
  assert.equal(parts.segmented.props.style.flex, 'none', 'the segmented control is one unbreakable flex item')
  assert.equal(parts.segmented.props.style.whiteSpace, 'nowrap')
  assert.equal(parts.segmented.props.style.borderRadius, 'var(--dsw-radius-md)')
  assert.match(parts.segmented.props.style.border, /var\(--dsw-alias-border-l2\)/)
  assert.equal(parts.segmented.props.style.background, 'var(--dsw-alias-bg-module-platform)')
  assert.equal(parts.reveal.props.style.borderLeft, '0.5px solid var(--dsw-alias-border-l2)', 'one shared shell with only a middle divider')
  assert.equal(parts.preview.props.style.borderLeft, undefined)
  assert.equal(parts.preview.props.style.flex, 'none')
  assert.equal(parts.reveal.props.style.flex, 'none')
  const folderIcon = elementsOf(parts.reveal, 'svg')[0]
  assert.ok(folderIcon)
  assert.equal(elementsOf(parts.preview, 'svg').length, 0, 'the read-only preview segment is text-only, with no edit affordance')
  assert.equal(folderIcon.props['aria-hidden'], 'true')
  assert.equal(folderIcon.props.focusable, 'false')
  assert.equal(folderIcon.props.stroke, 'currentColor')

  // Tooltip: hidden at rest, only the folder hover/focus opens it, and Escape hides it.
  assert.ok(parts.tooltip, 'the tooltip exists for aria-describedby even while hidden')
  assert.equal(parts.tooltip.props.id, t.REVEAL_HINT_ID)
  assert.equal(parts.tooltip.props.role, 'tooltip')
  assert.equal(textOf(parts.tooltip), '在文件夹显示')
  assert.equal(parts.tooltip.props.style.display, 'none', 'the hint is not a permanently visible label')
  assert.equal(parts.tooltip.props.style.position, 'fixed', 'a fixed bubble escapes header and panel overflow clipping')
  assert.equal(parts.tooltip.props.style.pointerEvents, 'none', 'the hint never steals clicks or focus')
  assert.ok(Number(parts.tooltip.props.style.zIndex) >= 1000)
  assert.match(parts.tooltip.props.style.background, /var\(--dsw-alias-tooltip-bg\)/)
  assert.match(parts.tooltip.props.style.color, /var\(--dsw-alias-tooltip-label\)/)

  const rectEvent = {
    currentTarget: { getBoundingClientRect: () => ({ top: 100, right: 540, bottom: 124, left: 510 }) },
  }
  parts.preview.props.onMouseEnter({})
  pageTree = ready.tree()
  parts = partsOf(pageTree)
  assert.equal(parts.preview.props.style.background, 'var(--dsw-alias-interactive-bg-hover)', 'the preview segment gets its own hover feedback')
  assert.equal(parts.reveal.props.style.background, 'transparent', 'the folder segment is not highlighted by a preview hover')
  assert.equal(parts.tooltip.props.style.display, 'none', 'hovering the preview text never raises the folder hint')
  parts.preview.props.onMouseLeave({})
  parts.github.props.onMouseEnter({})
  parts.npm.props.onMouseEnter({})
  pageTree = ready.tree()
  parts = partsOf(pageTree)
  assert.equal(parts.tooltip.props.style.display, 'none', 'GitHub/npm hover never raises the folder hint')

  parts = partsOf(ready.tree())
  parts.reveal.props.onMouseEnter(rectEvent)
  pageTree = ready.tree()
  parts = partsOf(pageTree)
  assert.equal(parts.reveal.props.style.background, 'var(--dsw-alias-interactive-bg-hover)', 'the folder segment gets its own hover feedback')
  assert.equal(parts.preview.props.style.background, 'transparent')
  assert.equal(parts.tooltip.props.style.display, 'block')
  assert.equal(parts.tooltip.props.style.left, '540px')
  assert.equal(parts.tooltip.props.style.top, '94px')
  assert.equal(parts.tooltip.props.style.transform, 'translate(-100%, -100%)')
  parts.reveal.props.onMouseLeave({})
  pageTree = ready.tree()
  parts = partsOf(pageTree)
  assert.equal(parts.tooltip.props.style.display, 'none', 'mouse leave hides the hint')

  parts.reveal.props.onFocus(rectEvent)
  pageTree = ready.tree()
  parts = partsOf(pageTree)
  assert.match(parts.reveal.props.style.outline, /var\(--dsw-focus-ring-color/)
  assert.equal(parts.preview.props.style.outline, 'none')
  assert.equal(parts.tooltip.props.style.display, 'block', 'keyboard focus shows the same hint')
  press(makeComposer(), { key: 'Escape', keyCode: 27 })
  pageTree = ready.tree()
  parts = partsOf(pageTree)
  assert.equal(parts.tooltip.props.style.display, 'none', 'Escape hides the hint even while the button keeps focus')
  parts.reveal.props.onBlur({})
  pageTree = ready.tree()
  parts = partsOf(pageTree)
  assert.equal(parts.reveal.props.style.outline, 'none', 'blur clears the focus ring')
  parts.preview.props.onFocus({})
  pageTree = ready.tree()
  parts = partsOf(pageTree)
  assert.match(parts.preview.props.style.outline, /var\(--dsw-focus-ring-color/, 'the left segment has its own focus ring')
  assert.equal(parts.reveal.props.style.outline, 'none')
  assert.equal(parts.tooltip.props.style.display, 'none', 'focusing the preview text never raises the folder hint')
  parts.preview.props.onBlur({})

  // DOM tab order before any config control: GitHub, npm, changelog, folder.
  const orderTree = ready.tree()
  parts = partsOf(orderTree)
  const tabbable = flatten(orderTree).filter(el => typeof el === 'object' && (el.type === 'a' || el.type === 'button'))
  assert.equal(tabbable[0], parts.github)
  assert.equal(tabbable[1], parts.npm)
  assert.equal(tabbable[2], parts.preview)
  assert.equal(tabbable[3], parts.reveal)
  assert.equal(tabbable.some(el => el === parts.version), false, 'the version is not in the tab order')
  assert.equal(parts.preview.props.tabIndex, undefined)
  assert.equal(parts.reveal.props.tabIndex, undefined)

  // Left segment: official preview only, one argument, closes after acceptance,
  // and never saves a dirty draft, language or Host document.
  {
    const events = []
    const sidebar = makeSidebarRight()
    sidebar.openResource = function openResource(address) {
      sidebar.calls.push({ address, argc: arguments.length })
      events.push('open')
    }
    const desktop = makeDesktopFiles()
    const readyDraft = await readyPage({
      sidebarRight: sidebar,
      desktopFiles: desktop,
      host: { value: hostValue(), user: { preset: 'plugin' } },
      close: () => { events.push('close') },
    })
    let draftTree = readyDraft.tree()
    selects(draftTree)[0].props.onChange({ target: { value: 'steer' } })
    draftTree = readyDraft.tree()
    assert.ok(textOf(draftTree).includes('未保存: '), 'the unsaved draft is present before opening the preview')
    const storedBeforeClick = storage.get(CONFIG_KEY)
    const languageBeforeClick = storage.get(LANGUAGE_KEY)
    assert.equal(JSON.parse(storedBeforeClick).bindings.enter, 'newline', 'the cache still holds the saved map, not the draft')
    const draftParts = partsOf(draftTree)
    draftParts.preview.props.onClick()
    assert.deepEqual(events, ['open', 'close'], 'close is called only after official openResource accepted')
    assert.equal(sidebar.calls.length, 1)
    assert.equal(sidebar.calls[0].argc, 1, 'no renderer ID, kind, or other options are passed')
    assert.equal(sidebar.calls[0].address, EXPECTED_ADDRESS, 'the address uses the Host-reported file path and mounted session')
    assert.equal(desktop.openCalls.length, 0, 'the left segment never invokes desktop reveal')
    await wait(0)
    assert.equal(readyDraft.mounted.hostForm.calls.length, 0, 'opening preview never writes the Host settings document')
    assert.equal(storage.get(CONFIG_KEY), storedBeforeClick, 'the dirty draft was not implicitly saved locally')
    assert.equal(storage.get(LANGUAGE_KEY), languageBeforeClick, 'opening preview does not write a language preference')
    assert.equal(readyDraft.closed(), 1)
  }

  // Left fails synchronously or rejects asynchronously: no close, visible reason.
  {
    const thrown = makeSidebarRight()
    thrown.openResource = () => { throw new Error('no preview provider') }
    let closedCount = 0
    const failed = await readyPage({
      sidebarRight: thrown,
      desktopFiles: makeDesktopFiles(),
      close: () => { closedCount += 1 },
    })
    const thrownParts = partsOf(failed.initialTree)
    thrownParts.preview.props.onClick()
    pageTree = failed.tree()
    assert.equal(closedCount, 0, 'a throwing official preview never closes settings')
    assert.ok(textOf(pageTree).includes(dictNow['changelog.previewFailed']))
    assert.ok(elementsOf(pageTree, 'p').some(p => p.props.role === 'alert' && textOf(p) === dictNow['changelog.previewFailed']))
  }
  {
    let rejectOpen
    const rejecting = makeSidebarRight()
    rejecting.openResource = () => new Promise((resolve, reject) => { rejectOpen = reject })
    let closedCount = 0
    const failedAsync = await readyPage({
      sidebarRight: rejecting,
      desktopFiles: makeDesktopFiles(),
      close: () => { closedCount += 1 },
    })
    partsOf(failedAsync.initialTree).preview.props.onClick()
    assert.equal(closedCount, 0, 'a pending preview has not been accepted yet')
    rejectOpen(new Error('preview rejected'))
    await wait(0)
    assert.equal(closedCount, 0, 'a rejected preview never closes settings')
    assert.ok(textOf(failedAsync.tree()).includes(dictNow['changelog.previewFailed']))
  }
  {
    let resolveOpen
    const deferred = makeSidebarRight()
    deferred.openResource = () => new Promise(resolve => { resolveOpen = resolve })
    let closeAt = null
    const pending = await readyPage({
      sidebarRight: deferred,
      desktopFiles: makeDesktopFiles(),
      close: () => { closeAt = 'closed' },
    })
    partsOf(pending.initialTree).preview.props.onClick()
    assert.equal(closeAt, null, 'nothing closes while the preview request is still pending')
    resolveOpen()
    await wait(0)
    assert.equal(closeAt, 'closed', 'an asynchronously accepted request closes afterwards')
  }
  {
    const throwingClose = makeSidebarRight()
    let closed = 0
    const closeFails = await readyPage({
      sidebarRight: throwingClose,
      desktopFiles: makeDesktopFiles(),
      close: () => { closed += 1; throw new Error('cannot close') },
    })
    partsOf(closeFails.initialTree).preview.props.onClick()
    const after = closeFails.tree()
    assert.equal(closed, 1)
    assert.ok(textOf(after).includes(dictNow['changelog.closeFailed']))
  }

  // Left capability degradation: each missing piece disables only that action
  // and prints a localized reason; the rest of the page stays usable.
  {
    const missing = await readyPage({ fetch: makeFetch({ available: false, path: HOST_PATH }) })
    parts = partsOf(missing.initialTree)
    assert.equal(parts.preview.props.disabled, true, 'missing file disables preview')
    assert.equal(parts.reveal.props.disabled, true, 'missing file disables reveal')
    assert.equal(parts.reveal.props['aria-label'], dictNow['changelog.reason.missing'], 'disabled folder does not claim the action is clickable')
    assert.equal(parts.reveal.props['aria-describedby'], undefined)
    assert.ok(textOf(missing.initialTree).includes(dictNow['changelog.reason.missing']))
    parts.preview.props.onClick()
    assert.equal(missing.sidebarRight.calls.length, 0)
    assert.equal(missing.closed(), 0)
  }
  {
    const unavailable = await readyPage({ fetch: makeFetch({}, { status: 404 }) })
    parts = partsOf(unavailable.initialTree)
    assert.equal(parts.preview.props.disabled, true)
    assert.equal(parts.reveal.props.disabled, true)
    assert.ok(textOf(unavailable.initialTree).includes(dictNow['changelog.reason.hostUnavailable']))
  }
  {
    const offline = await readyPage({ fetch: async () => { throw new Error('network down') } })
    parts = partsOf(offline.initialTree)
    assert.equal(parts.preview.props.disabled, true)
    assert.equal(parts.reveal.props.disabled, true)
    assert.ok(textOf(offline.initialTree).includes(dictNow['changelog.reason.hostOffline']))
  }
  {
    const noPreviewService = await readyPage({ sidebarRight: undefined, close: undefined })
    parts = partsOf(noPreviewService.initialTree)
    assert.equal(parts.preview.props.disabled, true, 'no official right sidebar disables only preview')
    assert.equal(parts.reveal.props.disabled, false, 'reveal stays available without the preview service')
    assert.ok(textOf(noPreviewService.initialTree).includes(dictNow['changelog.reason.previewUnavailable']))
  }
  {
    const liveSidebar = makeSidebarRight({ session: null })
    const noSession = await readyPage({ sidebarRight: liveSidebar })
    parts = partsOf(noSession.initialTree)
    assert.equal(parts.preview.props.disabled, true, 'no mounted session disables preview')
    assert.equal(parts.reveal.props.disabled, false)
    assert.ok(textOf(noSession.initialTree).includes(dictNow['changelog.reason.noSession']))
    liveSidebar.setSession('session-later')
    pageTree = noSession.tree()
    parts = partsOf(pageTree)
    assert.equal(parts.preview.props.disabled, false, 'a newly mounted session re-enables preview through the observable')
    parts.preview.props.onClick()
    assert.equal(liveSidebar.calls.length, 1)
    assert.ok(liveSidebar.calls[0].address.includes('/session-later/'), 'the live mounted session is read again before opening')
  }
  {
    const noClose = await readyPage({ close: undefined })
    parts = partsOf(noClose.initialTree)
    assert.equal(parts.preview.props.disabled, true, 'without the official close callback preview is not offered')
    assert.equal(parts.reveal.props.disabled, false)
    assert.ok(textOf(noClose.initialTree).includes(dictNow['changelog.reason.closeUnavailable']))
    partsOf(noClose.tree()).preview.props.onClick()
    assert.equal(noClose.sidebarRight.calls.length, 0)
  }
  {
    const noDesktop = await readyPage({ desktopFiles: undefined })
    parts = partsOf(noDesktop.initialTree)
    assert.equal(parts.reveal.props.disabled, true, 'missing official desktop service disables only reveal')
    assert.equal(parts.preview.props.disabled, false)
    assert.equal(parts.reveal.props['aria-label'], dictNow['changelog.reason.desktopMissing'])
    assert.ok(textOf(noDesktop.initialTree).includes(dictNow['changelog.reason.desktopMissing']))
  }
  {
    const unsupported = await readyPage({ desktopFiles: makeDesktopFiles({ canOpen: { ok: true, value: false } }) })
    parts = partsOf(unsupported.initialTree)
    assert.equal(parts.reveal.props.disabled, true)
    assert.equal(parts.preview.props.disabled, false)
    assert.ok(textOf(unsupported.initialTree).includes(dictNow['changelog.reason.desktopUnsupported']))
  }
  {
    const unreachable = await readyPage({ desktopFiles: makeDesktopFiles({ canOpen: { ok: false, error: { code: 'gateway/offline' } } }) })
    parts = partsOf(unreachable.initialTree)
    assert.equal(parts.reveal.props.disabled, true)
    assert.equal(parts.preview.props.disabled, false)
    assert.ok(textOf(unreachable.initialTree).includes(dictNow['changelog.reason.desktopUnreachable']))
  }

  // Right segment: official remote.desktopFiles reveal only. It stays pending
  // until settled, never closes settings, never writes configuration, and
  // reports rejected or disconnected Hosts rather than claiming success.
  {
    let resolveOpen
    let closedCount = 0
    const desktop = makeDesktopFiles({ open: () => new Promise(resolve => { resolveOpen = resolve }) })
    const sidebar = makeSidebarRight()
    const pendingReveal = await readyPage({
      sidebarRight: sidebar,
      desktopFiles: desktop,
      close: () => { closedCount += 1 },
      host: { value: hostValue(), user: { preset: 'plugin' } },
    })
    const storedBeforeReveal = storage.get(CONFIG_KEY)
    const languageBeforeReveal = storage.get(LANGUAGE_KEY)
    let current = pendingReveal.tree()
    let currentParts = partsOf(current)
    assert.equal(currentParts.reveal.props['aria-label'], '在文件夹显示')
    const request = currentParts.reveal.props.onClick()
    assert.equal(desktop.openCalls.length, 1, 'clicking the folder calls the official service once')
    assert.deepEqual(desktop.openCalls[0], { path: HOST_PATH, action: 'reveal' }, 'the exact Host-reported path and reveal action are passed')
    currentParts.reveal.props.onClick()
    assert.equal(desktop.openCalls.length, 1, 'an in-flight guard prevents a second request from the same gesture')
    current = pendingReveal.tree()
    currentParts = partsOf(current)
    assert.equal(currentParts.reveal.props.disabled, true, 'the folder is disabled while the request is pending')
    assert.equal(currentParts.reveal.props['aria-label'], dictNow['changelog.revealing'])
    assert.equal(currentParts.reveal.props['aria-busy'], true)
    currentParts.reveal.props.onClick()
    assert.equal(desktop.openCalls.length, 1)
    resolveOpen({ ok: true, value: { opened: true } })
    await request
    current = pendingReveal.tree()
    currentParts = partsOf(current)
    assert.equal(currentParts.reveal.props.disabled, false, 'the folder is usable again after the Host accepts the request')
    assert.equal(currentParts.reveal.props['aria-label'], '在文件夹显示')
    assert.equal(closedCount, 0, 'reveal never closes the settings panel')
    assert.equal(sidebar.calls.length, 0, 'reveal never opens a preview tab')
    await wait(0)
    assert.equal(pendingReveal.mounted.hostForm.calls.length, 0, 'reveal never saves the Host settings document')
    assert.equal(storage.get(CONFIG_KEY), storedBeforeReveal, 'reveal never writes the local configuration')
    assert.equal(storage.get(LANGUAGE_KEY), languageBeforeReveal, 'reveal never writes the language preference')
  }
  for (const outcome of [
    { name: 'Host refuses the reveal', open: async () => ({ ok: false, error: { code: 'workspace-file/outside-workspace' } }) },
    { name: 'Host connection drops', open: async () => { throw new Error('disconnected') } },
  ]) {
    let closedCount = 0
    const sidebar = makeSidebarRight()
    const failingDesktop = makeDesktopFiles({ open: outcome.open })
    const failing = await readyPage({
      sidebarRight: sidebar,
      desktopFiles: failingDesktop,
      close: () => { closedCount += 1 },
      host: { value: hostValue(), user: { preset: 'plugin' } },
    })
    const storedBeforeFailure = storage.get(CONFIG_KEY)
    const languageBeforeFailure = storage.get(LANGUAGE_KEY)
    const failParts = partsOf(failing.initialTree)
    await failParts.reveal.props.onClick()
    pageTree = failing.tree()
    assert.ok(textOf(pageTree).includes(dictNow['changelog.revealFailed']), `${outcome.name} shows a visible localized failure`)
    assert.ok(elementsOf(pageTree, 'p').some(p => p.props.role === 'alert' && textOf(p) === dictNow['changelog.revealFailed']))
    assert.equal(partsOf(pageTree).reveal.props.disabled, false, `${outcome.name}: the action can be retried`)
    assert.equal(closedCount, 0)
    assert.equal(sidebar.calls.length, 0)
    await wait(0)
    assert.equal(failing.mounted.hostForm.calls.length, 0)
    assert.equal(storage.get(CONFIG_KEY), storedBeforeFailure)
    assert.equal(storage.get(LANGUAGE_KEY), languageBeforeFailure)
  }

  // Both languages: brand names and version stay literal, action copy and
  // failure/status explanations follow this plugin's own language preference.
  {
    let closedCount = 0
    const langSuite = mountPage({
      sidebarRight: makeSidebarRight(),
      desktopFiles: makeDesktopFiles({ open: async () => ({ ok: false, error: { code: 'gateway/cancelled' } }) }),
      fetch: makeFetch({ available: true, path: HOST_PATH }),
      close: () => { closedCount += 1 },
      languages: ['zh-CN', 'en-US'],
    })
    let langTree = langSuite.render()
    await wait(0)
    langTree = langSuite.render()
    let langParts = partsOf(langTree)
    assert.equal(textOf(langParts.preview), '变更日志')
    assert.equal(langParts.reveal.props['aria-label'], '在文件夹显示')
    assert.equal(textOf(langParts.tooltip), '在文件夹显示')
    assert.equal(textOf(langParts.version), 'v1.8.0')
    await langParts.reveal.props.onClick()
    langTree = langSuite.render()
    assert.ok(textOf(langTree).includes(dictNow['changelog.revealFailed']))
    languageSelect(langTree).props.onChange({ target: { value: 'en' } })
    langTree = langSuite.render()
    langParts = partsOf(langTree)
    assert.equal(textOf(langParts.preview), enNow['project.changelog'])
    assert.equal(enNow['project.changelog'], 'Changelog')
    assert.equal(langParts.reveal.props['aria-label'], enNow['project.reveal'])
    assert.equal(enNow['project.reveal'], 'Show in folder')
    assert.equal(textOf(langParts.tooltip), 'Show in folder')
    assert.equal(textOf(langParts.github), 'GitHub')
    assert.equal(textOf(langParts.npm), 'npm')
    assert.equal(langParts.github.props.href, GITHUB_URL)
    assert.equal(langParts.npm.props.href, NPM_URL)
    assert.equal(textOf(langParts.version), 'v1.8.0')
    assert.equal(langParts.reveal.props['aria-label'], 'Show in folder', 'the folder action is still enabled after a failed request')
    assert.ok(textOf(langTree).includes(enNow['changelog.revealFailed']), 'an existing failure message switches language')
    assert.equal(textOf(langTree).includes(dictNow['changelog.revealFailed']), false)
    assert.equal(closedCount, 0)
  }
}

// --- storage failure is reported, then cleared once writes work again ------
// Runs last: it leaves the fake store's setItem swapped out for two renders.
const realSetItem = fakeWindow.localStorage.setItem
fakeWindow.localStorage.setItem = () => { throw new Error('quota exceeded') }
suite = mountPage()
tree = suite.render()
dict = suite.dict
selects(tree)[2].props.onChange({ target: { value: 'newline' } })
tree = suite.render()
button(tree, '保存').props.onClick()
tree = suite.render()
assert.ok(textOf(tree).includes(dict['storage.volatile']), 'a failed write is surfaced on the page')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().storage, 'volatile', 'the API reports the volatile store')
assert.equal(
  logs.warn.filter(args => String(args[1] ?? '').includes('localStorage write failed')).length,
  1,
  'the failure is logged once',
)

// A later successful write clears the warning instead of keeping it forever.
fakeWindow.localStorage.setItem = realSetItem
selects(tree)[0].props.onChange({ target: { value: 'queue' } })
tree = suite.render()
button(tree, '保存').props.onClick()
tree = suite.render()
assert.equal(textOf(tree).includes(dict['storage.volatile']), false, 'the warning clears after a successful write')
assert.equal(fakeWindow.__dshEnterNewline.getStatus().storage, 'local', 'the API reports persistence again')
assert.equal(
  logs.info.filter(args => String(args[1] ?? '').includes('localStorage recovered')).length,
  1,
  'the recovery is logged once',
)

console.log('client.js harness: all assertions passed')
