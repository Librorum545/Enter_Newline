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
    ['preset', 'enter', 'ctrlEnter', 'shiftEnter', 'disabled', 'extras', 'language', 'schemes'],
    'the four 1.5 fields, the two added in 1.6, the language from 1.7.1 and the scheme library from 1.8.0 stay in order',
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
  assert.deepEqual(Object.keys(parsed).sort(), ['ctrlEnter', 'disabled', 'enter', 'extras', 'language', 'preset', 'schemes', 'shiftEnter'])
  assert.deepEqual(parsed.schemes.get(), [], 'a pre-1.8 document resolves an empty library without a migration')
  assert.equal(fields.schemes.meta.volatile, true, 'the whole schemes field is volatile')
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

  // A valid 1.8.0 document round-trips its library unchanged.
  const goodDoc = {
    preset: 'plugin',
    bindings: { enter: 'newline', ctrlEnter: 'queue', shiftEnter: 'steer' },
    disabled: { enter: false, ctrlEnter: true, shiftEnter: false },
    extras: { enter: ['Alt+Enter', 'Ctrl+M'], ctrlEnter: [], shiftEnter: ['Alt+Q'] },
  }
  const goodLibrary = [{
    id: 's_7e0a0123456789abcdef01234567abcd',
    name: '微信排版',
    doc: goodDoc,
  }]
  const withSchemes = mod.Config({ schemes: goodLibrary })
  assert.deepEqual(withSchemes.schemes.get(), goodLibrary, 'a valid scheme keeps id, name, order, disabled and extras')
  assert.equal(withSchemes.preset.get(), 'plugin', 'the old fields keep their defaults')
  assert.throws(() => mod.Config({ schemes: [{ ...goodLibrary[0], extra: 1 }] }), /scheme\.invalid/)
}

// apply(): the generated page is turned off for this plugin's own instance,
// and the optional authenticated changelog route reports only this install's file.
const settingsCalls = []
const effects = []
const routes = []
const scopeCleanups = []
let routeDisposed = false
const settingsService = {
  configure(policy, fiber) {
    settingsCalls.push({ policy, fiber })
    return () => {}
  },
}
const webServerService = {
  register(route) {
    routes.push(route)
    return () => { routeDisposed = true }
  },
}
const ctx = {
  fiber: { marker: 'own-fiber' },
  inject(deps, callback) {
    if (deps.includes('settings')) {
      callback({
        settings: settingsService,
        effect(fn, label) { effects.push(label); return fn() },
      })
    }
    if (deps.includes('webServer')) {
      callback({
        webServer: webServerService,
        effect(fn, label) {
          effects.push(label)
          const dispose = fn()
          if (typeof dispose === 'function') scopeCleanups.push(dispose)
          return dispose
        },
      })
    }
  },
}
mod.apply(ctx)
assert.equal(settingsCalls.length, 1, 'the page policy is configured once')
assert.deepEqual(settingsCalls[0].policy, { auto: false }, 'the automatic form is disabled')
assert.equal(settingsCalls[0].fiber?.marker, 'own-fiber', 'the policy belongs to this plugin instance, not the provider')
assert.ok(effects.some(label => String(label).includes('settings page policy')), 'the policy is registered as an effect')

assert.equal(routes.length, 1, 'one optional changelog route is registered')
const route = routes[0]
assert.equal(mod.CHANGELOG_ROUTE, '/dsh-enter-newline/changelog', 'the client and Host share this route')
assert.equal(route.kind, 'exact')
assert.equal(route.path, mod.CHANGELOG_ROUTE)
assert.equal(route.auth, 'required', 'the location query is never anonymous')
assert.equal(typeof route.resource, 'function')
assert.equal('handler' in route, false, 'the GET/HEAD resource is the only handler')
assert.ok(effects.some(label => String(label).includes('changelog location route')), 'the route is tied to a scope effect')

const owner = { principal: { kind: 'owner' } }
const readChangelog = (input = 'http://localhost/dsh-enter-newline/changelog', peer = owner) =>
  route.resource(input instanceof Request ? input : new Request(input), peer)

// The route resolves the one real file next to this Host module. A caller's
// query string cannot choose another path or change the answer.
const realChangelog = fs.realpathSync(path.join(here, '..', 'CHANGELOG.md'))
const located = await readChangelog(
  `http://localhost/dsh-enter-newline/changelog?path=${encodeURIComponent('C:\\Windows\\win.ini')}&file=package.json`,
)
assert.equal(located.status, 200)
assert.equal(located.headers.get('cache-control'), 'no-store')
assert.match(located.headers.get('content-type') ?? '', /application\/json/)
assert.deepEqual(await located.json(), { available: true, path: realChangelog }, 'only the installed CHANGELOG.md is reported')

const forbidden = await readChangelog('http://localhost/dsh-enter-newline/changelog', { principal: { kind: 'guest' } })
assert.equal(forbidden.status, 403, 'a non-owner authenticated peer cannot read the Host file location')
assert.equal(forbidden.headers.get('cache-control'), 'no-store')
const anonymous = await route.resource(new Request('http://localhost/dsh-enter-newline/changelog'), undefined)
assert.equal(anonymous.status, 403, 'a principal-less request is refused even when the resource is called directly')
const post = await readChangelog(new Request('http://localhost/dsh-enter-newline/changelog', { method: 'POST' }))
assert.equal(post.status, 405, 'the endpoint is read-only')
assert.equal(post.headers.get('allow'), 'GET, HEAD')

for (const dispose of scopeCleanups) dispose()
assert.equal(routeDisposed, true, 'the route disposer is released with the plugin scope')

// A Host without the settings service, web server, or ctx.inject must not throw.
mod.apply({ fiber: {} })
mod.apply({ inject(deps, callback) { if (deps.includes('settings')) callback({ settings: {}, effect() {} }) } })
mod.apply({ inject() {} })
assert.equal(typeof mod.apply({}), 'undefined', 'apply() is a no-op install, not a value producer')
assert.doesNotThrow(() => mod.apply({
  inject(deps, callback) {
    if (deps.includes('webServer')) callback({ effect() {} })
    if (deps.includes('settings')) callback({ settings: settingsService, effect(fn) { return fn() } })
  },
}), 'a missing optional webServer service degrades safely')
assert.doesNotThrow(() => mod.apply({
  inject(deps, callback) {
    if (deps.includes('webServer')) {
      callback({
        webServer: { register() { throw new Error('duplicate route') } },
        effect(fn) { return fn() },
      })
    }
  },
}), 'a colliding or broken optional route must not break plugin loading')

// The degraded path: a copy of the Host half that cannot reach schemastery at
// all (no profile, no package-local copy) must still load. Importing a copy is
// what makes the test hermetic: the module resolves its schema once, at import.
// The copy has no CHANGELOG.md beside it, so the same route must report the
// missing state without inventing a path outside its own module directory.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-enter-newline-home-'))
const copy = path.join(home, 'index.js')
fs.copyFileSync(entry, copy)
fs.copyFileSync(path.join(here, '..', 'schemes.js'), path.join(home, 'schemes.js'))
const previousHome = process.env.DSH_HOME
const previousCwd = process.cwd()
process.env.DSH_HOME = home
process.chdir(home)
try {
  const isolated = await import(`${pathToFileURL(copy).href}?degraded`)
  assert.equal(isolated.Config, undefined, 'without a resolvable schemastery the Host half degrades')
  assert.equal(typeof isolated.apply, 'function', 'the module still loads and exports apply()')
  isolated.apply({ inject() {} })
  const missingRoutes = []
  isolated.apply({
    inject(deps, callback) {
      if (deps.includes('webServer')) {
        callback({
          webServer: { register(value) { missingRoutes.push(value); return () => {} } },
          effect(fn) { return fn() },
        })
      }
    },
  })
  assert.equal(missingRoutes.length, 1, 'the route still mounts without schemastery')
  const missing = await missingRoutes[0].resource(
    new Request('http://localhost/dsh-enter-newline/changelog'),
    owner,
  )
  assert.equal(missing.status, 200)
  assert.deepEqual(await missing.json(), {
    available: false,
    path: path.join(home, 'CHANGELOG.md'),
  }, 'a missing sibling CHANGELOG.md is reported as unavailable, never borrowed from elsewhere')
} finally {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  process.chdir(previousCwd)
  fs.rmSync(home, { recursive: true, force: true })
}

// Packaging: the changelog is shipped under the same version the client and
// diagnostics report. The tmp/ plans are intentionally outside the package.
assert.equal(pkg.version, '1.8.0')
assert.ok(pkg.files.includes('CHANGELOG.md'), 'the root changelog is part of the npm package')
assert.equal(pkg.files.some(entryName => String(entryName).startsWith('tmp/')), false)
assert.equal(pkg.repository.url, 'https://github.com/Librorum545/Enter_Newline')
assert.equal(pkg.homepage, 'https://github.com/Librorum545/Enter_Newline')

console.log('host.js harness: all assertions passed')
