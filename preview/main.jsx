// 预览入口：把**构建产物 client.js 原样 eval** 进浏览器，再用真实的 react-dom 挂上去。
//
// 为什么不用打包器理解 client.js：它是 DSH 的 lazy-CJS 约定（往 window.__ModuleLoader__
// 注册一个 factory），不是 ES 模块。eval + ?raw 是最贴近宿主真实加载方式的做法 ——
// 预览里能跑通，基本等于在 DSH 里能跑通（差别只在宿主提供的槽位）。
//
// 三个视图（`?view=`）：
//   panel  整个设置分区（默认）
//   rail   右栏那一套（运行 / 签到 / 账号）
//   pane   单个分区（`&name=UsagePane`），逐页截图用
//
// 数据全部由 preview/serve.mjs 用 fixtures/ 里的 JSON 提供，不打真实网关。

import React from 'react'
import { createRoot } from 'react-dom/client'
import clientSource from '../client.js?raw'

const boot = document.getElementById('boot')
const shell = document.getElementById('shell')
const params = new URLSearchParams(location.search)
const which = params.get('view') || 'panel'

/** 桩 slots / ctx：只为让真实的 apply() 跑起来（注册链、样式注入、右栏重试都走真代码）。 */
function makeContext() {
  const registrations = []
  const slots = {
    inject: (name, fn) => fn(),
    register: (options, component) => { registrations.push({ options, component }); return () => {} },
  }
  const ctx = {
    slots,
    get: (key) => (key === 'slots' ? slots : undefined),
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
  }
  return { ctx, registrations }
}

async function main() {
  const captured = []
  window.__ModuleLoader__ = { load: (mod) => captured.push(mod) }
  // 宿主里 client.js 是 classic script：这里用 new Function 还原同样的"全局脚本"语义。
  new Function('window', 'document', 'fetch', clientSource)(window, document, window.fetch.bind(window))
  if (!captured.length) throw new Error('client.js 没有向 __ModuleLoader__ 注册任何模块')

  const mod = captured[0].factory((id) => {
    if (id === 'react') return React
    throw new Error('预览没有提供依赖：' + id)
  })

  const { ctx, registrations } = makeContext()
  mod.apply(ctx)
  window.__previewRegistrations = registrations.map((r) => ({ name: r.options.name, id: r.options.id, key: r.options.key, order: r.options.order }))

  shell.className = which === 'rail' ? 'rail' : which === 'card' ? 'card' : ''
  const root = createRoot(document.getElementById('root'))

  if (which === 'pane') {
    // 逐页截图：把某个分区挂进一个 .dbg-root 容器里（外壳一次只渲染当前页签）。
    const paneName = params.get('name') || 'OverviewPane'
    const Pane = mod[paneName]
    if (!Pane) throw new Error('没有这个分区组件：' + paneName)
    const [state, power] = await Promise.all([
      fetch('/doubao-gateway/api/state').then((r) => r.json()),
      fetch('/doubao-gateway/api/power').then((r) => r.json()),
    ])
    const noop = () => {}
    const g = {
      state: { data: state, error: '', status: 200, loading: false, at: Date.now(), reload: async () => {}, setData: noop },
      power: { data: power, error: '', status: 200, loading: false, at: Date.now(), reload: async () => {}, setData: noop },
      busy: '',
      notice: { text: '', bad: false },
      pushNotice: noop,
      adopt: noop,
      refresh: async () => {},
      run: async (key, fn) => (typeof fn === 'function' ? fn() : { ok: true }),
    }
    const props = {
      g,
      data: state,
      running: !!(power && power.running),
      gw: state && state.gateway ? state.gateway : null,
      accounts: (state && state.accounts) || [],
      notReady: '',
      onOpenPanel: noop,
      chat: { model: '', messages: [], input: '', maxTokens: '512', temperature: '', streaming: false, error: '' },
      setChat: noop,
    }
    const { useState } = React
    // 对话页要能真的改状态（默认模型、输入框），所以给它一个带 state 的壳：
    // 桩成 noop 的话截图里永远显示"选择模型"占位，看不出真实排版。
    function PaneHost() {
      const [chat, setChat] = useState({
        model: '',
        messages: [],
        input: '',
        maxTokens: '512',
        temperature: '',
        streaming: false,
        error: '',
      })
      return React.createElement('div', { className: 'dbg-root' }, React.createElement(Pane, { ...props, chat, setChat }))
    }
    root.render(React.createElement(PaneHost))
    boot.textContent = 'build ' + (mod.BUILD || '?') + ' · 分区 ' + paneName
    return
  }

  const target = which === 'rail' ? mod.DoubaoRail : which === 'card' ? mod.PanelCardSection : mod.DoubaoGatewayPanel
  if (!target) throw new Error('预览拿不到组件：' + which)
  root.render(React.createElement(target))
  boot.textContent = 'build ' + (mod.BUILD || '?') + ' · 注册项 ' + registrations.length + ' 条（'
    + window.__previewRegistrations.map((r) => r.name).join(', ') + '）'
}

main().catch((error) => {
  boot.className = 'err'
  boot.textContent = '预览装载失败：\n' + ((error && error.stack) || String(error))
  console.error(error)
})
