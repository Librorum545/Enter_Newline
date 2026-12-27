/**
 * Host-half harness: the schema the settings service reads, and the fallback
 * path where `@deepseek-ai/schemastery` cannot be resolved at all.
 *
 * Run: node test/host.test.mjs
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const entry = path.join(here, '..', 'index.js')

/** @returns the fields the settings form would expose, keyed by name. */
const fieldsOf = config => {
  const json = config.toJSON()
  const refs = json.refs ?? {}
  const root = refs[String(json.uid)] ?? json
  return Object.fromEntries(Object.entries(root.dict ?? {}).map(([name, ref]) => {
    const node = refs[String(ref)] ?? ref
    return [name, node]
  }))
}

const mod = await import(pathToFileURL(entry).href)

assert.equal(typeof mod.apply, 'function', 'the Host half still exports apply()')
const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'))
assert.equal(
  pkg.engines.dsh,
  '>=0.2.2-rc.5 <0.5.0-0',
  '0.2.x/0.3.x stay supported and 0.4.x prereleases (0.4.0-alpha.1) are accepted',
)

if (mod.Config === undefined) {
  // The degraded path is legitimate here (no schemastery reachable): the plugin
  // must still load, and the browser half falls back to localStorage.
  console.warn('host schema: schemastery unreachable; only the fallback path is covered')
  assert.equal(typeof mod.Config, 'undefined')
} else {
  const fields = fieldsOf(mod.Config)
  assert.deepEqual(
    Object.keys(fields),
    ['preset', 'enter', 'ctrlEnter', 'shiftEnter', 'disabled', 'extras', 'language'],
    'the four 1.5 fields, the two added in 1.6, and the language added in 1.7.1',
  )
  for (const [name, node] of Object.entries(fields)) {
    // A namespace without volatile fields is skipped by settings.describe and
    // every write is refused, so this is the load-bearing assertion.
    assert.equal(node.meta?.volatile, true, `${name} is volatile`)
  }
  assert.equal(fields.preset.meta.default, 'plugin')
  assert.equal(fields.enter.meta.default, 'newline')
  assert.equal(fields.ctrlEnter.meta.default, 'steer')
  assert.equal(fields.shiftEnter.meta.default, 'queue')
  assert.equal(fields.language.meta.default, 'system')
  // The nested volatile objects carry their own defaults: a document that never
  // wrote them resolves to "nothing disabled, no extra chords".
  assert.deepEqual(fields.disabled.meta.default, { enter: false, ctrlEnter: false, shiftEnter: false })
  assert.deepEqual(fields.extras.meta.default, { enter: [], ctrlEnter: [], shiftEnter: [] })

  // The field names are the names the plugin has always used: adding fields is
  // what keeps an existing document valid without a migration.
  const parsed = mod.Config({})
  assert.deepEqual(Object.keys(parsed).sort(), ['ctrlEnter', 'disabled', 'enter', 'extras', 'language', 'preset', 'shiftEnter'])
  assert.equal(parsed.language.get(), 'system')
  assert.deepEqual(parsed.disabled.get(), { enter: false, ctrlEnter: false, shiftEnter: false })
  assert.deepEqual(parsed.extras.get(), { enter: [], ctrlEnter: [], shiftEnter: [] })

  // A 1.5 document (only the four fields) still resolves, new fields defaulted.
  const legacy = mod.Config({ preset: 'dsh', enter: 'steer', ctrlEnter: 'queue', shiftEnter: 'newline' })
  assert.deepEqual(legacy.disabled.get(), { enter: false, ctrlEnter: false, shiftEnter: false })
  assert.deepEqual(legacy.extras.get(), { enter: [], ctrlEnter: [], shiftEnter: [] })
  assert.equal(legacy.language.get(), 'system', 'a document written before 1.7.1 follows the system')

  // Every action is validated by the Host, not only by the page.
  for (const action of ['newline', 'steer', 'queue']) {
    assert.doesNotThrow(() => mod.Config({ enter: action }), `enter=${action} is accepted`)
  }
  assert.throws(() => mod.Config({ enter: 'bogus' }), 'an unknown action is refused')
  assert.throws(() => mod.Config({ preset: 'other' }), 'an unknown preset is refused')

  // The chord strings are opaque to the Host: type only, no enum (the client
  // owns chord legality, which is the price of "any chord").
  assert.deepEqual(
    mod.Config({ extras: { enter: ['Alt+Enter'] } }).extras.get().enter,
    ['Alt+Enter'],
    'a recorded chord is stored as it was sent',
  )
  assert.throws(() => mod.Config({ extras: { enter: 'Alt+Enter' } }), 'a non-array extras field is refused')
  assert.throws(() => mod.Config({ extras: { enter: [1] } }), 'a non-string chord is refused')
  assert.throws(() => mod.Config({ disabled: { enter: 'yes' } }), 'a non-boolean switch is refused')
  for (const language of ['system', 'zh', 'en']) {
    assert.equal(mod.Config({ language }).language.get(), language, `language=${language} is accepted`)
  }
  assert.throws(() => mod.Config({ language: 'fr' }), 'an unsupported interface language is refused')
}

// apply(): the generated page is turned off for this plugin's own instance.
const calls = []
const effects = []
const ctx = {
  fiber: { marker: 'own-fiber' },
  inject(deps, callback) {
    assert.deepEqual([...deps], ['settings'], 'the policy rides the settings service')
    callback({
      settings: {
        configure(policy, fiber) {
          calls.push({ policy, fiber })
          return () => {}
        },
      },
      effect(fn, label) { effects.push(label); return fn() },
    })
  },
}
mod.apply(ctx)
assert.equal(calls.length, 1, 'the page policy is configured once')
assert.deepEqual(calls[0].policy, { auto: false }, 'the automatic form is disabled')
assert.equal(calls[0].fiber?.marker, 'own-fiber', 'the policy belongs to this plugin instance, not the provider')
assert.ok(effects.some(label => String(label).includes('settings page policy')), 'the policy is registered as an effect')

// A Host without the settings service (or without ctx.inject) must not throw.
mod.apply({ fiber: {} })
mod.apply({ inject(deps, callback) { callback({ settings: {}, effect() {} }) } })
mod.apply({ inject() {} })
assert.equal(typeof mod.apply({}), 'undefined', 'apply() is a no-op install, not a value producer')

// The degraded path: a copy of the Host half that cannot reach schemastery at
// all (no profile, no package-local copy) must still load. Importing a copy is
// what makes the test hermetic: the module resolves its schema once, at import.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-enter-newline-home-'))
const copy = path.join(home, 'index.js')
fs.copyFileSync(entry, copy)
const previousHome = process.env.DSH_HOME
const previousCwd = process.cwd()
process.env.DSH_HOME = home
process.chdir(home)
try {
  const isolated = await import(`${pathToFileURL(copy).href}?degraded`)
  assert.equal(isolated.Config, undefined, 'without a resolvable schemastery the Host half degrades')
  assert.equal(typeof isolated.apply, 'function', 'the module still loads and exports apply()')
  isolated.apply({ inject() {} })
} finally {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  process.chdir(previousCwd)
  fs.rmSync(home, { recursive: true, force: true })
}

console.log('host.js harness: all assertions passed')
