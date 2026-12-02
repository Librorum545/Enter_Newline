/**
 * Host half of the bundle.
 *
 * It declares the one thing only the Host can own: the volatile user settings
 * schema (`Config`). The browser half (client.js) keeps the key behavior and
 * writes the four fields through the settings forms service, so the same
 * profile shares one configuration across browsers instead of one per browser.
 *
 * Every field is `.volatile()`: the settings service skips a namespace whose
 * Config has no volatile field, and refuses writes outside one. The four fields
 * are flat and named exactly like the localStorage keys the plugin has used
 * since 1.2, so the one-time migration is a field-by-field copy.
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
/** Directory holding this module, for the profile-link match. */
const SELF_DIR = path.dirname(fileURLToPath(import.meta.url))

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

/**
 * Volatile user preferences, keyed by the localStorage names they replace.
 *
 * `preset` is the whole-preset switch: "plugin" applies the mapping, "dsh"
 * hands every gesture back to DSH.
 */
export const Config = z === undefined ? undefined : z.object({
  preset: z.union([z.const('plugin'), z.const('dsh')]).default('plugin').volatile(),
  enter: Action.default('newline').volatile(),
  ctrlEnter: Action.default('steer').volatile(),
  shiftEnter: Action.default('queue').volatile(),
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
