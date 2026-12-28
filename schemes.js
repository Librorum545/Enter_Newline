/**
 * Pure contract for the named key-scheme library introduced in 1.8.0.
 *
 * The Host half imports this module to validate the `schemes` field before a
 * settings write is persisted. The browser half keeps an equivalent pure
 * implementation (it has no ESM import channel inside the DSH client bundle,
 * which is loaded as a classic script through `window.__ModuleLoader__.load`);
 * `test/schemes.test.mjs` drives both implementations through the same corpus
 * so the two ends cannot drift apart silently.
 *
 * Nothing here touches storage, the DOM, or the live keymap.
 */

/** Maximum number of saved schemes in one profile library. */
export const MAX_SCHEMES = 8
/** Maximum scheme name length, counted in Unicode code points. */
export const MAX_SCHEME_NAME = 24
/** Stable ASCII id shape: `s_` followed by 128 random bits as lowercase hex. */
export const SCHEME_ID_PATTERN = /^s_[0-9a-f]{32}$/
/** Gestures a key configuration configures, in display order. */
export const GESTURES = Object.freeze(['enter', 'ctrlEnter', 'shiftEnter'])
/** The three actions one gesture can carry. */
export const ACTIONS = Object.freeze(['newline', 'steer', 'queue'])
/** Original key of each gesture (its fixed chord). */
export const ORIGINAL_CHORDS = Object.freeze({ enter: 'Enter', ctrlEnter: 'Ctrl+Enter', shiftEnter: 'Shift+Enter' })
const DEFAULT_BINDINGS = Object.freeze({ enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' })
const DEFAULT_DISABLED = Object.freeze({ enter: false, ctrlEnter: false, shiftEnter: false })

/**
 * @param value - any candidate.
 * @returns whether the value is a plain object (not null, not an array).
 */
export function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * @param value - candidate object.
 * @param keys - exact enumerable own keys expected.
 * @returns whether the object carries exactly those keys.
 */
export function hasExactKeys(value, keys) {
  if (!isPlainObject(value)) return false
  const own = Object.keys(value)
  return own.length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

/**
 * Trim a scheme name without touching interior spacing.
 * @param raw - candidate name.
 * @returns the trimmed string, or null when the input is not a string.
 */
export function normalizeSchemeName(raw) {
  return typeof raw === 'string' ? raw.trim() : null
}

/**
 * @param name - a trimmed valid scheme name.
 * @returns the comparison key used for duplicate detection.
 */
export function schemeNameKey(name) {
  return name.normalize('NFC').toLowerCase()
}

/**
 * Validate a raw (possibly untrimmed) scheme name.
 * @param raw - candidate name.
 * @returns `{ ok: true, name }` with the trimmed name, or `{ ok: false, code }`.
 */
export function parseSchemeName(raw) {
  const name = normalizeSchemeName(raw)
  if (name === null) return { ok: false, code: 'scheme.name.invalid' }
  if (name === '') return { ok: false, code: 'scheme.name.empty' }
  if (Array.from(name).length > MAX_SCHEME_NAME) return { ok: false, code: 'scheme.name.tooLong' }
  return { ok: true, name }
}

// --- chord legality (kept in lock-step with client.js) ----------------------

const MODIFIER_KEYS = new Set([
  'Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock',
  'Super', 'Hyper', 'OS', 'Fn', 'FnLock', 'Symbol', 'SymbolLock',
])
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
const RESERVED_CTRL = new Set([
  'A', 'C', 'D', 'F', 'G', 'H', 'J', 'L', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
  'Tab', '1', '2', '3', '4', '5', '6', '7', '8', '9',
])
const RESERVED_CTRL_SHIFT = new Set(['I', 'J', 'C', 'T', 'N', 'W', 'P', 'Tab', 'Delete'])
const RESERVED_ALT = new Set(['F4', 'Tab', 'Space', 'PrintScreen'])
const RESERVED_PLAIN = new Set(['F1', 'F3', 'F5', 'F6', 'F10', 'F11', 'F12'])
const LONE_ALLOWED = new Set(['F2', 'F4', 'F7', 'F8', 'F9'])

/**
 * Canonicalize a hand-written chord exactly like the import path does.
 * @param text - candidate chord text.
 * @returns the canonical chord, or null.
 */
export function canonicalChord(text) {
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
      || lower === 'meta' || lower === 'mod') ctrl = true
    else if (lower === 'alt' || lower === 'option' || lower === 'opt') alt = true
    else if (lower === 'shift') shift = true
    else if (key === null) key = KEY_NAMES.get(lower) ?? (part.length === 1 ? part.toUpperCase() : part)
    else return null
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
 * @param chord - canonical chord.
 * @returns `{ ctrl, alt, shift, key }`, or null.
 */
export function parseChord(chord) {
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

/**
 * @param chord - canonical chord.
 * @returns a translation key for an illegal chord, or null.
 */
export function chordProblem(chord) {
  const parsed = parseChord(chord)
  if (parsed === null) return 'error.printable'
  const { ctrl, alt, shift, key } = parsed
  if (key === 'Escape') return 'error.escape'
  if (!ctrl && !alt) {
    if (key === 'Enter') return null
    if (RESERVED_PLAIN.has(key)) return 'error.reserved'
    if (LONE_ALLOWED.has(key)) return null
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
 * Validate a canonical configuration document for saving.
 * @param config - complete canonical document.
 * @returns refusal translation key, or null.
 */
export function validateConfig(config) {
  const taken = new Set(Object.values(ORIGINAL_CHORDS))
  for (const gesture of GESTURES) {
    if (!ACTIONS.includes(config.bindings[gesture])) return 'error.action'
    for (const chord of config.extras[gesture]) {
      const problem = chordProblem(chord)
      if (problem !== null) return problem
      if (taken.has(chord)) return 'error.duplicate'
      taken.add(chord)
    }
  }
  const effective = []
  for (const gesture of GESTURES) {
    if (!config.disabled[gesture]) effective.push(config.bindings[gesture])
    if (config.extras[gesture].length > 0) effective.push(config.bindings[gesture])
  }
  if (!effective.includes('newline')) return 'error.noNewline'
  if (!effective.some(action => action === 'steer' || action === 'queue')) return 'error.allNewline'
  return null
}

/**
 * Strictly parse one four-field key configuration document.
 *
 * Mirrors the browser import path: exact key sets, exact types, canonicalize
 * each extra chord, then apply the existing save-time rules. Extra keys and
 * implicit defaults are refused, never silently dropped or filled in.
 * @param raw - candidate document.
 * @returns `{ ok: true, doc }` or `{ ok: false, code }`.
 */
export function parseSchemeDoc(raw) {
  if (!hasExactKeys(raw, ['preset', 'bindings', 'disabled', 'extras'])) return { ok: false, code: 'io.badShape' }
  if (raw.preset !== 'plugin' && raw.preset !== 'dsh') return { ok: false, code: 'io.badShape' }
  if (!hasExactKeys(raw.bindings, GESTURES) || !hasExactKeys(raw.disabled, GESTURES) || !hasExactKeys(raw.extras, GESTURES)) {
    return { ok: false, code: 'io.badShape' }
  }
  const doc = {
    preset: raw.preset,
    bindings: { ...DEFAULT_BINDINGS },
    disabled: { ...DEFAULT_DISABLED },
    extras: { enter: [], ctrlEnter: [], shiftEnter: [] },
  }
  for (const gesture of GESTURES) {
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

/**
 * Validate one scheme entry and return its normalized/detached value.
 * @param raw - candidate `{ id, name, doc }`.
 * @returns `{ ok: true, scheme }` or `{ ok: false, code }`.
 */
export function parseSchemeEntry(raw) {
  if (!hasExactKeys(raw, ['id', 'name', 'doc'])) return { ok: false, code: 'scheme.invalid' }
  if (typeof raw.id !== 'string' || !SCHEME_ID_PATTERN.test(raw.id)) return { ok: false, code: 'scheme.id.invalid' }
  const name = parseSchemeName(raw.name)
  if (!name.ok) return name
  const doc = parseSchemeDoc(raw.doc)
  if (!doc.ok) return doc
  return { ok: true, scheme: { id: raw.id, name: name.name, doc: doc.doc } }
}

/**
 * Validate a whole library as one unit: never pick a few valid entries out of
 * an unrecognized list, never silently drop the rest.
 * @param raw - candidate schemes array.
 * @returns `{ ok: true, schemes }` or `{ ok: false, code }`.
 */
export function parseSchemeLibrary(raw) {
  if (!Array.isArray(raw)) return { ok: false, code: 'library.invalid' }
  if (raw.length > MAX_SCHEMES) return { ok: false, code: 'library.tooMany' }
  const schemes = []
  const ids = new Set()
  const names = new Set()
  for (const candidate of raw) {
    const parsed = parseSchemeEntry(candidate)
    if (!parsed.ok) return parsed
    const { id, name, doc } = parsed.scheme
    if (ids.has(id)) return { ok: false, code: 'scheme.id.duplicate' }
    const nameKey = schemeNameKey(name)
    if (names.has(nameKey)) return { ok: false, code: 'scheme.name.duplicate' }
    ids.add(id)
    names.add(nameKey)
    schemes.push({ id, name, doc })
  }
  return { ok: true, schemes }
}

/**
 * Host-side validation entry: `undefined` (an old document without the field)
 * resolves to an empty library; every present value must be a valid array.
 * @param raw - the raw `schemes` field from a settings write.
 * @returns `{ ok: true, schemes }` or `{ ok: false, code }`.
 */
export function validateSchemesField(raw) {
  if (raw === undefined) return { ok: true, schemes: [] }
  return parseSchemeLibrary(raw)
}

/**
 * Encode 16 cryptographically random bytes as a scheme id.
 * @param bytes - 16 random bytes.
 * @returns `s_` plus 32 lowercase hex digits, or null for invalid input.
 */
export function schemeIdFromBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 16) return null
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return `s_${hex}`
}
