// 诊断：把「现在的真实 /api/state」喂给客户端分区做一次 SSR，看渲染是否抛错。
// 用法：node diag-render.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { nodeModuleCandidates } from './lib/env.mjs'

const require = createRequire(import.meta.url)
const PORT = Number(process.env.DSH_GUI_PORT || 56993)

const roots = nodeModuleCandidates()
let React
let server
for (const root of roots) {
  try {
    React = require(join(root, 'react'))
    server = require(join(root, 'react-dom/server'))
    break
  } catch { /* 换下一个 */ }
}
if (!React) throw new Error('找不到 react / react-dom')

let captured = null
globalThis.window = { __ModuleLoader__: { load: (mod) => { captured = mod } } }
globalThis.document = { getElementById: () => null, createElement: () => ({ id: '', textContent: '' }), head: { appendChild: () => {} } }
const src = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
new Function('window', 'document', 'fetch', src)(globalThis.window, globalThis.document, () => { throw new Error('no fetch in diag') })
const mod = captured.factory((id) => {
  if (id === 'react') return React
  throw new Error('未支持依赖：' + id)
})
const regs = []
const slots = {
  inject: (name, fn) => fn(),
  register: (options, component) => { regs.push({ options, component }); return () => {} },
}
await mod.apply({ slots, get: (k) => (k === 'slots' ? slots : undefined) })
const Section = regs[0].component

// 真数据
const live = await (await fetch(`http://127.0.0.1:${PORT}/doubao-gateway/api/state`)).json()
writeFileSync(new URL('./diag-live-state.json', import.meta.url), JSON.stringify(live, null, 2))
console.log('[live] running =', live.running, '| accounts =', (live.accounts || []).length, '| schedule =', !!live.schedule, '| startupCheckin keys =', Object.keys(live.startupCheckin || {}).join(','))

for (const [label, props] of [
  ['running + live', { initialData: live, initialPower: { phase: 'ready', running: true, pending: '', error: '' } }],
  ['offline', { initialData: null, initialPower: { phase: 'ready', running: false, pending: '', error: '' } }],
  ['loading', {}],
]) {
  try {
    const html = server.renderToStaticMarkup(React.createElement(Section, props))
    console.log(`[ssr ${label}] ok, ${html.length} 字节, 首段: ${html.slice(0, 120).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}`)
  } catch (error) {
    console.error(`[ssr ${label}] 抛错：`, error && error.message)
    console.error(error && error.stack ? error.stack.split('\n').slice(0, 6).join('\n') : '')
  }
}
process.exit(0)
