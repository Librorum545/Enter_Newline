/**
 * Browser half of the bundle.
 *
 * 1. Composer key remap, driven by two whole presets the Settings page offers:
 *      default preset ("follow DSH") — every gesture passes through untouched;
 *        the page reads the live busy-Enter preference and shows what DSH does.
 *      plugin preset — Enter / Ctrl·Cmd+Enter / Shift·Enter are remapped to
 *        line break / steer / queue (each gesture editable on the page).
 *
 *    Since 1.6 each of those three rows can carry any number of RECORDED extra
 *    chords that perform the row's action, and the row's own original key can
 *    be turned off (swallowed inside the composer, never falling back to DSH).
 *    The live lookup is one map: canonical chord → action, or the disabled
 *    sentinel. Its keys are recorded by pressing them, so nothing is limited to
 *    the three gestures: what keeps the map sane is a client-side conflict
 *    check (duplicates, browser/OS reserved chords, bare printable keys, Esc)
 *    rather than a whitelist. The Host only guarantees the string type.
 *
 *    Every plugin-preset gesture resolves to one of three actions: insert a
 *    line break, steer (join the running turn), or queue (wait for the turn to
 *    finish). The actions replay into the composer's own event path, so its
 *    keymap, IME guard, menu arbitration, undo history and submit policy stay
 *    authoritative:
 *    - a line break becomes a Shift+Enter keydown; the composer's keymap leaves
 *      Shift+Enter to Lexical's plain-text plugin, which inserts the break node
 *      inside that same keydown.
 *    - a send becomes a plain Enter keydown (the composer's preferred delivery)
 *      or a Ctrl+Enter keydown (its opposite), chosen from the live busy-send
 *      preference: the composer resolves plain Enter to the preferred mode and
 *      the accelerated chord to the other one.
 *
 *    Only one event is dispatched per gesture: adding a second insertion path
 *    (for example a synthetic `beforeinput`) inserts a second line break, because
 *    Lexical commits the keydown-path DOM update after the dispatch returns.
 *
 *    The completion popup is arbitrated in three states instead of "visible or
 *    not": a highlight lets the popup keep Enter, a popup with no highlight
 *    swallows it (DSH would otherwise answer "pass" and submit the draft), and
 *    no popup means the mapping applies. The failure direction is deliberate:
 *    "Enter does nothing" is always better than "half a draft was sent", so a
 *    renamed composer anchor also swallows send gestures instead of falling
 *    back to the host's send path.
 *
 * 2. IME grace. DSH's composer keymap treats Enter as "still composing" for
 *    10ms after `compositionend` (Safari delivers the closing keydown after
 *    it). A replayed send inside that window would be swallowed, so a send
 *    gesture seen there is deferred until the window has passed; a line-break
 *    replay is dispatched immediately because the keymap checks Shift+Enter
 *    before its IME guard.
 *
 * 3. Diagnostics: `window.__dshEnterNewline.getStatus()` reports the live
 *    preset, bindings, busy-Enter value, anchor state and the last decision the
 *    keydown handler took; `inspect()` returns it as JSON. The Settings page
 *    copies it, so a report can be attached to a bug without reading DevTools.
 *
 * 4. Settings page ("Enter 换行"): the effective mapping summary, the two
 *    presets, the three rows (action select, the row's original key, a disable
 *    switch, the recorded chords as removable chips, and a record button),
 *    Save/Discard, export/import of the saved document, a runtime self-check,
 *    and the optional side-chat follow switch.
 *
 * 5. Side chat (dsh-better-sidebar): its composer is a plain textarea with its
 *    own two-mode keymap (Enter sends, or Ctrl/Cmd+Enter sends), so it cannot
 *    carry three absolute actions. Instead of intercepting its keys, the page
 *    shows that mode read-only and live, and an opt-in switch projects this
 *    plugin's Enter mapping onto it by writing the side card's own
 *    `pluginSettings.sidechat.submitKey` through the settings forms service —
 *    the side card keeps native textarea editing, its undo stack and its IME
 *    guard. The namespace is found by its schema shape (the row id is a mount
 *    choice), and the switch turns itself off when the observed mode can only
 *    have come from the user editing the side card's page.
 * 6. Storage. The whole document (preset, the three actions, the disabled
 *    switches and the extra chords) lives in the Host's user settings document
 *    under this plugin's Loader entry id (declared by index.js as a volatile
 *    Config), so one profile shares one configuration across the desktop window
 *    and every browser that opens it. localStorage keeps the same document
 *    under one key as the offline cache and the fallback: it is written on
 *    every change. A Host that refuses or never answers keeps the browser value
 *    and says so on the page instead of claiming a save.
 *
 *    There is no version migration: 1.6 reads one document and writes one
 *    document, and an older export file is refused. The single compatibility
 *    read is a seed — when the new key is absent, the two pre-1.6 keys are read
 *    once to paint the user's own configuration before the Host answers, and
 *    the result is written under the new key. It never writes the Host, never
 *    marks anything, and never deletes the old keys.
 *
 *    The storage keys, the locale namespace and the slot ids keep their
 *    original `composer-enter-newline` spelling on purpose: they are internal
 *    identities, so renaming them with the package would orphan saved
 *    bindings and re-register dictionaries for no user-visible gain.
 */
window.__ModuleLoader__.load({
  id: 'dsh-enter-newline',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useRef } = React
    const h = React.createElement

    /** Package name used in console diagnostics. */
    const PLUGIN_NAME = 'dsh-enter-newline'
    /** Single console prefix, so the plugin is easy to filter in DevTools. */
    const LOG = `[${PLUGIN_NAME}]`
    /** The composer's Lexical contenteditable host (rendered with this marker). */
    const COMPOSER_SELECTOR = '[data-composer-input]'
    /** The composer card that owns the editable surface and its overlays. */
    const CARD_SELECTOR = '[data-composer-card]'
    /** Completion popups ("/" commands, "@" references) carry this marker. */
    const MENU_SELECTOR = '[data-trigger-menu]'
    /** Older skins exposed the listbox through the input overlay. */
    const OVERLAY_MENU_SELECTOR = '[data-composer-overlay] [role="listbox"]'
    /** Fallback used only when the composer card is missing (DSH layout change). */
    const FALLBACK_MENU_SELECTOR = '[data-trigger-menu], [role="listbox"]'
    /** Any editable host, used by the "anchor missing" diagnostic. */
    const EDITABLE_SELECTOR = '[contenteditable]'
    /** The popup listbox that carries the keyboard highlight. */
    const LISTBOX_SELECTOR = '[role="listbox"]'
    /** The highlight reaches the DOM only through this attribute. */
    const HIGHLIGHT_ATTR = 'aria-activedescendant'
    /** Package version exposed by the diagnostics API (`npm test` keeps it honest). */
    const VERSION = '1.8.0'
    /** Mirrors DSH's own `composingUntil = Date.now() + 10`, with a 2ms margin. */
    const COMPOSITION_GRACE_MS = 12
    /** Replayed events, so the capture listener ignores its own dispatches. */
    const replayed = new WeakSet()

    // --- configuration ------------------------------------------------------

    /** The one storage key: the whole document, in the shape the page exports. */
    const CONFIG_KEY = 'composer-enter-newline:config'
    /** Pre-1.6 key holding only the three actions; read once as a seed. */
    const LEGACY_BINDINGS_KEY = 'composer-enter-newline:bindings:v1'
    /** Pre-1.6 key holding only the preset; read once as a seed. */
    const LEGACY_PRESET_KEY = 'composer-enter-newline:preset'
    /** This plugin's own interface-language preference ('system' | 'zh' | 'en'). */
    const LANGUAGE_KEY = 'composer-enter-newline:language'
    /** Last Host-confirmed scheme-library mirror: `{ version: 1, schemes: [...] }`. */
    const SCHEMES_KEY = 'composer-enter-newline:schemes'
    /** Clearly-labelled browser-local scheme library used when Host storage is unavailable. */
    const SCHEMES_LOCAL_KEY = 'composer-enter-newline:schemes-local'

    /** Envelope version of the local scheme-library mirrors. */
    const SCHEMES_VERSION = 1
    const SCHEMES_MAX_COUNT = 8
    const SCHEMES_NAME_MAX = 24
    const SCHEME_ID_RE = /^s_[0-9a-f]{32}$/
    const SCHEMES_GESTURES = ['enter', 'ctrlEnter', 'shiftEnter']

    function isPlainData(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
    }

    function hasExactDataKeys(value, keys) {
      if (!isPlainData(value)) return false
      const own = Object.keys(value)
      return own.length === keys.length && keys.every(key => Object.hasOwn(value, key))
    }

    function schemeNameText(raw) {
      return typeof raw === 'string' ? raw.trim() : null
    }

    function schemeNameKey(name) {
      return name.normalize('NFC').toLowerCase()
    }

    function parseSchemeName(raw) {
      const name = schemeNameText(raw)
      if (name === null) return { ok: false, code: 'scheme.name.invalid' }
      if (name === '') return { ok: false, code: 'scheme.name.empty' }
      if (Array.from(name).length > SCHEMES_NAME_MAX) return { ok: false, code: 'scheme.name.tooLong' }
      return { ok: true, name }
    }

    /**
     * Strictly parse one canonical four-field key configuration document: an
     * exact key set at every level, exact types, canonicalized extras, and
     * the same save-time rules as validateConfig. Extra/missing keys are
     * refused, never silently dropped or filled from defaults.
     */
    function parseSchemeDoc(raw) {
      if (!hasExactDataKeys(raw, ['preset', 'bindings', 'disabled', 'extras'])) return { ok: false, code: 'io.badShape' }
      if (raw.preset !== 'plugin' && raw.preset !== 'dsh') return { ok: false, code: 'io.badShape' }
      if (!hasExactDataKeys(raw.bindings, SCHEMES_GESTURES)
        || !hasExactDataKeys(raw.disabled, SCHEMES_GESTURES)
        || !hasExactDataKeys(raw.extras, SCHEMES_GESTURES)) return { ok: false, code: 'io.badShape' }
      const doc = { preset: raw.preset, bindings: {}, disabled: {}, extras: emptyExtras() }
      for (const gesture of SCHEMES_GESTURES) {
        const action = raw.bindings[gesture]
        if (!ACTIONS.includes(action)) return { ok: false, code: 'io.badShape' }
        doc.bindings[gesture] = action
        if (typeof raw.disabled[gesture] !== 'boolean') return { ok: false, code: 'io.badShape' }
        doc.disabled[gesture] = raw.disabled[gesture]
        const list = raw.extras[gesture]
        if (!Array.isArray(list)) return { ok: false, code: 'io.badShape' }
        for (const entry of list) {
          const chord = typeof entry === 'string' ? canonicalChord(entry) : null
          if (chord === null) return { ok: false, code: 'io.badChord' }
          doc.extras[gesture].push(chord)
        }
      }
      const refusal = validateConfig(doc)
      if (refusal !== null) return { ok: false, code: refusal }
      return { ok: true, doc }
    }

    /** Validate one scheme entry and return a detached, normalized copy. */
    function parseSchemeEntry(raw) {
      if (!hasExactDataKeys(raw, ['id', 'name', 'doc'])) return { ok: false, code: 'scheme.invalid' }
      if (typeof raw.id !== 'string' || !SCHEME_ID_RE.test(raw.id)) return { ok: false, code: 'scheme.id.invalid' }
      const name = parseSchemeName(raw.name)
      if (!name.ok) return name
      const doc = parseSchemeDoc(raw.doc)
      if (!doc.ok) return doc
      return { ok: true, scheme: { id: raw.id, name: name.name, doc: doc.doc } }
    }

    /** Validate a whole schemes array as one unit; an invalid item refuses all. */
    function parseSchemeLibrary(raw) {
      if (!Array.isArray(raw)) return { ok: false, code: 'library.invalid' }
      if (raw.length > SCHEMES_MAX_COUNT) return { ok: false, code: 'library.tooMany' }
      const schemes = []
      const ids = new Set()
      const names = new Set()
      for (const candidate of raw) {
        const parsed = parseSchemeEntry(candidate)
        if (!parsed.ok) return parsed
        const { id, name, doc } = parsed.scheme
        if (ids.has(id)) return { ok: false, code: 'scheme.id.duplicate' }
        const key = schemeNameKey(name)
        if (names.has(key)) return { ok: false, code: 'scheme.name.duplicate' }
        ids.add(id)
        names.add(key)
        schemes.push({ id, name, doc })
      }
      return { ok: true, schemes }
    }

    /** Accept only a validated Host-confirmed or local-mode mirror envelope. */
    function parseSchemeMirror(raw) {
      if (!isPlainData(raw)) return null
      if (!hasExactDataKeys(raw, ['version', 'schemes']) || raw.version !== 1) return null
      const parsed = parseSchemeLibrary(raw.schemes)
      return parsed.ok ? { version: 1, schemes: parsed.schemes } : null
    }

    function schemeDeepCopy(scheme) {
      return { id: scheme.id, name: scheme.name, doc: copyConfig(scheme.doc) }
    }

    function sameSchemeValue(a, b) {
      return a !== null && b !== null && a.id === b.id && a.name === b.name && sameConfig(a.doc, b.doc)
    }

    function sameSchemeLibrary(a, b) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
      return a.every((scheme, index) => sameSchemeValue(scheme, b[index]))
    }

    /** 128-bit random scheme id: local host `window`, else global crypto. */
    function createSchemeId(library) {
      const cryptoApi = (typeof window !== 'undefined' && window.crypto)
        || (typeof crypto !== 'undefined' ? crypto : null)
      if (cryptoApi === null || typeof cryptoApi.getRandomValues !== 'function') return null
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const bytes = new Uint8Array(16)
        cryptoApi.getRandomValues(bytes)
        let hex = ''
        for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
        const id = `s_${hex}`
        if (!SCHEME_ID_RE.test(id)) return null
        if (!library.some(scheme => scheme.id === id)) return id
      }
      return null
    }

    /**
     * Pure library reducer: returns a new detached library, never mutates its
     * input and never touches the live configuration or the Host.
     * @param library - the known current library.
     * @param action - create | rename | overwrite | delete.
     * @returns `{ ok: true, schemes }` or `{ ok: false, code }`.
     */
    function reduceSchemeLibrary(library, action) {
      const base = parseSchemeLibrary(library)
      if (!base.ok) return base
      const schemes = base.schemes
      if (action === null || typeof action !== 'object') return { ok: false, code: 'scheme.invalid' }
      switch (action.type) {
        case 'create': {
          if (schemes.length >= SCHEMES_MAX_COUNT) return { ok: false, code: 'library.full' }
          const name = parseSchemeName(action.name)
          if (!name.ok) return name
          const doc = parseSchemeDoc(action.doc)
          if (!doc.ok) return doc
          if (action.id !== undefined) {
            if (typeof action.id !== 'string' || !SCHEME_ID_RE.test(action.id)) return { ok: false, code: 'scheme.id.invalid' }
            if (schemes.some(item => item.id === action.id)) return { ok: false, code: 'scheme.id.duplicate' }
          }
          const key = schemeNameKey(name.name)
          if (schemes.some(item => schemeNameKey(item.name) === key)) return { ok: false, code: 'scheme.name.duplicate' }
          const id = action.id !== undefined ? action.id : createSchemeId(schemes)
          if (id === null) return { ok: false, code: 'scheme.id.unavailable' }
          return { ok: true, schemes: [...schemes, { id, name: name.name, doc: doc.doc }] }
        }
        case 'rename': {
          const index = schemes.findIndex(item => item.id === action.id)
          if (index === -1) return { ok: false, code: 'scheme.notFound' }
          const name = parseSchemeName(action.name)
          if (!name.ok) return name
          const key = schemeNameKey(name.name)
          if (schemes.some((item, i) => i !== index && schemeNameKey(item.name) === key)) {
            return { ok: false, code: 'scheme.name.duplicate' }
          }
          const next = schemes.map((item, i) => (i === index ? { id: item.id, name: name.name, doc: copyConfig(item.doc) } : item))
          return { ok: true, schemes: next }
        }
        case 'overwrite': {
          const index = schemes.findIndex(item => item.id === action.id)
          if (index === -1) return { ok: false, code: 'scheme.notFound' }
          const doc = parseSchemeDoc(action.doc)
          if (!doc.ok) return doc
          const next = schemes.map((item, i) => (i === index ? { id: item.id, name: item.name, doc: doc.doc } : item))
          return { ok: true, schemes: next }
        }
        case 'delete': {
          const index = schemes.findIndex(item => item.id === action.id)
          if (index === -1) return { ok: false, code: 'scheme.notFound' }
          return { ok: true, schemes: schemes.filter((_, i) => i !== index) }
        }
        default:
          return { ok: false, code: 'scheme.invalid' }
      }
    }

    /** Current-matches: full four-part value equality per saved scheme. */
    function matchingSchemeIds(library, current) {
      const ids = new Set()
      if (!Array.isArray(library) || current === null || typeof current !== 'object') return ids
      for (const scheme of library) {
        if (scheme !== null && typeof scheme === 'object' && scheme.doc && sameConfig(scheme.doc, current)) {
          ids.add(scheme.id)
        }
      }
      return ids
    }

    /** Recompute the matches from live configuration and the pinned library. */
    function syncComputedLibrary() {
      const live = liveConfig()
      schemeMatches = matchingSchemeIds(schemesPinned, live)
      schemePinned = live
    }

    /** Last Host-confirmed mirror, or the clearly-labelled local mode mirror. */
    function readSchemeMirror(key) {
      const raw = readStored(key)
      if (raw === null) return { status: 'empty', mirror: null }
      try {
        const parsed = parseSchemeMirror(JSON.parse(raw))
        return parsed === null ? { status: 'corrupt', mirror: null } : { status: 'ok', mirror: parsed }
      } catch {
        return { status: 'corrupt', mirror: null }
      }
    }

    function writeSchemeMirror(key, schemes) {
      return persist(key, JSON.stringify({ version: SCHEMES_VERSION, schemes }))
    }
    /** Selectable interface-language preferences, in display order. */
    const LANGUAGE_OPTIONS = ['system', 'zh', 'en']
    /** Actions a gesture can perform in the plugin preset. */
    const ACTIONS = ['newline', 'steer', 'queue']
    /** Gestures the page configures, in display order. */
    const GESTURES = [
      { id: 'enter', keyCap: 'Enter' },
      { id: 'ctrlEnter', keyCap: 'Ctrl/Cmd+Enter' },
      { id: 'shiftEnter', keyCap: 'Shift+Enter' },
    ]
    /** The chord each row's own key carries (the row's original, unrecorded key). */
    const ORIGINAL_CHORDS = Object.freeze({ enter: 'Enter', ctrlEnter: 'Ctrl+Enter', shiftEnter: 'Shift+Enter' })
    /** Factory default: Enter breaks the line, Ctrl/Cmd+Enter steers, Shift+Enter queues. */
    const DEFAULT_BINDINGS = Object.freeze({ enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' })
    /** Factory default: every original key stays on. */
    const DEFAULT_DISABLED = Object.freeze({ enter: false, ctrlEnter: false, shiftEnter: false })
    /** Factory default: let the system language choose between Chinese and English. */
    const DEFAULT_LANGUAGE = 'system'
    /**
     * chordMap value for an original key the user turned off. A unique object,
     * so no action string can ever be mistaken for it.
     */
    const DISABLED = Object.freeze({ disabled: true })

    /**
     * Keep one of the three supported interface-language preferences. Anything
     * absent or hand-edited falls back to following the system.
     * @param raw - a stored preference or a select value.
     * @returns 'system', 'zh', or 'en'.
     */
    function normalizeLanguagePreference(raw) {
      return LANGUAGE_OPTIONS.includes(raw) ? raw : DEFAULT_LANGUAGE
    }

    /**
     * Resolve the plugin's language from the browser/OS language list. Only
     * Chinese and English are shipped; the first supported primary tag wins,
     * and every other language falls back to English.
     * @param languages - ordered language tags, such as navigator.languages.
     * @returns 'zh' or 'en'.
     */
    function resolveSystemLanguage(languages) {
      let list = []
      if (typeof languages === 'string') list = [languages]
      else if (languages !== null && languages !== undefined) {
        try {
          list = Array.from(languages)
        } catch { /* non-iterable input falls back to English */ }
      }
      for (const entry of list) {
        if (typeof entry !== 'string') continue
        const primary = entry.trim().toLowerCase().split(/[-_]/, 1)[0]
        if (primary === 'zh') return 'zh'
        if (primary === 'en') return 'en'
      }
      return 'en'
    }

    /**
     * Keep only known gestures and actions, filling the rest from the defaults.
     * @param raw - whatever the storage or a draft holds.
     * @returns a complete, valid binding map.
     */
    function normalizeBindings(raw) {
      const next = { ...DEFAULT_BINDINGS }
      if (raw !== null && typeof raw === 'object') {
        for (const gesture of GESTURES) {
          const value = raw[gesture.id]
          if (ACTIONS.includes(value)) next[gesture.id] = value
        }
      }
      return next
    }

    /**
     * @returns whether two binding maps agree on every configured gesture.
     * @param a - one map.
     * @param b - the other map.
     */
    function sameBindings(a, b) {
      return GESTURES.every(gesture => a[gesture.id] === b[gesture.id])
    }

    /** @returns an empty extras map (three independent arrays). */
    function emptyExtras() {
      return { enter: [], ctrlEnter: [], shiftEnter: [] }
    }

    /** @returns a detached copy of one configuration document. */
    function copyConfig(source) {
      return {
        preset: source.preset,
        bindings: { ...source.bindings },
        disabled: { ...source.disabled },
        extras: {
          enter: [...source.extras.enter],
          ctrlEnter: [...source.extras.ctrlEnter],
          shiftEnter: [...source.extras.shiftEnter],
        },
      }
    }

    /** @returns the factory configuration document. */
    function defaultConfig() {
      return {
        preset: 'plugin',
        bindings: { ...DEFAULT_BINDINGS },
        disabled: { ...DEFAULT_DISABLED },
        extras: emptyExtras(),
      }
    }

    /** @returns whether two documents agree on every field. */
    function sameConfig(a, b) {
      if (a.preset !== b.preset) return false
      if (!sameBindings(a.bindings, b.bindings)) return false
      for (const gesture of GESTURES) {
        if (a.disabled[gesture.id] !== b.disabled[gesture.id]) return false
        const left = a.extras[gesture.id]
        const right = b.extras[gesture.id]
        if (left.length !== right.length) return false
        for (let index = 0; index < left.length; index += 1) {
          if (left[index] !== right[index]) return false
        }
      }
      return true
    }

    /** @returns whether two documents agree on the mapping (the preset aside). */
    function sameParts(a, b) {
      return sameConfig({ ...a, preset: b.preset }, b)
    }

    // --- chords -------------------------------------------------------------

    /** Modifier keys never form a chord on their own. */
    const MODIFIER_KEYS = new Set([
      'Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock',
      'Super', 'Hyper', 'OS', 'Fn', 'FnLock', 'Symbol', 'SymbolLock',
    ])

    /** Named keys, normalized to the spelling `event.key` uses. */
    const KEY_NAMES = new Map([
      ['enter', 'Enter'], ['numpadenter', 'Enter'], ['return', 'Enter'],
      ['escape', 'Escape'], ['esc', 'Escape'],
      ['tab', 'Tab'], ['space', 'Space'], ['spacebar', 'Space'],
      ['backspace', 'Backspace'], ['delete', 'Delete'], ['del', 'Delete'],
      ['insert', 'Insert'], ['ins', 'Insert'],
      ['arrowup', 'ArrowUp'], ['up', 'ArrowUp'],
      ['arrowdown', 'ArrowDown'], ['down', 'ArrowDown'],
      ['arrowleft', 'ArrowLeft'], ['left', 'ArrowLeft'],
      ['arrowright', 'ArrowRight'], ['right', 'ArrowRight'],
      ['home', 'Home'], ['end', 'End'],
      ['pageup', 'PageUp'], ['pagedown', 'PageDown'],
      ['printscreen', 'PrintScreen'], ['prtsc', 'PrintScreen'],
    ])
    for (let index = 1; index <= 24; index += 1) KEY_NAMES.set(`f${index}`, `F${index}`)

    /**
     * The canonical name of the key a keydown carries.
     * @param event - a keydown.
     * @returns 'Enter', 'J', 'F7', 'ArrowUp', …, or null when unreadable.
     */
    function keyNameOf(event) {
      const key = typeof event.key === 'string' ? event.key : ''
      // AltGr reports Ctrl+Alt while `key` carries the CHARACTER the layout
      // produces ('@', '€'); the physical letter is what the user meant.
      if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph')) {
        const code = typeof event.code === 'string' ? event.code : ''
        if (/^Key[A-Z]$/.test(code)) return code.slice(3)
        if (/^Digit[0-9]$/.test(code)) return code.slice(5)
      }
      if (key === ' ') return 'Space'
      if (key.length === 1) return key.toUpperCase()
      if (key !== '') return key
      const code = typeof event.code === 'string' ? event.code : ''
      if (code === '') return null
      if (/^Key[A-Z]$/.test(code)) return code.slice(3)
      if (/^Digit[0-9]$/.test(code)) return code.slice(5)
      return code
    }

    /**
     * The canonical chord a keydown carries.
     * @param event - a keydown.
     * @returns 'Ctrl+Shift+J', 'Alt+Enter', 'F7', …, or null for a bare modifier.
     */
    function chordOf(event) {
      const key = keyNameOf(event)
      if (key === null || MODIFIER_KEYS.has(key)) return null
      const parts = []
      if (event.ctrlKey || event.metaKey) parts.push('Ctrl')
      if (event.altKey) parts.push('Alt')
      if (event.shiftKey) parts.push('Shift')
      parts.push(key)
      return parts.join('+')
    }

    /**
     * Canonicalize a chord written by hand (storage, YAML, an export file).
     * Modifier order and spelling are normalized; `Cmd`/`Meta` and `Mod` mean
     * the primary modifier, exactly like `event.metaKey` does at runtime.
     * @param text - e.g. 'shift+ctrl+j', 'Alt+enter', 'f7'.
     * @returns the canonical chord, or null when it names no single key.
     */
    function canonicalChord(text) {
      if (typeof text !== 'string') return null
      const parts = text.split('+').map(part => part.trim()).filter(part => part !== '')
      if (parts.length === 0) return null
      let ctrl = false
      let alt = false
      let shift = false
      let key = null
      for (const part of parts) {
        const lower = part.toLowerCase()
        if (lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'command'
          || lower === 'meta' || lower === 'mod') {
          ctrl = true
        } else if (lower === 'alt' || lower === 'option' || lower === 'opt') {
          alt = true
        } else if (lower === 'shift') {
          shift = true
        } else if (key === null) {
          key = KEY_NAMES.get(lower) ?? (part.length === 1 ? part.toUpperCase() : part)
        } else {
          return null
        }
      }
      if (key === null || key === '' || MODIFIER_KEYS.has(key)) return null
      const ordered = []
      if (ctrl) ordered.push('Ctrl')
      if (alt) ordered.push('Alt')
      if (shift) ordered.push('Shift')
      ordered.push(key)
      return ordered.join('+')
    }

    /**
     * Split a canonical chord.
     * @param chord - a canonical chord.
     * @returns `{ ctrl, alt, shift, key }`, or null when it is not canonical.
     */
    function parseChord(chord) {
      if (typeof chord !== 'string' || chord === '') return null
      const parts = chord.split('+')
      const key = parts.pop()
      const parsed = { ctrl: false, alt: false, shift: false, key }
      for (const part of parts) {
        if (part === 'Ctrl') parsed.ctrl = true
        else if (part === 'Alt') parsed.alt = true
        else if (part === 'Shift') parsed.shift = true
        else return null
      }
      return key === '' ? null : parsed
    }

    /** Chords the browser or the OS takes before the page ever sees them. */
    const RESERVED_CTRL = new Set([
      'A', 'C', 'D', 'F', 'G', 'H', 'J', 'L', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
      'Tab', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    ])
    const RESERVED_CTRL_SHIFT = new Set(['I', 'J', 'C', 'T', 'N', 'W', 'P', 'Tab', 'Delete'])
    const RESERVED_ALT = new Set(['F4', 'Tab', 'Space', 'PrintScreen'])
    const RESERVED_PLAIN = new Set(['F1', 'F3', 'F5', 'F6', 'F10', 'F11', 'F12'])
    /** Function keys that carry no browser behaviour on their own. */
    const LONE_ALLOWED = new Set(['F2', 'F4', 'F7', 'F8', 'F9'])

    /**
     * Why a chord may not be recorded, if it may not.
     * @param chord - a canonical chord.
     * @returns a translation key, in priority order, or null when it is legal.
     */
    function chordProblem(chord) {
      const parsed = parseChord(chord)
      if (parsed === null) return 'error.printable'
      const { ctrl, alt, shift, key } = parsed
      // Esc is the recorder's cancel key and also cancels a deferred send.
      if (key === 'Escape') return 'error.escape'
      if (!ctrl && !alt) {
        if (key === 'Enter') return null
        if (RESERVED_PLAIN.has(key)) return 'error.reserved'
        if (LONE_ALLOWED.has(key)) return null
        // A bare printable key, Tab, Backspace, an arrow… would eat real typing.
        return 'error.printable'
      }
      if (key === 'Enter') return null
      if (ctrl && !alt) {
        if (shift ? RESERVED_CTRL_SHIFT.has(key) : RESERVED_CTRL.has(key)) return 'error.reserved'
      }
      if (alt && !ctrl && RESERVED_ALT.has(key)) return 'error.reserved'
      return null
    }

    /**
     * @param chord - a legal chord.
     * @returns a warning key for a chord that works but is risky, or null.
     */
    function chordWarning(chord) {
      const parsed = parseChord(chord)
      if (parsed === null) return null
      // Windows treats Ctrl+Alt as AltGr: some layouts turn it into a character.
      if (parsed.ctrl && parsed.alt) return 'warn.altgr'
      return null
    }

    /** Whether this is a Mac, where the primary modifier is Cmd. */
    const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(String(navigator.userAgent ?? ''))

    /**
     * Human form of a chord, for chips and errors.
     * @param chord - a canonical chord.
     * @returns the chord as the user's own keyboard spells it.
     */
    function formatChord(chord) {
      if (typeof chord !== 'string') return ''
      return IS_MAC ? chord.replace(/^Ctrl\+/, 'Cmd+') : chord
    }

    /**
     * Who owns a chord in one configuration.
     * @param config - a configuration document.
     * @param chord - a canonical chord.
     * @returns `{ kind: 'original'|'extra'|'disabled', gesture, index? }`, or null.
     */
    function ownerIn(config, chord) {
      for (const gesture of GESTURES) {
        if (ORIGINAL_CHORDS[gesture.id] === chord) {
          return {
            kind: config.disabled[gesture.id] ? 'disabled' : 'original',
            gesture: gesture.id,
          }
        }
      }
      for (const gesture of GESTURES) {
        const index = config.extras[gesture.id].indexOf(chord)
        if (index !== -1) return { kind: 'extra', gesture: gesture.id, index }
      }
      return null
    }

    // --- the live configuration --------------------------------------------

    /** Selected preset ("plugin" applies the mapping, "dsh" is native everywhere). */
    let preset = 'plugin'
    /** Live action map: which action each original key performs. */
    let bindings = { ...DEFAULT_BINDINGS }
    /** Whether an original key does nothing at all inside the composer. */
    let disabled = { ...DEFAULT_DISABLED }
    /** Recorded chords that perform their row's action, in recording order. */
    let extras = emptyExtras()
    /** Interface-language preference: follows the system unless explicitly set. */
    let languagePreference = DEFAULT_LANGUAGE
    /** Canonical chord → action, or DISABLED. Rebuilt whenever the config changes. */
    let chordMap = new Map()

    /** @returns the live configuration as one document (detached). */
    function liveConfig() {
      return {
        preset,
        bindings: { ...bindings },
        disabled: { ...disabled },
        extras: {
          enter: [...extras.enter],
          ctrlEnter: [...extras.ctrlEnter],
          shiftEnter: [...extras.shiftEnter],
        },
      }
    }

    /** Rebuild the chord lookup the keydown listener reads. */
    function rebuildChordMap() {
      chordMap = new Map()
      // The default preset means "native everywhere", including disabled keys.
      if (preset !== 'plugin') return
      for (const gesture of GESTURES) {
        chordMap.set(ORIGINAL_CHORDS[gesture.id], disabled[gesture.id] ? DISABLED : bindings[gesture.id])
      }
      for (const gesture of GESTURES) {
        for (const chord of extras[gesture.id]) chordMap.set(chord, bindings[gesture.id])
      }
    }

    /**
     * Validate one whole configuration for saving.
     *
     * A usable document keeps at least one key that breaks the line and one
     * that sends; every recorded chord must be legal and used exactly once.
     * @param config - the document to check.
     * @returns the refusal's translation key, or null when it is usable.
     */
    function validateConfig(config) {
      const taken = new Set(Object.values(ORIGINAL_CHORDS))
      for (const gesture of GESTURES) {
        if (!ACTIONS.includes(config.bindings[gesture.id])) return 'error.action'
        for (const chord of config.extras[gesture.id]) {
          const problem = chordProblem(chord)
          if (problem !== null) return problem
          if (taken.has(chord)) return 'error.duplicate'
          taken.add(chord)
        }
      }
      // A disabled original key contributes nothing; a recorded chord always
      // contributes its row's action, even on a disabled row.
      const effective = []
      for (const gesture of GESTURES) {
        if (!config.disabled[gesture.id]) effective.push(config.bindings[gesture.id])
        if (config.extras[gesture.id].length > 0) effective.push(config.bindings[gesture.id])
      }
      if (!effective.includes('newline')) return 'error.noNewline'
      if (!effective.some(action => action === 'steer' || action === 'queue')) return 'error.allNewline'
      return null
    }

    /**
     * Make one configuration live, persist it and tell the Host.
     * @param next - the document to apply (normalized here).
     * @returns the applied document.
     */
    function applyConfig(next, intent = null) {
      const normalized = normalizeConfig(next)
      // An ordinary keymap change supersedes the confirmation of an earlier
      // named-scheme apply; only a scheme apply itself carries a fresh notice.
      if (intent === null) clearSchemeApplyNotice()
      preset = normalized.preset
      bindings = normalized.bindings
      disabled = normalized.disabled
      extras = normalized.extras
      rebuildChordMap()
      syncComputedLibrary()
      const stored = persist(CONFIG_KEY, JSON.stringify(liveConfig()))
      console.info(LOG, stored ? 'configuration saved' : 'configuration saved (not persisted)', liveConfig())
      // A named-scheme apply is one ordinary applyConfig call; the Host write
      // still only touches the four current-config fields (never the library).
      hostApplyIntent = (intent !== null && typeof intent === 'object' && intent.kind === 'scheme')
        ? { ...intent }
        : null
      // The side card's mode is a projection of the Enter row: re-project on change.
      reconcileSideChat()
      scheduleHostWrite()
      // The official shortcut reference reads the same saved document: its
      // read-only summary and jump row follow every save / import / preset flip.
      configureShortcutSurface()
      return liveConfig()
    }

    /**
     * Normalize one configuration document.
     *
     * Lenient on purpose: it completes defaults and drops recorded chords that
     * are unreadable, reserved, or already taken, so a hand-edited document
     * cannot break the keydown path. The import path is strict instead (see
     * parseImportDocument) because a pasted file is a promise, not a cache.
     * @param raw - a parsed document.
     * @returns a complete document.
     */
    function normalizeConfig(raw) {
      const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
      const next = defaultConfig()
      next.preset = source.preset === 'dsh' ? 'dsh' : 'plugin'
      next.bindings = normalizeBindings(source.bindings)
      const disabledRaw = source.disabled !== null && typeof source.disabled === 'object' ? source.disabled : {}
      for (const gesture of GESTURES) next.disabled[gesture.id] = disabledRaw[gesture.id] === true
      const extrasRaw = source.extras !== null && typeof source.extras === 'object' ? source.extras : {}
      const taken = new Set(Object.values(ORIGINAL_CHORDS))
      for (const gesture of GESTURES) {
        const list = extrasRaw[gesture.id]
        if (!Array.isArray(list)) continue
        for (const entry of list) {
          const chord = typeof entry === 'string' ? canonicalChord(entry) : null
          if (chord === null || taken.has(chord) || chordProblem(chord) !== null) continue
          taken.add(chord)
          next.extras[gesture.id].push(chord)
        }
      }
      return next
    }

    /** Whether a write failed at least once (surfaced by the page and the API). */
    let storageFailed = false

    /**
     * Persist one value, remembering a failure so the page can say
     * "this session only" instead of a false "Saved". A later successful write
     * clears the flag again: quota and private-mode failures are often
     * transient, and a permanent warning would keep lying after recovery.
     * @param key - the storage key.
     * @param value - the serialized value.
     * @returns whether the value reached the store.
     */
    function persist(key, value) {
      try {
        window.localStorage.setItem(key, value)
        if (storageFailed) {
          storageFailed = false
          console.info(LOG, 'localStorage recovered; the setting is persisted again')
        }
        return true
      } catch {
        // Log the transition only, so a full quota does not flood the console.
        if (!storageFailed) {
          storageFailed = true
          console.warn(LOG, 'localStorage write failed; the setting only applies to this session')
        }
        return false
      }
    }

    /**
     * @param key - a storage key.
     * @returns its stored value, or null when it is absent or unreadable.
     */
    function readStored(key) {
      try {
        return window.localStorage.getItem(key)
      } catch {
        return null
      }
    }

    /**
     * Derive the document from the two pre-1.6 keys.
     *
     * This is the one compatibility read 1.6 keeps, and it only seeds an absent
     * document: it exists so that an upgrade paints the user's own
     * configuration before the Host answers, instead of the factory defaults.
     * It never writes the Host, never marks anything and never deletes the old
     * keys; the next save writes the new key and the old ones stop changing.
     * @returns the seeded document, or null when neither old key holds a value.
     */
    function seedFromLegacy() {
      const storedBindings = readStored(LEGACY_BINDINGS_KEY)
      const storedPreset = readStored(LEGACY_PRESET_KEY)
      if (storedBindings === null && storedPreset === null) return null
      let parsed = null
      try {
        parsed = JSON.parse(storedBindings ?? 'null')
      } catch {
        parsed = null
      }
      return normalizeConfig({
        preset: storedPreset === 'dsh' ? 'dsh' : 'plugin',
        bindings: parsed,
      })
    }

    /**
     * @returns the saved document, seeding the new key from the old ones once.
     */
    function readConfig() {
      const stored = readStored(CONFIG_KEY)
      if (stored !== null) {
        try {
          return normalizeConfig(JSON.parse(stored))
        } catch { /* a corrupt cache falls through to the seed */ }
      }
      const seeded = seedFromLegacy()
      if (seeded === null) return defaultConfig()
      persist(CONFIG_KEY, JSON.stringify(seeded))
      return seeded
    }

    /** Load the document into the live state the keydown listener reads. */
    function loadConfig() {
      const loaded = readConfig()
      preset = loaded.preset
      bindings = loaded.bindings
      disabled = loaded.disabled
      extras = loaded.extras
      languagePreference = normalizeLanguagePreference(readStored(LANGUAGE_KEY))
      rebuildChordMap()
    }

    loadConfig()

    /**
     * The browser/OS language preferences, in priority order. Reading is
     * defensive because embedded webviews may expose an incomplete navigator.
     * @returns an array of language tags.
     */
    function browserSystemLanguages() {
      try {
        const nav = window.navigator
        if (nav === null || nav === undefined) return []
        if (nav.languages !== null && nav.languages !== undefined) {
          const listed = Array.from(nav.languages).filter(tag => typeof tag === 'string')
          if (listed.length > 0) return listed
        }
        return typeof nav.language === 'string' && nav.language !== '' ? [nav.language] : []
      } catch {
        return []
      }
    }

    /** @returns 'zh' or 'en' according to the system language list. */
    function systemLanguage() {
      return resolveSystemLanguage(browserSystemLanguages())
    }

    /** @returns the language this plugin is showing right now. */
    function activeLanguage() {
      return languagePreference === DEFAULT_LANGUAGE ? systemLanguage() : languagePreference
    }

    // --- side chat (dsh-better-sidebar) -------------------------------------

    /*
     * The side card's own composer is a plain textarea with its own two-mode
     * keymap (`submitKey`: Enter sends, or Ctrl/Cmd+Enter sends). Two modes
     * cannot carry three absolute actions, so this integration does not
     * intercept its keys: while the switch is on, this plugin's Enter mapping
     * is PROJECTED onto that mode and written into the side card's own
     * settings. Everything else keeps running in the side card's code, which
     * keeps native textarea editing, its undo stack and its IME guard intact.
     *
     * The page always shows the mode the side card currently holds, read-only
     * and live, whether the switch is on or off. The switch turns itself off
     * when the mode it sees can only have come from the user editing the side
     * card's page — never merely because a write is still in flight.
     *
     * dsh-better-sidebar 0.34 replaced that side-chat composer with the official
     * one, which uses DSH's host composer and no longer reads
     * `pluginSettings.sidechat.submitKey`. That composer is already covered by
     * this plugin's main mapping, so the old projection is disabled there.
     */

    /** Storage key of the follow switch (independent of the binding map). */
    const SIDE_CHAT_KEY = 'composer-enter-newline:sidechat-sync'
    /** Config fields only the side card's row schema declares. */
    const SIDE_CHAT_SIGNATURE = ['pluginSettings', 'tabsEnabled']
    /** The side card's settings namespace (its Loader row id), once discovered. */
    let sideChatNamespace = null
    /** The side card's settings form, once the namespace is served. */
    let sideChatForm = null
    /** Mode the side card reports: 'enter' | 'mod-enter', or null when unreadable. */
    let sideChatMode = null
    /** How many namespaces the settings document reports (detection diagnostics). */
    let sideChatNamespaces = null
    /** True when the side card is present but has retired its own submit-key setting. */
    let sideChatUnsupported = false
    /** Re-run side-card discovery when the sidebar service becomes available. */
    let rescanSideChat = null
    /** The mode this plugin last wrote or adopted; a different one is a user edit. */
    let sideChatOwnedMode = null
    /** Whether the follow switch is on; off by default and persisted. */
    let sideChatFollow = readSideChatFollow()
    /** A write is in flight, so observations until it settles are not user edits. */
    let sideChatPending = false
    /** The last write was refused or failed. */
    let sideChatRejected = false
    /** The switch turned itself off because the side card holds another mode. */
    let sideChatConflict = false
    /** Mounted settings pages, re-rendered whenever the side card changes. */
    const pageListeners = new Set()

    /** @returns whether a listener was added. */
    function subscribePage(listener) {
      pageListeners.add(listener)
      return () => { pageListeners.delete(listener) }
    }

    /** Re-render every mounted settings page. */
    function notifyPage() {
      for (const listener of [...pageListeners]) {
        try {
          listener()
        } catch { /* one page must not break the sync */ }
      }
      // Host adoption, write settlement and service teardown all end here.
      configureShortcutSurface()
    }

    // --- project header & changelog location --------------------------------

    /** Public project pages shown in the settings header. */
    const GITHUB_URL = 'https://github.com/Librorum545/Enter_Newline'
    const NPM_URL = 'https://www.npmjs.com/package/dsh-enter-newline'
    /** Root- and document-relative authenticated Host route for CHANGELOG.md. */
    const CHANGELOG_ROUTE = '/dsh-enter-newline/changelog'
    const CHANGELOG_FETCH_ROUTE = CHANGELOG_ROUTE.slice(1)
    /** Tooltip id shared by the folder button and its hover/focus hint. */
    const REVEAL_HINT_ID = 'composer-enter-newline-reveal-hint'
    /** Host-reported location of this installation's changelog. */
    let changelogInfo = { phase: 'idle', available: false, path: null, failure: null }
    let changelogQuery = 0
    /** Optional official services; absent or older Hosts degrade locally. */
    let sidebarRightService = null
    let sidebarRightSubscription = null
    let desktopFilesService = null
    let desktopStatus = 'missing'
    let desktopQuery = 0
    /** True while one official reveal request is still unanswered. */
    let revealInFlight = false
    /** Set by the mounted settings page so Escape can dismiss the hover hint. */
    let dismissRevealHint = null

    /**
     * @returns the session currently mounted in the official right sidebar,
     * or null when there is none (or this DSH version has no such service).
     */
    function mountedSessionId() {
      if (sidebarRightService === null) return null
      try {
        const id = sidebarRightService.mounted?.getSnapshot?.()
        return typeof id === 'string' && id !== '' ? id : null
      } catch {
        return null
      }
    }

    /**
     * Build the official session-scoped file resource address for a Host path.
     * This mirrors DSH's public `dsh-resource://file/session/…` grammar; the
     * absolute path itself always comes from the Host, never from the browser.
     * @param sessionId - the mounted Session that authorizes the read.
     * @param filePath - the absolute Host path reported for CHANGELOG.md.
     * @returns the resource address requested from the official sidebar.
     */
    function sessionFileAddress(sessionId, filePath) {
      const encodeSegment = segment => encodeURIComponent(segment).replace(/%3A/gi, ':')
      const normalized = String(filePath).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      const encodedPath = normalized.split('/').map(encodeSegment).join('/')
      return `dsh-resource://file/session/${encodeSegment(String(sessionId))}/${encodedPath}`
    }

    /**
     * Ask the Host half where this installation's CHANGELOG.md is and whether
     * it exists. Only that one file is reported; the route takes no path input.
     */
    function refreshChangelogInfo() {
      const query = ++changelogQuery
      const fetchImpl = typeof window.fetch === 'function' ? window.fetch.bind(window) : null
      if (fetchImpl === null) {
        changelogInfo = { phase: 'unavailable', available: false, path: null, failure: 'unsupported' }
        notifyPage()
        return
      }
      if (changelogInfo.phase !== 'ready' && changelogInfo.phase !== 'missing') {
        changelogInfo = { phase: 'loading', available: false, path: null, failure: null }
        notifyPage()
      }
      Promise.resolve()
        .then(() => fetchImpl(CHANGELOG_FETCH_ROUTE, {
          method: 'GET',
          headers: { accept: 'application/json' },
          credentials: 'same-origin',
          cache: 'no-store',
        }))
        .then(async (response) => {
          if (query !== changelogQuery) return
          if (response === null || response === undefined || response.ok !== true) {
            changelogInfo = { phase: 'unavailable', available: false, path: null, failure: 'host' }
            return
          }
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (query !== changelogQuery) return
          if (payload === null || typeof payload !== 'object'
            || typeof payload.available !== 'boolean' || typeof payload.path !== 'string'
            || payload.path.trim() === '') {
            changelogInfo = { phase: 'unavailable', available: false, path: null, failure: 'host' }
            return
          }
          changelogInfo = payload.available
            ? { phase: 'ready', available: true, path: payload.path, failure: null }
            : { phase: 'missing', available: false, path: null, failure: 'missing' }
        })
        .catch(() => {
          if (query === changelogQuery) {
            changelogInfo = { phase: 'unavailable', available: false, path: null, failure: 'network' }
          }
        })
        .finally(() => {
          if (query === changelogQuery) notifyPage()
        })
    }

    /** Check the optional official desktop opener before enabling reveal. */
    function readDesktopAvailability() {
      const service = desktopFilesService
      if (service === null || typeof service.canOpen !== 'function') {
        desktopStatus = 'missing'
        notifyPage()
        return
      }
      const query = ++desktopQuery
      desktopStatus = 'checking'
      notifyPage()
      Promise.resolve()
        .then(() => service.canOpen())
        .then((result) => {
          if (query !== desktopQuery || desktopFilesService !== service) return
          if (result === true || (result !== null && typeof result === 'object' && result.ok === true && result.value === true)) {
            desktopStatus = 'available'
          } else if (result !== null && typeof result === 'object' && result.ok === true) {
            desktopStatus = 'unsupported'
          } else {
            desktopStatus = 'unreachable'
          }
          notifyPage()
        }, () => {
          if (query !== desktopQuery || desktopFilesService !== service) return
          desktopStatus = 'unreachable'
          notifyPage()
        })
    }

    /**
     * Follow the optional official right-sidebar navigation service.
     * @param service - `ctx.sidebarRight`, when this DSH provides it.
     * @returns a release callback that detaches only this adoption.
     */
    function attachSidebarRight(service) {
      if (service === null || service === undefined || typeof service.openResource !== 'function') return () => {}
      if (sidebarRightService !== null && sidebarRightService !== service) detachSidebarRight()
      sidebarRightService = service
      if (sidebarRightSubscription === null && typeof service.mounted?.subscribe === 'function') {
        try {
          const stop = service.mounted.subscribe(() => { notifyPage() })
          if (typeof stop === 'function') sidebarRightSubscription = stop
        } catch {
          sidebarRightSubscription = null
        }
      }
      notifyPage()
      return () => {
        if (sidebarRightService !== service) return
        detachSidebarRight()
      }
    }

    /** Forget the right-sidebar service; the preview action becomes unavailable. */
    function detachSidebarRight() {
      if (sidebarRightSubscription !== null) {
        try { sidebarRightSubscription() } catch { /* already released */ }
        sidebarRightSubscription = null
      }
      sidebarRightService = null
      notifyPage()
    }

    /**
     * Follow the optional official Host desktop file service.
     * @param service - `ctx.remote.desktopFiles`, when this DSH provides it.
     * @returns a release callback that detaches only this adoption.
     */
    function attachDesktopFiles(service) {
      if (service === null || service === undefined || typeof service.open !== 'function') return () => {}
      if (desktopFilesService !== null && desktopFilesService !== service) detachDesktopFiles()
      desktopFilesService = service
      readDesktopAvailability()
      return () => {
        if (desktopFilesService !== service) return
        detachDesktopFiles()
      }
    }

    /** Forget the desktop opener and its pending capability query. */
    function detachDesktopFiles() {
      desktopQuery += 1
      desktopFilesService = null
      desktopStatus = 'missing'
      notifyPage()
    }

    /** @returns whether the follow switch was persisted on. */
    function readSideChatFollow() {
      try {
        return window.localStorage.getItem(SIDE_CHAT_KEY) === 'on'
      } catch {
        return false
      }
    }

    /**
     * Locate the side card's namespace by its schema shape: the row id is a
     * mount choice (`better-sidebar`, `web-ui-better-sidebar`, …), so an id
     * search would miss re-mounted deployments. The wire schema is schemastery's
     * compressed envelope — `{ uid, refs }` with the root node at
     * `refs[uid]` — so the shape lives there, not on the envelope itself.
     * @param view - the settings mirror's describe view.
     * @returns the namespace, or null when no row carries that schema.
     */
    function findSideChatNamespace(view) {
      const namespaces = view?.namespaces
      if (!Array.isArray(namespaces)) return null
      for (const namespace of namespaces) {
        const schema = namespace?.schema
        if (schema === null || typeof schema !== 'object') continue
        const refs = schema.refs
        const root = refs !== null && typeof refs === 'object'
          ? refs[String(schema.uid)]
          : schema
        const dict = root?.dict
        if (dict === null || typeof dict !== 'object') continue
        if (SIDE_CHAT_SIGNATURE.every(field => Object.hasOwn(dict, field))) return namespace.ns
      }
      // Second pass on the resolved value: a `pluginSettings.sidechat` blob is
      // unambiguous, and survives a future rename of the schema fields.
      for (const namespace of namespaces) {
        const blob = namespace?.value?.pluginSettings
        if (blob === null || typeof blob !== 'object') continue
        const sidechat = blob.sidechat
        if (sidechat !== null && typeof sidechat === 'object') return namespace.ns
      }
      return null
    }

    /**
     * The mode the side card reports, mirroring its own parser (anything that
     * is not `mod-enter` reads as `enter`).
     * @param value - the resolved settings section.
     * @returns the mode, or null when the section has not resolved yet.
     */
    function readSideChatMode(value) {
      if (value === null || value === undefined) return null
      return value.pluginSettings?.sidechat?.submitKey === 'mod-enter' ? 'mod-enter' : 'enter'
    }

    /**
     * Whether this dsh-better-sidebar version still exposes the side chat's own
     * submit-key setting. Version 0.34 moved side chats onto the official host
     * composer and dropped that setting. Unknown versions keep the legacy path.
     * @param version - `betterSidebar.version`, or undefined when unavailable.
     * @returns whether the legacy projection may be used.
     */
    function sidebarSupportsSideChatSubmit(version) {
      if (typeof version !== 'string') return true
      const match = /^(\d+)\.(\d+)/.exec(version)
      if (match === null) return true
      return Number(match[1]) === 0 && Number(match[2]) < 34
    }

    /**
     * The side card mode this plugin's own mapping projects onto. Its two modes
     * only answer "which key sends", so Enter's meaning is the one carried over.
     * @returns 'mod-enter' when Enter means a line break, else 'enter'.
     */
    function projectSideChatMode() {
      if (preset === 'dsh') return 'enter'
      return bindings.enter === 'newline' ? 'mod-enter' : 'enter'
    }

    /**
     * Write one mode into the side card's own settings blob (a declared open
     * map, so this is the plugin's supported cross-plugin seam).
     * @param mode - 'enter' or 'mod-enter'.
     * @returns whether the side card accepted it.
     */
    async function writeSideChat(mode) {
      if (sideChatForm === null) return false
      sideChatPending = true
      try {
        const accepted = await sideChatForm.mutate([
          { op: 'set', path: ['pluginSettings', 'sidechat', 'submitKey'], value: mode },
        ])
        sideChatRejected = accepted === false
        if (accepted !== false) sideChatOwnedMode = mode
        return accepted !== false
      } catch {
        sideChatRejected = true
        return false
      } finally {
        sideChatPending = false
        notifyPage()
      }
    }

    /**
     * Keep the side card's mode equal to this plugin's projection while the
     * switch is on, and stop following when the difference can only be the
     * user's own edit on the side card's page.
     */
    function reconcileSideChat() {
      if (!sideChatFollow || sideChatPending || sideChatMode === null) return
      const target = projectSideChatMode()
      if (sideChatMode === target) {
        sideChatOwnedMode = sideChatMode
        sideChatRejected = false
        return
      }
      // Our own projection moved (mapping or preset change, or the first write
      // after enabling): adopt the observed mode first, so the snapshot that
      // follows our write cannot be mistaken for a user edit.
      if (sideChatOwnedMode === null || sideChatMode === sideChatOwnedMode) {
        sideChatOwnedMode = sideChatMode
        void writeSideChat(target)
        return
      }
      // Neither what we wrote nor what our mapping asks for: the user picked
      // another mode there. Stop following instead of fighting their choice.
      sideChatFollow = false
      sideChatConflict = true
      persist(SIDE_CHAT_KEY, 'off')
      notifyPage()
    }

    /**
     * Adopt one side-card snapshot into the live state.
     */
    function adoptSideChat() {
      let value
      try {
        value = sideChatForm?.getSnapshot()?.value
      } catch {
        value = undefined
      }
      sideChatMode = readSideChatMode(value)
      reconcileSideChat()
      notifyPage()
    }

    /**
     * Turn the follow switch on or off.
     * @param next - the requested state.
     */
    function setSideChatFollow(next) {
      sideChatConflict = false
      sideChatRejected = false
      if (!next) {
        sideChatFollow = false
        persist(SIDE_CHAT_KEY, 'off')
        notifyPage()
        return
      }
      // Adopt what the side card holds now: only a LATER change we did not
      // write may count as the user editing it.
      sideChatOwnedMode = sideChatMode
      sideChatFollow = true
      persist(SIDE_CHAT_KEY, 'on')
      const target = projectSideChatMode()
      if (sideChatMode !== null && sideChatMode !== target) void writeSideChat(target)
      notifyPage()
    }

    /**
     * Follow one side-card namespace: subscribe to its form and adopt snapshots.
     * @param configForms - the settings forms service.
     * @param namespace - the side card's Loader row id.
     * @returns the subscription teardown.
     */
    function attachSideChat(configForms, namespace) {
      sideChatNamespace = namespace
      try {
        sideChatForm = configForms.get(namespace)
      } catch {
        // A served row whose form cannot be opened stays "not detected": the
        // page must not claim a mode it cannot read.
        sideChatForm = null
        sideChatNamespace = null
        return () => {}
      }
      const off = sideChatForm.subscribe(adoptSideChat)
      adoptSideChat()
      return () => {
        off()
        sideChatForm = null
        sideChatNamespace = null
        sideChatMode = null
        notifyPage()
      }
    }

    /**
     * Discover the side card from the settings mirror and (re)attach when the
     * document reports it, because describe only lists live plugin rows.
     * @param configForms - the settings forms service.
     * @param readSidebarVersion - reads `ctx.get('betterSidebar')?.version`.
     * @returns the teardown for both subscriptions.
     */
    function watchSideChat(configForms, readSidebarVersion = () => undefined) {
      let offForm = null
      let offMirror = null
      const discover = () => {
        let view
        try {
          view = configForms.describe().getSnapshot().view
        } catch {
          view = undefined
        }
        const namespace = findSideChatNamespace(view)
        sideChatNamespaces = Array.isArray(view?.namespaces) ? view.namespaces.length : null
        if (!sidebarSupportsSideChatSubmit(readSidebarVersion())) {
          const changed = !sideChatUnsupported || sideChatNamespace !== null || offForm !== null
          if (offForm !== null) {
            offForm()
            offForm = null
          }
          sideChatUnsupported = true
          sideChatNamespace = null
          sideChatMode = null
          if (sideChatFollow) {
            sideChatFollow = false
            persist(SIDE_CHAT_KEY, 'off')
          }
          if (changed) notifyPage()
          return
        }
        sideChatUnsupported = false
        if (namespace === null) {
          if (offForm !== null) {
            offForm()
            offForm = null
            notifyPage()
          }
          return
        }
        if (namespace === sideChatNamespace && sideChatForm !== null) return
        if (offForm !== null) offForm()
        offForm = attachSideChat(configForms, namespace)
      }
      discover()
      rescanSideChat = discover
      try {
        offMirror = configForms.describe().subscribe(discover)
      } catch {
        offMirror = null
      }
      return () => {
        if (rescanSideChat === discover) rescanSideChat = null
        if (offForm !== null) offForm()
        if (offMirror !== null) offMirror()
      }
    }

    // --- host settings (the shared configuration) ---------------------------

    /*
     * The same document also lives in the Host's user settings document, under
     * this plugin's Loader entry id, so one profile carries one configuration
     * into the desktop window and every browser that opens it. It is flat
     * there — the four fields this plugin has always declared plus the two new
     * ones — because renaming a Host field is what would break old documents;
     * the browser cache and the export file nest the three actions under
     * `bindings`.
     *
     * localStorage stays as the offline cache and the fallback: it is written
     * on every change, so a Host that never answers still finds the last
     * configuration after a reload. Order of truth: the Host document wins
     * whenever it is served. A local write applies at once and is written to
     * the Host right after; the Host's echo confirms it. A refused or
     * unreachable Host keeps the local value and says so on the page — never a
     * false "Saved".
     */

    /** Settings namespace: the Loader entry id, not the package name. */
    const HOST_NS = 'composer-enter-newline'

    /** Host form for this plugin's row, once the settings service serves it. */
    let hostForm = null
    /** Status the Host last reported: 'loading' | 'ready' | 'unavailable'. */
    let hostStatus = 'unavailable'
    /** Host revision of the last accepted snapshot, for diagnostics. */
    let hostRevision = null
    /** Writes still crossing the wire: their echo is not authoritative yet. */
    let hostPending = 0
    /** The Host refused the last write (schema or revision fence). */
    let hostRejected = false
    /** The last write never reached the Host. */
    let hostOffline = false
    /** A coalescing Host write is already queued for this task. */
    let hostWriteQueued = false
    /** A coalescing language-only Host write is already queued for this task. */
    let hostLanguageWriteQueued = false
    // --- named key-scheme library (1.8.0) state -----------------------------
    /** The displayed library (validated, detached): confirmed Host or local mode. */
    let schemesPinned = []
    /** Scheme ids whose doc equals the current live config (full four-part equality). */
    let schemeMatches = new Set()
    /** Last live config matches were computed against. */
    let schemePinned = liveConfig()
    /** How the displayed library is authoritative: 'pending' | 'host' | 'local'. */
    let schemesHostMode = 'pending'
    /** Per-Host observation epoch; late answers from an older epoch are discarded. */
    let schemesEpoch = 0
    /** Library writes queued or in flight for the current epoch. */
    let schemesPendingOps = 0
    /** One Host answer waiting to replace the library. */
    let schemesNextLibrary = null
    /** Pending Op basis: revision of a Host snapshot that advanced or changed the library. */
    let schemesHostBasisRevision = null
    /** Serial scheme-write chain. */
    let schemesQueue = Promise.resolve()
    /** Last outcome of a Host answer that could not be confirmed (outcome unknown). */
    let schemesUnknown = null
    /** Result of the last named-scheme apply, for local-only notices. */
    let schemesApplyNotice = null
    /**
     * Drop the named-scheme apply confirmation, either for every scheme or
     * only for the one with the given id. Used when the applied scheme is
     * deleted/changed, or when an ordinary keymap change supersedes it.
     * @param id - scheme id to match, or null to clear unconditionally.
     */
    function clearSchemeApplyNotice(id = null) {
      if (schemesApplyNotice === null) return
      if (id === null || schemesApplyNotice.id === id) schemesApplyNotice = null
    }
    /** Whether writes to the scheme library may be offered on this Host. */
    function schemesWritable() {
      return schemesHostMode === 'host'
        && hostForm !== null && hostStatus === 'ready'
        && schemesPendingOps === 0
        && schemesUnknown === null
    }

    /** @returns whether a special state should block new library mutations. */
    function schemesBlocked() {
      if (schemesPendingOps > 0) return true
      if (schemesUnknown !== null) return true
      return false
    }

    /** Deep, stable snapshot of the displayed library (fresh objects every read). */
    function currentLibrary() {
      return schemesPinned.map(schemeDeepCopy)
    }

    /**
     * Library CRUD offered to the page. Each call is one whole-library
     * mutation under the Host's revision fence, serialized with every other
     * library write so two quick clicks cannot overwrite each other. It never
     * calls applyConfig and never writes the current-config fields.
     * @param action - create | rename | overwrite | delete.
     * @returns a promise resolving to `{ ok, code }`; never rejects.
     */
    function submitSchemeAction(action) {
      const epoch = schemesEpoch
      const form = hostForm
      if (schemesLocalMode) return Promise.resolve(localSchemeAction(action))
      if (form === null || hostStatus !== 'ready') {
        return Promise.resolve({ ok: false, code: 'scheme.hostUnavailable' })
      }
      if (!Object.hasOwn(form.getSnapshot()?.value ?? {}, 'schemes')) {
        return Promise.resolve({ ok: false, code: 'scheme.unsupported' })
      }
      if (schemesUnknown !== null) return Promise.resolve({ ok: false, code: 'scheme.unknownPending' })
      // Only the locally checked shape/name/bounds decision is made now:
      // duplicate names, target existence and counts are decided when this
      // queued operation actually runs against the freshest Host snapshot.
      if (action === null || typeof action !== 'object') return Promise.resolve({ ok: false, code: 'scheme.invalid' })
      if (action.type === 'create') {
        if (schemesPinned.length >= SCHEMES_MAX_COUNT) return Promise.resolve({ ok: false, code: 'library.full' })
        const name = parseSchemeName(action.name)
        if (!name.ok) return Promise.resolve(name)
        const doc = parseSchemeDoc(action.doc)
        if (!doc.ok) return Promise.resolve(doc)
      } else if (action.type === 'rename') {
        if (typeof action.id !== 'string') return Promise.resolve({ ok: false, code: 'scheme.notFound' })
        const name = parseSchemeName(action.name)
        if (!name.ok) return Promise.resolve(name)
      } else if (action.type === 'overwrite') {
        if (typeof action.id !== 'string') return Promise.resolve({ ok: false, code: 'scheme.notFound' })
        const doc = parseSchemeDoc(action.doc)
        if (!doc.ok) return Promise.resolve(doc)
      } else if (action.type === 'delete') {
        if (typeof action.id !== 'string') return Promise.resolve({ ok: false, code: 'scheme.notFound' })
      } else return Promise.resolve({ ok: false, code: 'scheme.invalid' })
      schemesPendingOps += 1
      const run = async () => {
        if (epoch !== schemesEpoch) return { ok: false, code: 'scheme.stale' }
        const snapshot = form.getSnapshot()
        const current = parseSchemeLibrary(snapshot?.value?.schemes)
        if (!current.ok) return { ok: false, code: current.code }
        if (action.type === 'rename' || action.type === 'overwrite' || action.type === 'delete') {
          const target = current.schemes.find(item => item.id === action.id)
          if (target === undefined) return { ok: false, code: 'scheme.notFound' }
          if (!sameSchemeValue(target, schemesPinned.find(item => item.id === action.id))) {
            return { ok: false, code: 'scheme.stale' }
          }
        }
        if (action.type === 'create' && !sameSchemeLibrary(current.schemes, schemesPinned)) {
          // Someone else changed the library since this form was opened; the
          // new entry is still created on top of the latest accepted library.
          schemesPinned = current.schemes.map(schemeDeepCopy)
          syncComputedLibrary()
          notifyPage()
        }
        const reduced = reduceSchemeLibrary(current.schemes, action)
        if (!reduced.ok) return reduced
        const revision = typeof snapshot?.revision === 'number' ? snapshot.revision : undefined
        if (revision === undefined) return { ok: false, code: 'scheme.stale' }
        let accepted
        try {
          accepted = await form.mutate([
            { op: 'set', path: ['schemes'], value: reduced.schemes },
          ], revision)
        } catch {
          if (epoch !== schemesEpoch) return { ok: false, code: 'scheme.stale' }
          // Transport failure while a write may already have been applied:
          // lock the library behind an explicit Host read; never auto-retry.
          schemesUnknown = { code: 'scheme.unknown', action: action.type, at: Date.now() }
          return { ok: false, code: 'scheme.unknown' }
        }
        if (epoch !== schemesEpoch) return { ok: false, code: 'scheme.stale' }
        if (accepted === false) {
          const after = form.getSnapshot()
          const parsedAfter = parseSchemeLibrary(after?.value?.schemes)
          if (parsedAfter.ok) {
            if (!sameSchemeLibrary(schemesPinned, parsedAfter.schemes)) {
              schemesPinned = parsedAfter.schemes.map(schemeDeepCopy)
              syncComputedLibrary()
            }
            schemesHostMode = 'host'
            writeSchemeMirror(SCHEMES_KEY, schemesPinned)
          }
          return { ok: false, code: 'scheme.rejected' }
        }
        // Prompt returns only a boolean, so verify the accepted value from the
        // snapshot the form publishes before reporting success.
        let checked = parseSchemeLibrary(form.getSnapshot()?.value?.schemes)
        if (!checked.ok || !sameSchemeLibrary(checked.schemes, reduced.schemes)) {
          await Promise.resolve()
          checked = parseSchemeLibrary(form.getSnapshot()?.value?.schemes)
        }
        if (!checked.ok || !sameSchemeLibrary(checked.schemes, reduced.schemes)) {
          schemesUnknown = { code: 'scheme.unknown', action: action.type, at: Date.now() }
          return { ok: false, code: 'scheme.unknown' }
        }
        schemesPinned = reduced.schemes.map(schemeDeepCopy)
        schemesHostMode = 'host'
        const settledSnapshot = form.getSnapshot()
        schemesHostBasisRevision = typeof settledSnapshot?.revision === 'number' ? settledSnapshot.revision : schemesHostBasisRevision
        syncComputedLibrary()
        writeSchemeMirror(SCHEMES_KEY, schemesPinned)
        return { ok: true, schemes: currentLibrary() }
      }
      const task = schemesQueue.then(run, run)
      schemesQueue = task.then(() => undefined, () => undefined)
      return task
        .then(result => result)
        .catch(() => ({ ok: false, code: 'scheme.unknown' }))
        .finally(() => {
          if (epoch !== schemesEpoch) return
          schemesPendingOps = Math.max(0, schemesPendingOps - 1)
          notifyPage()
        })
    }

    /**
     * Local-mode library mutation: only for a browser that deliberately runs
     * without scheme-capable Host storage. Persists to a separate, clearly
     * labelled localStorage key and never pretends Host confirmation.
     */
    function localSchemeAction(action) {
      const reduced = reduceSchemeLibrary(schemesPinned, action)
      if (!reduced.ok) return reduced
      const stored = writeSchemeMirror(SCHEMES_LOCAL_KEY, reduced.schemes)
      if (!stored) return { ok: false, code: 'scheme.localStorageFailed' }
      schemesPinned = reduced.schemes.map(schemeDeepCopy)
      schemeMatches = matchingSchemeIds(schemesPinned, liveConfig())
      schemePinned = liveConfig()
      notifyPage()
      return { ok: true, schemes: currentLibrary(), local: true }
    }

    /** Switch the scheme library to explicitly-labelled local mode (empty). */
    function enableLocalSchemes() {
      if (schemesHostMode === 'host' || schemesLocalMode) return false
      const local = readSchemeMirror(SCHEMES_LOCAL_KEY)
      schemesLocalMode = true
      schemesHostMode = 'local'
      schemesUnknown = null
      schemesNextLibrary = null
      schemesPinned = local.status === 'ok' ? local.mirror.schemes.map(schemeDeepCopy) : []
      syncComputedLibrary()
      notifyPage()
      return true
    }

    /** Read the local-mode library again if its cache is corrupt. */
    function resetLocalSchemes() {
      if (!schemesLocalMode) return { ok: false, code: 'scheme.unsupported' }
      const stored = writeSchemeMirror(SCHEMES_LOCAL_KEY, [])
      if (!stored) return { ok: false, code: 'scheme.localStorageFailed' }
      schemesPinned = []
      clearSchemeApplyNotice()
      syncComputedLibrary()
      notifyPage()
      return { ok: true }
    }


    /** @returns whether the given Host schemes array still carries the applied scheme unchallenged. */
    function hostSchemesMatchNotice(hostRaw, notice) {
      if (typeof notice.expectedRevision !== 'number') return false
      const parsed = parseSchemeLibrary(hostRaw)
      if (!parsed.ok) return false
      if (notice.expectedDoc !== undefined && notice.expectedDoc !== null) {
        return parsed.schemes.some(scheme => scheme.id === notice.id && sameConfig(scheme.doc, notice.expectedDoc))
      }
      return parsed.schemes.some(scheme => scheme.id === notice.id)
    }

    /**
     * Fold one Host snapshot's `schemes` field into the scheme state, without
     * touching the current keymap. Called from syncHost on every snapshot.
     * @param snapshot - Host form snapshot, or null when detached.
     */
    function syncSchemesFromHost(snapshot) {
      if (snapshot === null || snapshot === undefined || snapshot.status !== 'ready') {
        if (!schemesLocalMode) schemesHostMode = 'pending'
        return
      }
      const value = snapshot.value
      const revision = typeof snapshot.revision === 'number' ? snapshot.revision : null
      if (value === undefined || value === null || typeof value !== 'object') {
        // The row is present but its resolved section is not known yet.
        if (!schemesLocalMode) schemesHostMode = 'pending'
        return
      }
      if (!Object.hasOwn(value, 'schemes')) {
        // A pre-1.8 Host row: there is no scheme field. In local mode / with
        // pending local changes keep them; otherwise the library is read-only.
        if (!schemesLocalMode && schemesPendingOps === 0) schemesHostMode = 'pending'
        return
      }
      // A library write is in flight or undecided: its settlement adopts the result.
      if (schemesPendingOps > 0 || schemesUnknown !== null) return
      const parsed = parseSchemeLibrary(value.schemes)
      if (!parsed.ok) {
        if (!schemesLocalMode) schemesHostMode = 'pending'
        schemesParseError = parsed.code
        notifyPage()
        return
      }
      schemesParseError = null
      const sameAsPinned = sameSchemeLibrary(schemesPinned, parsed.schemes)
      if (schemesHostMode === 'host' && !sameAsPinned) {
        // Another window changed the accepted library: refresh the view and
        // the new write basis. The current live keymap is never auto-changed.
        schemesPinned = parsed.schemes.map(schemeDeepCopy)
        schemesHostBasisRevision = revision
        syncComputedLibrary()
      } else if (schemesHostMode !== 'host') {
        schemesPinned = parsed.schemes.map(schemeDeepCopy)
        schemesHostMode = 'host'
        schemesLocalMode = false
        schemesHostBasisRevision = revision
        schemesNextLibrary = null
        syncComputedLibrary()
      } else if (schemesHostBasisRevision === null) {
        schemesHostBasisRevision = revision
      }
      writeSchemeMirror(SCHEMES_KEY, schemesPinned)
      notifyPage()
    }

    /** True while the displayed library is a deliberately local-mode one. */
    let schemesLocalMode = false
    /** Unparseable Host library code, when applicable. */
    let schemesParseError = null

    /** Seed the scheme view at module load from the confirmed local mirror. */
    function seedSchemesFromLocalMirror() {
      const confirmed = readSchemeMirror(SCHEMES_KEY)
      if (confirmed.status === 'ok') {
        schemesPinned = confirmed.mirror.schemes.map(schemeDeepCopy)
      } else {
        schemesPinned = []
        if (confirmed.status === 'corrupt') schemesParseError = 'library.invalid'
      }
      schemeMatches = matchingSchemeIds(schemesPinned, liveConfig())
      schemePinned = liveConfig()
    }
    seedSchemesFromLocalMirror()

    /**
     * A change was saved while the Host could not take it (still loading, or
     * never served) and must reach the document once it can.
     */
    let hostLocalDirty = false
    /** The interface language changed before the Host row was ready. */
    let hostLanguageDirty = false
    /** Intent carried by the next coalesced current-config write (scheme apply). */
    let hostApplyIntent = null

    /**
     * Where the live configuration comes from, for the page and diagnostics.
     * @returns 'synced' | 'local' | 'rejected' | 'offline' | 'unavailable'.
     */
    function hostState() {
      if (hostForm === null || hostStatus === 'unavailable') return 'unavailable'
      if (hostRejected) return 'rejected'
      if (hostOffline) return 'offline'
      return hostStatus === 'ready' ? 'synced' : 'local'
    }

    /**
     * Mirrors the Host's current-configuration state as a `schemes.js`-shaped
     * document (for copy/comparison only; the Host keeps the flat wire shape).
     * @param value - the resolved Host settings section, or undefined.
     * @returns a complete document, or null when unreadable.
     */
    function hostConfigDoc(value) {
      return hostConfigOf(value)
    }

    /** @returns the Host form's snapshot, or null when the service is absent. */
    function readHostSnapshot() {
      if (hostForm === null) return null
      try {
        return hostForm.getSnapshot() ?? null
      } catch {
        return null
      }
    }

    /**
     * Read one Host document into this plugin's own shape. The Host keeps the
     * three actions flat (that is the schema from 1.5), so they are collected
     * under `bindings` here.
     * @param value - the resolved section, or undefined before it resolves.
     * @returns a complete document, or null when the value is not an object.
     */
    function hostConfigOf(value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
      return normalizeConfig({
        preset: value.preset,
        bindings: { enter: value.enter, ctrlEnter: value.ctrlEnter, shiftEnter: value.shiftEnter },
        disabled: value.disabled,
        extras: value.extras,
      })
    }

    /**
     * Take one Host snapshot as the live configuration and mirror it into the
     * browser cache, so the next boot paints before the Host answers.
     * @param snapshot - a ready snapshot.
     */
    function adoptHost(snapshot) {
      const next = hostConfigOf(snapshot.value)
      if (next === null) return
      const requireBasis = schemesApplyNotice !== null && schemesApplyNotice.syncState === 'pending' && schemesApplyNotice.pending === true
      // Once writeHost has accepted the current-only mutation, the Host's
      // echo necessarily carries a newer revision (the accepted write is the
      // new basis). Only a write still pending or refused/unknown checks the
      // read revision; every state checks the scheme document is still there.
      const expectedRevision = schemesApplyNotice === null ? undefined : schemesApplyNotice.expectedRevision
      const revisionOk = expectedRevision === undefined || snapshot.revision === expectedRevision
      const basisMatches = schemesApplyNotice === null || schemesApplyNotice.syncState !== 'pending' || (
        revisionOk
        && Array.isArray(snapshot.value.schemes)
        && hostSchemesMatchNotice(snapshot.value.schemes, schemesApplyNotice)
      )
      if (!basisMatches) {
        // An explicit named-scheme apply is waiting to be written: a snapshot
        // that does not still carry that scheme (another window changed or
        // removed it) must not be adopted as the requested value.
        if (requireBasis) {
          schemesApplyNotice.syncState = 'stale'
          hostLocalDirty = true
        }
        notifyPage()
        return
      }
      if (requireBasis) {
        schemesApplyNotice.syncState = 'confirmed'
        schemesApplyNotice.pending = false
      }
      const changed = !sameConfig(next, liveConfig())
      const nextLanguage = normalizeLanguagePreference(snapshot.value.language)
      const languageChanged = nextLanguage !== languagePreference
      preset = next.preset
      bindings = next.bindings
      disabled = next.disabled
      extras = next.extras
      if (languageChanged) languagePreference = nextLanguage
      rebuildChordMap()
      persist(CONFIG_KEY, JSON.stringify(liveConfig()))
      persist(LANGUAGE_KEY, languagePreference)
      syncComputedLibrary()
      if (changed) {
        console.info(LOG, 'Host settings adopted', liveConfig())
        reconcileSideChat()
      }
      if (languageChanged) {
        console.info(LOG, 'interface language adopted', languagePreference)
        refreshLanguageSurface()
      }
      notifyPage()
    }

    /**
     * Fold the current Host snapshot into the live state.
     *
     * A snapshot that arrives while a write is in flight predates it as often
     * as not (the answer travels separately from the echo), so it only updates
     * the reported status; the settlement adopts the result.
     */
    function syncHost() {
      const snapshot = readHostSnapshot()
      if (snapshot === null) {
        if (hostForm === null) hostStatus = 'unavailable'
        syncSchemesFromHost(null)
        notifyPage()
        return
      }
      hostStatus = snapshot.status === 'ready' || snapshot.status === 'loading'
        ? snapshot.status
        : 'unavailable'
      hostRevision = typeof snapshot.revision === 'number' ? snapshot.revision : null
      // The scheme library has its own observation context, but rides this
      // same settings-row subscription (the plan's single read path).
      syncSchemesFromHost(snapshot)
      if (hostStatus !== 'ready') {
        notifyPage()
        return
      }
      if (hostPending > 0) {
        notifyPage()
        return
      }
      // After a refused or unreachable write the local value is deliberately
      // ahead of the document: adopting the stale snapshot here would silently
      // undo the change the page just said it saved. The warning stays until a
      // later write succeeds.
      if (hostRejected || hostOffline) {
        notifyPage()
        return
      }
      // A save made before the Host answered outranks the document it has not
      // reached yet: writing it beats adopting the older value over it.
      if (hostLocalDirty || hostLanguageDirty) {
        const writeConfig = hostLocalDirty
        const writeLanguage = hostLanguageDirty
        hostLocalDirty = false
        hostLanguageDirty = false
        if (writeConfig) void writeHost()
        if (writeLanguage) void writeHostLanguage()
        notifyPage()
        return
      }
      if (snapshot.value === undefined) {
        notifyPage()
        return
      }
      adoptHost(snapshot)
      syncComputedLibrary()
    }

    /**
     * Write only the four current-configuration fields to the Host. The
     * language and the scheme library have their own write intents, so a
     * current-config save never restates (and cannot clobber) either of them.
     * @param target - the document to write; defaults to the live one.
     * @param options - optional `{ expectedRevision, intent }`.
     * @returns whether the Host accepted the write.
     */
    async function writeHost(target = liveConfig(), options = {}) {
      if (hostForm === null || hostStatus !== 'ready') return false
      const intent = Object.prototype.hasOwnProperty.call(options, 'intent')
        ? options.intent
        : hostApplyIntent
      if (!Object.prototype.hasOwnProperty.call(options, 'intent')) hostApplyIntent = null
      const expectedRevision = typeof options.expectedRevision === 'number'
        ? options.expectedRevision
        : (intent !== null && intent !== undefined && typeof intent.expectedRevision === 'number'
            ? intent.expectedRevision
            : undefined)
      hostPending += 1
      try {
        const accepted = await hostForm.mutate([
          { op: 'set', path: ['preset'], value: target.preset },
          ...GESTURES.map(gesture => ({ op: 'set', path: [gesture.id], value: target.bindings[gesture.id] })),
          { op: 'set', path: ['disabled'], value: { ...target.disabled } },
          {
            op: 'set',
            path: ['extras'],
            value: {
              enter: [...target.extras.enter],
              ctrlEnter: [...target.extras.ctrlEnter],
              shiftEnter: [...target.extras.shiftEnter],
            },
          },
        ], expectedRevision)
        hostRejected = accepted === false
        hostOffline = false
        if (intent !== null && intent !== undefined && intent.kind === 'scheme') {
          if (schemesApplyNotice !== null && schemesApplyNotice.token === intent.token) {
            schemesApplyNotice.pending = false
            schemesApplyNotice.accepted = accepted !== false
          }
          if (accepted === false) hostLocalDirty = true
        }
        return accepted !== false
      } catch {
        hostOffline = true
        hostRejected = false
        if (intent !== null && intent !== undefined && intent.kind === 'scheme') {
          if (schemesApplyNotice !== null && schemesApplyNotice.token === intent.token) {
            schemesApplyNotice.pending = false
            schemesApplyNotice.accepted = false
          }
          hostLocalDirty = true
        }
        return false
      } finally {
        hostPending -= 1
        syncHost()
        notifyPage()
      }
    }

    /**
     * Write only the plugin interface language. Never restates the keymap or
     * the scheme library, so an older snapshot of those cannot overwrite a
     * concurrent window's changes.
     * @param targetLanguage - preference to write; defaults to the live one.
     * @returns whether the Host accepted the write.
     */
    async function writeHostLanguage(targetLanguage = languagePreference) {
      if (hostForm === null || hostStatus !== 'ready') return false
      hostPending += 1
      try {
        const accepted = await hostForm.mutate([
          { op: 'set', path: ['language'], value: normalizeLanguagePreference(targetLanguage) },
        ])
        hostRejected = accepted === false
        hostOffline = false
        return accepted !== false
      } catch {
        hostOffline = true
        hostRejected = false
        return false
      } finally {
        hostPending -= 1
        syncHost()
        notifyPage()
      }
    }

    /**
     * Queue one Host write for this task, so a burst of changes (import, which
     * saves the map, the switches and the preset) reaches the document as one
     * mutation. A change made before the Host is ready is remembered instead of
     * dropped: the document never saw it, so adoption must not undo it.
     */
    function scheduleHostWrite() {
      if (hostForm === null) return
      if (hostStatus !== 'ready') {
        hostLocalDirty = true
        return
      }
      if (hostWriteQueued) return
      hostWriteQueued = true
      queueMicrotask(() => {
        hostWriteQueued = false
        void writeHost()
      })
    }

    /** Queue the language-only Host write for this task. */
    function scheduleLanguageHostWrite() {
      if (hostForm === null) return
      if (hostStatus !== 'ready') {
        hostLanguageDirty = true
        return
      }
      if (hostLanguageWriteQueued) return
      hostLanguageWriteQueued = true
      queueMicrotask(() => {
        hostLanguageWriteQueued = false
        void writeHostLanguage()
      })
    }

    /**
     * Follow this plugin's own settings row.
     * @param configForms - the settings forms service.
     * @returns the subscription teardown.
     */
    function attachHost(configForms) {
      let form
      try {
        form = configForms.get(HOST_NS)
      } catch {
        form = null
      }
      if (form === null || form === undefined || typeof form.subscribe !== 'function') {
        hostForm = null
        hostStatus = 'unavailable'
        syncSchemesFromHost(null)
        return () => {}
      }
      hostForm = form
      // A fresh attachment is a new Host-observation epoch: late answers from
      // an earlier subscription must never write into this one.
      schemesEpoch += 1
      schemesPendingOps = 0
      schemesQueue = Promise.resolve()
      schemesUnknown = null
      schemesHostMode = schemesLocalMode ? 'local' : 'pending'
      schemesHostBasisRevision = null
      // Seed from the last CONFIRMED Host mirror so a reload paints the named
      // schemes before the Host answers; a local-mode library stays separate.
      if (!schemesLocalMode) seedSchemesFromLocalMirror()
      // A fresh subscription starts from the document as it is now: an earlier
      // refusal says nothing about this one. A save that never reached the Host
      // is kept, because the document still has not seen it.
      hostRejected = false
      hostOffline = false
      // An earlier transport failure (offline/unknown) does not survive a
      // fresh subscription: the new snapshot is the new observation basis.
      hostLocalDirty = false
      hostLanguageDirty = false
      schemesUnknown = null
      // A fresh subscription starts from what the document now holds.
      if (form.getSnapshot?.()?.status === 'ready') { hostStatus = 'ready' }
      const off = form.subscribe(syncHost)
      syncHost()
      return () => {
        off()
        hostForm = null
        hostStatus = 'unavailable'
        hostRevision = null
        hostPending = 0
        hostWriteQueued = false
        hostLanguageWriteQueued = false
        hostApplyIntent = null
        hostLocalDirty = false
        hostLanguageDirty = false
        if (schemesApplyNotice !== null) {
          schemesApplyNotice.pending = false
          schemesApplyNotice.accepted = false
          schemesApplyNotice.syncState = 'unknown'
        }
        schemesEpoch += 1
        schemesPendingOps = 0
        schemesQueue = Promise.resolve()
        schemesHostMode = schemesLocalMode ? 'local' : 'pending'
        schemesHostBasisRevision = null
        schemesNextLibrary = null
        if (!schemesLocalMode) syncSchemesFromHost(null)
        notifyPage()
      }
    }

    // --- composer key remap -------------------------------------------------

    /** Conversation config form, read for the live busy-send preference. */
    let conversationForm = null

    /**
     * The busy-Enter preference DSH currently holds.
     * @returns 'steer', 'queue', or undefined when unreadable.
     */
    function readBusyEnter() {
      let value
      try {
        value = conversationForm?.getSnapshot()?.value
      } catch {
        value = undefined
      }
      if (value?.busyEnter === 'steer') return 'steer'
      if (value?.busyEnter === 'queue') return 'queue'
      return undefined
    }

    /**
     * The behavior the composer gives plain Enter: its busy-send preference.
     * @returns 'steer' or 'queue'; queue matches the shipped default.
     */
    function preferredBusyBehavior() {
      return readBusyEnter() === 'steer' ? 'steer' : 'queue'
    }

    /**
     * @returns the composer root containing the keydown target, if any.
     * @param node - the keydown target.
     */
    function composerRoot(node) {
      if (!(node instanceof Element)) return null
      return node.closest(COMPOSER_SELECTOR)
    }

    /**
     * @returns whether the element is laid out (same check the menu uses).
     * @param element - candidate menu or popup.
     */
    function isVisible(element) {
      return element.getClientRects().length > 0
    }

    /**
     * Arbitrate the completion popup for this composer.
     * @param scope - the composer card, or the document in the no-card fallback.
     * @param card - the composer card, or null when the layout has no card.
     * @returns 'pick' when a highlight exists (the popup owns Enter), 'block'
     *   when the popup is open without one (Enter must not reach the submit
     *   gesture), or 'none'.
     */
    function menuState(scope, card) {
      const selector = card === null ? FALLBACK_MENU_SELECTOR : `${MENU_SELECTOR}, ${OVERLAY_MENU_SELECTOR}`
      const menus = []
      for (const menu of scope.querySelectorAll(selector)) {
        if (isVisible(menu)) menus.push(menu)
      }
      if (menus.length === 0) return 'none'
      // Without a card a page-wide popup cannot be attributed to this composer,
      // so the old "any visible popup wins" behaviour stays (it never blocks).
      if (card === null) return 'pick'
      for (const menu of menus) {
        const listboxes = typeof menu.matches === 'function' && menu.matches(LISTBOX_SELECTOR)
          ? [menu]
          : [...menu.querySelectorAll(LISTBOX_SELECTOR)]
        for (const listbox of listboxes) {
          if ((listbox.getAttribute(HIGHLIGHT_ATTR) ?? '') !== '') return 'pick'
        }
        // A skin that carries the highlight on the popup shell itself.
        if ((menu.getAttribute(HIGHLIGHT_ATTR) ?? '') !== '') return 'pick'
      }
      return 'block'
    }

    /**
     * @param chord - a canonical chord.
     * @returns whether the chord is one of the three rows' own keys.
     */
    function isOriginalChord(chord) {
      return GESTURES.some(gesture => ORIGINAL_CHORDS[gesture.id] === chord)
    }

    /**
     * @returns whether a keydown landed on a composer-shaped editable surface:
     *   a card whose editable host is actually editable. The card scope is what
     *   keeps this safe — DSH has exactly one contenteditable in the client.
     * @param target - the keydown target.
     */
    function isComposerShaped(target) {
      if (!(target instanceof Element)) return false
      if (target.closest(CARD_SELECTOR) === null) return false
      const editable = target.closest(EDITABLE_SELECTOR)
      return editable !== null && editable.isContentEditable === true
    }

    /** Whether a composer has been seen, used by the settings-page self-check. */
    let sawComposer = false
    /** Whether the "anchor missing" warning was already emitted. */
    let anchorWarningShown = false
    /** The last chord this plugin saw: the chord, its row and the exit taken. */
    let lastKey = null
    /** How many Enters were swallowed because the popup had no highlight. */
    let menuBlocks = 0

    /**
     * Record one keydown decision for the diagnostics API.
     * @param decision - the exit the handler took.
     * @param chord - the canonical chord, or null when there is none.
     * @returns the stored record.
     */
    function decided(decision, chord) {
      const owner = chord === null ? null : ownerIn(liveConfig(), chord)
      lastKey = {
        at: Date.now(),
        chord: chord ?? null,
        gesture: owner === null ? null : owner.gesture,
        decision,
      }
      return lastKey
    }

    /**
     * Warn once when an editable composer card no longer owns a
     * `[data-composer-input]` host, which means the selectors were renamed.
     * @param target - the keydown target that missed the composer.
     */
    function warnMissingAnchor(target) {
      if (anchorWarningShown || !(target instanceof Element)) return
      if (target.closest(CARD_SELECTOR) === null) return
      if (target.closest(EDITABLE_SELECTOR) === null) return
      if (target.closest(COMPOSER_SELECTOR) !== null) return
      anchorWarningShown = true
      console.warn(
        `${LOG} composer anchor missing: no ${COMPOSER_SELECTOR} host was found on a keydown in a composer card.`
        + ' DSH may have changed; the remap is inactive for this composer.',
      )
    }

    /**
     * Dispatch one replayed event on the composer.
     * @param composer - the composer root that owns the gesture.
     * @param event - the event to dispatch.
     * @returns the dispatched event.
     */
    function dispatchReplay(composer, event) {
      replayed.add(event)
      composer.dispatchEvent(event)
      return event
    }

    /**
     * Insert a soft line break through the composer's own Enter path.
     * @param composer - the composer root that owns the caret.
     */
    function insertLineBreak(composer) {
      dispatchReplay(composer, new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
        composed: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
      }))
    }

    /**
     * Replay an Enter keydown so the composer's submit gesture runs.
     * @param event - the user's Enter keydown (only its repeat flag is used).
     * @param composer - the composer root that owns the gesture.
     * @param accelerated - true for the Ctrl/Cmd chord (the composer's opposite delivery mode).
     */
    function submitDraft(event, composer, accelerated) {
      dispatchReplay(composer, new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
        composed: true,
        shiftKey: false,
        ctrlKey: accelerated,
        metaKey: false,
        altKey: false,
        repeat: event.repeat,
      }))
    }

    /**
     * Run one configured action on the composer.
     * @param action - 'newline', 'steer' or 'queue'.
     * @param event - the user's keydown, for its repeat flag.
     * @param composer - the composer root that owns the gesture.
     */
    function runAction(action, event, composer) {
      if (action === 'newline') {
        insertLineBreak(composer)
        return
      }
      // Plain Enter delivers the preferred mode; the chord delivers the other one.
      submitDraft(event, composer, preferredBusyBehavior() !== action)
    }

    // --- IME composition grace ---------------------------------------------

    /** True while a composition is running (set by the window listeners). */
    let composing = false
    /** Wall-clock end of DSH's post-composition guard window. */
    let composingUntil = 0
    /** Pending deferred send replay, cleared on dispose and on a newer key. */
    let pendingReplay = null

    /** A composition started; every Enter until it ends belongs to the IME. */
    function onCompositionStart() {
      composing = true
    }

    /** The composition ended; hold the send path for DSH's grace window. */
    function onCompositionEnd() {
      composing = false
      composingUntil = Date.now() + COMPOSITION_GRACE_MS
    }

    /** Forget composition state (window blur, listener teardown). */
    function resetComposition() {
      composing = false
      composingUntil = 0
      if (pendingReplay !== null) {
        clearTimeout(pendingReplay)
        pendingReplay = null
      }
    }

    /**
     * Defers one send replay until DSH's post-composition window has passed.
     * @param composer - the composer root that owns the gesture.
     * @param action - 'steer' or 'queue'.
     * @param repeat - the user's repeat flag.
     * @param until - the end of the guard window (milliseconds).
     */
    function deferSend(composer, action, repeat, until) {
      if (pendingReplay !== null) {
        clearTimeout(pendingReplay)
        pendingReplay = null
      }
      const wait = Math.max(4, until - Date.now() + 2)
      pendingReplay = setTimeout(() => {
        pendingReplay = null
        if (!composer.isConnected) return
        submitDraft({ repeat }, composer, preferredBusyBehavior() !== action)
      }, wait)
    }

    /**
     * @param event - any keydown seen on the window capture phase.
     */
    function onKeyDown(event) {
      if (replayed.has(event)) return
      // Escape also dismisses the folder hint, including while the pointer
      // merely hovers the button and the button has no keyboard focus.
      if (event.key === 'Escape' && dismissRevealHint !== null) dismissRevealHint()
      // The recorder owns the keyboard while a chord is being captured: nothing
      // may reach the page, and the plugin's own decisions wait until it ends.
      if (recording !== null) return
      // Escape abandons a send still waiting out the composition window. The
      // user is dismissing a popup or cancelling, not sending: replaying the
      // deferred Enter after that would post a draft they meant to keep.
      if (event.key === 'Escape') {
        if (pendingReplay !== null) {
          clearTimeout(pendingReplay)
          pendingReplay = null
          console.info(LOG, 'deferred send cancelled by Escape')
        }
        return
      }
      const chord = chordOf(event)
      if (chord === null) return
      // The default preset keeps the map empty, so only the three rows' own
      // keys are even looked at: ordinary typing never reaches a decision.
      const action = chordMap.get(chord)
      if (action === undefined && !isOriginalChord(chord)) return
      const target = event.target
      const composer = composerRoot(target)
      if (composer === null) {
        warnMissingAnchor(target)
        // Without the anchor the chord cannot be replayed. Failing safe means
        // swallowing whatever could reach DSH's own send path (plain Enter and
        // Ctrl+Enter send natively) plus a key the user turned off; everything
        // else — Shift+Enter, a recorded chord — cannot send on its own and
        // keeps its native behavior.
        if (action === undefined) return
        if (composing || event.isComposing || event.keyCode === 229) return
        if (!isComposerShaped(target)) return
        const missingCard = target.closest(CARD_SELECTOR)
        if (menuState(missingCard, missingCard) === 'pick') return
        const dangerous = action === DISABLED || chord === 'Enter' || chord === 'Ctrl+Enter'
        if (!dangerous) return
        event.preventDefault()
        event.stopImmediatePropagation()
        decided('anchor-missing-blocked', chord)
        return
      }
      sawComposer = true
      // The default preset leaves every chord to DSH itself.
      if (preset === 'dsh') { decided('preset-dsh', chord); return }
      // A real composition owns this key (candidate pick): let the IME have it.
      if (composing || event.isComposing || event.keyCode === 229) { decided('composing', chord); return }
      // A read-only composer refuses input: leave it alone.
      if (!composer.isContentEditable) { decided('readonly', chord); return }
      const card = composer.closest(CARD_SELECTOR)
      const menu = menuState(card ?? document, card)
      // A highlight means the completion popup owns this key and picks a candidate.
      if (menu === 'pick') { decided('menu-pick', chord); return }
      if (action === DISABLED) {
        // A disabled original key does nothing at all: no send, no line break,
        // no fallback to DSH. The popup exception above still lets the menu use
        // it, because a highlighted candidate is the menu's key, not ours.
        event.preventDefault()
        event.stopImmediatePropagation()
        decided('disabled', chord)
        return
      }
      if (menu === 'block') {
        // The popup is open without a highlight: DSH's arbitration answers
        // "pass" and the key would fall through to a submit. Nobody asked for a
        // send here, so swallow it; Shift+Enter still breaks the line.
        if (chord === 'Shift+Enter') { decided('native-newline', chord); return }
        event.preventDefault()
        event.stopImmediatePropagation()
        menuBlocks += 1
        if (menuBlocks === 1) {
          console.info(LOG, 'enter blocked: the completion menu is open without a highlight')
        }
        decided('menu-blocked', chord)
        return
      }
      // Shift+Enter mapped to a line break is already the composer's behavior.
      if (chord === 'Shift+Enter' && action === 'newline') { decided('native-newline', chord); return }
      event.preventDefault()
      event.stopImmediatePropagation()
      // A send replayed inside DSH's post-composition window would be swallowed
      // by the composer's own IME guard; delay it. A line-break replay is safe:
      // the composer's keymap handles Shift+Enter before its IME check.
      if (action !== 'newline' && Date.now() < composingUntil) {
        deferSend(composer, action, event.repeat, composingUntil)
        decided('ime-deferred', chord)
        return
      }
      decided(action, chord)
      runAction(action, event, composer)
    }

    // --- chord recorder -----------------------------------------------------

    /*
     * Recording is a modal, transient state: the Settings page arms one row,
     * the next keydown anywhere on the page becomes that row's next recorded
     * chord, and Esc leaves without recording. The window listener is installed
     * only while armed, and the plugin's own keydown handler stands down while
     * it is (`recording !== null`), so a captured chord can neither run an
     * action nor insert a character.
     */

    /** The row being recorded, or null. Read by the keydown handler. */
    let recording = null

    /**
     * Capture the next keydown as a chord to record.
     * @param gesture - the row being recorded.
     * @param handlers - `{ conflict, accept, reject, stop }`; `conflict(chord)`
     *   returns a refusal for a chord already in use, or null.
     */
    function startRecording(gesture, handlers) {
      cancelRecording()
      recording = { gesture, ...handlers }
      window.addEventListener('keydown', onRecordKeyDown, true)
    }

    /**
     * Leave the recording state and remove the capture listener.
     * @returns the session that was active, or null.
     */
    function leaveRecording() {
      const session = recording
      recording = null
      if (session !== null) window.removeEventListener('keydown', onRecordKeyDown, true)
      return session
    }

    /** Leave the recording state without reporting anything (Esc or teardown). */
    function cancelRecording() {
      const session = leaveRecording()
      if (session !== null) session.stop()
    }

    /**
     * @param event - the keydown that ends (or continues) a recording.
     */
    function onRecordKeyDown(event) {
      const session = recording
      if (session === null) return
      // A keydown that belongs to an IME (confirming a candidate) is typing, not
      // a chord: ignore it and keep waiting.
      if (event.isComposing || event.keyCode === 229) return
      const chord = chordOf(event)
      // A bare modifier is a prefix, not a chord: keep waiting for the real key.
      if (chord === null) return
      // Nothing may reach the page while the recorder is armed.
      event.preventDefault()
      event.stopImmediatePropagation()
      if (chord === 'Escape' || event.key === 'Escape') {
        leaveRecording()
        session.stop()
        return
      }
      leaveRecording()
      const problem = chordProblem(chord)
      if (problem !== null) {
        session.reject({ key: problem, params: { chord: formatChord(chord) } })
        return
      }
      const conflict = session.conflict(chord)
      if (conflict !== null) {
        session.reject(conflict)
        return
      }
      // After the plugin's own rules, a newly recorded chord must not steal a
      // native DSH editable command or fixed key either. Stored legacy extras
      // are not re-validated here; only the keydown being recorded is checked.
      const dshConflict = dshShortcutConflict(event, chord)
      if (dshConflict !== null) {
        session.reject(dshConflict)
        return
      }
      session.accept(chord, chordWarning(chord))
    }

    // --- official shortcut reference ---------------------------------------

    /*
     * 1.7 puts this plugin's live configuration inside DSH's own shortcut
     * reference (Ctrl/Cmd+/):
     *
     * - ONE editable command, `zz-enter-newline.open-settings`, labelled
     *   “点击跳转到插件设置页”. It has no default key and does not carry any
     *   mapping. The official reference sorts it below unrelated commands
     *   such as NodeJS diagnostics and toggle read/unread, still inside the
     *   application group above “消息输入”. Clicking that row is intercepted
     *   in the capture phase before the official ShortcutEditor opens; instead
     *   it closes the reference, opens Settings and selects this plugin's
     *   “Enter 换行” section there. Only that one row is intercepted.
     * - A read-only summary injected immediately above the row. It is not a
     *   second command and has no buttons: it paints the SAVED document in the
     *   official read-only shortcut row template (action label on the left,
     *   keycap combinations on the right). Keys that perform the same action
     *   share one row; each alternative combination stays on its own line, so
     *   several keys never read as one chord. Disabled originals get their own
     *   read-only status lines. When the official search box has content the
     *   summary is hidden; clearing it brings it back.
     * - Both live only while this plugin is active in the plugin preset. The
     *   default (native) preset unregisters the command, removes the summary
     *   and stops observing until it is switched back.
     *
     * Official DOM is located by semantics and structure (dialog markers,
     * aria-label, role="search", nav buttons), never by generated CSS-module
     * hashes. Missing anchors fail quietly: the main key remap, Settings page
     * and composer anchor diagnostics are never involved in this surface.
     */

    /**
     * The single editable command this plugin contributes to DSH.
     *
     * The official reference lists core actions first and then sorts every
     * other editable command by its plain id. A leading “zz-” keeps this jump
     * below unrelated commands such as `inspector.toggle` (NodeJS diagnostics)
     * and `session.toggleRead` (toggle read/unread), instead of cutting in
     * above them merely because the package namespace starts with “c”.
     */
    const JUMP_COMMAND_ID = 'zz-enter-newline.open-settings'
    /** Prefix reserved for this plugin's official shortcut commands. */
    const JUMP_COMMAND_PREFIX = 'zz-enter-newline'
    /** Official shortcut reference dialog marker. */
    const SHORTCUT_DIALOG_SELECTOR = '[role="dialog"][data-shortcut-modal="shortcuts"]'
    /** Present while the official inline shortcut editor owns a row. */
    const SHORTCUT_EDIT_SELECTOR = '[data-shortcut-modal="shortcut-edit"]'
    /** Official settings panel dialog marker. */
    const SETTINGS_DIALOG_SELECTOR = '[data-shortcut-modal="settings"]'
    /** Idempotence marker for the read-only summary. */
    const SUMMARY_ATTR = 'data-dsh-enter-newline-summary'
    /** Marker for the visually hidden aria-live fallback message. */
    const SHORTCUT_LIVE_ATTR = 'data-dsh-enter-newline-live'
    /** How long the settings panel / its navigation may take to appear. */
    const SETTINGS_NAV_TIMEOUT_MS = 500
    /** Official settings trigger labels (the eight locales DSH ships). */
    const SETTINGS_TRIGGER_LABELS = new Set([
      '设置', 'Settings', '設定', 'Configuración', 'Paramètres', 'Einstellungen', 'Настройки', 'Configurações',
    ])

    /** Bound translator of this plugin's namespace, assigned by apply(). */
    let shortcutT = null
    /** The optional official shortcuts service, when DSH provides one. */
    let shortcutsService = null
    /** Disposer of the one jump command (null while not registered). */
    let jumpCommandDispose = null
    /** Whether this plugin contributed its jump command to DSH. */
    let jumpCommandRegistered = false
    /** Whether the summary observer is installed (plugin preset only). */
    let shortcutSurfaceActive = false
    /** The single MutationObserver watching for the official dialog. */
    let shortcutObserver = null
    /** Whether the capture click guard is installed on document. */
    let shortcutClickGuardOn = false
    /** The tracked read-only summary section (attached or kept for reuse). */
    let shortcutSummaryNode = null
    /** Signature of the currently painted summary text. */
    let shortcutSummarySignature = null
    /** Visually hidden live region used by the navigation failure fallback. */
    let shortcutLiveNode = null
    /** Cancels an in-flight close → open Settings → select section trip. */
    let shortcutNavigationStop = null
    /** Failure messages already emitted through console.debug. */
    const shortcutDebugged = new Set()

    /** Emit one debug line per failure kind; never throw from diagnostics. */
    function debugShortcutOnce(reason, error) {
      if (shortcutDebugged.has(reason)) return
      shortcutDebugged.add(reason)
      try {
        console.debug(LOG, 'shortcut reference:', reason, error === undefined ? '' : error)
      } catch { /* console.debug is optional */ }
    }

    /** @returns whether the document can host DOM summaries and observers. */
    function shortcutDomReady() {
      return typeof document !== 'undefined' && document !== null
        && typeof document.createElement === 'function'
        && typeof document.querySelector === 'function'
        && typeof document.querySelectorAll === 'function'
        && document.body !== null && document.body !== undefined
    }

    /** @returns the official shortcut reference dialog, or null. */
    function findShortcutDialog() {
      if (!shortcutDomReady()) return null
      try {
        return document.querySelector(SHORTCUT_DIALOG_SELECTOR)
      } catch {
        return null
      }
    }

    /** Collapse DOM whitespace for semantic label comparisons. */
    function normalizeRowText(value) {
      return String(value ?? '').replace(/\s+/g, ' ').trim()
    }

    /**
     * Split one displayed chord into the keycap tokens the official
     * ShortcutKeys primitive expects: `Alt+Enter` → `['Alt', '+', 'Enter']`.
     * The original Ctrl/Cmd+Enter row keeps its documented dual-primary label.
     */
    function shortcutKeyTokens(text) {
      const parts = String(text ?? '').split('+').map(part => part.trim()).filter(part => part !== '')
      const tokens = []
      for (const part of parts) {
        if (tokens.length > 0) tokens.push('+')
        tokens.push(part)
      }
      return tokens
    }

    /**
     * The read-only rows a reader sees in the official shortcut reference.
     *
     * Rows are grouped by ACTION, exactly like the official read-only rows:
     * the function name is on the left and its key combinations on the right.
     * Every enabled original key and every recorded chord that performs the
     * same action lands in that action's `keys` list, in the Settings page's
     * order (gestures in display order, each original before its extras).
     * Several keys for one action are separate alternative combinations, not a
     * single chord. A disabled original does not appear as an active key; it
     * gets its own explicit status row instead, while its recorded chords
     * still remain active under the row's action. Only saved/live state is
     * read, never a Settings draft.
     * @param translate - optional translator; defaults to this plugin's bound t.
     * @returns `{ title, rows: [{ action, label, keys: [{ gesture, kind, tokens }] }], disabled: [{ gesture, label, text }] }`.
     */
    function shortcutSummaryModel(translate) {
      const t = typeof translate === 'function' ? translate : (shortcutT ?? (key => key))
      const byAction = new Map(ACTIONS.map(action => [action, []]))
      const disabledRows = []
      for (const gesture of GESTURES) {
        const action = bindings[gesture.id]
        const bucket = byAction.get(action)
        if (bucket === undefined) continue
        if (disabled[gesture.id]) {
          disabledRows.push({ gesture: gesture.id, label: gesture.keyCap, text: t('shortcuts.disabled') })
        } else {
          bucket.push({ gesture: gesture.id, kind: 'original', tokens: shortcutKeyTokens(gesture.keyCap) })
        }
        for (const chord of extras[gesture.id]) {
          const tokens = shortcutKeyTokens(formatChord(chord))
          if (tokens.length > 0) bucket.push({ gesture: gesture.id, kind: 'extra', chord, tokens })
        }
      }
      const rows = []
      for (const action of ACTIONS) {
        const keys = byAction.get(action)
        if (keys.length === 0) continue
        rows.push({ action, label: t(`action.${action}`), keys })
      }
      return { title: t('shortcuts.title'), rows, disabled: disabledRows }
    }

    /**
     * Locate and snapshot the official fixed (read-only) row structure inside
     * the live dialog. Cloning this prototype gives the summary the exact
     * theme classes of the running DSH build (row, commandLabel, binding,
     * ShortcutKeys, fixedKeyBadge, key and separator) without hardcoding any
     * generated CSS-module hash. A row that has a `+` separator is preferred.
     */
    function readonlyShortcutTemplate(dialog) {
      let rows
      try {
        rows = Array.from(dialog.querySelectorAll('li'))
      } catch {
        return null
      }
      const hasToken = (element, suffix) => {
        const cls = typeof element?.className === 'string' ? element.className : ''
        return cls.split(/\s+/).some(token => token === suffix || token.endsWith(`_${suffix}`) || token.endsWith(`-${suffix}`))
      }
      let fallback = null
      for (const row of rows) {
        try {
          if (typeof row.closest === 'function' && row.closest(`[${SUMMARY_ATTR}]`) !== null) continue
          // Editable rows carry the absolute rowButton; the inline editor
          // carries buttons too. Official read-only rows carry none.
          if (row.querySelector('button') !== null) continue
          const children = Array.from(row.children ?? [])
          const label = children.find(child => hasToken(child, 'commandLabel'))
          const binding = children.find(child => hasToken(child, 'binding'))
          if (label === undefined || binding === undefined) continue
          const keyContainer = Array.from(binding.children ?? [])
            .find(child => typeof child.querySelectorAll === 'function' && child.querySelectorAll('kbd').length > 0)
          if (keyContainer === undefined) continue
          const kbds = Array.from(keyContainer.querySelectorAll('kbd'))
          const keyEl = kbds.find(kbd => !hasToken(kbd, 'separator')) ?? kbds[0]
          const separatorEl = kbds.find(kbd => hasToken(kbd, 'separator')) ?? null
          if (keyEl === undefined) continue
          const template = { row, label, binding, keyContainer, keyEl, separatorEl }
          if (fallback === null) fallback = template
          if (separatorEl !== null && kbds.length >= 2) return template
        } catch { /* malformed rows are skipped, the next fixed row is tried */ }
      }
      return fallback
    }

    /**
     * Build one read-only row using the cloned official fixed-row template.
     * `keyGroups` is an array of token arrays, one per alternative shortcut;
     * they stack on the right so two alternatives can never be mistaken for a
     * single multi-key chord. `statusText` builds an explicit status row
     * instead (used for a disabled original key). A template-less synthetic
     * DOM still gets an equivalent inline-styled read-only row.
     */
    function buildShortcutSummaryRow(labelText, keyGroups, statusText, template) {
      const doc = document
      let row
      let labelEl
      let bindingEl
      if (template !== null) {
        row = template.row.cloneNode(false)
        row.removeAttribute('data-fixed')
        row.removeAttribute('data-command')
        labelEl = template.label.cloneNode(false)
        bindingEl = template.binding.cloneNode(false)
      } else {
        row = doc.createElement('li')
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;box-sizing:border-box;min-height:42px;padding:8px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:18px;'
        labelEl = doc.createElement('span')
        labelEl.style.cssText = 'position:relative;pointer-events:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'
        bindingEl = doc.createElement('span')
        bindingEl.style.cssText = 'position:relative;pointer-events:none;'
      }
      labelEl.textContent = labelText
      bindingEl.style.display = 'flex'
      bindingEl.style.flexDirection = 'column'
      bindingEl.style.alignItems = 'flex-end'
      bindingEl.style.gap = '2px'
      bindingEl.style.flexShrink = '1'
      bindingEl.style.minWidth = '0'
      bindingEl.style.maxWidth = '70%'
      row.appendChild(labelEl)
      row.appendChild(bindingEl)
      if (statusText !== null) {
        let status
        if (template !== null) {
          status = template.keyContainer.cloneNode(false)
          while (status.firstChild !== null) status.removeChild(status.firstChild)
        } else {
          status = doc.createElement('span')
          status.style.cssText = 'color:var(--dsw-alias-label-tertiary);white-space:nowrap;font-size:12px;line-height:16px;'
        }
        status.textContent = statusText
        bindingEl.appendChild(status)
        return row
      }
      for (const tokens of keyGroups) {
        let group
        if (template !== null) {
          group = template.keyContainer.cloneNode(false)
          while (group.firstChild !== null) group.removeChild(group.firstChild)
        } else {
          group = doc.createElement('span')
          group.style.cssText = 'color:var(--dsw-alias-label-tertiary);white-space:nowrap;flex:none;align-items:center;gap:3px;font-size:12px;line-height:16px;display:inline-flex;'
        }
        group.setAttribute('data-dsh-enter-newline-keys', '')
        for (const token of tokens) {
          let kbd
          if (template !== null) {
            const prototype = token === '+' ? (template.separatorEl ?? template.keyEl) : template.keyEl
            kbd = prototype.cloneNode(false)
          } else {
            kbd = doc.createElement('kbd')
            kbd.style.cssText = 'box-sizing:border-box;font:inherit;display:inline-flex;'
          }
          kbd.textContent = token
          group.appendChild(kbd)
        }
        bindingEl.appendChild(group)
      }
      return row
    }

    /**
     * Create or refresh the read-only summary element using DSH's own fixed
     * shortcut row markup. Only textContent is used for copy; there are no
     * buttons, links or tab stops inside.
     * @param t - this plugin's bound translator.
     * @param dialog - the live official shortcut reference.
     * @returns the summary section.
     */
    function renderShortcutSummary(t, dialog) {
      const model = shortcutSummaryModel(t)
      const signature = JSON.stringify(model)
      if (shortcutSummaryNode !== null && shortcutSummarySignature === signature) return shortcutSummaryNode
      let section = shortcutSummaryNode
      if (section === null) {
        section = document.createElement('section')
        section.setAttribute(SUMMARY_ATTR, '')
        section.style.cssText = 'margin:10px 0 0;padding:0;'
      } else {
        while (section.firstChild !== null) section.removeChild(section.firstChild)
      }
      const heading = document.createElement('h3')
      heading.textContent = model.title
      heading.style.cssText = 'margin:18px 8px 4px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;font-weight:400;'
      const list = document.createElement('ul')
      list.style.cssText = 'margin:0;padding:0;list-style:none;display:flex;flex-direction:column;'
      const template = readonlyShortcutTemplate(dialog)
      for (const row of model.rows) {
        const line = buildShortcutSummaryRow(row.label, row.keys.map(key => key.tokens), null, template)
        line.setAttribute('data-dsh-enter-newline-action', row.action)
        list.appendChild(line)
      }
      for (const row of model.disabled) {
        const line = buildShortcutSummaryRow(row.label, null, row.text, template)
        line.setAttribute('data-dsh-enter-newline-disabled', row.gesture)
        list.appendChild(line)
      }
      section.appendChild(heading)
      section.appendChild(list)
      shortcutSummaryNode = section
      shortcutSummarySignature = signature
      return section
    }

    /** Show or hide the summary without losing its place for a clear/reset. */
    function setShortcutSummaryHidden(node, hidden) {
      if (hidden) {
        if (!node.hasAttribute('hidden')) node.setAttribute('hidden', '')
        if (node.style.display !== 'none') node.style.display = 'none'
      } else {
        if (node.hasAttribute('hidden')) node.removeAttribute('hidden')
        if (node.style.display === 'none') node.style.display = ''
      }
    }

    /** Remove the tracked summary node (modal closed or plugin disabled). */
    function detachShortcutSummary() {
      if (shortcutSummaryNode !== null) {
        try {
          if (shortcutSummaryNode.parentNode !== null) shortcutSummaryNode.parentNode.removeChild(shortcutSummaryNode)
        } catch { /* already removed by React */ }
      }
      shortcutSummaryNode = null
      shortcutSummarySignature = null
    }

    /** @returns the official search box's current raw content. */
    function shortcutSearchValue(dialog) {
      try {
        const field = dialog.querySelector('[role="search"] input')
          ?? dialog.querySelector('input[type="search"]')
        return field !== null && field !== undefined && typeof field.value === 'string' ? field.value : ''
      } catch {
        return ''
      }
    }

    /** Read the visible command label in one official reference row. */
    function rowCommandLabel(row) {
      let children = []
      try {
        children = Array.from(row.children ?? [])
      } catch {
        children = []
      }
      const labelled = children.find(child => {
        const cls = typeof child.className === 'string' ? child.className : ''
        return cls.split(/\s+/).some(token => /(?:^|[_-])commandLabel$/.test(token))
      })
      if (labelled !== undefined) return normalizeRowText(labelled.textContent)
      const first = children.find(child => String(child.tagName ?? '').toUpperCase() !== 'BUTTON')
      return first === undefined ? '' : normalizeRowText(first.textContent)
    }

    /**
     * The catalog row of our own jump command, confirmed by exact id and a
     * unique label. Any missing/ambiguous data returns null so clicks stay with
     * the official editor instead of being guessed.
     */
    function ownJumpCatalogRow() {
      if (!jumpCommandRegistered || shortcutsService === null) return null
      let catalog
      try {
        catalog = shortcutsService.catalog.getSnapshot()
      } catch {
        return null
      }
      if (!Array.isArray(catalog)) return null
      const own = catalog.find(row => row !== null && typeof row === 'object' && row.id === JUMP_COMMAND_ID)
      if (own === undefined || typeof own.id !== 'string' || !own.id.startsWith(JUMP_COMMAND_PREFIX)
        || typeof own.label !== 'string' || own.label === '') return null
      // Two commands with the same visible label cannot be told apart from DOM
      // text alone: refusing to guess keeps the other plugin's row untouched.
      if (catalog.some(row => row !== null && typeof row === 'object' && row.id !== own.id && row.label === own.label)) return null
      return own
    }

    /** Locate our jump row inside the official reference by label + button. */
    function findOwnJumpRow(dialog, own) {
      if (own === null) return null
      let rows
      try {
        rows = Array.from(dialog.querySelectorAll('li'))
      } catch {
        return null
      }
      let found = null
      for (const row of rows) {
        try {
          if (typeof row.closest === 'function' && row.closest(`[${SUMMARY_ATTR}]`) !== null) continue
          const buttons = Array.from(row.querySelectorAll('button'))
          const ownButton = buttons.some(button => {
            const aria = button.getAttribute('aria-label')
            return typeof aria === 'string' && aria.includes(own.label)
          })
          if (!ownButton || rowCommandLabel(row) !== normalizeRowText(own.label)) continue
          if (found !== null && found !== row) return null
          found = row
        } catch { /* a changing React row is reconsidered next mutation */ }
      }
      return found
    }

    /**
     * Fallback anchor for a failed registration / unavailable catalog: the
     * official “message input” section, i.e. the first named group after the
     * application list. It is located structurally, without CSS hashes.
     */
    function findInputSection(dialog) {
      let sections
      try {
        sections = Array.from(dialog.querySelectorAll('section'))
      } catch {
        return null
      }
      const top = sections.filter(section => {
        try {
          if (typeof section.closest === 'function' && section.closest(`[${SUMMARY_ATTR}]`) !== null) return false
          let parent = section.parentElement
          while (parent !== null && parent !== dialog) {
            if (String(parent.tagName ?? '').toUpperCase() === 'SECTION') return false
            parent = parent.parentElement
          }
          return parent === dialog
        } catch {
          return false
        }
      })
      const named = top.find(section => {
        const label = normalizeRowText(section.getAttribute('aria-label'))
        return /^(消息输入|Message input)$/i.test(label)
      })
      if (named !== undefined) return named
      const withHeading = top.find(section => {
        try {
          return Array.from(section.children).some(child => String(child.tagName ?? '').toUpperCase() === 'H3')
            || section.querySelector('h3') !== null
        } catch {
          return false
        }
      })
      if (withHeading !== undefined) return withHeading
      // The official order starts with the application group; the next
      // top-level section is the fixed “input” group even if headings differ.
      if (top.length >= 2) return top[1]
      return null
    }

    /**
     * Reconcile the injected summary with the current official dialog and the
     * live saved configuration. Safe to call from mutations, input and state
     * changes: no DOM write is made when nothing changed.
     */
    function refreshShortcutSurface() {
      if (!shortcutSurfaceActive || preset !== 'plugin' || shortcutT === null) return
      if (!shortcutDomReady()) return
      try {
        // Never leave duplicates, including a node React removed or recreated.
        const all = Array.from(document.querySelectorAll(`[${SUMMARY_ATTR}]`))
        for (const node of all) {
          if (node !== shortcutSummaryNode) {
            try { node.parentNode?.removeChild(node) } catch { /* already gone */ }
          }
        }
        if (shortcutSummaryNode !== null && shortcutSummaryNode.isConnected === false) {
          shortcutSummaryNode = null
          shortcutSummarySignature = null
        }
        const dialog = findShortcutDialog()
        if (dialog === null) {
          detachShortcutSummary()
          return
        }
        const searching = shortcutSearchValue(dialog) !== ''
        if (searching) {
          if (shortcutSummaryNode !== null) {
            if (typeof dialog.contains === 'function' && !dialog.contains(shortcutSummaryNode)) {
              detachShortcutSummary()
              return
            }
            setShortcutSummaryHidden(shortcutSummaryNode, true)
          }
          return
        }
        const own = ownJumpCatalogRow()
        let anchor = findOwnJumpRow(dialog, own)
        if (anchor === null) anchor = findInputSection(dialog)
        if (anchor === null) {
          detachShortcutSummary()
          debugShortcutOnce('summary anchor missing')
          return
        }
        const node = renderShortcutSummary(shortcutT, dialog)
        setShortcutSummaryHidden(node, false)
        const parent = anchor.parentNode
        if (parent === null) return
        if (node.parentNode !== parent || node.nextSibling !== anchor) parent.insertBefore(node, anchor)
        shortcutSummaryNode = node
      } catch (error) {
        debugShortcutOnce('summary refresh failed', error)
      }
    }

    /**
     * Conflict between a candidate keydown being recorded and an official DSH
     * command. Candidate matching uses the physical event.code and the actual
     * modifier flags; official normalized bindings use control/alt/shift/meta
     * (with `primary` expanded by platform for older/raw snapshots).
     * @returns `{ key, params }` for the recorder's rejection, or null.
     */
    function dshShortcutConflict(event, chord) {
      const service = shortcutsService
      if (service === null || service === undefined) return null
      const platform = service.platform
      if (platform !== 'macos' && platform !== 'windows' && platform !== 'linux') return null
      const code = typeof event.code === 'string' ? event.code : ''
      if (code === '') return null
      try {
        if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph')) return null
      } catch { /* a synthetic event without modifier state keeps checking */ }
      const actual = { control: event.ctrlKey === true, alt: event.altKey === true, shift: event.shiftKey === true, meta: event.metaKey === true }
      const matches = binding => {
        if (binding === null || typeof binding !== 'object' || typeof binding.code !== 'string') return false
        if (!Array.isArray(binding.modifiers)) return false
        const modifiers = new Set()
        for (const modifier of binding.modifiers) {
          if (modifier === 'primary') modifiers.add(platform === 'macos' ? 'meta' : 'control')
          else if (modifier === 'control' || modifier === 'alt' || modifier === 'shift' || modifier === 'meta') modifiers.add(modifier)
          else return null
        }
        if (modifiers === null) return false
        for (const modifier of ['control', 'alt', 'shift', 'meta']) {
          if (actual[modifier] !== modifiers.has(modifier)) return false
        }
        return binding.code === code || binding.secondCode === code
      }
      const hits = []
      const seen = new Set()
      const remember = row => {
        if (row === null || typeof row !== 'object') return
        const id = typeof row.id === 'string' ? row.id : ''
        const label = typeof row.label === 'string' && row.label.trim() !== '' ? row.label.trim() : id
        if (label === '') return
        const key = id !== '' ? `id:${id}` : `label:${label}`
        if (seen.has(key)) return
        seen.add(key)
        hits.push(label)
      }
      let catalog = []
      let fixed = []
      try {
        const snapshot = service.catalog?.getSnapshot?.()
        if (Array.isArray(snapshot)) catalog = snapshot
      } catch { /* fall through to fixedCatalog / old validation */ }
      try {
        const snapshot = service.fixedCatalog?.getSnapshot?.()
        if (Array.isArray(snapshot)) fixed = snapshot
      } catch { /* fixed rows unavailable */ }
      for (const row of catalog) {
        if (row === null || typeof row !== 'object' || row.binding === null || row.binding === undefined) continue
        let hit = false
        try { hit = matches(row.binding) === true } catch { hit = false }
        if (hit) remember(row)
      }
      for (const row of fixed) {
        if (row === null || typeof row !== 'object' || !Array.isArray(row.bindings)) continue
        let hit = false
        try { hit = row.bindings.some(binding => matches(binding) === true) } catch { hit = false }
        if (hit) remember(row)
      }
      if (hits.length === 0) return null
      return { key: 'error.dshConflict', params: { chord: formatChord(chord), label: hits.join(', ') } }
    }

    /** Register the one editable jump command; retryable and failure-safe. */
    function registerJumpCommand() {
      if (shortcutsService === null || jumpCommandRegistered || preset !== 'plugin') return
      if (typeof shortcutsService.register !== 'function') return
      try {
        const label = () => ((shortcutT === null ? '点击跳转到插件设置页' : shortcutT('shortcuts.jump')))
        const dispose = shortcutsService.register({
          id: JUMP_COMMAND_ID,
          label,
          aliases: ['enter-newline', 'enter newline settings', '换行设置'],
          defaults: {},
          regions: ['page', 'editable', 'terminal'],
          modals: ['settings', 'shortcuts', 'shortcut-edit', 'other'],
          // The jump is a click affordance. Even if someone forces a binding
          // through the official editor, the command never pretends to be a
          // newline / steer / queue mapping.
          resolve: () => ({ status: 'pass' }),
        })
        jumpCommandRegistered = true
        jumpCommandDispose = typeof dispose === 'function' ? dispose : () => {}
      } catch (error) {
        jumpCommandRegistered = false
        jumpCommandDispose = null
        debugShortcutOnce('jump command registration failed', error)
      }
    }

    /** Tear down the click guard before the jump command (or service) goes. */
    function removeJumpCommand() {
      if (shortcutClickGuardOn && typeof document.removeEventListener === 'function') {
        document.removeEventListener('click', onShortcutSurfaceClick, true)
      }
      shortcutClickGuardOn = false
      const dispose = jumpCommandDispose
      jumpCommandDispose = null
      jumpCommandRegistered = false
      if (dispose !== null) {
        try { dispose() } catch (error) { debugShortcutOnce('jump command disposal failed', error) }
      }
    }

    /** Install the document capture interceptor only for the registered row. */
    function syncShortcutClickGuard() {
      const wanted = shortcutSurfaceActive && preset === 'plugin' && jumpCommandRegistered
        && typeof document.addEventListener === 'function'
      if (wanted === shortcutClickGuardOn) return
      if (wanted) document.addEventListener('click', onShortcutSurfaceClick, true)
      else if (typeof document.removeEventListener === 'function') document.removeEventListener('click', onShortcutSurfaceClick, true)
      shortcutClickGuardOn = wanted
    }

    /** Enable summary observation and (when possible) the jump command. */
    function enableShortcutSurface() {
      if (shortcutT === null || preset !== 'plugin') return
      registerJumpCommand()
      if (!shortcutSurfaceActive) {
        if (!shortcutDomReady() || typeof document.addEventListener !== 'function'
          || typeof window === 'undefined' || typeof window.MutationObserver !== 'function') {
          syncShortcutClickGuard()
          return
        }
        shortcutObserver = new window.MutationObserver(() => { refreshShortcutSurface() })
        shortcutObserver.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['aria-label', 'class', 'hidden', 'aria-current', 'data-shortcut-modal'],
        })
        document.addEventListener('input', onShortcutSurfaceInput, true)
        document.addEventListener('search', onShortcutSurfaceInput, true)
        shortcutSurfaceActive = true
      }
      syncShortcutClickGuard()
      refreshShortcutSurface()
    }

    /** Remove every trace of the shortcut reference surface (hot disable). */
    function disableShortcutSurface() {
      cancelShortcutNavigation()
      if (shortcutObserver !== null) {
        try { shortcutObserver.disconnect() } catch { /* already disconnected */ }
        shortcutObserver = null
      }
      if (shortcutSurfaceActive && typeof document.removeEventListener === 'function') {
        document.removeEventListener('input', onShortcutSurfaceInput, true)
        document.removeEventListener('search', onShortcutSurfaceInput, true)
      }
      shortcutSurfaceActive = false
      removeJumpCommand()
      detachShortcutSummary()
      clearShortcutAnnouncement()
      if (shortcutLiveNode !== null) {
        try { shortcutLiveNode.parentNode?.removeChild(shortcutLiveNode) } catch { /* already gone */ }
        shortcutLiveNode = null
      }
    }

    /** Make the official surface match the current preset and service state. */
    function configureShortcutSurface() {
      if (shortcutT === null) return
      if (preset !== 'plugin') {
        disableShortcutSurface()
        return
      }
      enableShortcutSurface()
    }

    /** Adopt the optional official shortcuts service (or detach it). */
    function attachShortcutService(service) {
      if (service === null || service === undefined || service === shortcutsService) return
      detachShortcutService()
      shortcutsService = service
      if (preset === 'plugin') enableShortcutSurface()
    }

    /** Forget the optional service: unregister + stop intercepting, keep summary. */
    function detachShortcutService(service) {
      if (service !== undefined && service !== shortcutsService) return
      shortcutsService = null
      removeJumpCommand()
      cancelShortcutNavigation()
      if (shortcutT !== null) configureShortcutSurface()
    }

    /** Input/search updates do not all mutate attributes, so listen directly. */
    function onShortcutSurfaceInput(event) {
      if (!shortcutSurfaceActive) return
      const dialog = findShortcutDialog()
      if (dialog === null) return
      const target = event?.target
      if (target !== null && target !== undefined && typeof target.closest === 'function'
        && target.closest(SHORTCUT_DIALOG_SELECTOR) !== dialog) return
      refreshShortcutSurface()
    }

    /**
     * Capture-phase click guard. It decides ownership before the official
     * React handler sees the click, and touches nothing else.
     */
    function onShortcutSurfaceClick(event) {
      if (!shortcutSurfaceActive || !jumpCommandRegistered) return
      try {
        // Once the official inline editor is open, its ✓ / clear / cancel and
        // even its re-target row clicks stay entirely official.
        if (document.querySelector(SHORTCUT_EDIT_SELECTOR) !== null) return
        const dialog = findShortcutDialog()
        if (dialog === null) return
        // Official buttons such as the search clear control update controlled
        // values in React handlers after this capture pass. Reconcile once
        // more after dispatch, so a clear that causes no list mutation still
        // brings the hidden summary back.
        queueMicrotask(() => { if (shortcutSurfaceActive) refreshShortcutSurface() })
        const target = event?.target
        if (target === null || target === undefined) return
        let button = typeof target.closest === 'function' ? target.closest('button') : null
        if (button === null && String(target.tagName ?? '').toUpperCase() === 'BUTTON') button = target
        if (button === null || typeof dialog.contains !== 'function' || !dialog.contains(button)) return
        const row = typeof button.closest === 'function' ? button.closest('li') : null
        if (row === null || !dialog.contains(row)) return
        if (typeof row.closest === 'function' && row.closest(`[${SUMMARY_ATTR}]`) !== null) return
        const aria = typeof button.getAttribute === 'function' ? button.getAttribute('aria-label') : null
        if (typeof aria !== 'string' || aria === '') return
        const own = ownJumpCatalogRow()
        if (own === null) return
        if (!aria.includes(own.label)) return
        if (rowCommandLabel(row) !== normalizeRowText(own.label)) return
        // This is exactly our jump row: stop the official setTarget(row) and
        // take the settings route instead of the shortcut recorder.
        event.preventDefault()
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
        else if (typeof event.stopPropagation === 'function') event.stopPropagation()
        openPluginSettingsFromShortcut(dialog)
      } catch (error) {
        debugShortcutOnce('click interception failed', error)
      }
    }

    /** @returns whether an element currently has a laid-out box. */
    function shortcutElementVisible(element) {
      try {
        if (typeof element.getClientRects === 'function') return element.getClientRects().length > 0
      } catch { /* treat unknown layout as visible */ }
      return true
    }

    /**
     * Locate the official Settings entry. DSH ships two shapes in the wild:
     * a direct `aria-haspopup="dialog"` sidebar button, and the account menu
     * wrapper used by 0.3.0-rc.3, where the sidebar's “更多 / 账号菜单” button
     * opens a `role="menu"` whose first menuitem is “设置” (plus its shortcut
     * keycaps). Both are official accessible buttons, not store internals.
     * @returns `{ kind: 'direct'|'menu', button }`, or null.
     */
    function findSettingsLauncher() {
      let candidates = []
      try {
        candidates = Array.from(document.querySelectorAll('button[aria-haspopup="dialog"]'))
      } catch {
        candidates = []
      }
      let fallback = null
      for (const button of candidates) {
        try {
          if (typeof button.closest === 'function' && button.closest('[data-shortcut-modal]') !== null) continue
          const label = normalizeRowText(button.getAttribute('aria-label') ?? button.getAttribute('title'))
          if (!SETTINGS_TRIGGER_LABELS.has(label)) continue
          if (fallback === null) fallback = { kind: 'direct', button }
          if (shortcutElementVisible(button)) return { kind: 'direct', button }
        } catch { /* try the next candidate */ }
      }
      if (fallback !== null) return fallback
      // The official sidebar settings slot: a direct launcher or a menu
      // wrapper rendered in its place by the account surface.
      let region = null
      try { region = document.querySelector('[data-slot="sidebar.settings"]') } catch { region = null }
      if (region !== null) {
        let regionButtons = []
        try { regionButtons = Array.from(region.querySelectorAll('button')) } catch { regionButtons = [] }
        const menu = regionButtons.find(button => button.getAttribute('aria-haspopup') === 'menu')
        const direct = regionButtons.find(button => button.getAttribute('aria-haspopup') === 'dialog')
        if (direct !== undefined && shortcutElementVisible(direct)) return { kind: 'direct', button: direct }
        if (menu !== undefined && shortcutElementVisible(menu)) return { kind: 'menu', button: menu }
        if (direct !== undefined) return { kind: 'direct', button: direct }
        if (menu !== undefined) return { kind: 'menu', button: menu }
      }
      // Last resort when the slot marker is absent: the account/apps menu
      // trigger, identified by its accessible label rather than its class.
      let menuButtons = []
      try { menuButtons = Array.from(document.querySelectorAll('button[aria-haspopup="menu"]')) } catch { menuButtons = [] }
      for (const button of menuButtons) {
        try {
          const label = normalizeRowText(button.getAttribute('aria-label'))
          if (!/^(账号菜单|账户菜单|Account menu|More|更多)$/i.test(label)) continue
          if (typeof button.closest === 'function' && button.closest('[data-shortcut-modal]') !== null) continue
          if (shortcutElementVisible(button)) return { kind: 'menu', button }
        } catch { /* next candidate */ }
      }
      return null
    }

    /**
     * Inside the open account menu, find its localized Settings item. The
     * button's text includes the shortcut keycaps after the label.
     * @returns the `role="menuitem"` button, or null.
     */
    function findSettingsMenuItem() {
      let items = []
      try { items = Array.from(document.querySelectorAll('[role="menuitem"]')) } catch { return null }
      for (const item of items) {
        try {
          const raw = typeof item.innerText === 'string' && item.innerText !== '' ? item.innerText : item.textContent
          const texts = [normalizeRowText(raw), normalizeRowText(item.getAttribute('aria-label'))]
          for (const text of texts) {
            for (const label of SETTINGS_TRIGGER_LABELS) {
              // Keycap spans may be separated by whitespace or concatenate
              // directly ("设置 Ctrl + Alt + ," / "设置Ctrl + Alt + ,").
              if (text.startsWith(label)) return item
            }
          }
        } catch { /* next item */ }
      }
      return null
    }

    /** Find this plugin's localized section in the official settings rail. */
    function findSettingsSectionButton(panel, label) {
      const wanted = normalizeRowText(label)
      if (wanted === '') return null
      let nav
      try {
        nav = panel.querySelector('nav')
        if (nav === null) return null
      } catch {
        return null
      }
      let buttons
      try {
        buttons = Array.from(nav.querySelectorAll('button'))
      } catch {
        return null
      }
      for (const button of buttons) {
        const text = normalizeRowText(button.textContent)
        const aria = normalizeRowText(button.getAttribute('aria-label'))
        if (text === wanted || aria === wanted) return button
      }
      return null
    }

    /** @returns the live visually hidden aria-live region (created on demand). */
    function shortcutLiveRegion() {
      if (shortcutLiveNode !== null && shortcutLiveNode.isConnected !== false) return shortcutLiveNode
      if (!shortcutDomReady()) return null
      let existing = null
      try { existing = document.querySelector(`[${SHORTCUT_LIVE_ATTR}]`) } catch { existing = null }
      if (existing !== null) {
        shortcutLiveNode = existing
        return existing
      }
      const node = document.createElement('div')
      node.setAttribute(SHORTCUT_LIVE_ATTR, '')
      node.setAttribute('role', 'status')
      node.setAttribute('aria-live', 'polite')
      node.setAttribute('aria-atomic', 'true')
      node.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0, 0, 0, 0);white-space:nowrap;border:0;'
      document.body.appendChild(node)
      shortcutLiveNode = node
      return node
    }

    /** Announce the degraded settings route (settings open, section unknown). */
    function announceShortcutFallback(sectionLabel) {
      const node = shortcutLiveRegion()
      if (node === null) return
      node.textContent = shortcutT !== null
        ? shortcutT('shortcuts.fallback', { section: normalizeRowText(sectionLabel) })
        : `已打开设置, 请查看「${normalizeRowText(sectionLabel)}」`
    }

    /** Empty the live region after a successful navigation. */
    function clearShortcutAnnouncement() {
      if (shortcutLiveNode !== null && shortcutLiveNode.textContent !== '') shortcutLiveNode.textContent = ''
    }

    /** Cancel pending rAF/observer/timeout work of an unfinished navigation. */
    function cancelShortcutNavigation() {
      const stop = shortcutNavigationStop
      shortcutNavigationStop = null
      if (stop !== null) {
        try { stop() } catch { /* already cleaned */ }
      }
    }

    /**
     * Close the reference through its own header button, open Settings through
     * its official trigger (or reuse an already open panel), then click this
     * plugin's localized nav entry. If that entry never appears: leave the
     * user on Settings and announce where to look via aria-live. No config or
     * official shortcut preference is ever written here.
     */
    function openPluginSettingsFromShortcut(dialog) {
      if (shortcutNavigationStop !== null) return
      let done = false
      let observer = null
      let timer = null
      let poll = null
      const finish = () => {
        if (done) return
        done = true
        if (observer !== null) {
          try { observer.disconnect() } catch { /* already disconnected */ }
          observer = null
        }
        if (timer !== null) {
          try {
            if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') window.clearTimeout(timer)
            else clearTimeout(timer)
          } catch { /* ignore */ }
          timer = null
        }
        if (poll !== null) {
          try {
            if (typeof window !== 'undefined' && typeof window.clearInterval === 'function') window.clearInterval(poll)
            else clearInterval(poll)
          } catch { /* ignore */ }
          poll = null
        }
        if (shortcutNavigationStop === finish) shortcutNavigationStop = null
      }
      shortcutNavigationStop = finish

      let closeButton = null
      try {
        const header = dialog.querySelector('header')
        closeButton = header === null ? null : header.querySelector('button')
      } catch { closeButton = null }
      if (closeButton === null) {
        debugShortcutOnce('official reference close button missing')
        finish()
        return
      }
      try { closeButton.click() } catch (error) {
        debugShortcutOnce('official reference close failed', error)
        finish()
        return
      }

      const sectionLabel = shortcutT === null ? 'Enter 换行' : shortcutT('nav')
      const settingsPanel = () => {
        try { return document.querySelector(SETTINGS_DIALOG_SELECTOR) } catch { return null }
      }
      const tryActivate = () => {
        const panel = settingsPanel()
        if (panel === null) return false
        const navButton = findSettingsSectionButton(panel, sectionLabel)
        if (navButton === null) return false
        finish()
        try {
          navButton.click()
          clearShortcutAnnouncement()
        } catch (error) {
          debugShortcutOnce('settings section activation failed', error)
          announceShortcutFallback(sectionLabel)
        }
        return true
      }
      // Opening Settings may take one step (direct launcher) or two (account
      // menu → its localized Settings menuitem). Both run through React's
      // normal click handlers; each step is attempted once.
      let requested = false
      let menuPending = false
      const advance = () => {
        if (tryActivate()) return true
        if (settingsPanel() !== null) return false
        if (!requested) {
          const existingItem = findSettingsMenuItem()
          if (existingItem !== null) {
            requested = true
            try { existingItem.click() } catch (error) { debugShortcutOnce('settings menu item click failed', error) }
            return tryActivate()
          }
          const launcher = findSettingsLauncher()
          if (launcher === null) {
            debugShortcutOnce('settings launcher missing')
            return false
          }
          requested = true
          menuPending = launcher.kind === 'menu'
          try { launcher.button.click() } catch (error) {
            debugShortcutOnce('settings launcher click failed', error)
            return false
          }
          if (!menuPending) return tryActivate()
        }
        if (menuPending) {
          const item = findSettingsMenuItem()
          if (item !== null) {
            menuPending = false
            try { item.click() } catch (error) {
              debugShortcutOnce('settings menu item click failed', error)
              return false
            }
            return tryActivate()
          }
        }
        return tryActivate()
      }
      if (advance()) return

      const check = () => {
        if (done) return
        try { advance() } catch (error) { debugShortcutOnce('settings panel check failed', error) }
      }
      const onTimeout = () => {
        if (done) return
        timer = null
        try {
          if (advance()) return
          if (settingsPanel() !== null) announceShortcutFallback(sectionLabel)
        } catch (error) {
          debugShortcutOnce('settings panel timeout failed', error)
        }
        finish()
      }
      const schedule = (fn, ms) => (typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout(fn, ms) : setTimeout(fn, ms))
      const Observer = typeof window !== 'undefined' ? window.MutationObserver : undefined
      if (typeof Observer === 'function' && shortcutDomReady()) {
        try {
          observer = new Observer(check)
          observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['aria-current', 'data-shortcut-modal'],
          })
        } catch (error) {
          debugShortcutOnce('settings panel observer failed', error)
          observer = null
        }
      }
      if (observer === null) {
        // Synthetic / observer-less hosts still get the same bounded wait.
        const tick = () => {
          if (done) return
          check()
        }
        poll = (typeof window !== 'undefined' && typeof window.setInterval === 'function'
          ? window.setInterval(tick, 30) : setInterval(tick, 30))
      }
      timer = schedule(onTimeout, SETTINGS_NAV_TIMEOUT_MS)
    }

    /** Full teardown for HMR / plugin disposal. */
    function teardownShortcutReference() {
      cancelShortcutNavigation()
      detachShortcutService()
      disableShortcutSurface()
      shortcutT = null
    }

    // --- diagnostics --------------------------------------------------------

    /**
     * The live state of the plugin, for the console API and the Settings page.
     * @returns a JSON-friendly snapshot.
     */
    function getStatus() {
      const composers = document.querySelectorAll(COMPOSER_SELECTOR).length
      const host = hostState()
      syncComputedLibrary()
      return {
        plugin: PLUGIN_NAME,
        version: VERSION,
        preset,
        // `bindings` keeps the model's shape (three actions) — it is not a
        // compatibility shim; the new fields sit next to it.
        bindings: { ...bindings },
        disabled: { ...disabled },
        extras: {
          enter: [...extras.enter],
          ctrlEnter: [...extras.ctrlEnter],
          shiftEnter: [...extras.shiftEnter],
        },
        busyEnter: readBusyEnter() ?? 'unknown',
        anchor: anchorWarningShown ? 'missing' : composers > 0 || sawComposer ? 'found' : 'unknown',
        composers,
        lastKey,
        menuBlocks,
        host,
        hostRevision,
        schemes: {
          status: schemesLocalMode ? 'local' : schemesHostMode === 'host' ? 'host'
            : hostStatus === 'loading' ? 'loading' : schemesParseError !== null ? 'invalid' : 'unavailable',
          count: schemesPinned.length,
          matching: [...schemeMatches],
          writable: schemesWritable(),
          pending: schemesPendingOps > 0,
          unknown: schemesUnknown !== null,
          apply: schemesApplyNotice === null ? null : {
            id: schemesApplyNotice.id,
            pending: schemesApplyNotice.pending === true,
            accepted: schemesApplyNotice.accepted === true,
            sync: schemesApplyNotice.syncState,
          },
        },
        language: {
          preference: languagePreference,
          resolved: activeLanguage(),
          system: systemLanguage(),
        },
        storage: host === 'synced' ? 'host' : storageFailed ? 'volatile' : 'local',
        sideChat: {
          present: sideChatNamespace !== null || sideChatUnsupported,
          mode: sideChatMode,
          follow: sideChatFollow,
          namespaces: sideChatNamespaces,
          unsupported: sideChatUnsupported,
          sync: sideChatConflict ? 'conflict' : sideChatRejected ? 'rejected' : sideChatFollow ? 'on' : 'off',
        },
      }
    }

    /**
     * @returns a copy of the live configuration (the three parts, detached).
     */
    function getBindings() {
      return {
        bindings: { ...bindings },
        disabled: { ...disabled },
        extras: {
          enter: [...extras.enter],
          ctrlEnter: [...extras.ctrlEnter],
          shiftEnter: [...extras.shiftEnter],
        },
      }
    }

    /**
     * @returns the status snapshot as pretty-printed JSON (for bug reports).
     */
    function inspect() {
      return JSON.stringify(getStatus(), null, 2)
    }

    /** The object installed on `window` while the plugin is applied. */
    const DIAGNOSTICS = { version: VERSION, getStatus, getBindings, inspect }

    // --- settings page ------------------------------------------------------

    /** Locale namespace owned by this plugin (settings copy only). */
    const NS = 'composer-enter-newline'

    const DICT = {
      zh: {
        'nav': 'Enter 换行',
        'page.title': 'Enter 换行',
        'project.info': '项目信息',
        'project.github': 'GitHub',
        'project.githubLink': '打开 GitHub 仓库',
        'project.npm': 'npm',
        'project.npmLink': '打开 npm 软件包页面',
        'project.changelog': '变更日志',
        'project.reveal': '在文件夹显示',
        'changelog.reason.loading': '正在读取变更日志的位置…',
        'changelog.reason.missing': '当前安装中未找到 CHANGELOG.md, 无法打开或定位变更日志',
        'changelog.reason.hostUnavailable': 'Host 未提供变更日志位置查询, 无法打开或定位变更日志',
        'changelog.reason.hostOffline': '无法连接 Host 读取变更日志位置, 请确认 Host 正在运行',
        'changelog.reason.previewUnavailable': '当前 DSH 未提供官方文件预览, 无法打开变更日志',
        'changelog.reason.noSession': '当前没有已挂载的会话, 无法打开官方文件预览',
        'changelog.reason.closeUnavailable': '当前设置页无法在打开预览后收起, 无法打开变更日志',
        'changelog.reason.desktopMissing': '当前 DSH 版本不提供桌面文件定位能力, 无法在文件夹显示',
        'changelog.reason.desktopChecking': '正在检查桌面文件定位能力…',
        'changelog.reason.desktopUnsupported': '当前 Host 桌面不支持在文件资源管理器中显示文件',
        'changelog.reason.desktopUnreachable': '无法确认 Host 的桌面文件定位能力, 请稍后重试',
        'changelog.previewFailed': '无法打开官方文件预览, 请确认 DSH 的预览与读取服务可用',
        'changelog.closeFailed': '预览已请求打开, 但设置面板无法收起; 请手动关闭设置查看',
        'changelog.revealFailed': '无法在文件夹显示, 请确认文件存在且 Host 仍在线后重试',
        'changelog.revealing': '正在打开文件夹…',
        'action.newline': '换行',
        'action.steer': '插话发送',
        'action.queue': '排队发送',
        'select.aria': '{key} 按键行为',
        'preset.title': '按键方案',
        'preset.dsh': '默认配置',
        'preset.dsh.desc': '热关闭插件, 恢复当前DSH设置',
        'preset.plugin': '插件配置',
        'preset.plugin.desc': '用户自定义配置, 可在下方逐键调整',
        'status.plugin': '当前生效: {map}',
        'status.dsh': '当前生效: Enter = {enter} · Ctrl/Cmd+Enter = {ctrl} · Shift+Enter = 换行',
        'status.draft': '未保存: {map} (保存后生效)',
        'status.none': '(没有可用按键)',
        'anchor.found': '输入框锚点: 已检测到',
        'anchor.missing': '输入框锚点: 未检测到 (DSH 可能改版, 详见控制台)',
        'anchor.unknown': '输入框锚点: 尚未检测到 (打开一个会话后回到此页可复查)',
        'sideChat.title': '侧边对话 (dsh-better-sidebar)',
        'sideChat.missing': '未检测到 dsh-better-sidebar: 安装并启用它之后, 这里会显示侧边对话的发送键',
        'sideChat.loading': '正在读取侧边栏设置...',
        'sideChat.unsupported': 'dsh-better-sidebar 0.34+ 已改用官方侧边对话 (Host composer), 不再提供独立的发送键设置; 本插件的按键映射会直接作用于它的输入框',
        'sideChat.mode.enter': '侧边对话发送键: Enter 发送 · Shift+Enter 换行',
        'sideChat.mode.modEnter': '侧边对话发送键: Ctrl/Cmd+Enter 发送 · Enter 与 Shift+Enter 换行',
        'sideChat.follow': '跟随本插件的映射',
        'sideChat.limit': '当前版本的侧边栏插件只支持「发送 / 换行」两态, 因此不会修改 Shift+Enter 的行为',
        'sideChat.synced': '已同步',
        'sideChat.rejected': '侧边栏拒绝了这次写入, 它仍保持原值; 下次保存时会重试',
        'sideChat.conflict': '侧边栏里被手动改成了别的模式, 跟随已自动关闭',
        'diagnostics.copy': '复制诊断',
        'shortcuts.title': '换行设置 (Enter-Newline)',
        'shortcuts.disabled': '已停用 (不换行、不发送)',
        'shortcuts.fallback': '已打开设置, 请查看「{section}」',
        'shortcuts.jump': '点击跳转到插件设置页',
        'storage.volatile': '浏览器存储不可用: 当前设置只在本次会话生效',
        'storage.host': '配置已同步到 Host 设置文档: 同一 profile 的桌面端与浏览器共用这一份',
        'storage.localOnly': '仅本浏览器: Host 设置不可用, 配置保存在这台浏览器的本地存储里',
        'storage.hostWaiting': '正在读取 Host 设置, 暂时使用这台浏览器的本地配置',
        'storage.hostRejected': 'Host 未接受写入: 改动只保存在本浏览器, 可以再保存一次重试',
        'storage.hostOffline': '连不上 Host 设置: 改动只保存在本浏览器, 恢复后会随下一次保存写入',
        'io.title': '导出 / 导入',
        'io.export': '导出',
        'io.copy': '复制',
        'io.import': '导入',
        'io.copied': '已复制',
        'io.copyFailed': '复制失败, 请手动全选复制',
        'io.imported': '已导入',
        'io.badJson': 'JSON 解析失败, 请检查粘贴内容',
        'io.badShape': '这不是本插件导出的配置: 需要 preset / bindings / disabled / extras 四个字段, 且类型正确',
        'io.badChord': '配置里的某个组合键不合法, 已拒绝导入',
        'button.save': '保存',
        'button.restoreDefault': '恢复插件预设',
        'button.discard': '放弃',
        'status.saved': '已保存',
        'language.title': '界面语言',
        'language.system': '跟随系统',
        'language.hint': '跟随系统时, 系统语言为中文则显示中文, 其他情况显示英文',
        'error.noNewline': '至少要有一个按键用于换行, 否则草稿无法换行',
        'error.allNewline': '所有可用按键都设为换行, 将无法用键盘发送草稿',
        'error.action': '有按键的动作无效, 请重新选择',
        'error.reserved': '{chord} 会先被浏览器或系统处理, 插件拦不住, 请换一个组合',
        'error.printable': '{chord} 没有修饰键, 会吃掉正常输入, 请加上 Ctrl 或 Alt',
        'error.escape': 'Esc 用于取消录制和取消待发送, 不能绑定',
        'error.conflict': '{row} 已经用了这个组合键',
        'error.dshConflict': '与 DSH 快捷键冲突: {chord} — {label}',
        'error.duplicate': '这个组合键在配置里出现了不止一次',
        'warn.altgr': 'Windows 上 Ctrl+Alt 等于 AltGr, 这个组合在部分键盘布局会打出字符',
        'chord.disable': '停用',
        'chord.disableAria': '在输入框内停用 {key}',
        'chord.record': '录制',
        'chord.recording': '请按键… (Esc 取消)',
        'chord.remove': '移除 {chord}',
        'row.enter': 'Enter',
        'row.ctrlEnter': 'Ctrl/Cmd+Enter',
        'row.shiftEnter': 'Shift+Enter',
        'schemes.title': '键位方案库',
        'schemes.count': '已保存 {count} / {max}',
        'schemes.saveAs': '另存当前配置',
        'schemes.localTrial': '改用本机方案库',
        'schemes.nameLabel': '方案名称',
        'schemes.namePlaceholder': '给这套键位起个名字',
        'schemes.nameCount': '{count} / {max} 个字符',
        'schemes.confirmSave': '保存方案',
        'schemes.rename': '重命名',
        'schemes.confirmRename': '保存名称',
        'schemes.overwrite': '覆盖',
        'schemes.delete': '删除',
        'schemes.cancel': '取消',
        'schemes.apply': '应用',
        'schemes.applying': '正在应用…',
        'schemes.applied': '已应用',
        'schemes.appliedLocal': '已在本机应用「{name}」, 但 Host 尚未确认. 当前仅本机生效, 稍后会自动重试同步',
        'schemes.appliedLocalPending': '已在本机应用「{name}」, 当前仅本机生效; Host 确认前不会修改方案库',
        'schemes.scope.current': '当前生效配置',
        'schemes.scope.manual': '按当前未保存草稿的值',
        'schemes.scope.label': '覆盖内容来源',
        'schemes.scope.hint': '覆盖只会修改这套已保存的方案, 不会改变当前生效配置',
        'schemes.currentTag': '当前匹配',
        'schemes.aria.region': '键位方案库',
        'schemes.aria.item': '方案: {name}',
        'schemes.aria.actions': '对「{name}」的操作',
        'schemes.aria.summary': '「{name}」的键位摘要',
        'schemes.state.loading': '正在读取 Host 方案库…',
        'schemes.state.unavailable': '当前 Host 尚未提供方案库, 或尚未就绪. 原有键位保存不受影响',
        'schemes.state.local': '本机模式: 方案只保存在这个浏览器里, 尚未同步到 Host; 其他窗口和桌面端看不到',
        'schemes.state.invalid': 'Host 中的方案库无法识别, 已按只读处理; 当前键位不受影响',
        'schemes.state.readOnly': '当前 DSH 的 Host 暂时无法保存方案库, 原有键位保存不受影响',
        'schemes.state.full': '已保存 8 套方案. 删除一套后才能再另存',
        'schemes.state.pending': '正在保存方案库…',
        'schemes.state.unknown': '上次写入可能已到达 Host, 无法确认结果. 为了避免重复修改, 方案库已暂停提交; 请重新连接或重新打开设置读取 Host 状态',
        'schemes.state.localStorageFailed': '浏览器本地存储不可用, 无法保存这套本机方案',
        'schemes.state.stale': '方案库已发生变化, 请查看最新列表后再操作',
        'schemes.state.rejected': 'Host 拒绝了这次方案库修改, 已显示最新状态; 可以确认后重试',
        'schemes.state.hostUnavailable': 'Host 尚未就绪, 方案库暂时只读',
        'schemes.state.unsupported': '当前 Host 不支持方案库',
        'schemes.state.unknownPending': '上次写入结果尚未确认, 请重载后再试',
        'schemes.state.notFound': '这套方案已不存在, 列表已更新',
        'schemes.error.empty': '名称不能为空',
        'schemes.error.tooLong': '名称最多 24 个字符',
        'schemes.error.invalid': '名称必须是文本',
        'schemes.error.duplicate': '已有同名方案, 请换一个名称',
        'schemes.error.full': '最多保存 8 套方案, 请先删除一套',
        'schemes.error.id': '无法生成方案标识, 请重试',
        'schemes.error.unavailable': '安全随机数不可用, 无法新建方案标识',
        'schemes.error.doc': '当前配置不是可保存的合法键位文档',
        'schemes.error.saveDraft': '请先点击「保存」, 让当前草稿成为生效配置, 再另存为方案',
        'schemes.confirm.applyTitle': '应用「{name}」并替换未保存的编辑？',
        'schemes.confirm.applyBody': '当前还有未保存的手工键位编辑. 应用这套方案后, 当前生效键位和手工草稿都会更新为「{name}」的内容, 未保存的编辑将丢失',
        'schemes.confirm.applyLocalNote': 'Host 尚未确认这套方案; 应用只在本机生效',
        'schemes.confirm.overwriteTitle': '覆盖「{name}」？',
        'schemes.confirm.overwriteBody': '将用{source}的内容替换这套方案已保存的键位. 方案名称和位置保留, 当前生效配置不变',
        'schemes.scope.currentText': '当前生效配置',
        'schemes.scope.manualText': '当前未保存草稿',
        'schemes.confirm.deleteTitle': '删除「{name}」？',
        'schemes.confirm.deleteBody': '只删除这套已保存的方案; 如果它是当前匹配, 当前生效键位不会改变',
        'schemes.confirm.discardDraft': '丢弃未保存草稿',
        'schemes.confirm.ok': '确认',
        'schemes.confirm.overwriteOk': '确认覆盖',
        'schemes.status.renamed': '方案名称已保存',
        'schemes.status.deleted': '方案已删除',
        'schemes.status.overwritten': '方案内容已覆盖',
        'schemes.status.hostConfirmed': '已应用「{name}」, Host 已确认',
        'schemes.status.externalDraft': '当前生效配置已由其他窗口更新; 本页还有未保存的手工草稿',
        'schemes.confirm.applyOk': '应用并替换',
        'schemes.confirm.deleteOk': '删除',
        'schemes.summary.title': '键位摘要',
        'schemes.summary.off': '热关闭插件: 交回 DSH 默认设置',
        'schemes.summary.presetPlugin': '启用插件预设',
        'schemes.summary.presetDsh': '同事预设 dsh (热关闭)',
        'schemes.summary.rawTitle': '完整键位',
        'schemes.summary.rawLine': 'Enter: {enter} · Ctrl/Cmd+Enter: {ctrl} · Shift+Enter: {shift}',
        'schemes.summary.origDisabled': '已停用',
        'schemes.summary.extras': '等价键: {list}',
        'schemes.summary.noExtras': '无等价键',
        'schemes.local.corrupt': '本机保存的方案库无法识别, 已忽略',
        'schemes.local.reset': '清空损坏的本机方案库',
        'schemes.tag.local': '本机模式',
        'schemes.tag.host': 'Host 共享',
      },
      en: {
        'nav': 'Enter newline',
        'page.title': 'Enter newline',
        'project.info': 'Project information',
        'project.github': 'GitHub',
        'project.githubLink': 'Open the GitHub repository',
        'project.npm': 'npm',
        'project.npmLink': 'Open the npm package page',
        'project.changelog': 'Changelog',
        'project.reveal': 'Show in folder',
        'changelog.reason.loading': 'Locating the changelog…',
        'changelog.reason.missing': 'CHANGELOG.md was not found in this installation, so the changelog cannot be opened or located.',
        'changelog.reason.hostUnavailable': 'The Host does not provide the changelog location, so the changelog cannot be opened or located.',
        'changelog.reason.hostOffline': 'Could not reach the Host to locate the changelog. Check that the Host is running.',
        'changelog.reason.previewUnavailable': 'This DSH version does not provide the official file preview, so the changelog cannot be opened.',
        'changelog.reason.noSession': 'No session is mounted, so the official file preview cannot be opened.',
        'changelog.reason.closeUnavailable': 'This settings page cannot close to show the preview, so the changelog cannot be opened.',
        'changelog.reason.desktopMissing': 'This DSH version does not provide desktop file location, so the file cannot be shown in its folder.',
        'changelog.reason.desktopChecking': 'Checking desktop file location…',
        'changelog.reason.desktopUnsupported': 'The Host desktop cannot show files in its file manager.',
        'changelog.reason.desktopUnreachable': 'Could not confirm the Host desktop file location capability. Try again shortly.',
        'changelog.previewFailed': 'Could not open the official file preview. Check that DSH preview and file-read services are available.',
        'changelog.closeFailed': 'The preview was requested, but the settings panel could not close; close settings manually to view it.',
        'changelog.revealFailed': 'Could not show the file in its folder. Check that the file exists and the Host is still connected, then try again.',
        'changelog.revealing': 'Opening the folder…',
        'action.newline': 'Line break',
        'action.steer': 'Steer',
        'action.queue': 'Queue',
        'select.aria': '{key} behavior',
        'preset.title': 'Key scheme',
        'preset.dsh': 'Default configuration',
        'preset.dsh.desc': 'Disables the plugin on the spot and restores the current DSH settings',
        'preset.plugin': 'Plugin configuration',
        'preset.plugin.desc': 'User-defined configuration; adjust each key below',
        'status.plugin': 'Active: {map}',
        'status.dsh': 'Active: Enter = {enter} · Ctrl/Cmd+Enter = {ctrl} · Shift+Enter = line break',
        'status.draft': 'Unsaved: {map} (applies after saving)',
        'status.none': '(no keys)',
        'anchor.found': 'Composer anchor: detected',
        'anchor.missing': 'Composer anchor: not detected (DSH may have changed; see the console)',
        'anchor.unknown': 'Composer anchor: not detected yet (open a session and revisit this page)',
        'sideChat.title': 'Side chat (dsh-better-sidebar)',
        'sideChat.missing': 'dsh-better-sidebar was not found; install and enable it to see its submit key here.',
        'sideChat.loading': 'Reading the side card settings…',
        'sideChat.unsupported': 'dsh-better-sidebar 0.34+ now uses the official side chat on DSH\'s host composer and no longer has its own submit-key setting; this plugin\'s key map applies to that composer directly.',
        'sideChat.mode.enter': 'Side-chat submit key: Enter sends · Shift+Enter breaks the line',
        'sideChat.mode.modEnter': 'Side-chat submit key: Ctrl/Cmd+Enter sends · Enter and Shift+Enter break the line',
        'sideChat.follow': 'Follow this plugin\'s mapping',
        'sideChat.limit': 'The side card supports only send / line break in this version, so Shift+Enter keeps its behavior.',
        'sideChat.synced': 'Synced',
        'sideChat.rejected': 'The side card refused the write and keeps its value; the next save retries.',
        'sideChat.conflict': 'The side card holds another mode you picked there; following was turned off.',
        'diagnostics.copy': 'Copy diagnostics',
        'shortcuts.title': 'Enter newline settings (Enter-Newline)',
        'shortcuts.disabled': 'Off (no line break, no send)',
        'shortcuts.fallback': 'Settings opened; select "{section}".',
        'shortcuts.jump': 'Click to open plugin settings',
        'storage.volatile': 'Browser storage is unavailable; this setting only lasts for this session.',
        'storage.host': 'Synced to the Host settings document: the desktop app and every browser on this profile share it.',
        'storage.localOnly': 'This browser only: Host settings are unavailable, so the configuration stays in local storage.',
        'storage.hostWaiting': 'Reading the Host settings; this browser\'s local configuration applies until they arrive.',
        'storage.hostRejected': 'The Host refused the write; the change is only saved in this browser. Save again to retry.',
        'storage.hostOffline': 'The Host settings service is unreachable; the change is only saved in this browser and is written on the next save.',
        'io.title': 'Export / import',
        'io.export': 'Export',
        'io.copy': 'Copy',
        'io.import': 'Import',
        'io.copied': 'Copied',
        'io.copyFailed': 'Copy failed; select the text and copy it manually',
        'io.imported': 'Imported',
        'io.badJson': 'Could not parse the JSON; check what you pasted.',
        'io.badShape': 'This is not a configuration exported by this plugin: it needs exactly preset / bindings / disabled / extras, with the right types.',
        'io.badChord': 'A recorded chord in this configuration is not legal; the import was refused.',
        'button.save': 'Save',
        'button.restoreDefault': 'Restore plugin default',
        'button.discard': 'Discard',
        'status.saved': 'Saved',
        'language.title': 'Interface language',
        'language.system': 'Follow system',
        'language.hint': 'When following the system, the plugin uses Chinese if the system language is Chinese, and English otherwise.',
        'error.noNewline': 'At least one key must insert a line break, or the draft can never break a line.',
        'error.allNewline': 'Every available key inserts a line break, so the draft could never be sent from the keyboard.',
        'error.action': 'One key has an invalid action; pick an action again.',
        'error.reserved': '{chord} belongs to the browser or the system, so the plugin can never see it. Pick another chord.',
        'error.printable': '{chord} has no modifier and would eat real typing. Add Ctrl or Alt.',
        'error.escape': 'Esc cancels recording and a deferred send, so it cannot be bound.',
        'error.conflict': '{row} already uses this chord.',
        'error.dshConflict': 'Conflicts with a DSH shortcut: {chord} — {label}',
        'error.duplicate': 'This chord appears more than once in the configuration.',
        'warn.altgr': 'On Windows Ctrl+Alt is AltGr; on some layouts this chord types a character instead.',
        'chord.disable': 'Off',
        'chord.disableAria': 'Turn {key} off inside the composer',
        'chord.record': 'Record',
        'chord.recording': 'Press a chord… (Esc cancels)',
        'chord.remove': 'Remove {chord}',
        'row.enter': 'Enter',
        'row.ctrlEnter': 'Ctrl/Cmd+Enter',
        'row.shiftEnter': 'Shift+Enter',
        'schemes.title': 'Key scheme library',
        'schemes.count': 'Saved {count} / {max}',
        'schemes.saveAs': 'Save current as',
        'schemes.localTrial': 'Use a local scheme library',
        'schemes.nameLabel': 'Scheme name',
        'schemes.namePlaceholder': 'Name this key scheme',
        'schemes.nameCount': '{count} / {max} characters',
        'schemes.confirmSave': 'Save scheme',
        'schemes.rename': 'Rename',
        'schemes.confirmRename': 'Save name',
        'schemes.overwrite': 'Overwrite',
        'schemes.delete': 'Delete',
        'schemes.cancel': 'Cancel',
        'schemes.apply': 'Apply',
        'schemes.applying': 'Applying…',
        'schemes.applied': 'Applied',
        'schemes.appliedLocal': 'Applied "{name}" on this device, but the Host has not confirmed it yet. It is local-only for now and will sync again later.',
        'schemes.appliedLocalPending': 'Applied "{name}" on this device only; the scheme library stays unchanged until the Host confirms.',
        'schemes.scope.current': 'the currently active configuration',
        'schemes.scope.manual': 'the current unsaved draft',
        'schemes.scope.label': 'Overwrite with',
        'schemes.scope.hint': 'Overwriting only changes this saved scheme; the active configuration stays as it is.',
        'schemes.currentTag': 'Currently matches',
        'schemes.aria.region': 'Key scheme library',
        'schemes.aria.item': 'Scheme: {name}',
        'schemes.aria.actions': 'Actions for "{name}"',
        'schemes.aria.summary': 'Key summary for "{name}"',
        'schemes.state.loading': 'Reading the Host scheme library…',
        'schemes.state.unavailable': 'This Host does not provide a scheme library yet, or it is not ready. Saving the keymap is not affected.',
        'schemes.state.local': 'Local mode: schemes live only in this browser and have not been synced to the Host; other windows and the desktop app cannot see them.',
        'schemes.state.invalid': 'The scheme library in the Host cannot be recognized and is shown read-only; the active keymap is not affected.',
        'schemes.state.readOnly': 'This DSH Host cannot save the scheme library right now; the ordinary keymap save is not affected.',
        'schemes.state.full': '8 schemes are saved. Delete one before saving another.',
        'schemes.state.pending': 'Saving the scheme library…',
        'schemes.state.unknown': 'The last write may have reached the Host, and its result cannot be confirmed. The library is paused to avoid duplicate changes; reconnect or reopen settings to read the Host state.',
        'schemes.state.localStorageFailed': 'Browser local storage is unavailable, so this local scheme could not be saved.',
        'schemes.state.stale': 'The scheme library has changed; review the latest list before acting.',
        'schemes.state.rejected': 'The Host refused this library change and the latest state is shown; review it before trying again.',
        'schemes.state.hostUnavailable': 'The Host is not ready; the scheme library is read-only for now.',
        'schemes.state.unsupported': 'This Host does not support the scheme library.',
        'schemes.state.unknownPending': 'The previous write is still unconfirmed; reload before trying again.',
        'schemes.state.notFound': 'That scheme no longer exists; the list has been refreshed.',
        'schemes.error.empty': 'A name is required.',
        'schemes.error.tooLong': 'Names can be at most 24 characters.',
        'schemes.error.invalid': 'The name must be text.',
        'schemes.error.duplicate': 'A scheme with that name already exists; choose another name.',
        'schemes.error.full': 'Up to 8 schemes can be saved; delete one first.',
        'schemes.error.id': 'Could not generate a scheme id; try again.',
        'schemes.error.unavailable': 'A secure random source is unavailable, so a new scheme id cannot be created.',
        'schemes.error.doc': 'The current configuration is not a valid document to save.',
        'schemes.error.saveDraft': 'Click Save first so the draft becomes the active configuration, then save it as a scheme.',
        'schemes.confirm.applyTitle': 'Apply "{name}" and replace the unsaved edits?',
        'schemes.confirm.applyBody': 'There are unsaved manual key edits. Applying this scheme updates the active keymap and the manual draft to "{name}"; the unsaved edits will be lost.',
        'schemes.confirm.applyLocalNote': 'The Host has not confirmed this scheme yet; applying it takes effect on this device only.',
        'schemes.confirm.overwriteTitle': 'Overwrite "{name}"?',
        'schemes.confirm.overwriteBody': 'The saved keys of this scheme will be replaced with {source}. Its name and position stay, and the active configuration does not change.',
        'schemes.scope.currentText': 'the active configuration',
        'schemes.scope.manualText': 'the current unsaved draft',
        'schemes.confirm.deleteTitle': 'Delete "{name}"?',
        'schemes.confirm.deleteBody': 'Only this saved scheme is removed; if it is the current match, the active keymap stays unchanged.',
        'schemes.confirm.discardDraft': 'Discard unsaved draft',
        'schemes.confirm.ok': 'Confirm',
        'schemes.confirm.overwriteOk': 'Overwrite',
        'schemes.status.renamed': 'Scheme name saved',
        'schemes.status.deleted': 'Scheme deleted',
        'schemes.status.overwritten': 'Scheme contents overwritten',
        'schemes.status.hostConfirmed': 'Applied "{name}"; the Host confirmed it.',
        'schemes.status.externalDraft': 'The active configuration was updated by another window; this page still has an unsaved manual draft.',
        'schemes.confirm.applyOk': 'Apply and replace',
        'schemes.confirm.deleteOk': 'Delete',
        'schemes.summary.title': 'Key summary',
        'schemes.summary.off': 'Hot-disables the plugin: hands every key back to DSH defaults',
        'schemes.summary.presetPlugin': 'Plugin preset enabled',
        'schemes.summary.presetDsh': 'Preset dsh (hot-disabled)',
        'schemes.summary.rawTitle': 'Full keymap',
        'schemes.summary.rawLine': 'Enter: {enter} · Ctrl/Cmd+Enter: {ctrl} · Shift+Enter: {shift}',
        'schemes.summary.origDisabled': 'Off',
        'schemes.summary.extras': 'Extra keys: {list}',
        'schemes.summary.noExtras': 'No extra keys',
        'schemes.local.corrupt': 'The locally saved scheme library cannot be recognized and was ignored.',
        'schemes.local.reset': 'Clear the damaged local library',
        'schemes.tag.local': 'Local mode',
        'schemes.tag.host': 'Shared via Host',
      },
    }

    /**
     * Re-publish this plugin's unchanged dictionaries. The official locale
     * service advances its revision on registration, which lets the settings
     * navigation recompute this plugin's label while the rest of DSH keeps
     * its own active language.
     */
    let reregisterLocaleDictionaries = null

    /**
     * Translate one key using this plugin's own language preference. The
     * official namespace dictionaries stay registered for DSH, but explicit
     * Chinese/English choices must be independent of the host's UI language.
     * @param key - dictionary key.
     * @param params - optional `{name}` interpolation values.
     * @returns the localized string, falling back to English.
     */
    function translate(key, params) {
      const dictionary = DICT[activeLanguage()] ?? DICT.en
      const template = dictionary[key] ?? DICT.en[key] ?? key
      if (params === null || params === undefined) return template
      return template.replace(/\{(\w+)\}/g, (match, name) =>
        (params[name] === undefined ? match : String(params[name])))
    }

    /**
     * Refresh every surface that caches localized text: the slot renderer
     * (via the locale revision), the official shortcut jump label and its
     * read-only summary. The settings page itself re-renders via notifyPage.
     */
    function refreshLanguageSurface() {
      if (reregisterLocaleDictionaries !== null) {
        try {
          reregisterLocaleDictionaries()
        } catch (error) {
          console.debug(LOG, 'interface language refresh failed', error)
        }
      }
      if (shortcutT !== null) {
        // The shortcut registry snapshots label() when a command registers,
        // so re-register this one command to publish its new localized label.
        if (jumpCommandRegistered) removeJumpCommand()
        configureShortcutSurface()
      }
    }

    /**
     * Choose the plugin's interface language. The preference applies and is
     * cached immediately, then follows the same coalesced Host write path as
     * the keymap. Export/import documents deliberately do not include it.
     * @param next - 'system' | 'zh' | 'en'.
     */
    function setLanguagePreference(next) {
      const normalized = normalizeLanguagePreference(next)
      if (normalized === languagePreference) return
      const previousActive = activeLanguage()
      languagePreference = normalized
      persist(LANGUAGE_KEY, normalized)
      if (previousActive !== activeLanguage()) refreshLanguageSurface()
      scheduleLanguageHostWrite()
      notifyPage()
    }

    /** Re-resolve "follow system" when the browser reports a language change. */
    function onSystemLanguageChange() {
      if (languagePreference !== DEFAULT_LANGUAGE) return
      refreshLanguageSurface()
      notifyPage()
    }

    /** Gestures in display order, with the option list every row shares. */
    const ACTION_OPTIONS = [
      { value: 'newline', key: 'action.newline' },
      { value: 'steer', key: 'action.steer' },
      { value: 'queue', key: 'action.queue' },
    ]

    /** Page chrome mirrors the host settings pages, using host theme tokens. */
    const STYLE = {
      page: {
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        paddingTop: '4px',
      },
      pageTitle: {
        margin: '0',
        fontSize: '18px',
        fontWeight: '600',
        lineHeight: '26px',
        color: 'var(--dsw-alias-label-primary)',
        flex: 'none',
        whiteSpace: 'nowrap',
      },
      pageHeader: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      headerRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        columnGap: '12px',
        rowGap: '8px',
      },
      projectGroup: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        flexWrap: 'wrap',
        gap: '6px 8px',
        marginLeft: 'auto',
        minWidth: 0,
        flex: '0 1 auto',
      },
      projectCapsule: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '4px',
        flex: 'none',
        height: '24px',
        padding: '0 8px',
        boxSizing: 'border-box',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-secondary)',
        fontFamily: 'inherit',
        fontSize: '12px',
        fontWeight: 400,
        lineHeight: '18px',
        textDecoration: 'none',
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        outline: 'none',
      },
      projectCapsuleHot: {
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-interactive-bg-hover)',
      },
      projectCapsuleFocus: {
        outline: '1.5px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))',
        outlineOffset: '1px',
      },
      projectSegmented: {
        display: 'inline-flex',
        alignItems: 'stretch',
        flex: 'none',
        height: '24px',
        boxSizing: 'border-box',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
      },
      projectSegment: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '4px',
        flex: 'none',
        height: '100%',
        margin: '0',
        padding: '0 8px',
        boxSizing: 'border-box',
        border: 'none',
        borderRadius: '0',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        fontFamily: 'inherit',
        fontSize: '12px',
        fontWeight: 400,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        outline: 'none',
      },
      projectSegmentReveal: {
        padding: '0 7px',
        borderLeft: '0.5px solid var(--dsw-alias-border-l2)',
      },
      projectSegmentHot: {
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-interactive-bg-hover)',
      },
      projectSegmentFocus: {
        outline: '1.5px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))',
        outlineOffset: '-2px',
      },
      projectSegmentDisabled: {
        color: 'var(--dsw-alias-label-tertiary)',
        background: 'transparent',
        cursor: 'default',
      },
      projectVersion: {
        flex: 'none',
        margin: '0',
        fontSize: '13px',
        fontWeight: 400,
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-tertiary)',
        whiteSpace: 'nowrap',
      },
      projectIcon: {
        display: 'block',
        flex: 'none',
      },
      projectNotice: {
        margin: '0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
        textAlign: 'right',
        overflowWrap: 'anywhere',
      },
      projectAlert: {
        margin: '0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-error-primary)',
        textAlign: 'right',
        overflowWrap: 'anywhere',
      },
      projectHint: {
        position: 'fixed',
        zIndex: 1200,
        display: 'block',
        boxSizing: 'border-box',
        width: 'max-content',
        maxWidth: 'min(50vw, calc(100vw - 24px))',
        padding: '3px 7px',
        borderRadius: 'var(--dsw-radius-sm)',
        background: 'var(--dsw-alias-tooltip-bg)',
        color: 'var(--dsw-alias-tooltip-label)',
        fontSize: '13px',
        lineHeight: '20px',
        whiteSpace: 'nowrap',
        pointerEvents: 'none',
        boxShadow: 'var(--dsw-elevation-panel)',
      },
      statusBox: {
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
        marginTop: '12px',
        padding: '10px 12px',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)',
      },
      statusText: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary)',
      },
      // The unsaved draft line: same size as the live line, warning colour so
      // "not in effect yet" cannot be misread as the active mapping.
      statusDraft: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-warn-primary)',
      },
      // Where the configuration is stored; quieter than the mapping itself.
      statusHost: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
      },
      sectionTitle: {
        margin: '18px 0 0',
        fontSize: '13px',
        fontWeight: '600',
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-primary)',
      },
      presetList: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        marginTop: '10px',
      },
      presetCard: {
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
        width: '100%',
        padding: '12px',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'transparent',
        color: 'inherit',
        font: 'inherit',
        textAlign: 'left',
        cursor: 'pointer',
      },
      presetCardActive: {
        borderColor: 'var(--dsw-alias-brand-primary-new-color, #4d6bfe)',
        background: 'var(--dsw-alias-bg-module-platform)',
      },
      presetTitle: {
        fontSize: '13px',
        fontWeight: '600',
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-primary)',
      },
      presetDesc: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary)',
      },
      rows: {
        marginTop: '6px',
      },
      row: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '14px 0',
        borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
      },
      rowHead: {
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '8px',
      },
      keys: {
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '6px',
      },
      key: {
        flex: 'none',
        minWidth: '132px',
        padding: '2px 8px',
        borderRadius: 'var(--dsw-radius-sm)',
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-secondary)',
        fontFamily: 'var(--ds-font-family-code)',
        fontSize: '12px',
        lineHeight: '16px',
        textAlign: 'center',
        whiteSpace: 'nowrap',
      },
      keyMuted: {
        color: 'var(--dsw-alias-label-tertiary)',
        textDecoration: 'line-through',
      },
      chip: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        padding: '2px 4px 2px 8px',
        borderRadius: 'var(--dsw-radius-sm)',
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-secondary)',
        fontFamily: 'var(--ds-font-family-code)',
        fontSize: '12px',
        lineHeight: '16px',
        whiteSpace: 'nowrap',
      },
      chipText: {
        fontFamily: 'inherit',
      },
      chipRemove: {
        width: '16px',
        height: '16px',
        padding: '0',
        border: 'none',
        borderRadius: '50%',
        background: 'transparent',
        color: 'var(--dsw-alias-label-tertiary)',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '16px',
        cursor: 'pointer',
      },
      disableLabel: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        fontSize: '12px',
        lineHeight: '16px',
        color: 'var(--dsw-alias-label-secondary)',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      checkbox: {
        width: '14px',
        height: '14px',
        margin: '0',
        accentColor: 'var(--dsw-alias-brand-primary-new-color, #4d6bfe)',
      },
      rowWarn: {
        margin: '0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-warn-primary)',
      },
      rowError: {
        margin: '0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-error-primary)',
      },
      select: {
        flex: 'none',
        marginLeft: 'auto',
        minWidth: '148px',
        height: '32px',
        padding: '0 10px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: '20px',
        cursor: 'pointer',
      },
      actions: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: '8px',
        paddingTop: '16px',
      },
      status: {
        marginRight: 'auto',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-success-primary)',
      },
      error: {
        margin: '14px 0 0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-error-primary)',
      },
      button: {
        height: '32px',
        padding: '0 14px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: '20px',
        cursor: 'pointer',
      },
      secondary: {
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-primary)',
      },
      secondaryDisabled: {
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-tertiary)',
        cursor: 'default',
      },
      smallButton: {
        height: '28px',
        padding: '0 10px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        cursor: 'pointer',
      },
      primary: {
        background: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4d6bfe)',
        color: '#fff',
      },
      primaryDisabled: {
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-tertiary)',
        cursor: 'default',
      },
      note: {
        margin: '16px 0 0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
      },
      anchorRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        marginTop: '14px',
      },
      anchor: {
        margin: '0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
      },
      sideChatMode: {
        margin: '6px 0 0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary)',
      },
      sideChatMissing: {
        margin: '6px 0 0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
      },
      sideChatRow: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: '10px',
        marginTop: '10px',
      },
      switch: {
        position: 'relative',
        flex: 'none',
        width: '36px',
        height: '20px',
        marginTop: '2px',
        padding: '0',
        border: 'none',
        borderRadius: '10px',
        cursor: 'pointer',
      },
      switchOn: {
        background: 'var(--dsw-alias-brand-primary-new-color, #4d6bfe)',
      },
      switchOff: {
        background: 'var(--dsw-alias-bg-module-platform)',
        boxShadow: 'inset 0 0 0 0.5px var(--dsw-alias-border-l2)',
      },
      switchKnob: {
        position: 'absolute',
        top: '2px',
        left: '2px',
        width: '16px',
        height: '16px',
        borderRadius: '50%',
        background: '#fff',
      },
      sideChatCopy: {
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
      },
      sideChatFollow: {
        margin: '0',
        fontSize: '13px',
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-primary)',
      },
      sideChatNote: {
        margin: '0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
      },
      sideChatOk: {
        margin: '0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-success-primary)',
      },
      sideChatWarn: {
        margin: '0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-warn-primary)',
      },
      textarea: {
        width: '100%',
        minHeight: '96px',
        marginTop: '10px',
        boxSizing: 'border-box',
        padding: '8px',
        resize: 'vertical',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'var(--ds-font-family-code)',
        fontSize: '12px',
        lineHeight: '18px',
      },
      ioButtons: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        marginTop: '8px',
      },
      languageRow: {
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '8px 12px',
        marginTop: '18px',
      },
      languageLabel: {
        flex: '1 1 auto',
        margin: '0',
        fontSize: '13px',
        fontWeight: '600',
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
      },
      languageSelect: {
        flex: 'none',
        minWidth: '168px',
        height: '32px',
        marginLeft: 'auto',
        padding: '0 10px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: '20px',
        cursor: 'pointer',
      },
      languageHint: {
        margin: '8px 0 0',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary)',
      },
      schemesBox: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        marginTop: '10px',
        padding: '12px',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'transparent',
      },
      schemesHead: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' },
      schemesCount: { margin: '0', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
      schemesSpacer: { flex: '1 1 auto' },
      schemeItem: {
        display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 12px',
        border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)',
      },
      schemeTop: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' },
      schemeName: {
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', minWidth: 0,
        flex: '1 1 auto', fontSize: '13px', lineHeight: '20px', overflowWrap: 'anywhere',
      },
      schemeNameText: { fontWeight: '600', minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' },
      schemeTag: {
        flex: 'none', fontSize: '11px', lineHeight: '16px', padding: '1px 6px', borderRadius: '999px',
        border: '0.5px solid var(--dsw-alias-state-success-primary)',
        color: 'var(--dsw-alias-state-success-primary)', background: 'transparent',
      },
      schemeTagLocal: {
        color: 'var(--dsw-alias-state-warn-primary)',
        border: '0.5px solid var(--dsw-alias-state-warn-primary)',
      },
      schemeButtons: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginLeft: 'auto' },
      schemeDanger: { color: 'var(--dsw-alias-state-error-primary)' },
      schemeSummary: {
        margin: '0', fontSize: '12px', lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere',
      },
      schemeDetails: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
      schemeForm: {
        display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 12px',
        border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)',
      },
      schemeInput: {
        width: '100%', boxSizing: 'border-box', height: '32px', padding: '0 10px',
        border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)', color: 'var(--dsw-alias-label-primary)',
        font: 'inherit', fontSize: '13px', lineHeight: '20px',
      },
      schemeInputInvalid: { borderColor: 'var(--dsw-alias-state-error-primary)' },
      schemeSelect: {
        height: '32px', padding: '0 10px', border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md)', background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: '13px', lineHeight: '20px',
      },
      schemeModalBackdrop: {
        position: 'fixed', inset: '0', zIndex: 1300, display: 'flex',
        alignItems: 'center', justifyContent: 'center', padding: '16px', background: 'rgba(0, 0, 0, 0.4)',
      },
      schemeModal: {
        display: 'flex', flexDirection: 'column', gap: '10px', width: 'min(440px, 100%)',
        maxWidth: '100%', padding: '16px', boxSizing: 'border-box',
        borderRadius: 'var(--dsw-radius-lg, 12px)',
        background: 'var(--dsw-alias-bg-level-1, var(--dsw-alias-bg-module-platform))',
        color: 'var(--dsw-alias-label-primary)', boxShadow: 'var(--dsw-elevation-panel)',
      },
      schemeModalTitle: { margin: '0', fontSize: '15px', fontWeight: '600', lineHeight: '22px' },
      schemeModalBody: {
        margin: '0', fontSize: '13px', lineHeight: '20px',
        color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere',
      },
    }

    /**
     * Human summary of one scheme doc: preset and originals first, then
     * extras. Full raw values are available in a details disclosure.
     */
    function schemeSummaryText(doc, t) {
      if (doc.preset === 'dsh') return t('schemes.summary.off')
      const byAction = new Map(ACTIONS.map(action => [action, []]))
      for (const gesture of GESTURES) {
        if (!doc.disabled[gesture.id]) byAction.get(doc.bindings[gesture.id]).push(gesture.keyCap)
      }
      const parts = []
      for (const action of ACTIONS) {
        const keys = byAction.get(action)
        if (keys.length > 0) parts.push(`${keys.join(' + ')} → ${t(`action.${action}`)}`)
      }
      const allOff = GESTURES.every(gesture => doc.disabled[gesture.id])
      const extraActions = []
      for (const gesture of GESTURES) {
        if (doc.extras[gesture.id].length > 0) {
          const action = t(`action.${doc.bindings[gesture.id]}`)
          if (!extraActions.includes(action)) extraActions.push(action)
        }
      }
      const text = [parts.length > 0 ? parts.join(' · ') : t('schemes.summary.off')]
      if (allOff && parts.length > 0) text.push(t('schemes.summary.origDisabled'))
      if (extraActions.length > 0) text.push(extraActions.join(' / '))
      return text.join(' · ')
    }

    /** Full raw values for the details disclosure. */
    function schemeRawText(doc, t) {
      const one = (gesture) => `${doc.disabled[gesture.id] ? `${t('schemes.summary.origDisabled')} ` : ''}${t(`action.${doc.bindings[gesture.id]}`)}`
      const lines = [t('schemes.summary.rawLine', { enter: one(GESTURES[0]), ctrl: one(GESTURES[1]), shift: one(GESTURES[2]) })]
      for (const gesture of GESTURES) {
        const extras = doc.extras[gesture.id]
        lines.push(extras.length === 0
          ? `${gesture.keyCap}: ${t('schemes.summary.noExtras')}`
          : `${gesture.keyCap} ${t('schemes.summary.extras', { list: extras.map(formatChord).join(', ') })}`)
      }
      return lines
    }

    const SCHEME_TRANSLATION = {
      'scheme.name.invalid': 'schemes.error.invalid',
      'scheme.name.empty': 'schemes.error.empty',
      'scheme.name.tooLong': 'schemes.error.tooLong',
      'scheme.name.duplicate': 'schemes.error.duplicate',
      'scheme.invalid': 'schemes.error.doc',
      'scheme.id.invalid': 'schemes.error.id',
      'scheme.id.duplicate': 'schemes.error.id',
      'scheme.id.unavailable': 'schemes.error.id',
      'scheme.notFound': 'schemes.state.notFound',
      'scheme.stale': 'schemes.state.stale',
      'scheme.rejected': 'schemes.state.rejected',
      'scheme.unknown': 'schemes.state.unknown',
      'scheme.unknownPending': 'schemes.state.unknownPending',
      'scheme.hostUnavailable': 'schemes.state.hostUnavailable',
      'scheme.unsupported': 'schemes.state.unsupported',
      'scheme.localStorageFailed': 'schemes.state.localStorageFailed',
      'library.full': 'schemes.error.full',
      'library.invalid': 'schemes.state.invalid',
      'library.tooMany': 'schemes.error.full',
    }

    function schemeCodeText(code, t) {
      const key = SCHEME_TRANSLATION[code]
      if (key !== undefined) return t(key)
      // Success/status codes are already translation keys of their own.
      if (code === 'schemes.applied' || code === 'schemes.status.renamed' || code === 'schemes.status.deleted'
        || code === 'schemes.status.overwritten' || code === 'schemes.status.hostConfirmed') return t(code)
      if (typeof code === 'string' && /^(io\.|error\.)/.test(code)) return t(code)
      return t('schemes.state.rejected')
    }

    /**
     * Accessible confirmation dialog: Escape cancels, Tab stays inside.
     * Keyboard handling is wired directly on the dialog element (onKeyDown)
     * so it works in every DOM driver, including shallow test renderers; the
     * cancelled dialog cannot leave a window-level key listener behind.
     */
    function SchemeDialog({ title, body, confirmLabel, confirmIsDanger, cancelLabel, onCancel, onConfirm }) {
      const ref = useRef(null)
      useEffect(() => {
        const root = ref.current
        if (!root) return undefined
        try {
          const list = [...root.querySelectorAll('button')].filter(el => !el.disabled)
          if (list.length > 0) list[list.length - 1].focus()
        } catch { /* focus is best-effort in the stubbed DOM */ }
        return undefined
      }, [])
      const onDialogKeyDown = (event) => {
        if (event.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
          return
        }
        if (event.key === 'Tab') {
          const root = ref.current
          if (!root) return
          const list = [...root.querySelectorAll('button')].filter(el => !el.disabled)
          if (list.length === 0) return
          const active = typeof document !== 'undefined' ? document.activeElement : null
          const index = list.indexOf(active)
          if (event.shiftKey && index <= 0) { event.preventDefault(); list[list.length - 1].focus() }
          else if (!event.shiftKey && index === list.length - 1) { event.preventDefault(); list[0].focus() }
        }
      }
      return h('div', {
        style: STYLE.schemeModalBackdrop,
        onClick: (event) => { if (event.target === event.currentTarget) onCancel() },
      }, h('div', {
        ref,
        role: 'alertdialog',
        'aria-modal': 'true',
        'aria-label': title,
        tabIndex: -1,
        onKeyDown: onDialogKeyDown,
        style: STYLE.schemeModal,
      },
        h('h3', { style: STYLE.schemeModalTitle }, title),
        h('p', { style: STYLE.schemeModalBody }, body),
        h('div', { style: { ...STYLE.schemeButtons, marginLeft: '0', justifyContent: 'flex-end' } },
          h('button', {
            type: 'button',
            'data-scheme-dialog': 'cancel',
            style: { ...STYLE.smallButton, ...STYLE.secondary },
            onClick: onCancel,
          }, cancelLabel),
          h('button', {
            type: 'button',
            'data-scheme-dialog': 'confirm',
            style: { ...STYLE.smallButton, ...STYLE.secondary, ...(confirmIsDanger ? STYLE.schemeDanger : null) },
            onClick: onConfirm,
          }, confirmLabel))))
    }

    /**
     * Named key-scheme section shown inside the existing Settings page.
     * Inline create/rename editors keep the typed name on failure; overwrite,
     * delete and replacing an unsaved draft use accessible confirmations.
     */
    function SchemeLibrarySection(props) {
      const { t, draft, draftDirty, targetRef, draftPreset } = props
      const syncVersion = props.syncVersion ?? 0
      const [, setTick] = useState(0)
      const [editing, setEditing] = useState(null)
      const [creating, setCreating] = useState(false)
      const [newName, setNewName] = useState('')
      const [createError, setCreateError] = useState(null)
      const [confirming, setConfirming] = useState(null)
      const [busy, setBusy] = useState(null)
      const [notice, setNotice] = useState(null)
      const [scopes, setScopes] = useState({})
      const rootRef = useRef(null)
      const rerender = () => setTick(tick => tick + 1)
      const wasDirtyRef = useRef(draftDirty)
      const iterRef = useRef(0)
      iterRef.current += 1
      const runKey = iterRef.current
      const mountedRef = useRef(true)
      const requestsRef = useRef({ create: 0, rename: 0, write: 0 })
      useEffect(() => () => { mountedRef.current = false }, [])

      useEffect(() => subscribePage(rerender), [])
      useEffect(() => {
        // The draft was replaced by an action outside the library: close any
        // open confirmation that referred to the old draft. Inside the page,
        // syncVersion only changes on save/discard/import/preset/restore —
        // never on an ordinary keystroke or on the draft being edited.
        setConfirming(current => (current !== null && current.kind === 'apply' ? null : current))
      }, [syncVersion])
      // Track the last external replacement explicitly so editing afterwards
      // still finds the current manual draft in the overwrite source.
      useEffect(() => {
        // Another window's Host adoption can change the live config while this
        // page still holds an unsaved manual draft (draftDirty is true before
        // and after). Surface that rather than silently replacing the draft.
        if (draftDirty && wasDirtyRef.current && schemesApplyNotice === null) {
          setNotice(current => current?.code === 'schemes.status.externalDraft' ? current : { kind: 'warn', code: 'schemes.status.externalDraft' })
        }
        wasDirtyRef.current = draftDirty
      }, [draftDirty])

      // Draft+preset as seen by this render. This runs after all hooks and
      // before any handler closure is created, so a confirmation always uses
      // the values of the render in which it was opened.
      let draftSourceDoc = null
      try {
        // The surrounding page passes its own draft preset switch; fall back
        // to the live preset when the section is rendered standalone.
        const chosenPreset = draftPreset === 'dsh' || draftPreset === 'plugin' ? draftPreset : preset
        draftSourceDoc = { ...copyConfig(draft), preset: chosenPreset }
      } catch { draftSourceDoc = null }
      const freshDraftSource = draftSourceDoc
      const library = currentLibrary()
      const full = library.length >= SCHEMES_MAX_COUNT
      const localMode = schemesLocalMode
      const localMirror = localMode ? readSchemeMirror(SCHEMES_LOCAL_KEY) : null
      const localCorrupt = localMode && localMirror !== null && localMirror.status === 'corrupt'
      const snapshot = readHostSnapshot()
      const hostHasSchemes = hostForm !== null && hostStatus === 'ready'
        && isPlainData(snapshot?.value) && Object.hasOwn(snapshot.value, 'schemes')
      const allowWrites = localMode ? !localCorrupt && !schemesBlocked() : schemesWritable()
      const canApply = busy === null && (localMode ? !localCorrupt : (hostStatus === 'ready' || schemesApplyNotice !== null))
      const sourceOptions = [
        { value: 'current', label: t('schemes.scope.current') },
        { value: 'manual', label: t('schemes.scope.manual') },
      ]

      const focusRoot = () => {
        try {
          const root = rootRef.current
          const target = root && typeof root.querySelector === 'function'
            ? (root.querySelector('[data-scheme-save-trigger]') ?? root.querySelector('input,button'))
            : null
          if (target && typeof target.focus === 'function') { target.focus(); return }
        } catch { /* no DOM focus */ }
        try {
          const fallback = targetRef && targetRef.current
          if (fallback && typeof fallback.focus === 'function') fallback.focus()
        } catch { /* ignore */ }
      }

      const beginCreate = () => {
        if (!allowWrites || full || busy !== null) return
        if (schemesPendingOps > 0) return
        setEditing(null)
        setConfirming(null)
        setNewName('')
        setCreateError(null)
        setCreating(true)
      }

      const cancelCreate = () => {
        setCreating(false)
        setNewName('')
        setCreateError(null)
        focusRoot()
      }

      const submitCreate = () => {
        if (busy !== null || !allowWrites) return
        const parsedName = parseSchemeName(newName)
        if (!parsedName.ok) { setCreateError(parsedName.code); return }
        if (full) { setCreateError('library.full'); return }
        let id = null
        try { id = createSchemeId(library) } catch { id = null }
        if (id === null) { setCreateError('scheme.id.unavailable'); return }
        setBusy('create')
        setNotice(null)
        const requestKey = ++requestsRef.current.create
        Promise.resolve(submitSchemeAction({ type: 'create', id, name: parsedName.name, doc: liveConfig() })).then((result) => {
          // State decisions check only that this editor is still mounted and
          // the request belongs to this mounted section (a newer render may
          // have happened while awaiting; that must not discard the answer).
          if (!mountedRef.current || requestKey !== requestsRef.current.create) return
          if (result?.ok !== true) { setBusy(null); setCreateError(result?.code ?? 'scheme.unknown'); return }
          setBusy(null)
          setCreating(false)
          setNewName('')
          setCreateError(null)
          setNotice({ kind: 'ok', code: 'schemes.applied' })
        }).catch(() => { if (mountedRef.current && requestKey === requestsRef.current.create) { setBusy(null); setCreateError('scheme.unknown') } })
          .finally(() => { rerender() })
      }

      const beginRename = (item) => {
        if (!allowWrites || busy !== null) return
        setCreating(false)
        setConfirming(null)
        setEditing({ id: item.id, value: item.name, error: null })
      }

      const submitRename = () => {
        if (editing === null || busy !== null || !allowWrites) return
        const parsedName = parseSchemeName(editing.value)
        if (!parsedName.ok) { setEditing(current => (current ? { ...current, error: parsedName.code } : current)); return }
        const target = editing.id
        setBusy('rename')
        setNotice(null)
        const requestKey = ++requestsRef.current.rename
        Promise.resolve(submitSchemeAction({ type: 'rename', id: target, name: parsedName.name })).then((result) => {
          if (!mountedRef.current || requestKey !== requestsRef.current.rename) return
          if (result?.ok !== true) {
            const code = result?.code ?? 'scheme.unknown'
            setBusy(null)
            setEditing(current => {
              if (current && current.id === target) return { ...current, error: code }
              setNotice({ kind: 'error', code })
              return current
            })
            return
          }
          setEditing(null)
          setBusy(null)
          clearSchemeApplyNotice(target)
          setNotice({ kind: 'ok', code: 'schemes.status.renamed' })
          if (typeof targetRef?.focus === 'function') { try { targetRef.focus() } catch { /* focus is best-effort */ } }
        }).catch(() => {
          if (!mountedRef.current || requestKey !== requestsRef.current.rename) return
          setBusy(null)
          setEditing(current => (current ? { ...current, error: 'scheme.unknown' } : current))
        }).finally(() => { rerender() })
      }

      const openOverwrite = (item) => {
        if (!allowWrites || busy !== null) return
        setCreating(false)
        // Freeze the draft at the moment the dialog opens: the manual source
        // is exactly what the user saw when they asked to overwrite.
        setConfirming({
          kind: 'overwrite', id: item.id, name: item.name,
          draftSnapshot: freshDraftSource === null ? null : copyConfig(freshDraftSource),
        })
      }

      const openDelete = (item) => {
        if (!allowWrites || busy !== null) return
        setCreating(false)
        setConfirming({ kind: 'delete', id: item.id, name: item.name })
      }

      const runDialogConfirm = () => {
        if (busy !== null) return

        if (confirming === null || busy !== null) return
        const current = confirming
        if (current.kind === 'apply' && current.item !== undefined) {
          const item = current.item
          setConfirming(null)
          cancelRecording()
          setBusy(null)
          // Re-check validity just before acting on the confirmed target.
          const liveItem = currentLibrary().find(candidate => candidate.id === item.id)
          if (liveItem === undefined || !sameSchemeValue(liveItem, item)) {
            setNotice({ kind: 'error', code: 'scheme.stale' })
            return
          }
          const doc = copyConfig(liveItem.doc)
          const resolvedMode = localMode ? 'local' : (hostState() === 'synced' ? 'host' : 'local')
          const params = {
            id: liveItem.id,
            name: liveItem.name,
            pending: resolvedMode === 'host',
            accepted: false,
            syncState: resolvedMode === 'host' ? 'pending' : 'local',
            expectedRevision: resolvedMode === 'host' && typeof readHostSnapshot()?.revision === 'number' ? readHostSnapshot().revision : undefined,
            expectedDoc: doc,
          }
          // The intent object is one token shared by the apply notice and the
          // deferred Host write so that a later, unrelated save cannot clear it.
          const token = Symbol('scheme-apply')
          const notice = { ...params, token }
          schemesApplyNotice = notice
          hostApplyIntent = { kind: 'scheme', token, id: liveItem.id, name: liveItem.name, expectedRevision: params.expectedRevision, expectedDoc: doc }
          applyConfig(doc, hostApplyIntent)
          if (resolvedMode !== 'host') {
            hostLocalDirty = true
            notifyPage()
          }
          setNotice(null)
          return
        }
        if (current.kind === 'apply') return
        setBusy(current.kind)
        setNotice(null)
        let action
        if (current.kind === 'delete') action = { type: 'delete', id: current.id }
        else if (current.kind === 'overwrite') {
          const useManual = scopes[current.id] === 'manual'
          let source = null
          if (useManual) {
            // The manual source is the draft exactly as it stood when the
            // overwrite dialog opened; editing behind the modal cannot leak in.
            source = current.draftSnapshot !== undefined ? current.draftSnapshot : draftSourceDoc
            if (source !== null) source = copyConfig(source)
          }
          action = { type: 'overwrite', id: current.id, doc: source !== null ? source : liveConfig() }
        } else return
        const requestKey = ++requestsRef.current.write
        Promise.resolve(submitSchemeAction(action)).then((result) => {
          if (!mountedRef.current || requestKey !== requestsRef.current.write) return
          if (result?.ok !== true) setNotice({ kind: 'error', code: result?.code ?? 'scheme.unknown' })
          else {
            // The applied scheme no longer exists or no longer has the same
            // identity/contents: its green "applied" confirmation is stale.
            clearSchemeApplyNotice(current.id)
            if (current.kind === 'delete') setNotice({ kind: 'ok', code: 'schemes.status.deleted' })
            else setNotice({ kind: 'ok', code: 'schemes.status.overwritten' })
          }
          setBusy(null)
          setConfirming(null)
        }).catch(() => {
          if (!mountedRef.current || requestKey !== requestsRef.current.write) return
          setBusy(null)
          setNotice({ kind: 'error', code: 'scheme.unknown' })
        }).finally(() => { rerender() })
      }

      const applyScheme = (item) => {
        if (busy !== null) return
        if (!localMode && hostStatus !== 'ready' && schemesApplyNotice === null) return
        const currentItem = library.find(candidate => candidate.id === item.id)
        if (currentItem === undefined || !sameSchemeValue(currentItem, item)) {
          setNotice({ kind: 'error', code: 'scheme.stale' })
          return
        }
        if (draftDirty) {
          setConfirming({ kind: 'apply', id: currentItem.id, name: currentItem.name, item: currentItem })
          return
        }
        runApplyNow(currentItem)
      }

      function runApplyNow(item) {
        cancelRecording()
        const resolvedMode = localMode ? 'local' : (hostState() === 'synced' ? 'host' : 'local')
        const doc = copyConfig(item.doc)
        const expectedRevision = resolvedMode === 'host' && typeof readHostSnapshot()?.revision === 'number' ? readHostSnapshot().revision : undefined
        const token = Symbol('scheme-apply')
        const notice = {
          token, id: item.id, name: item.name,
          pending: resolvedMode === 'host',
          accepted: false,
          syncState: resolvedMode === 'host' ? 'pending' : 'local',
          expectedRevision,
          expectedDoc: doc,
        }
        schemesApplyNotice = notice
        const intent = { kind: 'scheme', token, id: item.id, name: item.name, expectedRevision, expectedDoc: doc }
        hostApplyIntent = intent
        applyConfig(doc, intent)
        if (resolvedMode !== 'host') {
          hostLocalDirty = true
          notifyPage()
        }
        setNotice(null)
        rerender()
      }

      const statusText = (() => {
        if (busy === 'apply') return t('schemes.applying')
        if (localCorrupt) return t('schemes.local.corrupt')
        if (schemesPendingOps > 0 || busy === 'create' || busy === 'rename' || busy === 'overwrite' || busy === 'delete') return t('schemes.state.pending')
        if (localMode) return t('schemes.state.local')
        if (hostState() === 'offline') return t('storage.hostOffline')
        if (schemesUnknown !== null) return t('schemes.state.unknown')
        if (schemesParseError !== null) return t('schemes.state.invalid')
        if (hostStatus === 'loading') return t('schemes.state.loading')
        if (!hostHasSchemes) return t('schemes.state.unavailable')
        if (full) return t('schemes.state.full')
        return null
      })()
      // hostStatus 'ready' but the row is present without the schemes field is
      // an unsupported Host (read-only); without a row it is simply loading.

      const visibleApplyNotice = schemesApplyNotice !== null
        && (schemesApplyNotice.pending === true || library.some(item => item.id === schemesApplyNotice.id))
        ? schemesApplyNotice
        : null
      const localNote = visibleApplyNotice !== null
        ? (visibleApplyNotice.pending
            ? h('p', { style: STYLE.rowWarn, role: 'status', 'data-scheme-local-note': 'true' },
                t('schemes.appliedLocalPending', { name: visibleApplyNotice.name }))
            : visibleApplyNotice.accepted === true
              ? h('p', { style: STYLE.status, role: 'status', 'data-scheme-applied': 'true' },
                  t('schemes.status.hostConfirmed', { name: visibleApplyNotice.name }))
              : h('p', { style: STYLE.rowWarn, role: 'status', 'data-scheme-local-note': 'true' },
                  t(visibleApplyNotice.syncState === 'local' ? 'schemes.appliedLocalPending' : 'schemes.appliedLocal', { name: visibleApplyNotice.name })))
        : null

      const dialog = confirming === null ? null
        : confirming.kind === 'delete'
          ? h(SchemeDialog, {
              key: 'delete',
              title: t('schemes.confirm.deleteTitle', { name: confirming.name }),
              body: t('schemes.confirm.deleteBody'),
              confirmLabel: t('schemes.confirm.deleteOk'),
              confirmIsDanger: true,
              cancelLabel: t('schemes.cancel'),
              onCancel: () => { setConfirming(null); focusRoot() },
              onConfirm: runDialogConfirm,
            })
        : confirming.kind === 'overwrite'
          ? h(SchemeDialog, {
              key: 'overwrite',
              title: t('schemes.confirm.overwriteTitle', { name: confirming.name }),
              body: h('span', null,
                h('span', null, t('schemes.scope.hint')), h('br'),
                h('label', { htmlFor: `composer-enter-newline-scheme-scope-${confirming.id}`, style: STYLE.schemeSummary }, t('schemes.scope.label')), ' ',
                h('select', {
                  id: `composer-enter-newline-scheme-scope-${confirming.id}`,
                  style: STYLE.schemeSelect,
                  value: scopes[confirming.id] ?? 'current',
                  onChange: (event) => { setScopes({ ...scopes, [confirming.id]: event.target.value }) },
                }, sourceOptions.map(option => h('option', { key: option.value, value: option.value }, option.label)))),
              confirmLabel: t('schemes.confirm.overwriteOk'),
              confirmIsDanger: false,
              cancelLabel: t('schemes.cancel'),
              onCancel: () => { setConfirming(null); focusRoot() },
              onConfirm: runDialogConfirm,
            })
          : h(SchemeDialog, {
              key: 'apply',
              title: t('schemes.confirm.applyTitle', { name: confirming.name }),
              body: localMode ? `${t('schemes.confirm.applyBody')} ${t('schemes.confirm.applyLocalNote')}` : t('schemes.confirm.applyBody'),
              confirmLabel: t('schemes.confirm.applyOk'),
              confirmIsDanger: false,
              cancelLabel: t('schemes.cancel'),
              onCancel: () => { setConfirming(null); focusRoot() },
              onConfirm: () => {
                const item = confirming.item
                setConfirming(null)
                const liveItem = currentLibrary().find(candidate => candidate.id === item.id)
                if (liveItem === undefined || !sameSchemeValue(liveItem, item)) { setNotice({ kind: 'error', code: 'scheme.stale' }); return }
                runApplyNow(liveItem)
              },
            })

      return h('div', { ref: rootRef, style: STYLE.schemesBox, role: 'region', 'aria-label': t('schemes.aria.region'), 'data-scheme-library': 'true' },
        h('div', { style: STYLE.schemesHead },
          h('span', { style: { ...STYLE.sectionTitle, margin: '0' } }, t('schemes.title')),
          h('span', { style: STYLE.schemesCount, role: 'status' }, t('schemes.count', { count: library.length, max: SCHEMES_MAX_COUNT })),
          h('span', { style: STYLE.schemesSpacer }),
          h('button', {
            type: 'button',
            'data-scheme-save-trigger': 'true',
            style: { ...STYLE.smallButton, ...(allowWrites && !full && busy === null ? STYLE.secondary : STYLE.secondaryDisabled) },
            disabled: !allowWrites || full || busy !== null,
            onClick: beginCreate,
          }, t('schemes.saveAs'))),
        statusText === null ? null : h('p', { style: STYLE.schemesCount, role: 'status', 'data-scheme-status': 'true' }, statusText),
        localCorrupt ? h('div', null, h('button', {
          type: 'button',
          style: { ...STYLE.smallButton, ...STYLE.secondary },
          onClick: () => { resetLocalSchemes(); rerender() },
        }, t('schemes.local.reset'))) : null,
        creating ? h('div', { style: STYLE.schemeForm }, h('label', {
          htmlFor: 'composer-enter-newline-scheme-new',
          style: STYLE.schemeSummary,
        }, t('schemes.nameLabel')),
          h('input', {
            ref: (node) => { try { if (node && typeof node.focus === 'function') node.focus() } catch { /* ignore */ } },
            id: 'composer-enter-newline-scheme-new',
            type: 'text', value: newName, maxLength: 120,
            'aria-label': t('schemes.nameLabel'),
            'aria-invalid': createError === null ? undefined : true,
            'aria-describedby': createError === null ? undefined : 'composer-enter-newline-scheme-new-error',
            placeholder: t('schemes.namePlaceholder'),
            style: { ...STYLE.schemeInput, ...(createError === null ? null : STYLE.schemeInputInvalid) },
            onChange: (event) => { setNewName(event.target.value); setCreateError(null) },
            onKeyDown: (event) => {
              if (event.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter') { event.preventDefault(); submitCreate() }
              if (event.key === 'Escape') { event.preventDefault(); cancelCreate() }
            },
          }),
          createError === null ? null : h('p', { id: 'composer-enter-newline-scheme-new-error', style: STYLE.rowError, role: 'alert' }, schemeCodeText(createError, t)),
          h('div', { style: STYLE.schemeButtons },
            h('button', { type: 'button', style: { ...STYLE.smallButton, ...STYLE.secondary }, onClick: cancelCreate }, t('schemes.cancel')),
            h('button', {
              type: 'button',
              style: { ...STYLE.smallButton, ...(allowWrites && busy === null ? STYLE.primary : STYLE.primaryDisabled) },
              disabled: !allowWrites || busy !== null,
              onClick: submitCreate,
            }, t('schemes.confirmSave')))) : null,
        library.length > 0 ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          library.map(item => {
            const itemMatches = schemeMatches.has(item.id)
            const isEditing = editing !== null && editing.id === item.id
            return h('div', { key: item.id, style: STYLE.schemeItem, 'data-scheme-id': item.id },
              h('div', { style: STYLE.schemeTop },
                h('div', { style: STYLE.schemeName, 'data-scheme-name': 'true' },
                  h('span', { style: STYLE.schemeNameText }, item.name),
                  itemMatches ? h('span', { style: STYLE.schemeTag, 'data-scheme-current': 'true' }, t('schemes.currentTag')) : null,
                  localMode ? h('span', { style: { ...STYLE.schemeTag, ...STYLE.schemeTagLocal }, 'data-scheme-local-tag': 'true' }, t('schemes.tag.local')) : null),
                h('div', { style: STYLE.schemeButtons, role: 'group', 'aria-label': t('schemes.aria.actions', { name: item.name }) },
                  h('button', {
                    type: 'button',
                    style: { ...STYLE.smallButton, ...(canApply ? STYLE.secondary : STYLE.secondaryDisabled) },
                    disabled: !canApply,
                    'data-scheme-action': 'apply',
                    'aria-label': `${t('schemes.apply')} ${item.name}`,
                    onClick: () => { if (canApply) applyScheme(item) },
                  }, busy === 'apply' ? t('schemes.applying') : t('schemes.apply')),
                  h('button', {
                    type: 'button',
                    style: { ...STYLE.smallButton, ...(allowWrites ? STYLE.secondary : STYLE.secondaryDisabled) },
                    disabled: !allowWrites || busy !== null,
                    'data-scheme-action': 'rename',
                    'aria-label': `${t('schemes.rename')} ${item.name}`,
                    onClick: () => beginRename(item),
                  }, t('schemes.rename')),
                  h('button', {
                    type: 'button',
                    style: { ...STYLE.smallButton, ...(allowWrites ? STYLE.secondary : STYLE.secondaryDisabled) },
                    disabled: !allowWrites || busy !== null,
                    'data-scheme-action': 'overwrite',
                    'aria-label': `${t('schemes.overwrite')} ${item.name}`,
                    onClick: () => openOverwrite(item),
                  }, t('schemes.overwrite')),
                  h('button', {
                    type: 'button',
                    style: { ...STYLE.smallButton, ...(allowWrites ? { ...STYLE.secondary, ...STYLE.schemeDanger } : STYLE.secondaryDisabled) },
                    disabled: !allowWrites || busy !== null,
                    'data-scheme-action': 'delete',
                    'aria-label': `${t('schemes.delete')} ${item.name}`,
                    onClick: () => openDelete(item),
                  }, t('schemes.delete')))),
              h('p', { style: STYLE.schemeSummary, 'aria-label': t('schemes.aria.summary', { name: item.name }) }, schemeSummaryText(item.doc, t)),
              h('details', { style: STYLE.schemeDetails },
                h('summary', { 'data-scheme-raw': 'true' }, t('schemes.summary.rawTitle')),
                schemeRawText(item.doc, t).map((line, index) => h('div', { key: `raw-${index}` }, line))),
              isEditing ? h('div', { style: STYLE.schemeForm }, h('label', {
                htmlFor: `composer-enter-newline-scheme-rename-${item.id}`, style: STYLE.schemeSummary,
              }, t('schemes.nameLabel')),
                h('input', {
                  id: `composer-enter-newline-scheme-rename-${item.id}`,
                  type: 'text', value: editing.value, maxLength: 120,
                  'aria-label': t('schemes.nameLabel'),
                  'aria-invalid': editing.error === null ? undefined : true,
                  'aria-describedby': editing.error === null ? undefined : `composer-enter-newline-scheme-rename-error-${item.id}`,
                  style: { ...STYLE.schemeInput, ...(editing.error === null ? null : STYLE.schemeInputInvalid) },
                  onChange: (event) => { setEditing({ ...editing, value: event.target.value, error: null }) },
                  onKeyDown: (event) => {
                    if (event.isComposing || event.keyCode === 229) return
                    if (event.key === 'Enter') { event.preventDefault(); submitRename() }
                    if (event.key === 'Escape') { event.preventDefault(); setEditing(null); focusRoot() }
                  },
                }),
                editing.error === null ? null : h('p', { id: `composer-enter-newline-scheme-rename-error-${item.id}`, style: STYLE.rowError, role: 'alert' }, schemeCodeText(editing.error, t)),
                h('div', { style: STYLE.schemeButtons },
                  h('button', { type: 'button', style: { ...STYLE.smallButton, ...STYLE.secondary }, onClick: () => { setEditing(null); focusRoot() } }, t('schemes.cancel')),
                  h('button', {
                    type: 'button', onClick: submitRename,
                    style: { ...STYLE.smallButton, ...(busy === null ? STYLE.primary : STYLE.primaryDisabled) },
                    disabled: busy !== null,
                  }, t('schemes.confirmRename')))) : null)
          })) : null,
        notice !== null && notice.kind === 'error'
          ? h('p', { style: STYLE.rowError, role: 'alert', 'data-scheme-feedback': 'true' }, schemeCodeText(notice.code, t))
          : null,
        notice !== null && notice.kind === 'ok'
          ? h('p', { style: STYLE.status, role: 'status', 'data-scheme-feedback': 'true' }, schemeCodeText(notice.code, t))
          : null,
        notice !== null && notice.kind === 'warn' && notice.code === 'schemes.status.externalDraft'
          ? h('p', { style: STYLE.rowWarn, role: 'status', 'data-scheme-warn': 'true' }, t('schemes.status.externalDraft'))
          : null,
        localNote,
        !localMode && ((hostStatus === 'ready' && !hostHasSchemes && hostForm !== null && !schemesBlocked()) || hostStatus === 'unavailable')
          ? h('div', { style: STYLE.schemeButtons }, h('button', {
              type: 'button',
              style: { ...STYLE.smallButton, ...STYLE.secondary },
              onClick: () => { enableLocalSchemes(); rerender() },
            }, t('schemes.localTrial')))
          : null,
        dialog)
    }

    /**
     * One preset card: title, live description, selected state.
     * @param props - preset copy and the selection handler.
     * @returns the card button.
     */
    function PresetCard({ title, description, selected, onSelect }) {
      return h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': selected,
        style: { ...STYLE.presetCard, ...(selected ? STYLE.presetCardActive : null) },
        onClick: onSelect,
      },
        h('span', { style: STYLE.presetTitle }, title),
        h('span', { style: STYLE.presetDesc }, description))
    }

    /**
     * One key chip: the chord as the keyboard spells it, removable when it is a
     * recorded chord (the row's own key is fixed and not removable).
     * @param props - label, muted state, and the remove handler.
     * @returns the chip element.
     */
    function KeyChip({ label, muted, onRemove, removeLabel }) {
      return h('span', { style: muted ? { ...STYLE.chip, ...STYLE.keyMuted } : STYLE.chip },
        h('span', { style: STYLE.chipText }, label),
        onRemove === undefined ? null : h('button', {
          type: 'button',
          'aria-label': removeLabel,
          style: STYLE.chipRemove,
          onClick: onRemove,
        }, '×'))
    }

    /**
     * One gesture row: the row's own key and its action, the disable switch, the
     * recorded chords, and the record button.
     * @param props - the row state and its handlers.
     * @returns the row element.
     */
    function GestureRow({
      keyCap, value, label, options, onChange,
      disabled, disabledLabel, disabledAria, onToggleDisabled,
      extras, removeLabel, onRemoveExtra,
      armed, recordLabel, recordingLabel, onRecord,
      warning, error,
    }) {
      return h('div', { style: STYLE.row },
        h('div', { style: STYLE.rowHead },
          h('kbd', { style: disabled ? { ...STYLE.key, ...STYLE.keyMuted } : STYLE.key }, keyCap),
          h('label', { style: STYLE.disableLabel },
            h('input', {
              type: 'checkbox',
              style: STYLE.checkbox,
              checked: disabled,
              'aria-label': disabledAria,
              onChange: onToggleDisabled,
            }),
            h('span', null, disabledLabel)),
          h('select', {
            style: STYLE.select,
            value,
            'aria-label': label,
            onChange,
          }, options.map(option => h('option', { key: option.value, value: option.value }, option.label)))),
        h('div', { style: STYLE.keys },
          extras.map((chord, index) => h(KeyChip, {
            key: chord,
            label: formatChord(chord),
            removeLabel: removeLabel(chord),
            onRemove: () => { onRemoveExtra(index) },
          })),
          h('button', {
            type: 'button',
            style: { ...STYLE.smallButton, ...(armed ? STYLE.secondaryDisabled : STYLE.secondary) },
            onClick: onRecord,
          }, armed ? recordingLabel : recordLabel)),
        warning === null ? null : h('p', { style: STYLE.rowWarn, role: 'status' }, warning),
        error === null ? null : h('p', { style: STYLE.rowError, role: 'alert' }, error))
    }

    /**
     * Build the portable export document from the saved configuration: the
     * stored document itself, with no envelope and no version field.
     * @returns pretty-printed JSON.
     */
    function buildExportDocument() {
      return JSON.stringify(liveConfig(), null, 2)
    }

    /**
     * Parse an exported (or hand-written, or pasted-from-backup) document.
     *
     * Strict on purpose: a pasted file is a promise, so every field must be
     * present, of the right type and in the right shape. A refusal never writes
     * anything.
     * @param text - JSON text from the textarea.
     * @returns `{ config }`, or `{ error }` with a translation key.
     */
    function parseImportDocument(text) {
      let raw
      try {
        raw = JSON.parse(text)
      } catch {
        return { error: 'io.badJson' }
      }
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'io.badJson' }
      const fields = Object.keys(raw).sort().join(',')
      if (fields !== 'bindings,disabled,extras,preset') return { error: 'io.badShape' }
      if (raw.preset !== 'plugin' && raw.preset !== 'dsh') return { error: 'io.badShape' }
      if (!isExactMap(raw.bindings) || !isExactMap(raw.disabled) || !isExactMap(raw.extras)) {
        return { error: 'io.badShape' }
      }
      const config = { preset: raw.preset, bindings: {}, disabled: {}, extras: emptyExtras() }
      for (const gesture of GESTURES) {
        const action = raw.bindings[gesture.id]
        if (!ACTIONS.includes(action)) return { error: 'io.badShape' }
        config.bindings[gesture.id] = action
        if (typeof raw.disabled[gesture.id] !== 'boolean') return { error: 'io.badShape' }
        config.disabled[gesture.id] = raw.disabled[gesture.id]
        const list = raw.extras[gesture.id]
        if (!Array.isArray(list)) return { error: 'io.badShape' }
        for (const entry of list) {
          const chord = typeof entry === 'string' ? canonicalChord(entry) : null
          if (chord === null) return { error: 'io.badChord' }
          config.extras[gesture.id].push(chord)
        }
      }
      const refusal = validateConfig(config)
      if (refusal !== null) return { error: refusal }
      return { config }
    }

    /**
     * @param value - a candidate map.
     * @returns whether it carries exactly the three gesture keys.
     */
    function isExactMap(value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
      const keys = Object.keys(value).sort().join(',')
      return keys === 'ctrlEnter,enter,shiftEnter'
    }

    /**
     * Inline monochrome brand icons. They follow the surrounding text colour
     * and are decorative only: the adjacent word carries the accessible name.
     */
    function GitHubIcon() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'currentColor',
        'aria-hidden': 'true',
        focusable: 'false',
        style: STYLE.projectIcon,
      }, h('path', {
        d: 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z',
      }))
    }

    function NpmIcon() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'currentColor',
        'aria-hidden': 'true',
        focusable: 'false',
        style: STYLE.projectIcon,
      }, h('path', {
        d: 'M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019-.009 13.836h-3.464l.01-10.382h-3.456l-.009 10.38h-6.91z',
      }))
    }

    function FolderIcon() {
      return h('svg', {
        width: 15,
        height: 15,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.35,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
        style: STYLE.projectIcon,
      }, h('path', {
        d: 'M2 4.3A1.3 1.3 0 0 1 3.3 3h3.1c.35 0 .68.14.93.39L8.4 4.5h4.3A1.3 1.3 0 0 1 14 5.8v5.4A1.3 1.3 0 0 1 12.7 12.5H3.3A1.3 1.3 0 0 1 2 11.2V4.3z',
      }))
    }

    /**
     * The Settings page: preset cards, the one-line effective summary, gesture
     * selects, Restore plugin default / Discard / Save, self-check, and
     * export/import and the plugin's interface-language selector.
     * @param props - official slot owner props, including `close` when supported.
     * @returns the section content.
     */
    function SettingsPage(props) {
      const closeSettings = props?.close
      // Read through this plugin's own preference rather than the slot's host
      // translator, so choosing a language here leaves the rest of DSH alone.
      const t = translate
      // The draft is the whole document minus the preset: the preset switch
      // applies immediately (it is the "hand every key back" panic button), so
      // only the mapping is a draft waiting for Save.
      const [draft, setDraft] = useState(() => copyConfig(liveConfig()))
      const [presetDraft, setPresetDraft] = useState(() => preset)
      const [error, setError] = useState(null)
      const [rowError, setRowError] = useState(null)
      const [rowWarning, setRowWarning] = useState(null)
      const [armed, setArmed] = useState(null)
      const [saved, setSaved] = useState(false)
      // Incremented whenever the draft is replaced by an action outside the
      // scheme library (save/discard/import/preset/restore/adoption).
      const [schemeSync, setSchemeSync] = useState(0)
      const schemeTargetRef = useRef(null)
      const [ioText, setIoText] = useState('')
      // Store translation keys, not already-translated text: a status left on
      // screen when the interface language changes must switch with the page.
      const [ioStatus, setIoStatus] = useState(null)
      const [ioError, setIoError] = useState(null)
      // The side card writes its own settings, so this page cannot learn about
      // a change from its own state: it re-renders on the sync store instead.
      const [, setPageTick] = useState(0)

      useEffect(() => subscribePage(() => { setPageTick(tick => tick + 1) }), [])
      // A page that unmounts mid-recording must not leave the window listener
      // (and the modal keyboard state) behind.
      useEffect(() => () => { cancelRecording() }, [])
      // Project header UI: decoration only, never part of the saved document.
      const [hotProject, setHotProject] = useState(null)
      const [focusedProject, setFocusedProject] = useState(null)
      const [revealHintOpen, setRevealHintOpen] = useState(false)
      const [revealHintAnchor, setRevealHintAnchor] = useState(null)
      const [previewError, setPreviewError] = useState(null)
      const [revealError, setRevealError] = useState(null)
      const [revealPending, setRevealPending] = useState(false)

      // The Host reports the installed changelog when the page opens, so a
      // file added or removed after boot needs no plugin reload to show up.
      useEffect(() => { refreshChangelogInfo() }, [])
      // Escape is also handled by the window capture listener above; this
      // keeps the hover-only case working without a second global listener.
      useEffect(() => {
        const dismiss = () => { setRevealHintOpen(false) }
        dismissRevealHint = dismiss
        return () => { if (dismissRevealHint === dismiss) dismissRevealHint = null }
      }, [])

      // Every hook is declared above this line, so the order is stable.
      const options = ACTION_OPTIONS.map(option => ({ value: option.value, label: t(option.key) }))
      const live = liveConfig()
      const dirty = !sameParts(draft, live)
      const busy = readBusyEnter()
      const busyMode = busy ?? 'queue'
      const dshEnter = t(busyMode === 'steer' ? 'action.steer' : 'action.queue')
      const dshChord = t(busyMode === 'steer' ? 'action.queue' : 'action.steer')
      // The summary is grouped by action, not by row: it names the keys that
      // still work. A disabled original key is simply absent, and the keys that
      // share one action are listed together ("Alt+Enter, Shift+Enter = 排队发送"),
      // so the line answers "which keys do what" at a glance.
      const mappingLine = (parts) => {
        const keysByAction = new Map(ACTIONS.map(action => [action, []]))
        for (const gesture of GESTURES) {
          const keys = []
          if (!parts.disabled[gesture.id]) keys.push(gesture.keyCap)
          for (const chord of parts.extras[gesture.id]) keys.push(formatChord(chord))
          const action = parts.bindings[gesture.id]
          if (!keysByAction.has(action)) keysByAction.set(action, [])
          keysByAction.get(action).push(...keys)
        }
        const segments = []
        for (const action of ACTIONS) {
          const keys = keysByAction.get(action) ?? []
          if (keys.length === 0) continue
          segments.push(`${keys.join(', ')} = ${t(`action.${action}`)}`)
        }
        return segments.length === 0 ? t('status.none') : segments.join(' · ')
      }
      const status = preset === 'dsh'
        ? t('status.dsh', { enter: dshEnter, ctrl: dshChord })
        : t('status.plugin', { map: mappingLine(live) })
      // The first line is what a keystroke does right now (the saved document);
      // the second appears only while the draft differs, so an edited row is
      // never mistaken for a mapping that is already in effect.
      const draftStatus = dirty && presetDraft === 'plugin'
        ? t('status.draft', { map: mappingLine(draft) })
        : null
      // Where the configuration lives decides what "Saved" actually promises,
      // so the box states it next to the mapping itself.
      const host = hostState()
      const hostText = host === 'synced'
        ? t('storage.host')
        : host === 'rejected'
          ? t('storage.hostRejected')
          : host === 'offline'
            ? t('storage.hostOffline')
            : host === 'unavailable'
              ? t('storage.localOnly')
              : t('storage.hostWaiting')
      // The draft and the live document both count: either one off the factory
      // document means there is something to restore.
      const atPluginDefault = sameParts(draft, defaultConfig()) && sameParts(live, defaultConfig())
      const anchorText = anchorWarningShown
        ? t('anchor.missing')
        : sawComposer || document.querySelectorAll(COMPOSER_SELECTOR).length > 0
          ? t('anchor.found')
          : t('anchor.unknown')

      // --- project header actions -------------------------------------------
      // Every action below is optional and local to this header: it never
      // touches the keymap draft, the language preference, or the saved doc.
      const fileReady = changelogInfo.available === true
        && typeof changelogInfo.path === 'string' && changelogInfo.path !== ''
      const fileReason = fileReady
        ? null
        : changelogInfo.phase === 'missing'
          ? 'changelog.reason.missing'
          : changelogInfo.phase === 'unavailable'
            ? changelogInfo.failure === 'network'
              ? 'changelog.reason.hostOffline'
              : 'changelog.reason.hostUnavailable'
            : 'changelog.reason.loading'
      const mountedId = mountedSessionId()
      const previewReason = fileReason !== null
        ? fileReason
        : sidebarRightService === null || typeof sidebarRightService.openResource !== 'function'
          ? 'changelog.reason.previewUnavailable'
          : mountedId === null
            ? 'changelog.reason.noSession'
            : typeof closeSettings !== 'function'
              ? 'changelog.reason.closeUnavailable'
              : null
      const revealReason = fileReason !== null
        ? fileReason
        : desktopStatus === 'available'
          ? null
          : desktopStatus === 'unsupported'
            ? 'changelog.reason.desktopUnsupported'
            : desktopStatus === 'unreachable'
              ? 'changelog.reason.desktopUnreachable'
              : desktopStatus === 'checking'
                ? 'changelog.reason.desktopChecking'
                : 'changelog.reason.desktopMissing'
      const previewEnabled = previewReason === null
      const revealEnabled = revealReason === null && !revealPending
      const revealHintVisible = revealEnabled && revealHintOpen
      const reasonKeys = []
      if (previewReason !== null) reasonKeys.push(previewReason)
      if (revealReason !== null && !reasonKeys.includes(revealReason)) reasonKeys.push(revealReason)

      const showRevealHint = (event) => {
        if (!revealEnabled) return
        let nextAnchor = null
        try {
          const rect = event?.currentTarget?.getBoundingClientRect?.()
          if (rect !== null && rect !== undefined
            && Number.isFinite(rect.top) && Number.isFinite(rect.right) && Number.isFinite(rect.bottom)) {
            nextAnchor = { top: rect.top, right: rect.right, bottom: rect.bottom }
          }
        } catch {
          nextAnchor = null
        }
        setRevealHintAnchor(nextAnchor)
        setRevealHintOpen(true)
      }
      const hideRevealHint = () => { setRevealHintOpen(false) }

      const openChangelogPreview = () => {
        if (!previewEnabled) return
        const service = sidebarRightService
        const activeSession = mountedSessionId()
        const filePath = changelogInfo.path
        if (service === null || activeSession === null || typeof closeSettings !== 'function'
          || changelogInfo.available !== true || typeof filePath !== 'string') {
          setPreviewError('changelog.previewFailed')
          return
        }
        setPreviewError(null)
        const address = sessionFileAddress(activeSession, filePath)
        let pending
        try {
          // Only the resource address: DSH chooses the registered previewer.
          pending = service.openResource(address)
        } catch {
          setPreviewError('changelog.previewFailed')
          return
        }
        const accepted = () => {
          try {
            closeSettings()
          } catch {
            setPreviewError('changelog.closeFailed')
          }
        }
        if (pending !== null && pending !== undefined && typeof pending.then === 'function') {
          pending.then(accepted, () => { setPreviewError('changelog.previewFailed') })
          return
        }
        accepted()
      }

      const revealInFolder = () => {
        if (revealReason !== null || revealPending || revealInFlight) return undefined
        const service = desktopFilesService
        const filePath = changelogInfo.path
        if (service === null || typeof service.open !== 'function'
          || changelogInfo.available !== true || typeof filePath !== 'string') {
          return undefined
        }
        revealInFlight = true
        setRevealPending(true)
        setRevealError(null)
        setRevealHintOpen(false)
        return (async () => {
          try {
            const result = await service.open({ path: filePath, action: 'reveal' })
            if (result === null || typeof result !== 'object' || result.ok !== true) {
              setRevealError('changelog.revealFailed')
            }
          } catch {
            setRevealError('changelog.revealFailed')
          } finally {
            revealInFlight = false
            setRevealPending(false)
          }
        })()
      }

      const hoverProject = id => ({
        onMouseEnter: (event) => {
          setHotProject(id)
          if (id === 'reveal') showRevealHint(event)
        },
        onMouseLeave: () => {
          setHotProject(current => (current === id ? null : current))
          if (id === 'reveal') hideRevealHint()
        },
      })
      const focusProject = id => ({
        onFocus: (event) => {
          setFocusedProject(id)
          if (id === 'reveal') showRevealHint(event)
        },
        onBlur: () => {
          setFocusedProject(current => (current === id ? null : current))
          if (id === 'reveal') hideRevealHint()
        },
      })
      const linkStyle = id => ({
        ...STYLE.projectCapsule,
        ...(hotProject === id ? STYLE.projectCapsuleHot : null),
        ...(focusedProject === id ? STYLE.projectCapsuleFocus : null),
      })
      const segmentStyle = (id, enabled, revealSide) => ({
        ...STYLE.projectSegment,
        ...(revealSide ? STYLE.projectSegmentReveal : null),
        ...(enabled
          ? {
              ...(hotProject === id ? STYLE.projectSegmentHot : null),
              ...(focusedProject === id ? STYLE.projectSegmentFocus : null),
            }
          : STYLE.projectSegmentDisabled),
      })
      const hintStyle = {
        ...STYLE.projectHint,
        display: revealHintVisible ? 'block' : 'none',
        ...(revealHintAnchor !== null
          ? revealHintAnchor.top >= 44
            ? {
                left: `${revealHintAnchor.right}px`,
                top: `${Math.max(8, revealHintAnchor.top - 6)}px`,
                transform: 'translate(-100%, -100%)',
              }
            : {
                left: `${revealHintAnchor.right}px`,
                top: `${revealHintAnchor.bottom + 6}px`,
                transform: 'translateX(-100%)',
              }
          : { left: '8px', top: '8px' }),
      }

      const change = (gesture, value) => {
        setDraft(current => ({ ...current, bindings: { ...current.bindings, [gesture]: value } }))
        setError(null)
        setSaved(false)
      }

      const toggleDisabled = (gesture) => {
        setDraft(current => ({
          ...current,
          disabled: { ...current.disabled, [gesture]: !current.disabled[gesture] },
        }))
        setError(null)
        setRowError(null)
        setSaved(false)
      }

      const removeExtra = (gesture, index) => {
        setDraft(current => {
          const list = [...current.extras[gesture]]
          list.splice(index, 1)
          return { ...current, extras: { ...current.extras, [gesture]: list } }
        })
        setError(null)
        setRowError(null)
        setSaved(false)
      }

      const record = (gesture) => {
        if (armed === gesture) {
          cancelRecording()
          setArmed(null)
          return
        }
        cancelRecording()
        setRowError(null)
        setRowWarning(null)
        setArmed(gesture)
        startRecording(gesture, {
          // Only the draft may decide a conflict: a chord recorded here and not
          // saved yet must still block a second recording.
          conflict: (chord) => {
            const owner = ownerIn(draft, chord)
            if (owner === null) return null
            return { key: 'error.conflict', params: { row: t(`row.${owner.gesture}`) } }
          },
          accept: (chord, warning) => {
            setDraft(current => ({
              ...current,
              extras: { ...current.extras, [gesture]: [...current.extras[gesture], chord] },
            }))
            setArmed(null)
            setRowWarning(warning === null ? null : { gesture, key: warning, params: { chord: formatChord(chord) } })
            setError(null)
            setSaved(false)
          },
          reject: (refusal) => {
            setArmed(null)
            setRowError({ gesture, key: refusal.key, params: refusal.params })
            setError(null)
            setSaved(false)
          },
          stop: () => { setArmed(null) },
        })
      }

      // A save, discard or import ends any recording: the chord that was being
      // waited for belongs to a draft that is about to be replaced.
      const disarm = () => {
        cancelRecording()
        setArmed(null)
      }

      const discard = () => {
        disarm()
        setDraft(copyConfig(liveConfig()))
        setSchemeSync(n => n + 1)
        setError(null)
        setRowError(null)
        setRowWarning(null)
        setSaved(false)
      }

      const restoreDefault = () => {
        disarm()
        applyConfig(defaultConfig())
        setDraft(copyConfig(liveConfig()))
        setSchemeSync(n => n + 1)
        setPresetDraft(preset)
        setError(null)
        setRowError(null)
        setRowWarning(null)
        setSaved(true)
        setIoStatus(null)
        setIoError(null)
      }

      const save = () => {
        disarm()
        const next = { preset: presetDraft, ...draft }
        const refusal = validateConfig(next)
        if (refusal !== null) {
          setError({ key: refusal })
          setSaved(false)
          return
        }
        applyConfig(next)
        setDraft(copyConfig(liveConfig()))
        setSchemeSync(n => n + 1)
        setError(null)
        setRowError(null)
        setRowWarning(null)
        setSaved(true)
      }

      const choosePreset = (next) => {
        disarm()
        applyConfig({ ...liveConfig(), preset: next })
        setPresetDraft(preset)
        setDraft(copyConfig(liveConfig()))
        setSchemeSync(n => n + 1)
        setError(null)
        setSaved(false)
        setIoStatus(null)
        setIoError(null)
      }

      const exportDoc = () => {
        setIoText(buildExportDocument())
        setIoStatus(null)
        setIoError(null)
      }

      const copyDoc = () => {
        const text = buildExportDocument()
        setIoText(text)
        const clipboard = window.navigator?.clipboard
        if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
          setIoError('io.copyFailed')
          setIoStatus(null)
          return
        }
        clipboard.writeText(text).then(
          () => { setIoError(null); setIoStatus('io.copied') },
          () => { setIoError('io.copyFailed'); setIoStatus(null) },
        )
      }

      const importDoc = () => {
        disarm()
        const result = parseImportDocument(ioText)
        if (result.error !== undefined) {
          setIoError(result.error)
          setIoStatus(null)
          return
        }
        applyConfig(result.config)
        setDraft(copyConfig(liveConfig()))
        setSchemeSync(n => n + 1)
        setPresetDraft(preset)
        setError(null)
        setRowError(null)
        setRowWarning(null)
        setSaved(false)
        setIoError(null)
        setIoStatus('io.imported')
      }

      // The same snapshot the console API returns: one click for bug reports.
      // Without a clipboard the JSON lands in the export box, so it can still
      // be selected and copied by hand.
      const copyDiagnostics = () => {
        const text = inspect()
        const clipboard = window.navigator?.clipboard
        if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
          setIoText(text)
          setIoError('io.copyFailed')
          setIoStatus(null)
          return
        }
        clipboard.writeText(text).then(
          () => { setError(null); setIoError(null); setIoStatus('io.copied') },
          () => { setIoText(text); setIoError('io.copyFailed'); setIoStatus(null) },
        )
      }

      return h('div', { style: STYLE.page },
        h('div', { style: STYLE.pageHeader },
          h('div', { style: STYLE.headerRow },
            h('h2', { style: STYLE.pageTitle }, t('page.title')),
            h('div', {
              style: STYLE.projectGroup,
              role: 'group',
              'aria-label': t('project.info'),
            },
              h('a', {
                href: GITHUB_URL,
                target: '_blank',
                rel: 'noopener noreferrer',
                style: linkStyle('github'),
                title: t('project.githubLink'),
                'aria-label': t('project.githubLink'),
                ...hoverProject('github'),
                ...focusProject('github'),
              }, h(GitHubIcon), h('span', null, t('project.github'))),
              h('a', {
                href: NPM_URL,
                target: '_blank',
                rel: 'noopener noreferrer',
                style: linkStyle('npm'),
                title: t('project.npmLink'),
                'aria-label': t('project.npmLink'),
                ...hoverProject('npm'),
                ...focusProject('npm'),
              }, h(NpmIcon), h('span', null, t('project.npm'))),
              h('span', { style: STYLE.projectVersion }, `v${VERSION}`),
              h('div', { style: STYLE.projectSegmented },
                h('button', {
                  type: 'button',
                  style: segmentStyle('changelog', previewEnabled, false),
                  disabled: !previewEnabled,
                  onClick: openChangelogPreview,
                  ...hoverProject('changelog'),
                  ...focusProject('changelog'),
                }, h('span', null, t('project.changelog'))),
                h('button', {
                  type: 'button',
                  style: segmentStyle('reveal', revealEnabled, true),
                  disabled: !revealEnabled,
                  'aria-label': revealReason !== null
                    ? t(revealReason)
                    : revealPending ? t('changelog.revealing') : t('project.reveal'),
                  'aria-describedby': revealEnabled ? REVEAL_HINT_ID : undefined,
                  'aria-busy': revealPending ? true : undefined,
                  onClick: revealInFolder,
                  ...hoverProject('reveal'),
                  ...focusProject('reveal'),
                }, h(FolderIcon))),
            ),
          ),
          h('span', {
            id: REVEAL_HINT_ID,
            role: 'tooltip',
            style: hintStyle,
            'aria-hidden': revealHintVisible ? undefined : 'true',
          }, t('project.reveal')),
          reasonKeys.map(key => h('p', {
            key: `reason-${key}`,
            style: STYLE.projectNotice,
            role: 'status',
          }, t(key))),
          previewError === null ? null : h('p', {
            key: 'preview-error',
            style: STYLE.projectAlert,
            role: 'alert',
          }, t(previewError)),
          revealError === null ? null : h('p', {
            key: 'reveal-error',
            style: STYLE.projectAlert,
            role: 'alert',
          }, t(revealError))),
        h('div', { style: STYLE.statusBox, role: 'status' },
          h('div', { style: STYLE.statusText }, status),
          draftStatus === null ? null : h('div', { style: STYLE.statusDraft }, draftStatus),
          h('div', { style: STYLE.statusHost }, hostText)),
        h('div', { style: STYLE.sectionTitle }, t('preset.title')),
        h('div', { style: STYLE.presetList, role: 'radiogroup', 'aria-label': t('preset.title') },
          h(PresetCard, {
            title: t('preset.dsh'),
            description: t('preset.dsh.desc'),
            selected: presetDraft === 'dsh',
            onSelect: () => choosePreset('dsh'),
          }),
          h(PresetCard, {
            title: t('preset.plugin'),
            description: t('preset.plugin.desc'),
            selected: presetDraft === 'plugin',
            onSelect: () => choosePreset('plugin'),
          })),
        presetDraft === 'plugin' ? h('div', { style: STYLE.rows },
          GESTURES.map(gesture => h(GestureRow, {
            key: gesture.id,
            keyCap: gesture.keyCap,
            value: draft.bindings[gesture.id],
            label: t('select.aria', { key: gesture.keyCap }),
            options,
            onChange: (event) => { change(gesture.id, event.target.value) },
            disabled: draft.disabled[gesture.id],
            disabledLabel: t('chord.disable'),
            disabledAria: t('chord.disableAria', { key: gesture.keyCap }),
            onToggleDisabled: () => { toggleDisabled(gesture.id) },
            extras: draft.extras[gesture.id],
            removeLabel: (chord) => t('chord.remove', { chord: formatChord(chord) }),
            onRemoveExtra: (index) => { removeExtra(gesture.id, index) },
            armed: armed === gesture.id,
            recordLabel: t('chord.record'),
            recordingLabel: t('chord.recording'),
            onRecord: () => { record(gesture.id) },
            warning: rowWarning !== null && rowWarning.gesture === gesture.id
              ? t(rowWarning.key, rowWarning.params)
              : null,
            error: rowError !== null && rowError.gesture === gesture.id
              ? t(rowError.key, rowError.params)
              : null,
          }))) : null,
        presetDraft === 'plugin' && error !== null
          ? h('p', { style: STYLE.error, role: 'alert' }, t(error.key, error.params))
          : null,
        presetDraft === 'plugin' ? h('div', { style: STYLE.actions },
          saved && error === null ? h('span', { style: STYLE.status, role: 'status' }, t('status.saved')) : null,
          h('button', {
            type: 'button',
            style: { ...STYLE.button, ...(atPluginDefault ? STYLE.secondaryDisabled : STYLE.secondary) },
            disabled: atPluginDefault,
            onClick: restoreDefault,
          }, t('button.restoreDefault')),
          h('button', {
            type: 'button',
            style: { ...STYLE.button, ...STYLE.secondary },
            onClick: discard,
          }, t('button.discard')),
          h('button', {
            type: 'button',
            style: { ...STYLE.button, ...(dirty ? STYLE.primary : STYLE.primaryDisabled) },
            disabled: !dirty,
            onClick: save,
          }, t('button.save'))) : null,
        h(SchemeLibrarySection, {
          t,
          draft,
          draftDirty: dirty,
          draftPreset: presetDraft,
          targetRef: schemeTargetRef,
          syncVersion: schemeSync,
        }),
        h('div', { style: STYLE.sectionTitle }, t('sideChat.title')),
        h('p', {
          style: sideChatMode === null ? STYLE.sideChatMissing : STYLE.sideChatMode,
          role: 'status',
        }, sideChatUnsupported
          ? t('sideChat.unsupported')
          : sideChatNamespace === null
            ? t('sideChat.missing')
            : sideChatMode === null
              ? t('sideChat.loading')
              : t(sideChatMode === 'mod-enter' ? 'sideChat.mode.modEnter' : 'sideChat.mode.enter')),
        sideChatMode === null ? null : h('div', { style: STYLE.sideChatRow },
          h('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': sideChatFollow,
            'aria-label': t('sideChat.follow'),
            style: { ...STYLE.switch, ...(sideChatFollow ? STYLE.switchOn : STYLE.switchOff) },
            onClick: () => { setSideChatFollow(!sideChatFollow) },
          }, h('span', {
            style: { ...STYLE.switchKnob, ...(sideChatFollow ? { transform: 'translateX(16px)' } : null) },
          })),
          h('div', { style: STYLE.sideChatCopy },
            h('p', { style: STYLE.sideChatFollow }, t('sideChat.follow')),
            h('p', { style: STYLE.sideChatNote }, t('sideChat.limit')),
            sideChatConflict ? h('p', { style: STYLE.sideChatWarn, role: 'alert' }, t('sideChat.conflict')) : null,
            sideChatFollow && sideChatRejected ? h('p', { style: STYLE.sideChatWarn, role: 'alert' }, t('sideChat.rejected')) : null,
            sideChatFollow && !sideChatRejected ? h('span', { style: STYLE.sideChatOk, role: 'status' }, t('sideChat.synced')) : null)),
        h('div', { style: STYLE.anchorRow },
          h('p', { style: STYLE.anchor }, anchorText),
          h('button', {
            type: 'button',
            style: { ...STYLE.smallButton, ...STYLE.secondary },
            onClick: copyDiagnostics,
          }, t('diagnostics.copy'))),
        storageFailed ? h('p', { style: STYLE.note, role: 'status' }, t('storage.volatile')) : null,
        h('div', { style: STYLE.sectionTitle }, t('io.title')),
        h('textarea', {
          style: STYLE.textarea,
          value: ioText,
          placeholder: 'JSON',
          'aria-label': t('io.title'),
          onChange: (event) => {
            setIoText(event.target.value)
            setIoStatus(null)
            setIoError(null)
          },
        }),
        h('div', { style: STYLE.ioButtons },
          h('button', {
            type: 'button',
            style: { ...STYLE.smallButton, ...STYLE.secondary },
            onClick: exportDoc,
          }, t('io.export')),
          h('button', {
            type: 'button',
            style: { ...STYLE.smallButton, ...STYLE.secondary },
            onClick: copyDoc,
          }, t('io.copy')),
          h('button', {
            type: 'button',
            style: { ...STYLE.smallButton, ...STYLE.secondary },
            onClick: importDoc,
          }, t('io.import')),
          ioStatus === null ? null : h('span', { style: STYLE.status, role: 'status' }, t(ioStatus))),
        ioError === null ? null : h('p', { style: STYLE.error, role: 'alert' }, t(ioError)),
        h('div', { style: STYLE.languageRow },
          h('label', {
            htmlFor: 'composer-enter-newline-language',
            style: STYLE.languageLabel,
          }, t('language.title')),
          h('select', {
            id: 'composer-enter-newline-language',
            style: STYLE.languageSelect,
            value: languagePreference,
            'aria-label': t('language.title'),
            onChange: (event) => { setLanguagePreference(event.target.value) },
          }, LANGUAGE_OPTIONS.map(option => h('option', { key: option, value: option },
            option === 'system' ? t('language.system') : option === 'zh' ? '中文' : 'English')))),
        h('p', { style: STYLE.languageHint }, t('language.hint')))
    }

    /**
     * Navigation icon for this settings section; inherits the row colour.
     * @param props - requested square edge in pixels.
     * @returns the icon element.
     */
    function SettingsIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 36 36',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
        style: { display: 'block' },
      },
      h('path', { d: 'M25.5 9.5V19.5H13.5' }),
      h('path', { d: 'M18.5 14.5L13.5 19.5L18.5 24.5' }))
    }

    return {
      inject: ['slots', 'locale'],
      // Exposed for the bundled check (`npm test`); nothing in DSH reads it.
      __test: {
        DEFAULT_BINDINGS, DEFAULT_DISABLED, GESTURES, ORIGINAL_CHORDS, VERSION,
        CONFIG_KEY, LEGACY_BINDINGS_KEY, LEGACY_PRESET_KEY, SIDE_CHAT_KEY, HOST_NS, DISABLED,
        SCHEMES_KEY, SCHEMES_LOCAL_KEY, SCHEMES_VERSION, SCHEMES_MAX_COUNT, SCHEMES_NAME_MAX,
        SCHEME_ID_RE, SCHEMES_GESTURES,
        isPlainData, hasExactDataKeys, schemeNameText, schemeNameKey, parseSchemeName,
        parseSchemeDoc, parseSchemeEntry, parseSchemeLibrary, parseSchemeMirror, reduceSchemeLibrary,
        matchingSchemeIds, schemeDeepCopy, sameSchemeValue, sameSchemeLibrary, createSchemeId,
        submitSchemeAction, enableLocalSchemes, resetLocalSchemes, currentLibrary, schemesWritable,
        LANGUAGE_KEY, LANGUAGE_OPTIONS, DEFAULT_LANGUAGE,
        normalizeLanguagePreference, resolveSystemLanguage, activeLanguage, systemLanguage,
        setLanguagePreference, translate,
        GITHUB_URL, NPM_URL, CHANGELOG_ROUTE, CHANGELOG_FETCH_ROUTE, REVEAL_HINT_ID, sessionFileAddress,
        normalizeBindings, sameBindings, normalizeConfig, sameConfig, sameParts,
        validateConfig, defaultConfig, copyConfig,
        chordOf, canonicalChord, parseChord, formatChord, chordProblem, chordWarning, ownerIn,
        buildExportDocument, parseImportDocument,
        menuState, isComposerShaped, getStatus,
        findSideChatNamespace, projectSideChatMode, readSideChatMode, sidebarSupportsSideChatSubmit,
        isOriginalChord, liveConfig,
        JUMP_COMMAND_ID, JUMP_COMMAND_PREFIX, SUMMARY_ATTR, SHORTCUT_LIVE_ATTR,
        shortcutSummaryModel, dshShortcutConflict, findInputSection,
        findShortcutDialog, findOwnJumpRow, ownJumpCatalogRow,
      },
      apply(ctx) {
        ctx.effect(() => {
          const onBlur = () => { resetComposition() }
          window.addEventListener('keydown', onKeyDown, true)
          window.addEventListener('compositionstart', onCompositionStart, true)
          window.addEventListener('compositionend', onCompositionEnd, true)
          window.addEventListener('blur', onBlur)
          return () => {
            window.removeEventListener('keydown', onKeyDown, true)
            window.removeEventListener('compositionstart', onCompositionStart, true)
            window.removeEventListener('compositionend', onCompositionEnd, true)
            window.removeEventListener('blur', onBlur)
            resetComposition()
            // A reload while a chord is being recorded must not leave the
            // recorder's capture listener behind.
            cancelRecording()
          }
        }, 'composer-enter-newline: composer keydown remap')

        // The busy-send preference decides which gesture carries which mode;
        // without the settings service every send falls back to plain Enter.
        // The same service carries the side card's own settings row, which the
        // follow switch projects this plugin's mapping onto, and this plugin's
        // own row, which holds the shared configuration.
        let stopSideChat = null
        let stopHost = null
        const readSidebarVersion = () => {
          try {
            return typeof ctx.get === 'function' ? ctx.get('betterSidebar')?.version : undefined
          } catch {
            return undefined
          }
        }
        if (typeof ctx.inject === 'function') {
          ctx.inject(['configForms'], (scope) => {
            try {
              conversationForm = scope.configForms.get('ui-conversation')
            } catch {
              conversationForm = null
            }
            try {
              stopSideChat = watchSideChat(scope.configForms, readSidebarVersion)
            } catch {
              stopSideChat = null
            }
            try {
              stopHost = attachHost(scope.configForms)
            } catch {
              stopHost = null
            }
          })
          // A sidebar installed after this plugin can provide its service after
          // the settings mirror already loaded; re-read its version then.
          ctx.inject(['betterSidebar'], () => {
            if (rescanSideChat !== null) rescanSideChat()
          })
          // Optional official right-sidebar preview + session-scoped resource
          // navigation. Older Hosts skip these callbacks and the affected
          // header segment stays disabled with a local explanation.
          try {
            ctx.inject(['sidebarRight'], (scope) => {
              let service
              try {
                service = scope?.sidebarRight
                  ?? (typeof scope?.get === 'function' ? scope.get('sidebarRight') : undefined)
              } catch {
                service = undefined
              }
              if (service === undefined || service === null) return
              const release = attachSidebarRight(service)
              if (scope !== null && scope !== undefined && typeof scope.effect === 'function') {
                scope.effect(() => release, 'composer-enter-newline: right sidebar preview')
              }
            })
          } catch { /* optional service unavailable */ }
          // Optional official Host desktop file operation. reveal must go
          // through this remote; the browser never builds a local command.
          try {
            ctx.inject(['remote', 'remote.desktopFiles'], (scope) => {
              let service
              try {
                const remote = scope?.remote
                  ?? (typeof scope?.get === 'function' ? scope.get('remote') : undefined)
                service = remote?.desktopFiles
              } catch {
                service = undefined
              }
              if (service === undefined || service === null) return
              const release = attachDesktopFiles(service)
              if (scope !== null && scope !== undefined && typeof scope.effect === 'function') {
                scope.effect(() => release, 'composer-enter-newline: official desktop files')
              }
            })
          } catch { /* optional service unavailable */ }
        }
        ctx.effect(() => () => {
          if (stopSideChat !== null) {
            stopSideChat()
            stopSideChat = null
          }
          if (stopHost !== null) {
            stopHost()
            stopHost = null
          }
          detachSidebarRight()
          detachDesktopFiles()
        }, 'composer-enter-newline: settings subscriptions')

        ctx.effect(() => {
          let release = ctx.locale.register(NS, DICT)
          reregisterLocaleDictionaries = () => {
            release()
            release = ctx.locale.register(NS, DICT)
          }
          return () => {
            reregisterLocaleDictionaries = null
            release()
          }
        }, 'composer-enter-newline: dictionaries')

        ctx.effect(() => {
          window.addEventListener('languagechange', onSystemLanguageChange)
          return () => { window.removeEventListener('languagechange', onSystemLanguageChange) }
        }, 'composer-enter-newline: system language')

        const t = translate
        shortcutT = t

        // Both the browser console and the Settings page read this object; it
        // is removed again on dispose only if it is still ours.
        ctx.effect(() => {
          window.__dshEnterNewline = DIAGNOSTICS
          return () => {
            if (window.__dshEnterNewline === DIAGNOSTICS) delete window.__dshEnterNewline
          }
        }, 'composer-enter-newline: diagnostics')

        console.info(LOG, 'active', {
          preset,
          bindings: { ...bindings },
          disabled: { ...disabled },
          extras: liveConfig().extras,
          language: { preference: languagePreference, resolved: activeLanguage() },
        })

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'composer-enter-newline',
          order: 5,
          label: () => t('nav'),
          locale: NS,
        }, SettingsPage))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'composer-enter-newline',
        }, SettingsIcon))

        // Official shortcut reference: an optional service for the conflict
        // check + the one editable jump row. The read-only summary itself does
        // not depend on the service and is still installed if it is missing.
        if (typeof ctx.inject === 'function') {
          try {
            ctx.inject(['shortcuts'], (scope) => {
              let service
              try {
                service = scope?.shortcuts ?? (typeof scope?.get === 'function' ? scope.get('shortcuts') : undefined)
              } catch {
                service = undefined
              }
              if (service === undefined || service === null) return
              attachShortcutService(service)
              if (scope !== null && scope !== undefined && typeof scope.effect === 'function') {
                scope.effect(() => () => { detachShortcutService(service) }, 'composer-enter-newline: official shortcuts')
              }
            })
          } catch (error) {
            debugShortcutOnce('official shortcuts injection failed', error)
          }
        }
        ctx.effect(() => () => { teardownShortcutReference() }, 'composer-enter-newline: official shortcut reference')
        configureShortcutSurface()
      },
    }
  },
})
