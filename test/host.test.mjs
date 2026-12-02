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

if (mod.Config === undefined) {
  // The degraded path is legitimate here (no schemastery reachable): the plugin
  // must still load, and the browser half falls back to localStorage.
  console.warn('host schema: schemastery unreachable; only the fallback path is covered')
  assert.equal(typeof mod.Config, 'undefined')
} else {
  const fields = fieldsOf(mod.Config)
  assert.deepEqual(Object.keys(fields), ['preset', 'enter', 'ctrlEnter', 'shiftEnter'], 'the four flat fields')
  for (const [name, node] of Object.entries(fields)) {
    // A namespace without volatile fields is skipped by settings.describe and
    // every write is refused, so this is the load-bearing assertion.
    assert.equal(node.meta?.volatile, true, `${name} is volatile`)
  }
  assert.equal(fields.preset.meta.default, 'plugin')
  assert.equal(fields.enter.meta.default, 'newline')
  assert.equal(fields.ctrlEnter.meta.default, 'steer')
  assert.equal(fields.shiftEnter.meta.default, 'queue')

  // The field names are the localStorage names: the migration is a copy.
  const parsed = mod.Config({})
  assert.deepEqual(Object.keys(parsed).sort(), ['ctrlEnter', 'enter', 'preset', 'shiftEnter'])

  // Every action is validated by the Host, not only by the page.
  for (const action of ['newline', 'steer', 'queue']) {
    assert.doesNotThrow(() => mod.Config({ enter: action }), `enter=${action} is accepted`)
  }
  assert.throws(() => mod.Config({ enter: 'bogus' }), 'an unknown action is refused')
  assert.throws(() => mod.Config({ preset: 'other' }), 'an unknown preset is refused')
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
