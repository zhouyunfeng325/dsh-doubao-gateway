// 客户端半边冒烟：用真 React + react-dom/server 把「豆包网关」分区渲染成 HTML，
// 断言关键文案/账号行都画出来了。不依赖浏览器，也不依赖 DSH 运行时。
// 用法：node test-client.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { nodeModuleCandidates } from './lib/env.mjs'

const require = createRequire(import.meta.url)

/** 找一份可用的 react / react-dom（DSH 自带的、或任意 node_modules 里的）。 */
function loadReact() {
  const roots = nodeModuleCandidates()
  for (const root of roots) {
    try {
      return {
        React: require(join(root, 'react')),
        server: require(join(root, 'react-dom/server')),
      }
    } catch {
      /* 换下一个 */
    }
  }
  throw new Error('找不到 react / react-dom')
}

const { React, server } = loadReact()

/** 拦下 window.__ModuleLoader__.load，拿到 factory。 */
let captured = null
globalThis.window = {
  __ModuleLoader__: {
    load: (mod) => { captured = mod },
  },
}
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ id: '', textContent: '', setAttribute: () => {}, appendChild: () => {} }),
  head: { appendChild: () => {} },
  body: { appendChild: () => {} },
}

const src = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
new Function('window', 'document', 'fetch', src)(globalThis.window, globalThis.document, () => {
  throw new Error('测试环境不该真的发请求')
})

if (!captured) throw new Error('client.js 没有调用 __ModuleLoader__.load')
const mod = captured.factory((id) => {
  if (id === 'react') return React
  throw new Error('未支持的依赖：' + id)
})
if (typeof mod.apply !== 'function') throw new Error('exports.apply 缺失')

/** 假 slots 服务：记下注册了什么。 */
const registrations = []
const ctx = {
  get: (key) => (key === 'slots' ? slots : undefined),
  /** DSH 的 ctx.effect：登记副作用并返回 dispose。测试里立刻执行，dispose 只给个空函数。 */
  effect: (fn) => {
    const dispose = typeof fn === 'function' ? fn() : undefined
    return typeof dispose === 'function' ? dispose : () => {}
  },
}
const slots = {
  inject: (name, fn) => fn(),
  register: (options, component) => {
    registrations.push({ options, component })
    return () => {}
  },
}

await mod.apply(ctx)
if (!registrations.length) throw new Error('没有注册任何 slot')

const reg = registrations[0]
console.log('[register]', JSON.stringify({ name: reg.options.name, id: reg.options.id, order: reg.options.order, label: reg.options.label() }))

// 假数据进来，渲染一次（fetch 换成固定响应）
const today = (() => {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
})()

const fakeState = {
  ok: true,
  at: new Date().toISOString(),
  baseUrl: 'http://127.0.0.1:7865',
  panelUrl: 'http://127.0.0.1:7865/panel/#/accounts',
  keySource: 'gateway-config',
  schedule: {
    providerCheckinEnabled: true,
    providerCheckinHours: [9, 21],
    includeDisabledInTasks: false,
    balanceRefreshEnabled: true,
    balanceRefreshMinutes: 5,
    keepaliveEnabled: true,
    keepaliveHours: [22],
  },
  gateway: { version: '1.16.0', routingOff: false, uptimeSec: 3600, redisMode: 'noop', healthy: 1, total: 1, cooling: 0, disabled: 0, stickySessions: 2 },
  usage: { requests: 123, tokens: 0, credits: 0 },
  taskCenterUrl: 'https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry',
  startupCheckin: {
    key: '1.16.0@2026-12-03T17:35',
    reason: 'start',
    at: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    ms: 1033,
    attempts: 1,
    verified: true,
    summary: { total: 1, confirmed: 1, pending: 0, completed: 0, failed: 0 },
    rows: [{ id: 'pa_test', name: '豆包工作 主号', ok: true, message: '今日已签到', error: '' }],
    note: '全部号今日已签到',
    debug: { started: true, ticks: 3, lastTickAt: new Date().toISOString(), lastKey: '1.16.0@2026-12-03T17:35', lastError: '', statePath: '<DSH_HOME>/doubao-gateway-startup-checkin.json' },
  },
  accounts: [{
    id: 'pa_test', name: '豆包工作 主号-a1b2c3', target: 'doubaowork:cn', disabled: false, paused: false, inFlight: 0, priority: 0,
    identity: { uidShort: 'a1b2c3', sessionPrefix: 'aa11bb22', nameMatchesIdentity: true },
    livenessModel: '', blockedModels: [], groups: [],
    balance: 5000, balanceUnit: '额度', balanceAt: new Date().toISOString(),
    packages: [{ name: '活动赠送额度', total: 200, used: 0, expiresAt: new Date(Date.now() + 86400000).toISOString() }],
    sessionExpiresAt: new Date(Date.now() + 22 * 86400000).toISOString(),
    liveness: { ok: true, at: new Date().toISOString(), status: 200, ttfbMs: 5921 },
    checkin: { date: today, status: 'confirmed', reward: 200, message: '今日已签到（连续 3 天）' },
  }],
}

globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(fakeState) })

const fakeDetail = {
  ok: true,
  id: 'pa_test',
  name: '豆包工作 主号',
  targets: ['doubaowork:cn'],
  disabled: false,
  paused: false,
  inFlight: 0,
  validated: true,
  coolUntil: '',
  error: '',
  priority: 3,
  groups: ['主力'],
  blockedModels: ['glm-*'],
  livenessModel: '',
  proxyId: '',
  modelCount: 14,
  models: [],
  quota: {
    unit: '额度', balance: 5000, total: null, used: null,
    fetchedAt: new Date().toISOString(),
    packages: [{ name: '活动赠送额度', total: 200, used: 0, expiresAt: new Date(Date.now() + 86400000).toISOString() }],
    earliestExpiry: new Date(Date.now() + 86400000).toISOString(),
    latestExpiry: '',
  },
  sessionExpiresAt: new Date(Date.now() + 22 * 86400000).toISOString(),
  lastSuccess: new Date().toISOString(),
  lastLatencyMs: 4055,
  lastTokensPerSecond: 120,
  lastLiveness: { ok: true, at: new Date().toISOString(), status: 200, ttfb_ms: 5921, model: 'doubaowork:cn:auto' },
  checkin: { date: today, status: 'confirmed', continuous_days: 3, reward_amount: 200, message: '今日已签到' },
  usage: {
    requests: 4, errors: 0, successes: 4, successRate: 100,
    promptTokens: 0, completionTokens: 0, totalTokens: 0, unknownTokens: 4,
    credits: 0, creditsPer1mTokens: 0, avgLatencyMs: 3491.25, avgTokensPerSecond: 0, realm: 'doubaowork:cn',
  },
}

const fakeTasks = {
  ok: true,
  id: 'pa_test',
  name: '豆包工作 主号-a1b2c3',
  canCheckin: true,
  rows: [
    { key: 'checkin', task: '每日签到', status: '已签', tone: 'success', note: '连续 1 天 · 2026-12-04', done: true },
    { key: 'quota', task: '额度到期', status: '今天到期', tone: 'warning', note: '5,000 额度 · 到期前日均需消耗 5,000', done: false },
    { key: 'liveness', task: '测活', status: '正常', tone: 'success', note: '2026-12-04T01:13:51 · doubaowork:cn:auto', done: false },
    { key: 'keepalive', task: '保活', status: '按需', tone: 'default', note: '刷新余额会顺带保持登录态；旅行巡检与活跃上报在任务中心批量执行。', done: false },
    { key: 'session', task: '登录态', status: '有效', tone: 'default', note: '2026-12-25T14:06:18+08:00', done: false },
  ],
  taskCenterUrl: 'https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry',
  at: new Date().toISOString(),
}

const fakeLogFeed = {
  ok: true,
  at: new Date().toISOString(),
  total: 3,
  entries: [
    { at: new Date().toISOString(), channel: 'model', level: 'info', text: '/v1/chat/completions → 豆包工作 主号(pa_short1) · doubaowork:cn:auto · HTTP 200 · 4.1s' },
    { at: new Date().toISOString(), channel: 'action', level: 'error', text: '签到 · 新平台账号-5fa8d1 · 错误：上游已受理但尚未确认' },
    { at: new Date().toISOString(), channel: 'credit', level: 'info', text: '新平台账号-5fa8d1 · checkin +200' },
  ],
}

const html = server.renderToStaticMarkup(React.createElement(reg.component, {
  initialData: fakeState,
  initialPower: { phase: 'ready', running: true, pending: '', error: '' },
  initialDetail: fakeDetail,
  initialTasks: fakeTasks,
  initialLogFeed: fakeLogFeed,
}))
// v2 起分区自己取数（fetch → 宿主接口），props 只决定首屏骨架，
// SSR 能验的是「装配没坏、骨架画出来了、渲染不抛错」，数据态由 e2e 覆盖。
const must = ['豆包网关', '重启', '刷新', '正在读取网关状态']
const miss = must.filter((needle) => !html.includes(needle))
if (miss.length) {
  const dump = join(tmpdir(), 'dbg-render-' + process.pid + '.html')
  writeFileSync(dump, html)
  throw new Error('渲染结果缺少：' + miss.join(' / ') + '\n完整 DOM 已写到 ' + dump)
}
console.log('[render] ' + html.length + ' 字节，首屏骨架齐全：' + must.join(' / '))
console.log('[render] 片段：' + html.slice(0, 320).replace(/\s+/g, ' '))

// 网关关着的时候也必须画得出来（不能因为 running=false 就抛错变空白）
const pausedHtml = server.renderToStaticMarkup(React.createElement(reg.component, {
  initialData: null,
  initialPower: { phase: 'ready', running: false, pending: '', error: '' },
}))
if (!pausedHtml.includes('豆包网关')) throw new Error('关闭态渲染缺少标题「豆包网关」')
console.log('[render-off] 关闭态正常：' + pausedHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160))

// 回归：网关在跑但 state 还没回来（data=null）时，工具栏不能读 gw.*，否则整块抛错变空白
try {
  const halfHtml = server.renderToStaticMarkup(React.createElement(reg.component, {
    initialData: null,
    initialPower: { phase: 'ready', running: true, pending: '', error: '' },
  }))
  if (!halfHtml.includes('正在读取网关状态')) throw new Error('半加载态应显示「正在读取网关状态…」')
  console.log('[render-half] 半加载态正常（running=true / data=null 不再抛错），' + halfHtml.length + ' 字节')
} catch (error) {
  throw new Error('半加载态渲染抛错（这正是 blank 屏那个 bug）：' + (error && error.message ? error.message : String(error)))
}
