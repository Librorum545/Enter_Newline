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
    const { useState, useEffect } = React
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
    const VERSION = '1.6.1'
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
    /**
     * chordMap value for an original key the user turned off. A unique object,
     * so no action string can ever be mistaken for it.
     */
    const DISABLED = Object.freeze({ disabled: true })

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
    function applyConfig(next) {
      const normalized = normalizeConfig(next)
      preset = normalized.preset
      bindings = normalized.bindings
      disabled = normalized.disabled
      extras = normalized.extras
      rebuildChordMap()
      const stored = persist(CONFIG_KEY, JSON.stringify(liveConfig()))
      console.info(LOG, stored ? 'configuration saved' : 'configuration saved (not persisted)', liveConfig())
      // The side card's mode is a projection of the Enter row: re-project on change.
      reconcileSideChat()
      scheduleHostWrite()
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
      rebuildChordMap()
    }

    loadConfig()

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
    /**
     * A change was saved while the Host could not take it (still loading, or
     * never served) and must reach the document once it can.
     */
    let hostLocalDirty = false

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
      const changed = !sameConfig(next, liveConfig())
      preset = next.preset
      bindings = next.bindings
      disabled = next.disabled
      extras = next.extras
      rebuildChordMap()
      persist(CONFIG_KEY, JSON.stringify(liveConfig()))
      if (changed) {
        console.info(LOG, 'Host settings adopted', liveConfig())
        reconcileSideChat()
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
        notifyPage()
        return
      }
      hostStatus = snapshot.status === 'ready' || snapshot.status === 'loading'
        ? snapshot.status
        : 'unavailable'
      hostRevision = typeof snapshot.revision === 'number' ? snapshot.revision : null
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
      if (hostLocalDirty) {
        hostLocalDirty = false
        void writeHost()
        notifyPage()
        return
      }
      if (snapshot.value === undefined) {
        notifyPage()
        return
      }
      adoptHost(snapshot)
    }

    /**
     * Write the whole document to the Host, one field per path op.
     * @param target - the document to write; defaults to the live one.
     * @returns whether the Host accepted the write.
     */
    async function writeHost(target = liveConfig()) {
      if (hostForm === null || hostStatus !== 'ready') return false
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
      if (form === null || form === undefined || typeof form.subscribe !== 'function') return () => {}
      hostForm = form
      // A fresh subscription starts from the document as it is now: an earlier
      // refusal says nothing about this one. A save that never reached the Host
      // is kept, because the document still has not seen it.
      hostRejected = false
      hostOffline = false
      const off = form.subscribe(syncHost)
      syncHost()
      return () => {
        off()
        hostForm = null
        hostStatus = 'unavailable'
        hostRevision = null
        hostPending = 0
        hostWriteQueued = false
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
      session.accept(chord, chordWarning(chord))
    }

    // --- diagnostics --------------------------------------------------------

    /**
     * The live state of the plugin, for the console API and the Settings page.
     * @returns a JSON-friendly snapshot.
     */
    function getStatus() {
      const composers = document.querySelectorAll(COMPOSER_SELECTOR).length
      const host = hostState()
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
        'error.noNewline': '至少要有一个按键用于换行, 否则草稿无法换行',
        'error.allNewline': '所有可用按键都设为换行, 将无法用键盘发送草稿',
        'error.action': '有按键的动作无效, 请重新选择',
        'error.reserved': '{chord} 会先被浏览器或系统处理, 插件拦不住, 请换一个组合',
        'error.printable': '{chord} 没有修饰键, 会吃掉正常输入, 请加上 Ctrl 或 Alt',
        'error.escape': 'Esc 用于取消录制和取消待发送, 不能绑定',
        'error.conflict': '{row} 已经用了这个组合键',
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
      },
      en: {
        'nav': 'Enter newline',
        'page.title': 'Enter newline',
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
        'sideChat.mode.enter': 'Side-chat submit key: Enter sends · Shift+Enter breaks the line (read-only, always the side card\'s own setting)',
        'sideChat.mode.modEnter': 'Side-chat submit key: Ctrl/Cmd+Enter sends · Enter and Shift+Enter break the line (read-only, always the side card\'s own setting)',
        'sideChat.follow': 'Follow this plugin\'s mapping',
        'sideChat.limit': 'The side card supports only send / line break in this version, so Shift+Enter keeps its behavior.',
        'sideChat.synced': 'Synced',
        'sideChat.rejected': 'The side card refused the write and keeps its value; the next save retries.',
        'sideChat.conflict': 'The side card holds another mode you picked there; following was turned off.',
        'diagnostics.copy': 'Copy diagnostics',
        'storage.volatile': 'Browser storage is unavailable; this setting only lasts for this session.',
        'storage.host': 'Synced to the Host settings document: every browser on this profile shares it.',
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
        'error.noNewline': 'At least one key must insert a line break, or the draft can never break a line.',
        'error.allNewline': 'Every available key inserts a line break, so the draft could never be sent from the keyboard.',
        'error.action': 'One key has an invalid action; pick an action again.',
        'error.reserved': '{chord} belongs to the browser or the system, so the plugin can never see it. Pick another chord.',
        'error.printable': '{chord} has no modifier and would eat real typing. Add Ctrl or Alt.',
        'error.escape': 'Esc cancels recording and a deferred send, so it cannot be bound.',
        'error.conflict': '{row} already uses this chord.',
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
      },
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
     * The Settings page: preset cards, the one-line effective summary, gesture
     * selects, Restore plugin default / Discard / Save, self-check, and
     * export/import.
     * @param props - slot props; `t` is bound to this plugin's namespace.
     * @returns the section content.
     */
    function SettingsPage({ t }) {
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
      const [ioText, setIoText] = useState('')
      const [ioStatus, setIoStatus] = useState('')
      const [ioError, setIoError] = useState('')
      // The side card writes its own settings, so this page cannot learn about
      // a change from its own state: it re-renders on the sync store instead.
      const [, setPageTick] = useState(0)

      useEffect(() => subscribePage(() => { setPageTick(tick => tick + 1) }), [])
      // A page that unmounts mid-recording must not leave the window listener
      // (and the modal keyboard state) behind.
      useEffect(() => () => { cancelRecording() }, [])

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
        setError(null)
        setRowError(null)
        setRowWarning(null)
        setSaved(false)
      }

      const restoreDefault = () => {
        disarm()
        applyConfig(defaultConfig())
        setDraft(copyConfig(liveConfig()))
        setPresetDraft(preset)
        setError(null)
        setRowError(null)
        setRowWarning(null)
        setSaved(true)
        setIoStatus('')
        setIoError('')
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
        setError(null)
        setRowError(null)
        setRowWarning(null)
        setSaved(true)
      }

      const choosePreset = (next) => {
        disarm()
        applyConfig({ ...liveConfig(), preset: next })
        setPresetDraft(preset)
        setError(null)
        setSaved(false)
        setIoStatus('')
        setIoError('')
      }

      const exportDoc = () => {
        setIoText(buildExportDocument())
        setIoStatus('')
        setIoError('')
      }

      const copyDoc = () => {
        const text = buildExportDocument()
        setIoText(text)
        const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
        if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
          setIoError(t('io.copyFailed'))
          setIoStatus('')
          return
        }
        clipboard.writeText(text).then(
          () => { setIoError(''); setIoStatus(t('io.copied')) },
          () => { setIoError(t('io.copyFailed')); setIoStatus('') },
        )
      }

      const importDoc = () => {
        disarm()
        const result = parseImportDocument(ioText)
        if (result.error !== undefined) {
          setIoError(t(result.error))
          setIoStatus('')
          return
        }
        applyConfig(result.config)
        setDraft(copyConfig(liveConfig()))
        setPresetDraft(preset)
        setError(null)
        setRowError(null)
        setRowWarning(null)
        setSaved(false)
        setIoError('')
        setIoStatus(t('io.imported'))
      }

      // The same snapshot the console API returns: one click for bug reports.
      // Without a clipboard the JSON lands in the export box, so it can still
      // be selected and copied by hand.
      const copyDiagnostics = () => {
        const text = inspect()
        const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
        if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
          setIoText(text)
          setIoError(t('io.copyFailed'))
          setIoStatus('')
          return
        }
        clipboard.writeText(text).then(
          () => { setError(''); setIoError(''); setIoStatus(t('io.copied')) },
          () => { setIoText(text); setIoError(t('io.copyFailed')); setIoStatus('') },
        )
      }

      return h('div', { style: STYLE.page },
        h('h2', { style: STYLE.pageTitle }, t('page.title')),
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
            setIoStatus('')
            setIoError('')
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
          ioStatus === '' ? null : h('span', { style: STYLE.status, role: 'status' }, ioStatus)),
        ioError === '' ? null : h('p', { style: STYLE.error }, ioError))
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
        normalizeBindings, sameBindings, normalizeConfig, sameConfig, sameParts,
        validateConfig, defaultConfig, copyConfig,
        chordOf, canonicalChord, parseChord, formatChord, chordProblem, chordWarning, ownerIn,
        buildExportDocument, parseImportDocument,
        menuState, isComposerShaped, getStatus,
        findSideChatNamespace, projectSideChatMode, readSideChatMode, sidebarSupportsSideChatSubmit,
        isOriginalChord, liveConfig,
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
        }, 'composer-enter-newline: settings subscriptions')

        ctx.effect(() => ctx.locale.register(NS, DICT), 'composer-enter-newline: dictionaries')
        const t = ctx.locale.bind(NS)

        // Both the browser console and the Settings page read this object; it
        // is removed again on dispose only if it is still ours.
        ctx.effect(() => {
          window.__dshEnterNewline = DIAGNOSTICS
          return () => {
            if (window.__dshEnterNewline === DIAGNOSTICS) delete window.__dshEnterNewline
          }
        }, 'composer-enter-newline: diagnostics')

        console.info(LOG, 'active', { preset, bindings: { ...bindings }, disabled: { ...disabled }, extras: liveConfig().extras })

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
      },
    }
  },
})
