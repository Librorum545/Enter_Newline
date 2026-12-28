/**
 * Host half of the bundle.
 *
 * It declares the one thing only the Host can own: the volatile user settings
 * schema (`Config`). The browser half (client.js) keeps the key behavior and
 * writes the document through the settings forms service, so the same profile
 * shares one configuration across browsers instead of one per browser.
 *
 * Every field is `.volatile()`: the settings service skips a namespace whose
 * Config has no volatile field, and refuses writes outside one. The four flat
 * fields keep the names this plugin has used since 1.2 (they were the browser
 * storage keys back then), the two added in 1.6 (`disabled`, `extras`) and the
 * interface language added in 1.7.1 only add fields — no name changes, so an
 * existing document keeps working without a migration.
 *
 * The `extras` chords are plain strings on purpose: the shape of a chord is a
 * client concern, and the Host only guarantees the type and the volatile path.
 * `disabled` is the "this original key does nothing" switch per row.
 *
 * `Config` is `undefined` when `@deepseek-ai/schemastery` cannot be resolved
 * (a `link:` install whose profile has no copy of it). The plugin then loads
 * exactly as it did before Host persistence existed and the browser half falls
 * back to localStorage; nothing here may throw at import time.
 */
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Schema toolkit the Host itself uses to read plugin configs. */
const SCHEMATERY = '@deepseek-ai/schemastery'
/** This package's name, as it appears in a profile's node_modules. */
const SELF = 'dsh-enter-newline'
/** The three absolute actions a gesture can carry. */
const ACTIONS = ['newline', 'steer', 'queue']
/** Interface-language preferences; "system" lets the browser/OS language choose. */
const LANGUAGES = ['system', 'zh', 'en']
/** Directory holding this module, for the profile-link match. */
const SELF_DIR = path.dirname(fileURLToPath(import.meta.url))
/** The changelog shipped beside this Host half. */
const CHANGELOG_NAME = 'CHANGELOG.md'
/** Authenticated, read-only route reporting this one installed file. */
export const CHANGELOG_ROUTE = '/dsh-enter-newline/changelog'

/**
 * Locate the one changelog that belongs to this installed Host module.
 * The path is resolved by the Host, never supplied by the caller. When the
 * file exists, its real path is reported so the preview and the desktop reveal
 * address the same installed copy.
 * @returns `{ available: boolean, path: string }`.
 */
function changelogLocation() {
  const candidate = path.join(SELF_DIR, CHANGELOG_NAME)
  try {
    // .native resolves Windows junctions/symlinks too, so a `link:` mount
    // reports the repository copy rather than its profile symlink spelling.
    const resolved = (typeof fs.realpathSync.native === 'function'
      ? fs.realpathSync.native
      : fs.realpathSync)(candidate)
    if (!fs.statSync(resolved).isFile()) return { available: false, path: candidate }
    return { available: true, path: resolved }
  } catch {
    return { available: false, path: candidate }
  }
}

/**
 * Adopt the optional Host web server. A Host without one (or with a colliding
 * route) keeps loading its settings half unchanged.
 * @param scope - the injected scope that owns the webServer service.
 */
function registerChangelogRoute(scope) {
  let webServer
  try {
    webServer = scope?.webServer ?? (typeof scope?.get === 'function' ? scope.get('webServer') : undefined)
  } catch {
    webServer = undefined
  }
  if (webServer === null || webServer === undefined || typeof webServer.register !== 'function') return
  let dispose
  try {
    dispose = webServer.register({
      kind: 'exact',
      path: CHANGELOG_ROUTE,
      auth: 'required',
      // A Fetch-style resource keeps the route read-only: only GET/HEAD reach it.
      resource: (request, peer) => {
        if (peer?.principal?.kind !== 'owner') {
          return Response.json({ error: 'forbidden' }, { status: 403, headers: { 'cache-control': 'no-store' } })
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return new Response(null, { status: 405, headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' } })
        }
        return Response.json(changelogLocation(), { headers: { 'cache-control': 'no-store' } })
      },
    })
  } catch {
    return
  }
  if (typeof dispose !== 'function') return
  try {
    if (typeof scope.effect === 'function') {
      scope.effect(() => dispose, 'dsh-enter-newline: changelog location route')
    } else {
      dispose()
    }
  } catch {
    try { dispose() } catch { /* the Host is already tearing the route down */ }
  }
}

/** @returns the resolved path, or null when it does not exist. */
function realPath(target) {
  try {
    return fs.realpathSync(target)
  } catch {
    return null
  }
}

/**
 * Import anchors that can resolve a profile-owned install (`link:`).
 *
 * Node resolves this module through its real path, so the profile symlink that
 * loaded it is invisible to plain `import`. The profile that links this package
 * is found by matching that symlink against our own directory instead.
 * @returns `require()` anchors, most specific first.
 */
function anchors() {
  const list = []
  const self = realPath(SELF_DIR)
  const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
  try {
    for (const name of fs.readdirSync(path.join(home, 'profiles'))) {
      const linked = path.join(home, 'profiles', name, 'node_modules', SELF)
      if (self === null || realPath(linked) !== self) continue
      list.push(path.join(home, 'profiles', name, 'index.js'))
    }
  } catch { /* no profiles tree: fall through to the process anchors */ }
  if (typeof process.argv[1] === 'string') list.push(process.argv[1])
  list.push(path.join(process.cwd(), 'index.js'))
  return list
}

/**
 * Load schemastery from this package, then from the profile that installed it.
 * @returns the schema factory, or undefined when every anchor fails.
 */
function loadSchema() {
  const sources = [import.meta.url, ...anchors()]
  for (const source of sources) {
    try {
      const mod = createRequire(source)(SCHEMATERY)
      const schema = mod?.default ?? mod
      if (typeof schema === 'function' && typeof schema.object === 'function') return schema
    } catch { /* next anchor */ }
  }
  return undefined
}

const z = loadSchema()

if (z === undefined) {
  console.warn(
    '[dsh-enter-newline] %s is not resolvable; Host settings stay off and the plugin '
    + 'keeps its browser-local configuration. Install the package (not a link) to enable them.',
    SCHEMATERY,
  )
}

/** One of the three absolute actions; anything else is refused by the Host. */
const Action = z === undefined
  ? undefined
  : z.union(ACTIONS.map(action => z.const(action)))
/** One interface-language preference; anything else is refused by the Host. */
const Language = z === undefined
  ? undefined
  : z.union(LANGUAGES.map(language => z.const(language)))

/**
 * Volatile user preferences, keyed by the names the plugin has always used.
 *
 * `preset` is the whole-preset switch: "plugin" applies the mapping, "dsh"
 * hands every gesture back to DSH. `disabled` turns one row's original key off
 * inside the composer; `extras` holds the chords recorded for each row, in
 * recording order.
 */
export const Config = z === undefined ? undefined : z.object({
  preset: z.union([z.const('plugin'), z.const('dsh')]).default('plugin').volatile(),
  enter: Action.default('newline').volatile(),
  ctrlEnter: Action.default('steer').volatile(),
  shiftEnter: Action.default('queue').volatile(),
  // Original key turned off: swallowed inside the composer, never falling back
  // to the native gesture.
  disabled: z.object({
    enter: z.boolean().default(false),
    ctrlEnter: z.boolean().default(false),
    shiftEnter: z.boolean().default(false),
  }).default({ enter: false, ctrlEnter: false, shiftEnter: false }).volatile(),
  // Recorded equivalent chords per row. Any string: the shape of a chord is a
  // client concern; the Host guarantees the type and the volatile path.
  extras: z.object({
    enter: z.array(z.string()).default([]),
    ctrlEnter: z.array(z.string()).default([]),
    shiftEnter: z.array(z.string()).default([]),
  }).default({ enter: [], ctrlEnter: [], shiftEnter: [] }).volatile(),
  // Plugin-level UI language, independent of DSH's own locale preference.
  // Missing values in older documents resolve to "system".
  language: Language.default('system').volatile(),
})

/**
 * @param ctx - the plugin context.
 */
export function apply(ctx) {
  // The plugin ships its own Settings page, so the automatically generated form
  // would be a second, divergent editor for the same four fields. The entry
  // stays in the settings document (readable and hand-editable); only the
  // generated page is turned off.
  if (typeof ctx.inject !== 'function') return
  // Optional Host capability: older Hosts without a web server (or without
  // this service in their composition) simply keep the two local actions
  // unavailable in the browser half.
  ctx.inject(['webServer'], (scope) => { registerChangelogRoute(scope) })
  ctx.inject(['settings'], (scope) => {
    const settings = scope?.settings
    if (typeof settings?.configure !== 'function') return
    try {
      scope.effect(
        () => settings.configure({ auto: false }, ctx.fiber),
        'dsh-enter-newline: settings page policy',
      )
    } catch { /* another instance already claimed the policy */ }
  })
}
