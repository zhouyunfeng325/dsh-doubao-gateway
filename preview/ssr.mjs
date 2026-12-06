// SSR 冒烟：不开浏览器，直接用 react-dom/server 把每个分区渲染一遍。
//
// 这一步抓的是**渲染期**的错误（props 拿错、括号配错、引用了不存在的组件、
// 在 render 里读了 undefined 的字段）—— 浏览器里这类错误会让整棵子树变成空白，
// 而截图只能看到"白了一片"，看不到为什么。这里能直接打出堆栈。
//
// 用法：node preview/ssr.mjs        （先 node build-client.mjs 生成 client.js）
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { nodeModuleCandidates, missingEnvHint } from '../lib/env.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const require = createRequire(import.meta.url)

let React
let server
for (const candidate of nodeModuleCandidates()) {
  try {
    React = require(join(candidate, 'react'))
    server = require(join(candidate, 'react-dom/server'))
    break
  } catch { /* 换下一个 */ }
}
if (!React || !server) {
  console.error('找不到 react / react-dom/server：设 DOUBAO_WEB_NODE_MODULES')
  process.exit(1)
}

function fixture(name) {
  const path = join(here, 'fixtures', name + '.json')
  if (!existsSync(path)) return null
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
}

/* ── 把 client.js 当"全局脚本"跑一遍，拿到 factory ── */
const captured = []
globalThis.window = { __ModuleLoader__: { load: (mod) => captured.push(mod) } }
globalThis.document = {
  head: { appendChild: () => {} },
  querySelector: () => null,
  createElement: () => ({ id: '', textContent: '', setAttribute: () => {}, remove: () => {} }),
  getElementById: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
  hidden: false,
}
globalThis.fetch = async () => { throw new Error('SSR 里不发请求') }
try { Object.defineProperty(globalThis, 'navigator', { value: { clipboard: null }, configurable: true }) } catch (e) { /* Node 自带 navigator，忽略 */ }

// eslint-disable-next-line no-new-func
new Function('window', 'document', 'fetch', readFileSync(join(root, 'client.js'), 'utf8'))(globalThis.window, globalThis.document, globalThis.fetch)
if (!captured.length) {
  console.error('client.js 没有注册模块')
  process.exit(1)
}
const mod = captured[0].factory((id) => {
  if (id === 'react') return React
  throw new Error('未支持的依赖：' + id)
})

/* ── 用桩 slots 跑一遍 apply，验证注册链 ── */
const registrations = []
const slots = {
  inject: (name, fn) => fn(),
  register: (options, component) => { registrations.push({ options, component }); return () => {} },
}
const railTabs = { register: (options) => { registrations.push({ options: { ...options, name: 'sidebarRightTabs(type)' } }); return () => {} } }
const ctx = {
  slots,
  get: (key) => (key === 'slots' ? slots : key === 'sidebarRightTabs' ? railTabs : undefined),
  effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
}
mod.apply(ctx)
console.log('apply 注册项：' + registrations.map((r) => r.options.name + (r.options.id ? '#' + r.options.id : '') + (r.options.key ? '[' + r.options.key + ']' : '')).join('  |  '))

/* ── 三套数据形态 ── */
const live = fixture('state')
const powerOn = fixture('power')
const liveOff = {
  ok: true,
  running: false,
  at: new Date().toISOString(),
  baseUrl: 'http://127.0.0.1:7865',
  panelUrl: 'http://127.0.0.1:7865/panel/#/accounts',
  keySource: 'missing',
  gateway: null,
  taskCenterUrl: '',
  usage: { requests: null, tokens: null, credits: null },
  accounts: [],
  startupCheckin: {},
}

const noop = () => {}
function makeG(data, power, busy) {
  return {
    state: { data, error: '', status: 200, loading: false, at: Date.now(), reload: async () => {}, setData: noop },
    power: { data: power, error: '', status: 200, loading: false, at: Date.now(), reload: async () => {}, setData: noop },
    busy: busy || '',
    notice: { text: '', bad: false },
    pushNotice: noop,
    adopt: noop,
    refresh: async () => {},
    run: async () => ({ ok: true }),
  }
}

function propsFor(data, power) {
  return {
    g: makeG(data, power),
    data,
    running: !!(power && power.running),
    gw: data && data.gateway ? data.gateway : null,
    accounts: (data && data.accounts) || [],
    notReady: data && power && power.running ? '' : '网关没在跑（SSR 冒烟用的合成状态）',
    onOpenPanel: noop,
    chat: { model: 'doubaowork:cn:auto', messages: [{ role: 'user', content: '你好' }, { role: 'assistant', content: '收到', meta: { ms: 1200, usage: { total_tokens: 12 } } }], input: '', maxTokens: '512', temperature: '', streaming: false, error: '' },
    setChat: noop,
  }
}

const panes = ['PanelCardSection', 'OverviewPane', 'AccountsPane', 'CheckinPane', 'UsagePane', 'ModelsPane', 'KeysPane', 'LogsPane', 'DiagPane', 'ChatPane', 'DoubaoGatewayPanel', 'DoubaoRail', 'ChatQuotaPill', 'DoubaoRailTitle']
const cases = [
  ['running + 真数据', live, powerOn],
  ['网关关闭', liveOff, { ok: true, running: false, baseUrl: 'http://127.0.0.1:7865' }],
  ['首帧（无数据）', null, null],
]
let failures = 0
for (const [label, data, power] of cases) {
  for (const name of panes) {
    const component = mod[name]
    if (typeof component !== 'function') {
      console.log(`  ✗ ${name}：导出里没有这个组件`)
      failures += 1
      continue
    }
    try {
      const html = server.renderToStaticMarkup(React.createElement(component, propsFor(data, power)))
      const classes = new Set((html.match(/class="([^"]+)"/g) || []).map((m) => m.slice(7, -1).split(/\s+/)[0]))
      console.log(`  ✓ ${name.padEnd(20)} ${String(html.length).padStart(6)} 字节 · 根类 ${[...classes].slice(0, 3).join(',')}`)
    } catch (error) {
      failures += 1
      console.log(`  ✗ ${name} [${label}] 抛错：${error && error.message}`)
      const stack = (error && error.stack) || ''
      console.log(stack.split('\n').slice(0, 6).map((line) => '      ' + line).join('\n'))
    }
  }
}
console.log(failures ? `SSR 冒烟：${failures} 处失败` : 'SSR 冒烟：全部通过')
process.exit(failures ? 1 : 0)
