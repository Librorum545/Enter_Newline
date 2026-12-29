import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
let Window
try {
  ({ Window } = await import('happy-dom'))
} catch {
  // Workspace fallback: the prepared test helpers ship happy-dom locally.
  ({ Window } = await import('./helpers/node_modules/happy-dom/lib/index.js'))
}

// Official shortcut reference tests. Unlike client.test.mjs (minimal Node
// stubs for the keydown path), this harness uses a real DOM implementation:
// document capture/bubble clicks, MutationObserver, input events and layout
// classes shaped like the shipped CSS-module DOM.
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const CONFIG_KEY = 'composer-enter-newline:config'
const JUMP_ID = 'zz-enter-newline.open-settings'
const SUMMARY_ATTR = 'data-dsh-enter-newline-summary'
const LIVE_ATTR = 'data-dsh-enter-newline-live'
const TITLE = '换行设置 (Enter-Newline)'
const JUMP_LABEL = '点击跳转到插件设置页'
const OFFLINE = '已打开设置, 请查看「Enter 换行」'

// --- React stand-in shared by the Settings page tests ----------------------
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

/** Flatten a React stand-in tree. */
const flatten = (node, out = []) => {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { node.forEach(child => flatten(child, out)); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (typeof node.type === 'function') {
    flatten(node.type({ ...node.props, children: undefined }), out)
    return out
  }
  out.push(node)
  flatten(node.props?.children, out)
  return out
}
const textOf = node => flatten(node).filter(item => typeof item === 'string').join('')
const elementsOf = (node, type) => flatten(node).filter(item => typeof item === 'object' && item.type === type)
const buttonsOf = node => elementsOf(node, 'button')

/** Official-like snapshot service. Labels are resolved when the catalog is read. */
function makeShortcuts({ platform = 'windows', extraCatalog = [], fixed = null } = {}) {
  const commands = new Map()
  const listeners = new Set()
  const state = {
    platform,
    extraCatalog,
    fixed: fixed ?? [
      { id: 'fixed.send', label: '发送', keys: ['Enter'], group: 'input', bindings: [{ code: 'Enter', modifiers: [] }] },
      { id: 'fixed.newline', label: '换行', keys: ['Shift', '+', 'Enter'], group: 'input', bindings: [{ code: 'Enter', modifiers: ['shift'] }] },
      { id: 'fixed.slash', label: '斜杠命令', keys: ['/'], group: 'input', bindings: [{ code: 'Slash', modifiers: [] }] },
    ],
  }
  const notify = () => { for (const listener of [...listeners]) listener() }
  const catalog = () => [
    ...state.extraCatalog,
    ...[...commands.values()].map(command => ({
      id: command.id,
      label: command.label(),
      aliases: [...(command.aliases ?? [])],
      keys: [],
      aria: undefined,
      binding: null,
      modified: true,
      conflicts: [],
      issue: null,
    })),
  ]
  const service = {
    registerCalls: [],
    get platform() { return state.platform },
    set platform(value) { state.platform = value },
    commands,
    catalog: { getSnapshot: () => catalog(), subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) } },
    fixedCatalog: { getSnapshot: () => state.fixed, subscribe: () => () => {} },
    register(command) {
      if (commands.has(command.id) || state.fixed.some(row => row.id === command.id)) throw new Error(`Duplicate shortcut command: ${command.id}`)
      service.registerCalls.push(command)
      commands.set(command.id, command)
      notify()
      return () => {
        if (commands.get(command.id) !== command) return
        commands.delete(command.id)
        notify()
      }
    },
    setCatalog(rows) { state.extraCatalog = rows; notify() },
    setFixed(rows) { state.fixed = rows; notify() },
  }
  return service
}

const defaultCatalog = () => [
  {
    id: 'session.search', label: '搜索会话', aliases: ['search'], keys: ['Ctrl', '+', 'K'], aria: 'Control+K',
    binding: { code: 'KeyK', modifiers: ['control'] }, modified: false, conflicts: [], issue: null,
  },
  {
    id: 'session.new', label: '新会话', aliases: ['new'], keys: ['Ctrl', '+', 'N'], aria: 'Control+N',
    binding: { code: 'KeyN', modifiers: ['control'] }, modified: false, conflicts: [], issue: null,
  },
  {
    id: 'inspector.toggle', label: '展开或收起 NodeJS 诊断', aliases: ['inspector'], keys: ['Ctrl', 'Shift', '.'],
    aria: 'Control+Shift+Period', binding: { code: 'Period', modifiers: ['control', 'shift'] }, modified: false, conflicts: [], issue: null,
  },
  {
    id: 'session.toggleRead', label: '切换已读/未读', aliases: ['toggle unread'], keys: ['Ctrl', 'Shift', 'U'],
    aria: 'Control+Shift+KeyU', binding: { code: 'KeyU', modifiers: ['control', 'shift'] }, modified: false, conflicts: [], issue: null,
  },
  {
    id: 'other.plugin.action', label: '第三方动作', aliases: [], keys: [], aria: undefined,
    binding: null, modified: true, conflicts: [], issue: null,
  },
]

/** Apply one Host path op like settings forms do. */
const applySet = (value, path, next) => {
  if (path.length === 0) return next
  const [head, ...rest] = path
  const base = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  return { ...base, [head]: applySet(base[head], rest, next) }
}

const makeHostForm = value => {
  const subscribers = new Set()
  const form = {
    calls: [],
    snapshot: { status: 'ready', value, base: {}, user: {}, revision: 1, writable: true },
    getSnapshot: () => form.snapshot,
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn) },
    emit(patch) {
      form.snapshot = { ...form.snapshot, ...patch }
      for (const fn of [...subscribers]) fn()
    },
    async mutate(ops) {
      form.calls.push(ops)
      let next = form.snapshot.value
      for (const op of ops) next = applySet(next, op.path, op.value)
      form.emit({ value: next, revision: form.snapshot.revision + 1 })
      return true
    },
  }
  return form
}

let lastLogs = { info: [], warn: [], debug: [] }

/** Mount one isolated plugin instance on a fresh happy-dom window. */
function mount({ config, service: givenService, hostValue, locale = 'zh', languages } = {}) {
  hooks.index = 0
  hooks.store.length = 0
  hooks.effects.clear()
  hooks.cleanups.length = 0
  const win = new Window({ url: 'https://dsh.local' })
  win.__ModuleLoader__ = { load(registration) { win.registration = registration } }
  if (config !== undefined) win.localStorage.setItem(CONFIG_KEY, JSON.stringify(config))
  // happy-dom reports English by default. Pin the simulated OS language so
  // the plugin's "follow system" default is deterministic and can be switched.
  const browserLanguages = languages ?? (locale === 'en' ? ['en-US', 'en'] : ['zh-CN', 'zh', 'en-US', 'en'])
  Object.defineProperty(win.navigator, 'languages', { value: [...browserLanguages], configurable: true })
  Object.defineProperty(win.navigator, 'language', { value: browserLanguages[0] ?? '', configurable: true })
  const logs = { info: [], warn: [], debug: [] }
  lastLogs = logs
  const realInfo = console.info
  const realWarn = console.warn
  const realDebug = console.debug
  console.info = (...args) => { logs.info.push(args) }
  console.warn = (...args) => { logs.warn.push(args) }
  console.debug = (...args) => { logs.debug.push(args) }
  let plugin
  try {
    new Function('window', 'document', 'Element', 'KeyboardEvent', source)(win, win.document, win.Element, win.KeyboardEvent)
    plugin = win.registration.factory(name => {
      if (name === 'react') return React
      throw new Error(`unexpected require: ${name}`)
    })
  } finally {
    console.info = realInfo
    console.warn = realWarn
    console.debug = realDebug
  }
  const service = givenService === undefined ? makeShortcuts({ extraCatalog: defaultCatalog() }) : givenService
  const dictionaries = []
  const registrations = []
  const disposers = []
  const hostForm = hostValue === undefined ? null : makeHostForm(hostValue)
  const describeSnapshot = { status: 'ready', view: { namespaces: [], writable: true, hasDocument: true }, error: null }
  const mirror = {
    getSnapshot: () => describeSnapshot,
    subscribe: () => () => {},
    ensure: async () => {},
    acceptView() {},
  }
  const configForms = {
    get(namespace) {
      if (namespace === 'ui-conversation') return { getSnapshot: () => ({ value: undefined }) }
      if (namespace === 'composer-enter-newline' && hostForm !== null) return hostForm
      throw new Error(`unexpected namespace: ${namespace}`)
    },
    describe: () => mirror,
  }
  const ctx = {
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
    inject(deps, callback) {
      if (deps.includes('configForms')) callback({ configForms, effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) } })
      else if (deps.includes('shortcuts') && service !== null && service !== undefined) {
        callback({ shortcuts: service, effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) } })
      }
    },
    get() { return undefined },
    locale: {
      register(ns, dicts) { dictionaries.push(dicts); return () => {} },
      bind: () => (key, params = {}) => {
        const dict = dictionaries[0]?.[locale] ?? dictionaries[0]?.zh ?? {}
        const template = dict[key] ?? `!!${key}`
        return template.replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined ? `{${name}}` : String(params[name])))
      },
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
  const laterReplacements = []
  const env = {
    win,
    doc: win.document,
    plugin,
    service,
    hostForm,
    dictionaries,
    registrations,
    disposers,
    logs,
    t: (key, params) => ctx.locale.bind('composer-enter-newline')(key, params),
    api: () => win.__dshEnterNewline,
    test: plugin.__test,
    async cleanup() {
      for (const dispose of [...disposers].reverse()) {
        try { dispose() } catch (error) { env.cleanupErrors.push(error) }
      }
      if (typeof win.happyDOM?.close === 'function') await win.happyDOM.close()
    },
    cleanupErrors: [],
    laterReplacements,
  }
  return env
}

const flush = (ms = 15) => new Promise(resolve => setTimeout(resolve, ms))
const escapeHtml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * Install an official-shaped shortcut reference. Class names deliberately use
 * the shipped CSS-module suffix (St8tea_rowButton) so tests never rely on the
 * plain `.rowButton` spelling.
 */
function openReference(env, { ownLabel, includeOwn = true, extra = defaultCatalog(), fixed = env.service?.fixedCatalog.getSnapshot() ?? [] } = {}) {
  const label = ownLabel ?? (env.service?.commands.get(JUMP_ID)?.label() ?? JUMP_LABEL)
  // Official Reference sorts core actions first, then all other commands by id.
  const editable = [...extra, ...(includeOwn ? [{ id: JUMP_ID, label, modified: true, binding: null }] : [])]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
  const rows = editable.map(row => `
    <li class="St8tea_row" data-command="${escapeHtml(row.id)}">
      <button type="button" class="St8tea_rowButton" aria-label="修改${escapeHtml(row.label)}快捷键"></button>
      <span class="St8tea_commandLabel">${escapeHtml(row.label)}</span>
      <span class="St8tea_binding">${row.binding === null ? '<span class="St8tea_unbound">未设置</span>' : '<span class="St8tea_keyBadge">Ctrl+K</span>'}</span>
    </li>`).join('')
  const fixedRows = fixed.map(row => `
    <li class="St8tea_row" data-fixed="${escapeHtml(row.id)}">
      <span class="St8tea_commandLabel">${escapeHtml(row.label)}</span>
      <span class="St8tea_binding"><span class="PbX5Va_keys St8tea_fixedKeyBadge">${row.keys.map(key => `<kbd class="${key === '+' ? 'PbX5Va_separator' : 'PbX5Va_key'}">${escapeHtml(key)}</kbd>`).join('')}</span></span>
    </li>`).join('')
  const html = `
    <div role="dialog" data-shortcut-modal="shortcuts" aria-modal="true">
      <div class="St8tea_contents">
        <header class="St8tea_header">
          <h2 class="St8tea_title">快捷键速查</h2>
          <button type="button" class="St8tea_close" aria-label="关闭快捷键"></button>
        </header>
        <div class="St8tea_searchRow">
          <div class="St8tea_searchField" role="search" aria-label="搜索快捷键">
            <input class="St8tea_search" type="search" aria-label="搜索快捷键" placeholder="搜索快捷键" />
            <button type="button" class="St8tea_clearSearch" aria-label="清空搜索"></button>
          </div>
        </div>
        <div class="St8tea_list">
          <section aria-label="应用操作"><ul class="St8tea_rows">${rows}</ul></section>
          <section aria-label="消息输入"><h3 class="St8tea_group">消息输入</h3><ul class="St8tea_rows">${fixedRows}</ul></section>
          <section aria-label="菜单与对话框"><h3 class="St8tea_group">菜单与对话框</h3><ul class="St8tea_rows"><li class="St8tea_row"><span class="St8tea_commandLabel">移动选择</span></li></ul></section>
        </div>
        <footer class="St8tea_footer"><button type="button" class="St8tea_resetAll">恢复全部默认</button></footer>
      </div>
    </div>`
  env.doc.body.insertAdjacentHTML('beforeend', html)
  const dialog = env.doc.querySelector('[data-shortcut-modal="shortcuts"]')
  const state = { dialog, recorded: [], closed: 0, reset: 0 }
  env.reference = state
  dialog.querySelector('header button').addEventListener('click', () => {
    state.closed += 1
    dialog.remove()
  })
  dialog.querySelector('input[type="search"]').addEventListener('click', () => {})
  dialog.querySelector('[aria-label="清空搜索"]').addEventListener('click', () => {
    const input = dialog.querySelector('input[type="search"]')
    input.value = ''
    // A React clear handler sets the controlled value without a native input
    // event and, for a whitespace query, without changing any row DOM.
  })
  dialog.querySelector('.St8tea_resetAll').addEventListener('click', () => { state.reset += 1 })
  for (const row of dialog.querySelectorAll('li[data-command]')) {
    const button = row.querySelector('button[aria-label]')
    button.addEventListener('click', () => {
      state.recorded.push(row.getAttribute('data-command'))
      const editor = env.doc.createElement('div')
      editor.setAttribute('role', 'group')
      editor.setAttribute('data-shortcut-modal', 'shortcut-edit')
      editor.textContent = '录制中'
      row.appendChild(editor)
    })
  }
  return {
    dialog,
    state,
    input: dialog.querySelector('input[type="search"]'),
    inputSection: dialog.querySelector('section[aria-label="消息输入"]'),
    ownRow: dialog.querySelector(`li[data-command="${JUMP_ID}"]`),
    ownButton: dialog.querySelector(`li[data-command="${JUMP_ID}"] button[aria-label]`),
    foreignButton: [...dialog.querySelectorAll('li[data-command]')].find(row => row.getAttribute('data-command') !== JUMP_ID)?.querySelector('button[aria-label]'),
    summary: () => dialog.querySelector(`[${SUMMARY_ATTR}]`),
  }
}

const settingsMarkup = labels => `
  <div role="dialog" data-shortcut-modal="settings" aria-modal="true" class="St8tea_panel">
    <div class="St8tea_navTitle">设置</div>
    <nav class="St8tea_nav"><div class="St8tea_navList">
      ${labels.map(label => `<button type="button" class="St8tea_navCell"><span class="St8tea_navIcon" aria-hidden="true"><svg width="16" height="16"></svg></span><span class="St8tea_navLabel">${escapeHtml(label)}</span></button>`).join('')}
    </div></nav>
    <div class="St8tea_header"><button type="button" class="St8tea_close"><span>关闭设置</span></button></div>
    <div class="St8tea_options"></div>
  </div>`

/** Attach nav click behavior: the clicked button becomes aria-current. */
function wireSettings(env, panel) {
  env.navClicks = env.navClicks ?? []
  env.activeSection = null
  for (const button of panel.querySelectorAll('nav button')) {
    button.addEventListener('click', () => {
      for (const other of panel.querySelectorAll('nav button')) other.removeAttribute('aria-current')
      button.setAttribute('aria-current', 'true')
      env.activeSection = button.textContent.trim()
      env.navClicks.push(env.activeSection)
    })
  }
}

function installSettingsPanel(env, { labels = ['通用设置', 'Enter 换行'] } = {}) {
  env.doc.body.insertAdjacentHTML('beforeend', settingsMarkup(labels))
  const panel = env.doc.querySelector('[data-shortcut-modal="settings"]')
  wireSettings(env, panel)
  return panel
}

function installLauncher(env, { labels = ['通用设置', 'Enter 换行'], delay = null } = {}) {
  const button = env.doc.createElement('button')
  button.type = 'button'
  button.setAttribute('aria-label', '设置')
  button.setAttribute('aria-haspopup', 'dialog')
  button.setAttribute('aria-expanded', 'false')
  env.launcherClicks = 0
  env.navClicks = []
  button.addEventListener('click', () => {
    env.launcherClicks += 1
    const open = () => {
      if (env.doc.querySelector('[data-shortcut-modal="settings"]') !== null) return
      const panel = installSettingsPanel(env, { labels })
      button.setAttribute('aria-expanded', 'true')
      return panel
    }
    if (delay === null) open()
    else setTimeout(open, delay)
  })
  env.doc.body.appendChild(button)
  env.launcher = button
  return button
}

/**
 * 0.3.0-rc.3's shipped sidebar replaces the direct trigger with the account
 * menu wrapper: “更多 / 账号菜单” (menu) → menuitem that reads like
 * “设置 Ctrl + Alt + ,” → Settings panel.
 */
function installAccountLauncher(env, { labels = ['通用设置', 'Enter 换行'], menuDelay = 10, panelDelay = 10 } = {}) {
  env.doc.body.insertAdjacentHTML('beforeend', `
    <div data-slot="sidebar.settings">
      <button type="button" class="_5Qcc8a_trigger" aria-label="账号菜单" aria-haspopup="menu" aria-expanded="false">
        <svg width="14" height="14" aria-hidden="true"></svg><span>更多</span>
      </button>
    </div>`)
  const trigger = env.doc.querySelector('[data-slot="sidebar.settings"] button')
  env.menuLauncherClicks = 0
  env.navClicks = []
  env.menuItemClicks = 0
  trigger.addEventListener('click', () => {
    env.menuLauncherClicks += 1
    trigger.setAttribute('aria-expanded', 'true')
    setTimeout(() => {
      if (env.doc.querySelector('[role="menu"]') !== null) return
      env.doc.body.insertAdjacentHTML('beforeend', `
        <div role="menu" class="_4xPJAW_surface">
          <button type="button" role="menuitem"><span>设置</span><span>Ctrl + Alt + ,</span></button>
          <button type="button" role="menuitem"><span>意见反馈</span></button>
          <button type="button" role="menuitem"><span>登录</span></button>
        </div>`)
      const menu = env.doc.querySelector('[role="menu"]')
      menu.querySelectorAll('[role="menuitem"]').forEach(item => item.addEventListener('click', () => {
        env.menuItemClicks += 1
        menu.remove()
        trigger.setAttribute('aria-expanded', 'false')
        if (item.textContent.startsWith('设置')) {
          setTimeout(() => {
            if (env.doc.querySelector('[data-shortcut-modal="settings"]') === null) installSettingsPanel(env, { labels })
          }, panelDelay)
        }
      }))
    }, menuDelay)
  })
  env.accountTrigger = trigger
  return trigger
}

/** Read the official-template rows back as plain data. */
const summaryShape = summary => ({
  actions: [...summary.querySelectorAll('[data-dsh-enter-newline-action]')].map(row => ({
    action: row.getAttribute('data-dsh-enter-newline-action'),
    label: row.children[0].textContent,
    keys: [...row.querySelectorAll('[data-dsh-enter-newline-keys]')].map(group =>
      [...group.querySelectorAll('kbd')].map(key => key.textContent).join(' ')),
  })),
  disabled: [...summary.querySelectorAll('[data-dsh-enter-newline-disabled]')].map(row => ({
    gesture: row.getAttribute('data-dsh-enter-newline-disabled'),
    label: row.children[0].textContent,
    text: row.children[1].textContent,
  })),
})

const flattenHostDoc = config => ({
  preset: config.preset,
  enter: config.bindings.enter,
  ctrlEnter: config.bindings.ctrlEnter,
  shiftEnter: config.bindings.shiftEnter,
  disabled: { ...config.disabled },
  extras: {
    enter: [...config.extras.enter],
    ctrlEnter: [...config.extras.ctrlEnter],
    shiftEnter: [...config.extras.shiftEnter],
  },
})

// === 1. One registered command + one read-only summary =====================
{
  const env = mount()
  assert.equal(pkg.version, '1.8.0')
  assert.equal(env.test.VERSION, '1.8.0')
  assert.equal(env.service.commands.size, 1, 'exactly one command is registered for this plugin')
  assert.equal(env.service.registerCalls.length, 1)
  const command = env.service.commands.get(JUMP_ID)
  assert.ok(command, 'the jump command uses the late-sorting plugin prefix')
  assert.equal(env.test.JUMP_COMMAND_ID, JUMP_ID)
  assert.ok(JUMP_ID.startsWith('zz-enter-newline.'))
  assert.ok(JUMP_ID > 'inspector.toggle', 'sorts below NodeJS diagnostics')
  assert.ok(JUMP_ID > 'session.toggleRead', 'sorts below toggle read/unread')
  assert.deepEqual(command.defaults, {}, 'the jump row has no default shortcut')
  assert.equal(command.label(), JUMP_LABEL, 'the editable row invites the settings jump')
  assert.deepEqual(command.resolve({ region: 'page', modal: null }), { status: 'pass' })
  const ref = openReference(env)
  await flush()
  const summary = ref.summary()
  assert.ok(summary, 'the read-only summary is injected when the official dialog opens')
  assert.equal(ref.dialog.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 1, 'the summary is unique')
  assert.equal(summary.tagName, 'SECTION')
  assert.equal(summary.nextElementSibling, ref.ownRow, 'the summary sits immediately above this plugin jump row')
  assert.equal(summary.parentElement, ref.ownRow.parentElement, 'same application list as the jump row')
  assert.equal(ref.ownRow.parentElement.parentElement.getAttribute('aria-label'), '应用操作')
  const editableLabels = [...ref.dialog.querySelectorAll('li[data-command] [class*="_commandLabel"]')].map(el => el.textContent)
  assert.ok(editableLabels.indexOf('展开或收起 NodeJS 诊断') < editableLabels.indexOf(JUMP_LABEL), 'jump row is below NodeJS diagnostics')
  assert.ok(editableLabels.indexOf('切换已读/未读') < editableLabels.indexOf(JUMP_LABEL), 'jump row is below toggle read/unread')
  assert.equal(editableLabels.at(-1), JUMP_LABEL, 'the jump row is the last non-core editable command in this fixture')
  const order = Array.from(ref.dialog.querySelectorAll(`[${SUMMARY_ATTR}], section[aria-label="消息输入"]`))
  assert.deepEqual(order.map(node => node === summary ? 'summary' : 'input'), ['summary', 'input'], 'the whole block is above 消息输入')
  assert.equal(summary.querySelector('h3').textContent, TITLE)
  assert.deepEqual(summaryShape(summary), {
    actions: [
      { action: 'newline', label: '换行', keys: ['Enter'] },
      { action: 'steer', label: '插话发送', keys: ['Ctrl/Cmd + Enter'] },
      { action: 'queue', label: '排队发送', keys: ['Shift + Enter'] },
    ],
    disabled: [],
  })
  // The three rows clone the official read-only row template (label left,
  // ShortcutKeys right), not our former plain-text list.
  const prototype = ref.dialog.querySelector('li[data-fixed="fixed.newline"]')
  const actionRows = [...summary.querySelectorAll('[data-dsh-enter-newline-action]')]
  assert.equal(actionRows.length, 3)
  const templateKeys = prototype.children[1].firstElementChild
  for (const row of actionRows) {
    assert.equal(row.className, prototype.className, 'official row class')
    assert.equal(row.children[0].className, prototype.children[0].className, 'official commandLabel class')
    assert.equal(row.children[1].className, prototype.children[1].className, 'official binding class')
    for (const group of row.querySelectorAll('[data-dsh-enter-newline-keys]')) {
      assert.equal(group.className, templateKeys.className, 'official ShortcutKeys + fixedKeyBadge classes')
      const kbds = [...group.querySelectorAll('kbd')]
      assert.ok(kbds.length > 0)
      for (const kbd of kbds) {
        const expected = kbd.textContent === '+' ? 'PbX5Va_separator' : 'PbX5Va_key'
        assert.equal(kbd.className, expected, 'official kbd token class')
      }
    }
  }
  assert.equal(actionRows.some(row => row.querySelector('button, [tabindex]') !== null), false, 'no action row becomes interactive')
  assert.equal(actionRows[0].children[1].querySelectorAll('[data-dsh-enter-newline-keys]').length, 1)
  assert.equal(summary.querySelectorAll('button, a, input, select, textarea, [tabindex]').length, 0, 'the summary itself is not interactive')
  assert.equal(ref.state.recorded.length, 0)
  await env.cleanup()
  assert.equal(env.cleanupErrors.length, 0)
  assert.equal(env.service.commands.size, 0, 'dispose unregisters the command')
  assert.equal(env.doc.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 0, 'dispose removes the summary')
  console.log('shortcut reference: registration + default summary ok')
}

// === 2. Summary content: disabled originals, extras order, actions =========
{
  const config = {
    preset: 'plugin',
    bindings: { enter: 'newline', ctrlEnter: 'queue', shiftEnter: 'steer' },
    disabled: { enter: true, ctrlEnter: false, shiftEnter: true },
    extras: { enter: ['Alt+Enter', 'Ctrl+Shift+Q'], ctrlEnter: ['Alt+S', 'Ctrl+Shift+L'], shiftEnter: [] },
  }
  const env = mount({ config })
  const ref = openReference(env)
  await flush()
  const summary = ref.summary()
  assert.ok(summary)
  assert.deepEqual(summaryShape(summary), {
    actions: [
      { action: 'newline', label: '换行', keys: ['Alt + Enter', 'Ctrl + Shift + Q'] },
      { action: 'queue', label: '排队发送', keys: ['Ctrl/Cmd + Enter', 'Alt + S', 'Ctrl + Shift + L'] },
    ],
    disabled: [
      { gesture: 'enter', label: 'Enter', text: '已停用 (不换行、不发送)' },
      { gesture: 'shiftEnter', label: 'Shift+Enter', text: '已停用 (不换行、不发送)' },
    ],
  }, 'disabled originals are explicit status rows; their extras still carry the action; unused actions are omitted')
  await env.cleanup()

  const enabled = mount({ config: { ...config, disabled: { enter: false, ctrlEnter: false, shiftEnter: false }, bindings: { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' } } })
  const ref2 = openReference(enabled)
  await flush()
  assert.deepEqual(summaryShape(ref2.summary()), {
    actions: [
      { action: 'newline', label: '换行', keys: ['Enter', 'Alt + Enter', 'Ctrl + Shift + Q'] },
      { action: 'steer', label: '插话发送', keys: ['Ctrl/Cmd + Enter', 'Alt + S', 'Ctrl + Shift + L'] },
      { action: 'queue', label: '排队发送', keys: ['Shift + Enter'] },
    ],
    disabled: [],
  }, 'multiple keys for one action stay in one row as separate stacked key groups, in Settings-page order')
  await enabled.cleanup()
  console.log('shortcut reference: disabled originals + extras order ok')
}

// === 3. Host adoption, hot disable, restore, and content refresh ===========
{
  const initial = flattenHostDoc({
    preset: 'plugin',
    bindings: { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' },
    disabled: { enter: false, ctrlEnter: false, shiftEnter: false },
    extras: { enter: [], ctrlEnter: [], shiftEnter: [] },
  })
  const env = mount({ hostValue: initial })
  const ref = openReference(env)
  await flush()
  assert.ok(ref.summary())
  assert.ok(env.service.commands.has(JUMP_ID))
  assert.equal(env.service.registerCalls.length, 1)
  assert.equal(env.api().getStatus().host, 'synced')

  // Host adoption while the official dialog is open: disabled Enter + extras.
  env.hostForm.emit({ value: {
    ...initial,
    enter: 'newline',
    ctrlEnter: 'newline',
    shiftEnter: 'queue',
    disabled: { enter: true, ctrlEnter: false, shiftEnter: false },
    extras: { enter: ['Alt+Enter', 'Ctrl+Shift+Q'], ctrlEnter: [], shiftEnter: [] },
  }, revision: 2 })
  assert.ok(ref.summary(), 'summary survives a content update')
  assert.deepEqual(summaryShape(ref.summary()), {
    actions: [
      { action: 'newline', label: '换行', keys: ['Alt + Enter', 'Ctrl + Shift + Q', 'Ctrl/Cmd + Enter'] },
      { action: 'queue', label: '排队发送', keys: ['Shift + Enter'] },
    ],
    disabled: [{ gesture: 'enter', label: 'Enter', text: '已停用 (不换行、不发送)' }],
  })
  assert.equal(ref.dialog.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 1)

  // Host adopts the native/default preset → hot close: command + summary gone.
  env.hostForm.emit({ value: { ...initial, preset: 'dsh' }, revision: 3 })
  assert.equal(env.api().getStatus().preset, 'dsh')
  assert.equal(env.service.commands.has(JUMP_ID), false, 'default preset unregisters the jump command')
  assert.equal(env.doc.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 0, 'default preset removes the summary')
  assert.equal(env.service.registerCalls.length, 1, 'no re-registration while native')
  ref.ownButton.click()
  assert.ok(ref.state.recorded.includes(JUMP_ID), 'hot-disabled jump row behaves like an ordinary official row')
  assert.equal(ref.state.closed, 0, 'hot-disabled row does not trigger the settings route')
  ref.dialog.querySelector('[data-shortcut-modal="shortcut-edit"]')?.remove()
  ref.state.recorded.length = 0

  // Back to the plugin preset: registered again and summary is painted fresh.
  env.hostForm.emit({ value: { ...initial, enter: 'steer', ctrlEnter: 'newline', shiftEnter: 'queue' }, revision: 4 })
  await flush()
  assert.equal(env.service.commands.has(JUMP_ID), true, 'plugin preset registers again')
  assert.equal(env.service.registerCalls.length, 2)
  const restored = ref.summary()
  assert.ok(restored, 'plugin preset restores the summary')
  assert.equal(restored.nextElementSibling, ref.ownRow)
  assert.deepEqual(summaryShape(restored), {
    actions: [
      { action: 'newline', label: '换行', keys: ['Ctrl/Cmd + Enter'] },
      { action: 'steer', label: '插话发送', keys: ['Enter'] },
      { action: 'queue', label: '排队发送', keys: ['Shift + Enter'] },
    ],
    disabled: [],
  })
  await env.cleanup()
  console.log('shortcut reference: host adoption + hot close + restore ok')
}

// === 4. Official search hides/restores the summary only ====================
{
  const env = mount()
  const ref = openReference(env)
  await flush()
  const summary = ref.summary()
  assert.ok(summary)
  ref.input.value = '搜索词'
  ref.input.dispatchEvent(new env.win.Event('input', { bubbles: true, composed: true }))
  assert.ok(env.doc.querySelector(`[${SUMMARY_ATTR}]`), 'hidden summary stays in place for restoration')
  assert.equal(ref.summary().hasAttribute('hidden'), true)
  assert.equal(ref.summary().style.display, 'none')
  assert.equal(ref.state.recorded.length, 0)
  ref.state.recorded.length = 0
  ref.input.click()
  ref.dialog.querySelector('.St8tea_resetAll').click()
  assert.equal(ref.state.reset, 1, 'official reset-all still gets the click')
  assert.equal(ref.state.recorded.length, 0)
  assert.equal(ref.state.closed, 0)
  ref.input.value = ''
  ref.input.dispatchEvent(new env.win.Event('input', { bubbles: true, composed: true }))
  assert.equal(ref.summary().hasAttribute('hidden'), false)
  assert.equal(ref.summary().style.display, '')

  // React's clear control changes only the controlled value, with no native
  // input event and no list mutation: the post-click microtask must restore it.
  ref.input.value = ' '
  ref.input.dispatchEvent(new env.win.Event('input', { bubbles: true }))
  assert.equal(ref.summary().hasAttribute('hidden'), true)
  ref.dialog.querySelector('[aria-label="清空搜索"]').click()
  await Promise.resolve()
  assert.equal(ref.input.value, '')
  assert.equal(ref.summary().hasAttribute('hidden'), false)
  await env.cleanup()
  console.log('shortcut reference: official search hide/restore ok')
}

// === 5. Clicking our jump row: close → settings → Enter 换行 ===============
{
  const env = mount()
  installLauncher(env, { delay: 15 })
  const ref = openReference(env)
  await flush()
  assert.ok(ref.summary())
  ref.ownButton.click()
  assert.deepEqual(ref.state.recorded, [], 'the official onClick/setTarget never runs for our jump row')
  assert.equal(ref.state.closed, 1, 'the reference is closed through its own header close button')
  assert.equal(env.doc.querySelector('[data-shortcut-modal="shortcuts"]'), null)
  assert.equal(env.launcherClicks, 1, 'the official settings launcher is clicked')
  assert.equal(env.doc.querySelector('[data-shortcut-modal="settings"]'), null, 'settings opens after the bounded wait begins')
  await flush(80)
  assert.ok(env.doc.querySelector('[data-shortcut-modal="settings"]'), 'settings panel appears asynchronously')
  assert.deepEqual(env.navClicks, ['Enter 换行'], 'the plugin section is clicked, not General')
  assert.equal(env.activeSection, 'Enter 换行')
  const active = env.doc.querySelector('[data-shortcut-modal="settings"] nav button[aria-current="true"]')
  assert.equal(active.textContent.trim(), 'Enter 换行')
  assert.equal(env.doc.querySelector(`[${SUMMARY_ATTR}]`), null)
  assert.equal(env.doc.querySelector(`[${LIVE_ATTR}]`), null, 'successful navigation needs no fallback announcement')
  await env.cleanup()
  console.log('shortcut reference: jump row closes modal and activates plugin settings ok')
}

// === 6. Settings panel already open / synchronous launcher ==================
{
  const env = mount()
  installLauncher(env, { delay: null })
  installSettingsPanel(env)
  const ref = openReference(env)
  await flush()
  ref.ownButton.click()
  assert.deepEqual(ref.state.recorded, [])
  assert.equal(ref.state.closed, 1)
  assert.equal(env.launcherClicks, 0, 'an already open Settings panel is reused')
  assert.deepEqual(env.navClicks, ['Enter 换行'])
  assert.equal(env.doc.querySelector('[data-shortcut-modal="settings"] nav button[aria-current="true"]').textContent.trim(), 'Enter 换行')
  await env.cleanup()
  console.log('shortcut reference: already-open settings reuse ok')
}

// === 6b. rc.3 account-menu launcher: 更多 → 设置 → Enter 换行 ==============
{
  const env = mount()
  installAccountLauncher(env)
  const ref = openReference(env)
  await flush()
  ref.ownButton.click()
  assert.deepEqual(ref.state.recorded, [], 'no official shortcut recording starts')
  assert.equal(ref.state.closed, 1, 'reference closed before opening the account menu')
  await flush(120)
  assert.equal(env.menuLauncherClicks, 1, 'the official 更多/账号菜单 button is clicked')
  assert.equal(env.menuItemClicks, 1, 'only the localized Settings menuitem is clicked')
  assert.deepEqual(env.navClicks, ['Enter 换行'], 'after Settings opens, the plugin nav item is activated')
  assert.equal(env.activeSection, 'Enter 换行')
  const active = env.doc.querySelector('[data-shortcut-modal="settings"] nav button[aria-current="true"]')
  assert.equal(active.textContent.trim(), 'Enter 换行')
  assert.equal(env.doc.querySelector(`[${LIVE_ATTR}]`), null)
  await env.cleanup()
  console.log('shortcut reference: rc.3 account-menu launcher path ok')
}

// === 7. Only our row is intercepted =========================================
{
  const env = mount()
  const ref = openReference(env)
  await flush()
  ref.foreignButton.click()
  assert.deepEqual(ref.state.recorded, ['inspector.toggle'], 'another editable row still runs official setTarget/recording')
  assert.equal(ref.state.closed, 0)
  assert.equal(env.doc.querySelector('[data-shortcut-modal="shortcuts"]') !== null, true)
  assert.ok(env.doc.querySelector('[data-shortcut-modal="shortcut-edit"]'), 'the official editor opened for the foreign row')
  // The plan's explicit edge: once shortcut-edit exists, even our own row is not intercepted.
  ref.ownButton.click()
  assert.deepEqual(ref.state.recorded, ['inspector.toggle', JUMP_ID])
  assert.equal(ref.state.closed, 0)
  env.doc.querySelector('[data-shortcut-modal="shortcut-edit"]').remove()
  ref.state.recorded.length = 0
  ref.input.click()
  ref.dialog.querySelector('.St8tea_resetAll').click()
  assert.equal(ref.state.reset, 1, 'reset-all is not intercepted')
  assert.equal(ref.state.recorded.length, 0)
  assert.equal(ref.state.closed, 0)
  const fixedRow = ref.dialog.querySelector('li[data-fixed]')
  assert.equal(fixedRow.querySelector('button'), null, 'fixed rows have no editable overlay')
  await env.cleanup()
  console.log('shortcut reference: interception is limited to our jump row ok')
}

// === 8. Navigation failure fallback ========================================
{
  const env = mount()
  installLauncher(env, { labels: ['通用设置'], delay: null })
  const ref = openReference(env)
  await flush()
  const before = env.win.localStorage.getItem(CONFIG_KEY)
  ref.ownButton.click()
  assert.deepEqual(ref.state.recorded, [], 'still no official recording')
  assert.equal(ref.state.closed, 1)
  await flush(60)
  assert.ok(env.doc.querySelector('[data-shortcut-modal="settings"]'), 'Settings still opens even when the section is missing')
  assert.equal(env.navClicks.length, 0)
  assert.equal(env.doc.querySelector(`[${LIVE_ATTR}]`), null, 'the fallback is announced only after the wait expires')
  await flush(520)
  const live = env.doc.querySelector(`[${LIVE_ATTR}]`)
  assert.ok(live, 'aria-live region is created on failure')
  assert.equal(live.getAttribute('aria-live'), 'polite')
  assert.equal(live.getAttribute('role'), 'status')
  assert.equal(live.textContent, OFFLINE)
  assert.equal(env.activeSection, null, 'no wrong navigation item is clicked')
  assert.equal(env.win.localStorage.getItem(CONFIG_KEY), before, 'the fallback writes no configuration')
  assert.equal(env.navClicks.length, 0)
  await env.cleanup()
  assert.equal(env.doc.querySelector(`[${LIVE_ATTR}]`), null, 'dispose removes the live region')
  console.log('shortcut reference: missing nav falls back to open settings + aria-live ok')
}

// === 9. Modal close / reopen / HMR cleanup, no duplicates ===================
{
  const env = mount()
  const first = openReference(env)
  await flush()
  assert.ok(first.summary())
  first.dialog.querySelector('header button').click()
  await flush()
  assert.equal(env.doc.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 0, 'closing the official dialog removes the summary node')
  assert.ok(env.service.commands.has(JUMP_ID), 'the command stays registered for the next open')
  const second = openReference(env)
  await flush()
  assert.equal(env.doc.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 1, 'reopening paints exactly one summary')
  assert.equal(second.summary().nextElementSibling, second.ownRow)
  second.dialog.querySelector('header button').click()
  const third = openReference(env)
  await flush()
  assert.equal(env.doc.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 1)
  assert.equal(third.summary().nextElementSibling, third.ownRow)
  await env.cleanup()
  assert.equal(env.cleanupErrors.length, 0)
  assert.equal(env.doc.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 0)
  assert.equal(env.service.commands.size, 0)
  // Reinsert a dialog after HMR dispose: neither observer nor command is left behind.
  const after = openReference(env, { includeOwn: false })
  await flush(30)
  assert.equal(env.doc.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 0, 'disposed observer never re-injects')
  assert.equal(after.summary(), null)
  console.log('shortcut reference: modal close/reopen/HMR cleanup ok')
}

// === 10. Registration / catalog failure keeps the read-only summary ========
{
  const failing = makeShortcuts({ extraCatalog: defaultCatalog() })
  failing.register = () => { throw new Error('catalog is read only') }
  const env = mount({ service: failing })
  const ref = openReference(env, { ownLabel: JUMP_LABEL })
  await flush()
  assert.equal(failing.commands.size, 0)
  const summary = ref.summary()
  assert.ok(summary, 'summary survives a failed jump-row registration')
  assert.equal(summary.nextElementSibling, ref.inputSection, 'fallback anchor: immediately before 消息输入')
  assert.equal(summary.parentElement, ref.inputSection.parentElement)
  assert.equal(env.doc.querySelectorAll(`[${SUMMARY_ATTR}]`).length, 1)
  ref.ownButton.click()
  assert.deepEqual(ref.state.recorded, [JUMP_ID], 'without a registered command nothing is intercepted')
  assert.equal(ref.state.closed, 0)
  await env.cleanup()

  const brokenCatalog = makeShortcuts({ extraCatalog: defaultCatalog() })
  brokenCatalog.catalog = { getSnapshot() { throw new Error('catalog unavailable') }, subscribe: () => () => {} }
  const env2 = mount({ service: brokenCatalog })
  const ref2 = openReference(env2, { ownLabel: JUMP_LABEL })
  await flush()
  assert.ok(brokenCatalog.commands.has(JUMP_ID), 'registration itself succeeded')
  const summary2 = ref2.summary()
  assert.ok(summary2, 'summary does not depend on reading the catalog')
  assert.equal(summary2.nextElementSibling, ref2.inputSection)
  ref2.ownButton.click()
  assert.deepEqual(ref2.state.recorded, [JUMP_ID], 'uncertain ownership is conservative: no interception')
  assert.equal(ref2.state.closed, 0)
  await env2.cleanup()

  const noService = mount({ service: null })
  const ref3 = openReference(noService, { ownLabel: JUMP_LABEL })
  await flush()
  const summary3 = ref3.summary()
  assert.ok(summary3, 'summary is injected even when ctx.shortcuts is absent')
  assert.equal(summary3.nextElementSibling, ref3.inputSection)
  assert.equal(noService.api().getStatus().preset, 'plugin')
  await noService.cleanup()
  console.log('shortcut reference: failure-safe summary fallback ok')
}

// === 11. Recorder conflict detection against official catalog/fixed ========
const renderPage = env => {
  hooks.index = 0
  const section = env.registrations.find(entry => entry.options.name === 'settings.section')
  assert.ok(section)
  return section.component({ t: env.t })
}
const recordButtons = tree => buttonsOf(tree).filter(button => {
  const label = textOf(button)
  return label === '录制' || label === '请按键… (Esc 取消)'
})
const saveButton = tree => buttonsOf(tree).find(button => textOf(button) === '保存')
const recordKey = (env, init) => {
  const event = new env.win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  env.doc.body.dispatchEvent(event)
  return event
}
{
  const extras = [
    ...defaultCatalog(),
    {
      id: 'other.plugin.command', label: '第三方插件命令', aliases: [], keys: ['Ctrl', '+', 'Shift', '+', 'L'], aria: undefined,
      binding: { code: 'KeyL', modifiers: ['control', 'shift'] }, modified: false, conflicts: [], issue: null,
    },
  ]
  const fixed = [
    { id: 'fixed.send', label: '发送', keys: ['Enter'], group: 'input', bindings: [{ code: 'Enter', modifiers: [] }] },
    { id: 'fixed.demo', label: '官方固定动作', keys: ['Alt', '+', 'Y'], group: 'input', bindings: [{ code: 'KeyY', modifiers: ['alt'] }] },
  ]
  const service = makeShortcuts({ extraCatalog: extras, fixed })
  const env = mount({ service })
  const ref = openReference(env)
  await flush()
  let tree = renderPage(env)
  assert.equal(recordButtons(tree).length, 3)
  assert.equal(textOf(tree).includes('新录制的等价键会同时检'), false, 'the recording hint paragraph was removed from the page')
  assert.equal(textOf(tree).includes('旧等价键不会自动回溯'), false, 'the removed hint no longer mentions old extras')

  // Editable official command Ctrl+K.
  recordButtons(tree)[0].props.onClick()
  tree = renderPage(env)
  assert.equal(textOf(recordButtons(tree)[0]), '请按键… (Esc 取消)')
  const rejectedOfficial = recordKey(env, { key: 'k', code: 'KeyK', ctrlKey: true })
  assert.equal(rejectedOfficial.defaultPrevented, true, 'the recorder consumes the rejected chord')
  tree = renderPage(env)
  assert.ok(textOf(tree).includes('与 DSH 快捷键冲突: Ctrl+K — 搜索会话'), 'official localized label names the owner')
  assert.equal(saveButton(tree).props.disabled, true, 'a refused recording leaves the draft untouched')
  assert.deepEqual(env.api().getStatus().extras.enter, [], 'nothing was written to the live config')
  assert.equal(env.win.localStorage.getItem(CONFIG_KEY), null, 'nothing was written to storage')

  // Other plugin's editable command Ctrl+Shift+L.
  recordButtons(tree)[0].props.onClick()
  tree = renderPage(env)
  recordKey(env, { key: 'l', code: 'KeyL', ctrlKey: true, shiftKey: true })
  tree = renderPage(env)
  assert.ok(textOf(tree).includes('与 DSH 快捷键冲突: Ctrl+Shift+L — 第三方插件命令'))
  assert.equal(saveButton(tree).props.disabled, true)

  // Fixed official row Alt+Y.
  recordButtons(tree)[0].props.onClick()
  tree = renderPage(env)
  recordKey(env, { key: 'y', code: 'KeyY', altKey: true })
  tree = renderPage(env)
  assert.ok(textOf(tree).includes('与 DSH 快捷键冲突: Alt+Y — 官方固定动作'))
  assert.equal(saveButton(tree).props.disabled, true)

  // A non-conflicting chord is accepted, appears as a draft chip, can be saved,
  // and the summary in an open official reference updates immediately.
  recordButtons(tree)[0].props.onClick()
  tree = renderPage(env)
  recordKey(env, { key: 'y', code: 'KeyY', ctrlKey: true, shiftKey: true })
  tree = renderPage(env)
  assert.ok(textOf(tree).includes('Ctrl+Shift+Y'))
  assert.equal(saveButton(tree).props.disabled, false)
  saveButton(tree).props.onClick()
  tree = renderPage(env)
  assert.deepEqual(env.api().getStatus().extras.enter, ['Ctrl+Shift+Y'])
  assert.deepEqual(summaryShape(ref.summary()).actions[0], {
    action: 'newline', label: '换行', keys: ['Enter', 'Ctrl + Shift + Y'],
  }, 'saving updates the open summary at once, adding a new key line under the same action')
  await env.cleanup()
  console.log('shortcut reference: official editable/other-plugin/fixed conflicts + save refresh ok')
}

// Windows / macOS normalization, null binding, unknown platform, missing service.
{
  const service = makeShortcuts({ platform: 'windows', extraCatalog: [
    { id: 'win.row', label: 'Windows 主修饰', binding: { code: 'KeyP', modifiers: ['control'] }, keys: ['Ctrl', '+', 'P'], aliases: [], modified: false, conflicts: [], issue: null },
    { id: 'mac.row', label: 'macOS 主修饰', binding: { code: 'KeyO', modifiers: ['meta'] }, keys: ['⌘', 'O'], aliases: [], modified: false, conflicts: [], issue: null },
    { id: 'unbound.row', label: '未绑定的命令', binding: null, keys: [], aliases: [], modified: true, conflicts: [], issue: null },
  ] })
  const env = mount({ service })
  const conflict = (event, chord) => env.test.dshShortcutConflict(event, chord)
  const winCtrlP = conflict({ code: 'KeyP', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, 'Ctrl+P')
  assert.equal(winCtrlP.params.label, 'Windows 主修饰')
  assert.equal(conflict({ code: 'KeyP', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }, 'Ctrl+P'), null, 'Meta does not match Control on Windows')
  assert.equal(conflict({ code: 'KeyP', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }, 'Ctrl+Alt+P'), null, 'modifier sets must match exactly')
  assert.equal(conflict({ code: 'KeyO', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, 'Ctrl+O'), null, 'meta binding is not a Control binding on Windows')
  // Raw `primary` modifier is expanded by the receiving platform.
  service.setCatalog([{ id: 'primary.row', label: '主修饰原始绑定', binding: { code: 'KeyP', modifiers: ['primary'] } }])
  assert.equal(conflict({ code: 'KeyP', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, 'Ctrl+P').params.label, '主修饰原始绑定')
  service.platform = 'macos'
  assert.equal(conflict({ code: 'KeyP', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, 'Ctrl+P'), null, 'primary is Cmd on macOS')
  assert.equal(conflict({ code: 'KeyP', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }, 'Ctrl+P').params.label, '主修饰原始绑定')
  service.setCatalog([{ id: 'mac.normalized', label: 'macOS 命令键', binding: { code: 'KeyO', modifiers: ['meta'] } }])
  assert.equal(conflict({ code: 'KeyO', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }, 'Ctrl+O').params.label, 'macOS 命令键')
  assert.equal(conflict({ code: 'KeyO', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, 'Ctrl+O'), null)
  // Unbound rows and null bindings never conflict; missing fields fail open.
  service.setCatalog([{ id: 'unbound.row', label: '未绑定的命令', binding: null }, { id: 'broken', label: '坏数据', binding: { code: 7 } }])
  assert.equal(conflict({ code: 'KeyM', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, 'Ctrl+M'), null)
  assert.equal(conflict({}, 'Ctrl+M'), null, 'a synthetic event without code keeps old validation only')
  service.platform = 'unknown-platform'
  assert.equal(conflict({ code: 'KeyP', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, 'Ctrl+P'), null, 'platform normalization failure falls back')
  await env.cleanup()

  // Missing service: old recorder rules still work, no DSH check is possible.
  const env2 = mount({ service: null })
  let tree = renderPage(env2)
  assert.equal(textOf(tree).includes('旧等价键不会自动回溯'), false, 'the hint is hidden when official shortcuts cannot be checked')
  recordButtons(tree)[0].props.onClick()
  tree = renderPage(env2)
  recordKey(env2, { key: 'w', code: 'KeyW', ctrlKey: true })
  tree = renderPage(env2)
  assert.ok(textOf(tree).includes('会先被浏览器或系统处理'), 'browser-reserved chords are still refused without shortcuts service')
  recordButtons(tree)[0].props.onClick()
  tree = renderPage(env2)
  recordKey(env2, { key: 'm', code: 'KeyM', ctrlKey: true })
  tree = renderPage(env2)
  assert.ok(textOf(tree).includes('Ctrl+M'), 'recording still works through the old checks')
  assert.equal(saveButton(tree).props.disabled, false)
  await env2.cleanup()
  console.log('shortcut reference: platform normalization + missing-service fallback ok')
}

// macOS actual keydown through the UI.
{
  const service = makeShortcuts({ platform: 'macos', extraCatalog: [
    { id: 'mac.find', label: 'macOS 搜索', binding: { code: 'KeyK', modifiers: ['meta'] }, keys: ['⌘', 'K'], aliases: [], modified: false, conflicts: [], issue: null },
  ] })
  const env = mount({ service })
  let tree = renderPage(env)
  recordButtons(tree)[0].props.onClick()
  tree = renderPage(env)
  recordKey(env, { key: 'k', code: 'KeyK', metaKey: true })
  tree = renderPage(env)
  assert.ok(textOf(tree).includes('与 DSH 快捷键冲突: Ctrl+K — macOS 搜索'))
  assert.equal(saveButton(tree).props.disabled, true)
  // Control+K on macOS is not the normalized primary binding and is accepted.
  recordButtons(tree)[0].props.onClick()
  tree = renderPage(env)
  recordKey(env, { key: 'k', code: 'KeyK', ctrlKey: true })
  tree = renderPage(env)
  assert.equal(saveButton(tree).props.disabled, false, 'Control+K is distinct from the macOS Meta binding')
  await env.cleanup()
  console.log('shortcut reference: macOS Meta keydown conflict ok')
}

// Legacy extras are never rewritten or retroactively rejected.
{
  const config = {
    preset: 'plugin',
    bindings: { enter: 'newline', ctrlEnter: 'steer', shiftEnter: 'queue' },
    disabled: { enter: false, ctrlEnter: false, shiftEnter: false },
    extras: { enter: ['Ctrl+M'], ctrlEnter: [], shiftEnter: [] },
  }
  const service = makeShortcuts({ extraCatalog: [
    { id: 'late.official', label: '后加官方命令', binding: { code: 'KeyM', modifiers: ['control'] }, keys: ['Ctrl', '+', 'M'], aliases: [], modified: false, conflicts: [], issue: null },
  ] })
  const env = mount({ config, service })
  const before = env.win.localStorage.getItem(CONFIG_KEY)
  const ref = openReference(env)
  await flush()
  assert.equal(env.win.localStorage.getItem(CONFIG_KEY), before, 'loading an old extra writes nothing')
  assert.deepEqual(env.api().getStatus().extras.enter, ['Ctrl+M'], 'legacy extra remains in the live config')
  assert.deepEqual(summaryShape(ref.summary()), {
    actions: [
      { action: 'newline', label: '换行', keys: ['Enter', 'Ctrl + M'] },
      { action: 'steer', label: '插话发送', keys: ['Ctrl/Cmd + Enter'] },
      { action: 'queue', label: '排队发送', keys: ['Shift + Enter'] },
    ],
    disabled: [],
  }, 'the summary still paints the recorded legacy chord as a separate key line')
  await env.cleanup()
  console.log('shortcut reference: legacy extras untouched ok')
}

// Plugin-level interface language: default follows the simulated system,
// explicit choices re-register the jump command with its new label, refresh
// the navigation label, and repaint an already-open read-only summary.
{
  const EN_TITLE = 'Enter newline settings (Enter-Newline)'
  const EN_JUMP = 'Click to open plugin settings'
  const env = mount({ languages: ['en-US', 'en'] })
  const section = env.registrations.find(entry => entry.options.name === 'settings.section')
  const latestCatalogLabel = () => env.service.catalog.getSnapshot().find(row => row.id === JUMP_ID)?.label
  assert.equal(env.api().getStatus().language.preference, 'system')
  assert.equal(env.api().getStatus().language.resolved, 'en')
  assert.equal(env.test.activeLanguage(), 'en')
  assert.equal(section.options.label(), 'Enter newline', 'an English system gives the English navigation label by default')
  assert.equal(env.service.commands.get(JUMP_ID).label(), EN_JUMP)
  assert.equal(latestCatalogLabel(), EN_JUMP, 'the official catalog carries the English jump label')

  const ref = openReference(env)
  await flush()
  assert.ok(ref.summary())
  assert.equal(ref.summary().querySelector('h3').textContent, EN_TITLE)
  assert.deepEqual(summaryShape(ref.summary()), {
    actions: [
      { action: 'newline', label: 'Line break', keys: ['Enter'] },
      { action: 'steer', label: 'Steer', keys: ['Ctrl/Cmd + Enter'] },
      { action: 'queue', label: 'Queue', keys: ['Shift + Enter'] },
    ],
    disabled: [],
  }, 'the open shortcut summary is fully English on an English system')
  const registersBefore = env.service.registerCalls.length

  // Explicit Chinese changes the active language while the reference is open.
  env.test.setLanguagePreference('zh')
  await flush()
  assert.equal(env.dictionaries.length, 2, 'the plugin republishes its dictionaries to advance the official locale revision')
  assert.equal(section.options.label(), 'Enter 换行')
  assert.equal(env.service.commands.get(JUMP_ID).label(), JUMP_LABEL)
  assert.equal(latestCatalogLabel(), JUMP_LABEL, 'the official catalog snapshots the new localized label')
  assert.equal(env.service.registerCalls.length, registersBefore + 1, 'the one jump command is re-registered to refresh its label')
  assert.equal(ref.summary().querySelector('h3').textContent, TITLE, 'an already-open summary switches immediately')
  assert.deepEqual(summaryShape(ref.summary()).actions.map(row => row.label), ['换行', '插话发送', '排队发送'])
  ref.dialog.remove()
  await flush()

  // A freshly opened reference uses the new label as its anchor.
  const chineseRef = openReference(env)
  await flush()
  assert.equal(chineseRef.summary().nextElementSibling, chineseRef.ownRow)
  assert.deepEqual(summaryShape(chineseRef.summary()).actions[0], {
    action: 'newline', label: '换行', keys: ['Enter'],
  })

  // Back to follow-system: the simulated English system lights up English.
  env.test.setLanguagePreference('system')
  await flush()
  assert.equal(env.api().getStatus().language.preference, 'system')
  assert.equal(env.api().getStatus().language.resolved, 'en')
  assert.equal(section.options.label(), 'Enter newline')
  assert.equal(latestCatalogLabel(), EN_JUMP)
  assert.equal(chineseRef.summary().querySelector('h3').textContent, EN_TITLE)
  chineseRef.dialog.remove()
  await flush()

  const systemRef = openReference(env)
  await flush()
  assert.equal(systemRef.summary().nextElementSibling, systemRef.ownRow)
  assert.equal(systemRef.summary().querySelector('h3').textContent, EN_TITLE)

  // A browser languagechange event re-resolves follow-system live, including
  // the open summary and the label cached by the official shortcut registry.
  const registersBeforeEvent = env.service.registerCalls.length
  Object.defineProperty(env.win.navigator, 'languages', { value: ['zh-CN', 'zh'], configurable: true })
  env.win.dispatchEvent(new env.win.Event('languagechange'))
  await flush()
  assert.equal(env.api().getStatus().language.preference, 'system', 'system changes never persist an explicit language')
  assert.equal(env.api().getStatus().language.resolved, 'zh')
  assert.equal(section.options.label(), 'Enter 换行')
  assert.equal(env.service.commands.get(JUMP_ID).label(), JUMP_LABEL)
  assert.equal(latestCatalogLabel(), JUMP_LABEL)
  assert.equal(systemRef.summary().querySelector('h3').textContent, TITLE)
  assert.deepEqual(summaryShape(systemRef.summary()).actions.map(row => row.label), ['换行', '插话发送', '排队发送'])
  assert.equal(env.service.registerCalls.length, registersBeforeEvent + 1)
  assert.equal(env.win.localStorage.getItem('composer-enter-newline:language'), 'system', 'an explicit return to follow-system is stored as such')

  // An explicit English choice now overrides the Chinese system, and a later
  // system change leaves both the plugin and its open summary untouched.
  env.test.setLanguagePreference('en')
  await flush()
  assert.equal(env.api().getStatus().language.resolved, 'en')
  assert.equal(env.api().getStatus().language.system, 'zh')
  assert.equal(systemRef.summary().querySelector('h3').textContent, EN_TITLE)
  Object.defineProperty(env.win.navigator, 'languages', { value: ['en-US'], configurable: true })
  env.win.dispatchEvent(new env.win.Event('languagechange'))
  await flush()
  assert.equal(env.api().getStatus().language.preference, 'en', 'an explicit choice ignores the system language event')
  assert.equal(section.options.label(), 'Enter newline')
  await env.cleanup()
  console.log('shortcut reference: plugin interface language + shortcut label refresh ok')
}

console.log('shortcut-reference DOM harness: all assertions passed')
