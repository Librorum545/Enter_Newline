/**
 * Contract tests for the 1.8.0 named key-scheme library.
 *
 * Two layers are exercised:
 *  - `schemes.js` (Host module) and the browser copies inside `client.js` are
 *    driven through the same corpus, so the two implementations cannot drift.
 *  - The Host `Config` schema accepts a valid library, resolves older documents
 *    to an empty one, and refuses every invalid shape as a whole.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as hostContract from '../schemes.js'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
assert.equal(pkg.version, '1.8.0')
assert.ok(pkg.files.includes('schemes.js'), 'schemes.js is shipped')

// ---- load the browser copy from client.js the same way DSH does -----------
const source = readFileSync('client.js', 'utf8')
const registration = {}
const fakeWindow = {
  __ModuleLoader__: { load(r) { Object.assign(registration, r) } },
  localStorage: { getItem: () => null, setItem: () => {} },
}
new Function('window', 'document', 'Element', 'KeyboardEvent', source)(
  fakeWindow, { querySelectorAll: () => [] }, class {}, class {},
)
const plugin = registration.factory(name => {
  if (name === 'react') return { createElement: () => null, useState: v => [v, () => {}], useRef: v => ({ current: v }), useEffect: () => {} }
  throw new Error(`unexpected require: ${name}`)
})
const t = plugin.__test
const browserContract = {
  MAX_SCHEMES: t.SCHEMES_MAX_COUNT,
  MAX_SCHEME_NAME: t.SCHEMES_NAME_MAX,
  isPlainObject: t.isPlainData,
  hasExactKeys: t.hasExactDataKeys,
  normalizeSchemeName: t.schemeNameText,
  schemeNameKey: t.schemeNameKey,
  parseSchemeName: t.parseSchemeName,
  canonicalChord: t.canonicalChord,
  validateConfig: t.validateConfig,
  parseSchemeDoc: t.parseSchemeDoc,
  parseSchemeEntry: t.parseSchemeEntry,
  parseSchemeLibrary: t.parseSchemeLibrary,
}

// ---- fixtures --------------------------------------------------------------
const ID = 's_0123456789abcdef0123456789abcdef'
const ID2 = 's_fedcba9876543210fedcba9876543210'
const doc = (patch = {}) => ({ ...t.defaultConfig(), ...patch })
const nested = (over = {}) => ({
  preset: 'plugin',
  bindings: { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' },
  disabled: { enter: false, ctrlEnter: false, shiftEnter: false },
  extras: { enter: [], ctrlEnter: [], shiftEnter: [] },
  ...over,
})
const scheme = (id, name, d = doc()) => ({ id, name, doc: d })

// ---- 1. parity of the two contract implementations -------------------------
assert.equal(hostContract.MAX_SCHEMES, browserContract.MAX_SCHEMES)
assert.equal(hostContract.MAX_SCHEME_NAME, browserContract.MAX_SCHEME_NAME)
for (const name of ['abc', '  abc  ', 'a b  c', '', '   ', '\t', null, undefined, 123, '一'.repeat(24), '一'.repeat(25), '😀'.repeat(24), '😀'.repeat(25), 'e\u0301'.repeat(12)]) {
  const a = hostContract.parseSchemeName(name)
  const b = browserContract.parseSchemeName(name)
  assert.deepEqual(b, a, `parseSchemeName parity for ${JSON.stringify(name)}`)
  assert.deepEqual(JSON.stringify(b), JSON.stringify(a))
}
for (const raw of [
  doc(), doc({ preset: 'dsh' }), doc({ disabled: { enter: true, ctrlEnter: true, shiftEnter: true }, extras: { enter: ['Alt+Enter'], ctrlEnter: ['Alt+S'], shiftEnter: [] } }),
  doc({ extras: { enter: ['alt+Enter', 'ctrl+m'], ctrlEnter: [], shiftEnter: [] } }),
  doc({ extras: { enter: ['Alt+Enter', 'Alt+Enter'], ctrlEnter: [], shiftEnter: [] } }),
  doc({ extras: { enter: ['Enter'], ctrlEnter: [], shiftEnter: [] } }),
  doc({ extras: { enter: ['q'], ctrlEnter: [], shiftEnter: [] } }),
  doc({ bindings: { enter: 'newline', ctrlEnter: 'newline', shiftEnter: 'newline' } }),
  doc({ disabled: { enter: true, ctrlEnter: true, shiftEnter: true } }),
  doc({ preset: 'other' }), { ...doc(), extra: 1 }, { ...doc(), extras: { ...doc().extras, extra: [] } },
  nested({ bindings: { enter: 'newline', ctrlEnter: 'steer' } }), nested({ disabled: { enter: 'no', ctrlEnter: false, shiftEnter: false } }),
  null, [], 'x',
]) {
  const a = hostContract.parseSchemeDoc(raw)
  const b = browserContract.parseSchemeDoc(raw)
  assert.equal(b.ok, a.ok, `parseSchemeDoc parity for ${JSON.stringify(raw)}`)
  if (a.ok) assert.deepEqual(b.doc, a.doc)
  else assert.equal(b.code, a.code)
}
for (const raw of [
  [scheme(ID, '甲')], [scheme(ID, '甲'), scheme(ID2, '乙')], [scheme('bad', '甲')], [scheme(ID, '甲'), scheme(ID, '乙')],
  [scheme(ID, 'a'), scheme(ID2, 'A')], [scheme(ID, 'é'), scheme(ID2, 'e\u0301')],
  Array.from({ length: 9 }, (_, i) => scheme(`s_${String(i).padStart(32, '0')}`, `n${i}`)),
  new Array(9), null, {}, 'x', [{ ...scheme(ID, '甲'), extra: 1 }], [{ id: ID, name: '甲' }],
]) {
  const a = hostContract.parseSchemeLibrary(raw)
  const b = browserContract.parseSchemeLibrary(raw)
  assert.equal(b.ok, a.ok, `parseSchemeLibrary parity for ${JSON.stringify(raw)}`)
  if (a.ok) assert.deepEqual(b.schemes, a.schemes)
  else assert.equal(b.code, a.code)
}

// ---- 2. Host Config schema: valid, legacy, whole-library refusals ----------
const mod = await import('../index.js')
assert.ok(mod.Config, 'schemastery is resolvable in this workspace')
const fields = mod.Config.toJSON()
assert.ok(fields.uid !== undefined && fields.refs, 'Config keeps a serialisable schema envelope')
const parsedEmpty = mod.Config({})
assert.deepEqual(parsedEmpty.schemes.get(), [], 'missing schemes resolves to an empty library')
const legacySeven = mod.Config({ preset: 'dsh', enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue', disabled: { enter: true, ctrlEnter: false, shiftEnter: false }, extras: { enter: ['Alt+Enter'], ctrlEnter: [], shiftEnter: [] }, language: 'zh' })
assert.deepEqual(legacySeven.schemes.get(), [], 'a 1.7.1 document keeps its seven fields and gets an empty library')
assert.equal(legacySeven.preset.get(), 'dsh')
const good = mod.Config({ schemes: [scheme(ID, '微信排版', doc({ preset: 'dsh' })), scheme(ID2, '默认', doc())] })
assert.deepEqual(good.schemes.get().map(s => [s.id, s.name, s.doc.preset]), [[ID, '微信排版', 'dsh'], [ID2, '默认', 'plugin']])
for (const bad of [
  { schemes: 'nope' }, { schemes: null }, { schemes: [scheme('bad-id', '甲')] },
  { schemes: [scheme(ID, '甲'), scheme(ID, '乙')] }, { schemes: [scheme(ID, 'dup'), scheme(ID2, ' DUP ')] },
  { schemes: [scheme(ID, '一'.repeat(25))] }, { schemes: [scheme(ID, '')] }, { schemes: [scheme(ID, '   ')] },
  { schemes: [{ ...scheme(ID, '甲'), extra: 1 }] }, { schemes: [scheme(ID, '甲', { ...doc(), extra: 1 })] },
  { schemes: [scheme(ID, '甲', doc({ extras: { enter: ['q'], ctrlEnter: [], shiftEnter: [] } }))] },
  { schemes: Array.from({ length: 9 }, (_, i) => scheme(`s_${String(i).padStart(32, '0')}`, `n${i}`)) },
]) {
  assert.throws(() => mod.Config(bad), /scheme|library/, `Host refuses ${JSON.stringify(bad).slice(0, 80)}`)
}

// ---- 3. reducer: immutability, ids, bounds, ordering -----------------------
const base = [scheme(ID, '甲')]
const snapshot = JSON.stringify(base)
const created = t.reduceSchemeLibrary(base, { type: 'create', name: ' 乙 ', doc: doc({ preset: 'dsh' }), id: ID2 })
assert.equal(created.ok, true)
assert.deepEqual(created.schemes.map(s => [s.id, s.name]), [[ID, '甲'], [ID2, '乙']])
assert.equal(JSON.stringify(base), snapshot, 'reducer never mutates its input')
created.schemes[0].doc.bindings.enter = 'steer'
assert.equal(base[0].doc.bindings.enter, 'newline', 'reducer output is deep-detached')
assert.equal(t.reduceSchemeLibrary(base, { type: 'create', name: '甲', doc: doc() }).code, 'scheme.name.duplicate')
assert.equal(t.reduceSchemeLibrary(base, { type: 'create', name: 'x'.repeat(25), doc: doc() }).code, 'scheme.name.tooLong')
assert.equal(t.reduceSchemeLibrary(base, { type: 'create', name: 'x', doc: doc(), id: ID }).code, 'scheme.id.duplicate')
assert.equal(t.reduceSchemeLibrary(base, { type: 'create', name: 'x', doc: doc(), id: 's_bad' }).code, 'scheme.id.invalid')
const full = Array.from({ length: 8 }, (_, i) => scheme(`s_${String(i).padStart(32, '0')}`, `n${i}`))
assert.equal(t.reduceSchemeLibrary(full, { type: 'create', name: 'n9', doc: doc() }).code, 'library.full')
const renamed = t.reduceSchemeLibrary([scheme(ID, ''), scheme(ID2, '乙')].map((s, i) => i === 0 ? scheme(ID, '甲') : s), { type: 'rename', id: ID, name: '丙' })
assert.deepEqual(renamed.schemes.map(s => s.name), ['丙', '乙'])
assert.equal(t.reduceSchemeLibrary(base, { type: 'rename', id: ID2, name: '丙' }).code, 'scheme.notFound')
assert.equal(t.reduceSchemeLibrary(base, { type: 'rename', id: 'gone', name: '丙' }).code, 'scheme.notFound')
const overwritten = t.reduceSchemeLibrary(base, { type: 'overwrite', id: ID, doc: doc({ preset: 'dsh' }) })
assert.deepEqual([overwritten.schemes[0].id, overwritten.schemes[0].name, overwritten.schemes[0].doc.preset], [ID, '甲', 'dsh'])
assert.equal(t.reduceSchemeLibrary(base, { type: 'overwrite', id: ID, doc: { preset: 'plugin' } }).ok, false)
const deleted = t.reduceSchemeLibrary(base.concat(scheme(ID2, '乙')), { type: 'delete', id: ID2 })
assert.deepEqual(deleted.schemes.map(s => s.id), [ID])
assert.equal(t.reduceSchemeLibrary(base, { type: 'delete', id: ID2 }).ok, false)
// ids are 128-bit lowercase hex and unique
const gen = t.reduceSchemeLibrary([], { type: 'create', name: '新', doc: doc() })
assert.equal(gen.ok, true)
assert.match(gen.schemes[0].id, /^s_[0-9a-f]{32}$/)
assert.equal(hostContract.schemeIdFromBytes(Buffer.alloc(16, 255)), 's_' + 'f'.repeat(32))
assert.equal(hostContract.schemeIdFromBytes(new Uint8Array(15)), null)

// ---- 4. matching: all four blocks equal, multiple matches allowed ---------
const baseDoc = doc()
const six = [
  doc(), doc({ preset: 'dsh' }),
  doc({ disabled: { enter: true, ctrlEnter: false, shiftEnter: false } }),
  doc({ extras: { enter: ['Alt+Enter'], ctrlEnter: [], shiftEnter: [] } }),
  doc({ extras: { enter: ['Alt+Enter', 'Ctrl+M'], ctrlEnter: [], shiftEnter: [] } }),
  doc({ extras: { enter: ['Ctrl+M', 'Alt+Enter'], ctrlEnter: [], shiftEnter: [] } }),
]
const libSix = six.map((d, i) => scheme(`s_${String(i).padStart(32, '0')}`, `s${i}`, d))
for (let i = 0; i < six.length; i += 1) {
  for (let j = 0; j < six.length; j += 1) {
    const matches = t.matchingSchemeIds(libSix, six[j])
    assert.equal(matches.has(libSix[i].id), i === j, `matches ${i} vs ${j}`)
  }
}
const twins = [scheme(ID, 'a', baseDoc), scheme(ID2, 'b', doc())]
const both = t.matchingSchemeIds(twins, doc())
assert.equal(both.size, 2, 'two different ids with the same valid doc both match')
assert.notEqual(twins[0], twins[1])

// ---- 5. mirrors: only version 1 envelopes are accepted ---------------------
assert.deepEqual(t.parseSchemeMirror({ version: 1, schemes: [scheme(ID, '甲')] }).schemes, [scheme(ID, '甲')])
for (const bad of [null, 1, {}, { version: 2, schemes: [] }, { version: 1, schemes: 'x' }, { version: 1, schemes: [], extra: 1 }, []] ) {
  assert.equal(t.parseSchemeMirror(bad), null, `mirror refuses ${JSON.stringify(bad)}`)
}

console.log('schemes.js contract + client parity: all assertions passed')
