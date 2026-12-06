// dsh-doubao-gateway — 客户端半边（DSH Web 页面里跑）
//
// ⚠️ 这个文件是构建产物：**不要直接改 client.js**，改 src/ 里的片段然后
//    node build-client.mjs
//
// 面板设计来源：dsh-plugin-workbuddy 1.24.2 的客户端面板（设置分区页 + 右栏 tab +
// 对话页增强三件套）。这一版是把它 1:1 复刻到豆包网关上：骨架、组件、排版档位、
// 交互手感全部照搬，只把数据面换成本插件的 /doubao-gateway/api/* 与上游网关的
// /panel/api/*。
//
// 复刻清单见 docs/replica-spec.md；参考件的设计拆解见
// _wbplugin/docs/spec-visual.md 与 _wbplugin/docs/spec-ia.md。

(function () {
  function factory(require) {
    'use strict'
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, useRef, Fragment } = React

  // ═══════════════════ src/00-head.js ═══════════════════

// ───────────────────────── 常量 / 小工具 ─────────────────────────
//
// 这一段的形状照抄 dsh-plugin-workbuddy 的客户端面板（常量 + 格式化 + 样式注入）。
// 面板里几乎每张卡都要格式化：数字千分位、时长、相对时间、额度百分比 —— 先集中在这里，
// 免得每个分区各写一份、口径不一致（同一堆数字在两个页显示成两种写法最刺眼）。

/** 客户端半边构建标记：页面上能看到它，用来判断"浏览器跑的是不是最新那一份"。 */
const BUILD = '20261206-panel-parity-wb'

/** 宿主同源路由（首选）。 */
const ROUTE = '/doubao-gateway'
/** 兜底独立端口：页面不在 DSH 里（预览 / 命令行）时走这条。 */
const FALLBACK = 'http://127.0.0.1:7866'

/** 网关面板分区（顺序即页签顺序，跟 workbuddy 面板一致：概览在最左）。 */
const PANES = [
  { id: 'overview', label: '概览', glyph: '◎' },
  { id: 'accounts', label: '账号', glyph: '☰' },
  { id: 'checkin', label: '签到', glyph: '✓' },
  { id: 'usage', label: '用量', glyph: '▤' },
  { id: 'models', label: '模型', glyph: '✦' },
  { id: 'keys', label: '密钥', glyph: '⚿' },
  { id: 'logs', label: '日志', glyph: '⌘' },
  { id: 'diag', label: '诊断', glyph: '⚙' },
  { id: 'chat', label: '对话', glyph: '✎' },
]

/** 面板根 class：CSS 全部挂在 .dbg-root 下面，别在别的容器里复用这些规则。 */
const ROOT_CLASS = 'dbg-root'

/** 样式只注入一次；hot-reload 时按 data-owner 换掉旧的，避免叠加。 */
function insertStyles() {
  if (typeof document === 'undefined' || !document.head) return () => {}
  const existing = document.querySelector('style[data-dsh-doubao-gateway]')
  if (existing) return () => {}
  const el = document.createElement('style')
  el.setAttribute('data-dsh-doubao-gateway', BUILD)
  el.textContent = CSS
  document.head.appendChild(el)
  return () => { try { el.remove() } catch (e) { /* ignore */ } }
}

/* ── 数字 ── */
function fmtInt(value) {
  if (value === null || value === undefined || value === '') return '—'
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return '—'
  return n.toLocaleString('zh-CN')
}
function fmtNum(value) {
  if (value === null || value === undefined || value === '') return '—'
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return '—'
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}
function fmtPct(part, total) {
  const p = typeof part === 'number' ? part : Number(part)
  const t = typeof total === 'number' ? total : Number(total)
  if (!Number.isFinite(p) || !Number.isFinite(t) || t <= 0) return null
  return Math.max(0, Math.min(100, Math.round((p / t) * 100)))
}
function fmtBytes(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

/* ── 时间 ── */
function toDate(value) {
  if (!value) return null
  const d = value instanceof Date ? value : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}
function fmtTime(value) {
  const d = toDate(value)
  if (!d) return '—'
  const pad = (x) => String(x).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
function fmtClock(value) {
  const d = toDate(value)
  if (!d) return '—'
  const pad = (x) => String(x).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
function fmtDate(value) {
  const d = toDate(value)
  if (!d) return '—'
  const pad = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
/** 相对：刚刚 / N 分钟前 / N 小时后 / N 天前。 */
function fmtRelative(value) {
  const d = toDate(value)
  if (!d) return '—'
  const diff = d.getTime() - Date.now()
  const abs = Math.abs(diff)
  const MIN = 60000
  const HOUR = 3600000
  const DAY = 86400000
  const sign = diff < 0 ? '前' : '后'
  let text
  if (abs < MIN) return diff < 0 ? '刚刚' : '马上'
  if (abs < HOUR) text = `${Math.round(abs / MIN)} 分钟`
  else if (abs < DAY) text = `${Math.round(abs / HOUR)} 小时`
  else text = `${Math.round(abs / DAY)} 天`
  return text + sign
}
/** 剩余天数（到期类）：负数表示已过期。 */
function daysLeft(value) {
  const d = toDate(value)
  if (!d) return null
  return Math.ceil((d.getTime() - Date.now()) / 86400000)
}
function fmtUptime(seconds) {
  const n = Number(seconds)
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n < 60) return `${Math.round(n)} 秒`
  const m = Math.floor(n / 60)
  if (m < 60) return `${m} 分 ${Math.round(n % 60)} 秒`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时 ${m % 60} 分`
  return `${Math.floor(h / 24)} 天 ${h % 24} 小时`
}
function fmtDuration(ms) {
  const n = Number(ms)
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n < 1000) return `${Math.round(n)} ms`
  return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)} s`
}

/* ── 文本 ── */
function cls2() {
  return Array.prototype.slice.call(arguments).filter(Boolean).join(' ')
}
function truncate(text, max) {
  const s = String(text == null ? '' : text)
  if (!max || s.length <= max) return s
  return s.slice(0, Math.max(0, max - 1)) + '…'
}
function maskSecret(text) {
  const s = String(text == null ? '' : text)
  if (s.length <= 10) return s
  return s.slice(0, 4) + '…' + s.slice(-4)
}
function copyText(text) {
  const s = String(text == null ? '' : text)
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      return Promise.resolve(navigator.clipboard.writeText(s))
    }
  } catch (e) { /* 落到下面的兜底 */ }
  try {
    if (typeof document !== 'undefined' && document.createElement) {
      const ta = document.createElement('textarea')
      ta.value = s
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      let ok = false
      try { ok = document.execCommand && document.execCommand('copy') } catch (e) { ok = false }
      ta.remove()
      return ok ? Promise.resolve() : Promise.reject(new Error('浏览器拒绝了复制'))
    }
  } catch (e) { /* ignore */ }
  return Promise.reject(new Error('当前环境不支持复制'))
}

  // ═══════════════════ src/05-css.js ═══════════════════

  const CSS = `
/* box-sizing 是防溢出的根：width:100% 的输入件把 padding 算进宽度内 */
.dbg-root, .dbg-root *{box-sizing:border-box}
.dbg-root{
  color-scheme: light dark;
  --dbg-ease: cubic-bezier(0.16, 1, 0.3, 1);
  --dbg-anim-fast: 0.16s var(--dbg-ease);
  --dbg-anim-normal: 0.24s var(--dbg-ease);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 2px 28px;
  color: var(--dsw-alias-label-primary, light-dark(#0f1115, #f9fafb));
  font-size: 13px;
  line-height: 20px;
  min-width: 0;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
@media (prefers-color-scheme: dark) {
  .dbg-root { color-scheme: dark; }
}
:root[data-theme="dark"] .dbg-root,
body.dark .dbg-root,
[data-color-mode="dark"] .dbg-root {
  color-scheme: dark;
}
.dbg-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dbg-lang{appearance:none;flex:none;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));border-radius:8px;padding:4px 9px;font:inherit;font-size:12px;font-weight:600;line-height:16px;min-width:34px;cursor:pointer;transition:background-color var(--dbg-anim-fast),border-color var(--dbg-anim-fast),color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast),opacity var(--dbg-anim-fast),transform var(--dbg-anim-fast)}
.dbg-lang:hover{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14))}
.dbg-lang:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:1px}
.dbg-title{margin:0;font-size:15px;font-weight:600;letter-spacing:-0.01em}
.dbg-sub{margin:4px 0 0;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:12px;overflow-wrap:anywhere;line-height:18px}
.dbg-tabs{position:relative;display:flex;gap:6px;flex-wrap:wrap;border-bottom:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));padding-bottom:8px}
.dbg-tab-indicator{position:absolute;background:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));border-radius:999px;transition:left .22s var(--dbg-ease),top .22s var(--dbg-ease),width .22s var(--dbg-ease),height .22s var(--dbg-ease),opacity .15s ease;pointer-events:none;z-index:0;box-shadow:0 1px 3px light-dark(rgba(0,0,0,0.12),rgba(0,0,0,0.35))}
.dbg-tab{position:relative;z-index:1;appearance:none;border:0;border-radius:999px;padding:5px 12px;font:inherit;font-size:12.5px;cursor:pointer;background:transparent;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));transition:color var(--dbg-anim-fast),transform var(--dbg-anim-fast)}
.dbg-tab:hover{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb))}
.dbg-tab:active{transform:scale(0.96)}
.dbg-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:2px}
.dbg-tab.on{background:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));color:var(--dsw-alias-label-primary-foreground,light-dark(#ffffff,#0f1115));font-weight:600;box-shadow:0 1px 2px light-dark(rgba(0,0,0,0.1),rgba(0,0,0,0.3))}
.dbg-tabs.has-indicator .dbg-tab.on{background:transparent;box-shadow:none}
.dbg-tab-panel{min-width:0;display:flex;flex-direction:column;gap:12px;animation:dbg-panel-slide-right .24s var(--dbg-ease) both}
.dbg-tab-panel.dbg-slide-left{animation-name:dbg-panel-slide-left}
@keyframes dbg-panel-slide-right{from{opacity:0.35;transform:translate3d(10px,0,0)}to{opacity:1;transform:none}}
@keyframes dbg-panel-slide-left{from{opacity:0.35;transform:translate3d(-10px,0,0)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){.dbg-tab-indicator{transition:none}.dbg-tab-panel{animation:none}}
.dbg-card{background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));border-radius:16px;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f)),0 1px 2px light-dark(rgba(16,24,20,.035),rgba(0,0,0,.25)),0 2px 8px light-dark(rgba(16,24,20,.03),rgba(0,0,0,.18));padding:18px 20px;min-width:0;position:relative;transition:border-color var(--dbg-anim-normal),box-shadow var(--dbg-anim-normal)}
.dbg-welcome-steps{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:8px;font-size:12px;line-height:20px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
/* 标题：13.5px / 650 / 收紧字距 —— 比原来 14/600 更"立"，中英混排也不散 */
.dbg-card h3{margin:0 0 14px;font-size:13.5px;font-weight:650;letter-spacing:-.01em}
.dbg-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:38px;padding:5px 0;min-width:0}
.dbg-row+.dbg-row{border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
/*
 * 「需要你动手」的一条待办。
 *
 * 为什么不复用 .dbg-row：它是 justify-content:space-between + 单行，
 * 文案一长（例如「当前账号的模型用量已达上限（deepseek-v4.1-flash），预计
 * 11/10 14:44 恢复；可切换账号或换模型」）就把右侧按钮**挤出卡片边界**
 * —— 实拍截图里「去账号页」被裁掉一半。待办文案本来就长短不一，
 * 所以这里给文字 flex:1 + 允许换行，按钮 flex:0 0 auto 永不被压缩。
 */
.dbg-alert-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;min-height:38px;padding:6px 0;min-width:0}
.dbg-alert-row + .dbg-alert-row{border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-alert-text{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}
.dbg-alert-text .dbg-pill{white-space:normal;text-align:left}
.dbg-alert-action{flex:0 0 auto;align-self:center}
/*
 * 签到/账号区的读数层次：大号数字 + 进度条 + 账号卡块。
 *
 * 原来所有东西都是「label …… value」的 Row：几十行长得一模一样，
 * 眼睛没法判断哪几个是重点。这里把「汇总读数」和「逐项明细」分开：
 * 上面三四个大数字回答"整体怎么样"，下面每行一个卡片块回答"每个账号怎么样"。
 */
.dbg-stats{display:flex;flex-wrap:wrap;gap:24px;margin:14px 0 18px}
.dbg-stat{display:flex;flex-direction:column;gap:1px;min-width:84px}
.dbg-stat b{font-size:21px;font-weight:650;line-height:1.15;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.dbg-stat span{font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-meter{height:4px;border-radius:999px;margin:0;overflow:hidden;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14))}
.dbg-meter>i{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-label-primary,light-dark(#1f2328,#e8eaed));transition:width var(--dbg-anim-normal)}
.dbg-acct{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-acct+.dbg-acct{margin-top:8px}
.dbg-acct-main{flex:1 1 auto;min-width:0}
.dbg-acct-name{display:flex;align-items:center;gap:6px;min-width:0;font-size:12.5px;font-weight:650;letter-spacing:-.01em}
.dbg-acct-name>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbg-acct-sub{margin-top:2px;font-size:12px;line-height:16px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-acct-side{display:flex;align-items:center;gap:6px;flex:none}
.dbg-acct-wrap{margin-top:16px}
.dbg-acct-region{flex:none;font-size:11px;font-weight:500;color:var(--dsw-alias-label-tertiary,#adb2b8)}
/*
 * 卡内分组：标题 + 一条分隔线。
 * 用途是把「一片同构 Row」切成几段（桥 / 账号 / 能力），
 * 否则十几个字段连排，找一个值只能逐行扫。
 */
.dbg-section-title{margin:18px 0 2px;padding-top:13px;border-top:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary,#adb2b8)}
.dbg-section-title:first-child{margin-top:0;padding-top:0;border-top:none}
/* 诊断项：标题一行 + 详情一行（长文件名/路径右对齐会折成一团乱麻） */
.dbg-version-row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:0 0 14px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:10px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-version-main{display:flex;align-items:baseline;gap:8px;min-width:0}
.dbg-version-label{color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:11.5px}
.dbg-version-value{font-size:12.5px;font-variant-numeric:tabular-nums}
.dbg-version-link{display:inline-flex;align-items:center;gap:4px;flex:none;padding:4px 9px;border-radius:7px;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));font-size:11px;line-height:16px;font-weight:600;text-decoration:none;transition:background-color var(--dbg-anim-fast),border-color var(--dbg-anim-fast)}
.dbg-version-link:hover{background:var(--dsw-alias-interactive-bg-active,light-dark(#2631481a,#ffffff24));border-color:var(--dsw-alias-border-l3,light-dark(#00000033,#ffffff42))}
.dbg-version-link:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:1px}
.dbg-version-inline{display:inline-flex;align-items:center;gap:8px;min-width:0}
.dbg-version-link.is-inline{padding:2px 7px;font-size:10.5px;line-height:15px;border-radius:6px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));border-color:transparent}
.dbg-diag-stats{padding:10px 14px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:12px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-diag-note{width:100%;margin:6px 0 0!important;font-size:11px;line-height:16px}
.dbg-diag-hints{margin-top:12px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:10px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-diag-hints-head{margin:0 0 4px;color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));font-size:12px;font-weight:650}
.dbg-diag-hints-body .dbg-note{margin:5px 0 0;font-size:11.5px;line-height:17px}
.dbg-diag-item{padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:10px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a));margin-bottom:8px}
.dbg-diag-item:first-child{padding-top:10px}
.dbg-diag-item:last-child{margin-bottom:0}
.dbg-diag-head{display:flex;align-items:center;gap:8px;font-size:12.5px;line-height:18px;min-width:0}
.dbg-diag-detail{margin-top:3px;padding-left:15px;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));overflow-wrap:anywhere}
.dbg-label{color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));flex:0 0 auto;white-space:nowrap}
.dbg-value{flex:1 1 auto;min-width:0;font-variant-numeric:tabular-nums;text-align:right;overflow-wrap:anywhere;word-break:break-word}
/* 胶囊：**不换行**。table-layout:auto 下列宽不会小于 nowrap 内容的宽度 */
.dbg-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 9px;border-radius:999px;font-size:11.5px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f));max-width:100%;white-space:nowrap;transition:background-color var(--dbg-anim-fast)}
/* 对话页组件不在 .dbg-root 里：动画变量必须自己声明，否则 transition 引用未定义变量会整条失效 */
.dbg-chat-quota,.dbg-chat-login-inline,.dbg-turn-cost{--dbg-ease:cubic-bezier(0.16,1,0.3,1);--dbg-anim-fast:.16s var(--dbg-ease);--dbg-anim-normal:.24s var(--dbg-ease)}
.dbg-chat-quota{appearance:none;display:inline-flex;align-items:center;gap:6px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font:inherit;font-size:12px;line-height:20px;padding:1px 9px;cursor:pointer;white-space:nowrap;transition:background-color var(--dbg-anim-fast),color var(--dbg-anim-fast),border-color var(--dbg-anim-fast)}
.dbg-chat-quota:hover{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));border-color:var(--dsw-alias-border-l3,light-dark(#00000033,#ffffff42))}
.dbg-chat-quota:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:1px}
.dbg-chat-quota:disabled{opacity:.6;cursor:default}
.dbg-chat-quota-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));flex:none}
.dbg-chat-quota.warn .dbg-chat-quota-dot{background:#d29922}
.dbg-chat-quota.bad .dbg-chat-quota-dot{background:#e5534b}
/* 刷新中：只让状态点呼吸，不换文案 —— 胶囊在顶部工具区，改字宽会顶着邻居抖 */
@keyframes dbg-quota-blink{0%,100%{opacity:1}50%{opacity:.25}}
.dbg-chat-quota.busy .dbg-chat-quota-dot{animation:dbg-quota-blink 1s ease-in-out infinite}
@media (prefers-reduced-motion: reduce){.dbg-chat-quota.busy .dbg-chat-quota-dot{animation:none}}
.dbg-turn-cost{font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));margin-right:8px;white-space:nowrap}
/* 读不到本轮扣费：用虚线底边标"这不是一个确切数字"，不占有语义色的红（那表示失败）。 */
.dbg-turn-cost-unknown{color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));border-bottom:1px dashed currentColor;cursor:help}
/* 正在与账本对账：比终值更淡一档，读作"还没定"，不读作"结果" */
.dbg-turn-cost-pending{color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8))}
.dbg-chat-login-inline{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.dbg-chat-login-link{font-size:11.5px;line-height:18px;color:var(--dsw-alias-brand-primary,#6366f1);text-decoration:none;white-space:nowrap;margin-left:0}
.dbg-chat-login-link:hover{text-decoration:underline}
.dbg-chat-login-cancel{appearance:none;border:0;background:transparent;padding:0;font:inherit;font-size:11.5px;line-height:18px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));cursor:pointer;white-space:nowrap}
.dbg-chat-login-cancel:hover{color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));text-decoration:underline}
.dbg-chat-login-cancel:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:1px}
.dbg-chat-login-error{font-size:11.5px;line-height:18px;color:light-dark(#a40e26,#ffb3ad);margin-left:6px;max-width:100%;overflow-wrap:anywhere;display:inline;vertical-align:middle}
.dbg-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#adb2b8);flex:none;transition:transform var(--dbg-anim-fast)}
@keyframes dbg-pulse{0%{box-shadow:0 0 0 0 rgba(46,160,67,0.45)}70%{box-shadow:0 0 0 5px rgba(46,160,67,0)}100%{box-shadow:0 0 0 0 rgba(46,160,67,0)}}
.dbg-dot.ok{background:#2ea043;animation:dbg-pulse 2.2s infinite ease-out}
@media (prefers-reduced-motion: reduce){.dbg-dot.ok{animation:none}}
.dbg-dot.warn{background:#d29922}.dbg-dot.bad{background:#e5534b}
.dbg-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;min-width:0}
.dbg-actions.split{justify-content:space-between}
.dbg-actions-group{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.dbg-btn{appearance:none;border:.5px solid var(--dsw-alias-border-l1,light-dark(#00000014,#ffffff1a));border-radius:9px;padding:6px 12px;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));color:inherit;text-decoration:none;display:inline-block;flex:none;transition:background-color var(--dbg-anim-fast),border-color var(--dbg-anim-fast),color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast),opacity var(--dbg-anim-fast),transform var(--dbg-anim-fast)}
.dbg-btn:hover{background:var(--dsw-alias-interactive-bg-active,light-dark(#2631481a,#ffffff24));border-color:var(--dsw-alias-border-l2,light-dark(#00000028,#ffffff33))}
.dbg-btn:active:not(:disabled){transform:scale(0.97)}
.dbg-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:1px}
.dbg-btn.primary{background:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));color:var(--dsw-alias-label-primary-foreground,light-dark(#ffffff,#0f1115));font-weight:600;border-color:transparent}
.dbg-btn.primary:hover{opacity:.92}
.dbg-btn:disabled{opacity:.5;cursor:default;transform:none}
.dbg-note{color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:12px;margin:8px 0 0;overflow-wrap:anywhere;line-height:18px}
.dbg-alert{margin:0 0 10px;padding:9px 12px;border-radius:10px;font-size:12px;background:light-dark(#fff8e1,#3a2f10);color:light-dark(#6b4e00,#f0d38a);border:.5px solid light-dark(#fde68a,#544416);overflow-wrap:anywhere;line-height:18px}
.dbg-alert.bad{background:light-dark(#ffebe9,#3d1d1b);color:light-dark(#a40e26,#ffb3ad);border-color:light-dark(#fecaca,#5a2623)}
/* 表格：内容驱动宽度 + 粘性表头 */
.dbg-table{width:100%;border-collapse:collapse;table-layout:auto;font-size:12px}
.dbg-table th,.dbg-table td{text-align:left;padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f));white-space:normal;word-break:normal;overflow-wrap:break-word;vertical-align:middle}
.dbg-table th{color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-weight:500;white-space:nowrap;position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));box-shadow:0 1px 0 var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-table td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.dbg-table td.wrap{overflow-wrap:anywhere;word-break:break-word;min-width:160px;max-width:340px}
/*
 * 最近请求表：模型列允许省略（失败请求可能根本没有 model），结果列拆成
 * 「状态 + 归因」两行并 nowrap —— 原先 8 列挤在一个自动表格里，错误文案会
 * 折成三行，整行高度被撑高，扫读时间线就断了。
 */
.dbg-req-table th:nth-child(2),.dbg-req-table td:nth-child(2){max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbg-req-table td.dbg-req-result{white-space:nowrap;min-width:122px}
.dbg-req-table .dbg-req-kind{display:block;margin-top:2px;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8))}
.dbg-req-table .dbg-req-result.click{cursor:pointer}
/* 操作列（按钮）：永不换行 */
.dbg-table td.dbg-actions-col,.dbg-table th.dbg-actions-col{white-space:nowrap;width:1%;text-align:right}
.dbg-table td.dbg-actions-col>.dbg-btn+.dbg-btn{margin-left:6px}
.dbg-table tbody tr{transition:background-color var(--dbg-anim-fast)}
.dbg-table tbody tr:hover td{background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-table tr.bad td{color:light-dark(#a40e26,#ffb3ad)}
.dbg-table tr.click{cursor:pointer}
.dbg-scroll{overflow:auto;max-height:420px;min-width:0;position:relative}
/* 状态列里"胶囊 + 切换按钮"并排 */
.dbg-status-cell{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
/* 模型页：主任务（选择 + 保存）在首屏，低频维护动作收进折叠区。 */
.dbg-models-card{padding:20px}
.dbg-model-hero{display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap;padding-bottom:16px;margin-bottom:14px;border-bottom:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f))}
.dbg-model-hero-copy{flex:1 1 240px;min-width:0}
.dbg-model-title-row{display:flex;align-items:center;gap:8px}
.dbg-model-title-row h3{margin:0;font-size:16px}
.dbg-model-count{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:20px;padding:0 7px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:11px;font-variant-numeric:tabular-nums}
.dbg-model-hero-copy>.dbg-note{margin:4px 0 0}
.dbg-model-hero-side{display:flex;align-items:center;justify-content:flex-end;gap:18px;flex:1 1 auto;flex-wrap:wrap}
.dbg-model-stats{display:flex;align-items:center;gap:18px}
.dbg-model-stats>span{display:flex;flex-direction:column;align-items:flex-start;min-width:42px}
.dbg-model-stats b{font-size:18px;line-height:22px;font-weight:650;font-variant-numeric:tabular-nums}
.dbg-model-stats small{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));white-space:nowrap}
.dbg-model-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 12px}
.dbg-model-search{display:flex;align-items:center;flex:1 1 180px;min-width:0;max-width:none;min-height:34px;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));border-radius:10px;box-shadow:0 1px 2px light-dark(rgba(16,24,20,.04),rgba(0,0,0,.2));transition:border-color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast)}
.dbg-model-search:hover{border-color:var(--dsw-alias-border-l3,light-dark(#00000033,#ffffff42))}
.dbg-model-search:focus-within{border-color:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));box-shadow:0 0 0 3px light-dark(rgba(15,17,21,.07),rgba(255,255,255,.09))}
.dbg-model-search-icon{display:inline-flex;align-items:center;flex:none;margin-left:10px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8))}
.dbg-model-search-input{flex:1 1 auto;width:auto!important;min-width:0;max-width:none;min-height:32px;padding:5px 6px 5px 7px;border:0!important;border-radius:0;background:transparent!important;box-shadow:none!important;outline:none!important}
.dbg-model-search-clear{appearance:none;display:inline-flex;align-items:center;justify-content:center;flex:none;width:25px;height:25px;margin-right:4px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font:inherit;font-size:17px;line-height:1;cursor:pointer;transition:background-color var(--dbg-anim-fast),color var(--dbg-anim-fast)}
.dbg-model-search-clear:hover{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb))}
.dbg-model-search-clear:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:1px}
.dbg-model-sort{flex:0 0 118px;width:118px;min-height:34px}
.dbg-model-sort .dbg-dropdown-trigger{width:100%;min-width:0;max-width:none;min-height:34px;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));border-radius:10px}
.dbg-model-sort .dbg-dropdown-menu{min-width:130px;width:max-content;max-width:220px}
.dbg-model-filter{flex:1 1 100%;min-width:0}
.dbg-model-filter .dbg-segmented-wrap{max-width:100%}
.dbg-model-summary{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;justify-content:space-between;margin:0 0 10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-model-display-options{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 12px;padding:7px 10px;border-radius:9px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-model-inline-note{margin:0 0 8px}
.dbg-model-tools{margin:0 0 12px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:10px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-model-tools>summary,.dbg-detail-meta>summary{padding:8px 11px;cursor:pointer;user-select:none;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:12px;font-weight:600;outline-offset:-2px}
.dbg-model-tools>summary:hover,.dbg-detail-meta>summary:hover{color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb))}
.dbg-model-tools-body{padding:2px 11px 10px}
.dbg-model-tools-body .dbg-note{margin:8px 0 0}
.dbg-model-scroll{max-height:min(70vh,640px);border-radius:12px}
.dbg-table tr.open td{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14))}
.dbg-detail-row td{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));padding:0 8px 12px}
.dbg-detail{background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#2a2c30));border-radius:12px;padding:14px;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f)),0 1px 3px light-dark(rgba(0,0,0,0.03),rgba(0,0,0,0.15));min-width:0}
.dbg-detail-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:12px;padding-bottom:10px;border-bottom:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-detail-section-head strong{font-size:13px}
.dbg-detail-section-head .dbg-note{margin:2px 0 0}
.dbg-model-detail-id{margin-left:0;max-width:55%;overflow:hidden;text-overflow:ellipsis;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
/* 详情按用途拆成独立模块：参数区有边界、有标题、有保存方式，不再是一屏连续文本。 */
.dbg-detail-modules{display:flex;flex-direction:column;gap:12px}
.dbg-detail-module{border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:12px;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));overflow:hidden}
.dbg-detail-module-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f));background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-detail-module-head strong{display:block;font-size:12.5px;line-height:18px}
.dbg-detail-module-head p{margin:2px 0 0;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:11.5px;line-height:17px}
.dbg-detail-module-tag{flex:none;padding:1px 8px;border-radius:999px;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:10.5px;line-height:17px;white-space:nowrap}
.dbg-detail-module-body{padding:12px}
.dbg-token-field{min-width:0}
.dbg-token-field+.dbg-token-field{margin-top:12px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-token-field .dbg-token-row{display:grid;grid-template-columns:auto minmax(160px,1fr) auto;align-items:center;column-gap:12px;row-gap:4px}
.dbg-token-field .dbg-token-control{width:100%;max-width:none;min-width:0}
.dbg-token-field .dbg-token-value{display:flex;align-items:center;justify-content:flex-end;gap:6px;min-width:0}
.dbg-token-field .dbg-token-input{width:112px;flex:none}
.dbg-token-hint{margin:5px 0 0;font-size:11.5px}
.dbg-detail-module-note{margin:10px 0 0;padding-top:9px;border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f));color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:11.5px;line-height:17px}
.dbg-detail-meta{margin-top:12px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:12px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a));overflow:hidden}
.dbg-detail-meta>summary{padding:10px 12px}
.dbg-detail-meta[open]>summary{border-bottom:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-detail-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 18px;padding:8px 12px 12px}
.dbg-detail-group-title{grid-column:1/-1;margin-top:4px;padding:8px 0 5px;border-bottom:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));font-size:11px;font-weight:650;line-height:16px;letter-spacing:.04em}
.dbg-detail-group-title:first-child{margin-top:0;padding-top:2px}
.dbg-detail-group-title+.dbg-detail-item{border-top:0}
.dbg-detail-meta>.dbg-note,.dbg-detail-meta>div>.dbg-note{margin:8px 12px !important}
.dbg-detail-meta>.dbg-note:last-child,.dbg-detail-meta>div:last-child{margin-bottom:12px}
.dbg-token-savebar.dbg-detail-savebar{margin-top:0;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:12px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-detail-savebar .dbg-actions{margin-top:4px!important}
.dbg-detail-item{display:grid;grid-template-columns:minmax(84px,.9fr) minmax(0,1.1fr);align-items:start;gap:8px;min-width:0;font-size:12px;padding:7px 0;border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-detail-item span:last-child{text-align:right;min-width:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;line-height:16px}
.dbg-detail-item span:first-child{color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));min-width:0;font-size:11.5px;line-height:16px;overflow-wrap:anywhere}
.dbg-detail-actions{margin-top:12px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-model-feedback{margin:0 0 6px;color:light-dark(#18794e,#7ee2b8)}
.dbg-model-feedback.bad{color:light-dark(#a40e26,#ffb3ad)}
.dbg-model-table th:nth-child(6),.dbg-model-table td:nth-child(6){width:80px;min-width:80px;white-space:nowrap}
.dbg-model-table th:nth-child(7),.dbg-model-table td:nth-child(7){width:96px;min-width:96px;white-space:nowrap}
.dbg-model-table tbody td:nth-child(2){font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px}
.dbg-model-table tbody tr.bad td{color:inherit}
.dbg-model-table tbody tr.bad td:first-child{box-shadow:inset 2px 0 0 light-dark(#d1242f,#f85149)}
.dbg-model-table tbody tr.off td:nth-child(2),.dbg-model-table tbody tr.off td:nth-child(4),.dbg-model-table tbody tr.off td:nth-child(5){color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8))}
.dbg-model-meta-label{margin-right:6px;font-size:11px;color:var(--dsw-alias-label-tertiary,#adb2b8)}
.dbg-model-empty{text-align:center;padding:30px 16px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-model-empty strong{display:block;color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));font-size:13px}
.dbg-model-empty p{margin:4px 0 12px;font-size:12px}
.dbg-model-table.dbg-narrow{display:block;width:100%}
.dbg-model-table.dbg-narrow thead{display:none}
.dbg-model-table.dbg-narrow tbody{display:block;width:100%}
.dbg-model-table.dbg-narrow tr:not(.dbg-detail-row):not(.dbg-model-empty-row){
  display:grid;
  grid-template-columns:26px minmax(0,1fr) auto auto;
  grid-template-areas:"check name actions actions" "check model actions actions" "check meta probe rate";
  column-gap:10px;row-gap:4px;
  padding:12px;
  margin-bottom:8px;
  border:.5px solid transparent;
  border-radius:12px;
  background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));
  align-items:start;
  transition:box-shadow var(--dbg-anim-fast),border-color var(--dbg-anim-fast);
}
.dbg-model-table.dbg-narrow tr:not(.dbg-detail-row):not(.dbg-model-empty-row):hover{box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f))}
.dbg-model-table.dbg-narrow tr:not(.dbg-detail-row):not(.dbg-model-empty-row).open{border-color:var(--dsw-alias-label-tertiary,#adb2b8)}
.dbg-model-table.dbg-narrow tr.off{background:transparent;border-style:dashed;border-color:var(--dsw-alias-border-l2,light-dark(#00000028,#ffffff33))}
.dbg-model-table.dbg-narrow tr.bad td:first-child{box-shadow:none}
.dbg-model-table.dbg-narrow tr:not(.dbg-detail-row):not(.dbg-model-empty-row)>td{display:block;width:auto;min-width:0;padding:0;border:0;background:transparent!important}
.dbg-model-table.dbg-narrow td:nth-child(1){grid-area:check;padding-top:3px!important}
.dbg-model-table.dbg-narrow td:nth-child(2){grid-area:model;font-weight:400;overflow-wrap:anywhere;padding-right:2px!important;color:var(--dsw-alias-label-tertiary,#adb2b8);font-size:11px}
.dbg-model-table.dbg-narrow td:nth-child(3){grid-area:name;min-width:0;font-size:13px;font-weight:650;letter-spacing:-.01em;line-height:19px}
.dbg-model-table.dbg-narrow td:nth-child(4){grid-area:meta;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-variant-numeric:tabular-nums;font-size:12px}
.dbg-model-table.dbg-narrow td:nth-child(5){grid-area:rate;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;font-size:12px}
.dbg-model-table.dbg-narrow td:nth-child(6){grid-area:probe;min-width:80px;text-align:right;white-space:nowrap}
.dbg-model-table.dbg-narrow td:nth-child(7){grid-area:actions;display:flex;justify-content:flex-end;align-items:flex-start;gap:4px;white-space:nowrap}
.dbg-model-table.dbg-narrow td:nth-child(7) .dbg-btn{padding:3px 9px;min-height:26px;font-size:12px}
.dbg-model-table.dbg-narrow tr.dbg-detail-row{display:block;width:100%}
.dbg-model-table.dbg-narrow tr.dbg-detail-row>td{display:block;width:100%;padding:0 4px 16px;background:transparent!important}
.dbg-model-table.dbg-narrow tr.dbg-model-empty-row{display:block;width:100%}
.dbg-model-table.dbg-narrow tr.dbg-model-empty-row>td{display:block;width:100%;padding:0;background:transparent!important}
.dbg-model-table.dbg-narrow .dbg-detail-grid{grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:4px 20px}
.dbg-model-table.dbg-narrow .dbg-detail-item{gap:8px}
.dbg-model-footer{display:flex;align-items:center;justify-content:space-between;gap:6px 16px;flex-wrap:wrap;margin-top:10px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:11px;line-height:16px}
.dbg-model-probe-updated{margin:4px 0 0;font-size:11px}
@media (max-width:560px){.dbg-models-card{padding:14px}.dbg-model-hero-side{justify-content:space-between;gap:12px}.dbg-model-stats{gap:14px}.dbg-model-search{flex:1 1 150px}.dbg-model-sort{flex:0 0 104px;width:104px}.dbg-model-filter .dbg-segmented-wrap{max-width:100%;overflow-x:auto}.dbg-detail-section-head{flex-direction:column}.dbg-model-detail-id{max-width:100%}.dbg-token-field .dbg-token-row{grid-template-columns:minmax(0,1fr) auto}.dbg-token-field .dbg-token-label{grid-column:1;grid-row:1}.dbg-token-field .dbg-token-control{grid-column:1/-1;grid-row:2}.dbg-token-field .dbg-token-value{grid-column:2;grid-row:1}.dbg-token-field .dbg-token-input{width:104px}}
/* 促销徽章 */
.dbg-badge{display:inline-block;margin-left:6px;padding:0 6px;border-radius:6px;font-size:10.5px;line-height:16px;background:light-dark(#00000010,#ffffff1f);border:.5px solid transparent;white-space:nowrap;vertical-align:middle;transition:background-color var(--dbg-anim-fast),border-color var(--dbg-anim-fast),color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast),opacity var(--dbg-anim-fast),transform var(--dbg-anim-fast)}.dbg-badge.warn{background:light-dark(#fff8e1,#3a2f10);color:light-dark(#6b4e00,#f0d38a);border-color:light-dark(#fde68a,#544416)}
.dbg-badge.bad{background:light-dark(#ffebe9,#3d1d1b);color:light-dark(#a40e26,#ffb3ad);border-color:light-dark(#fecaca,#5a2623)}
/* 账号：每账号一行 */
/* 账号：每账号一个卡片块（原来是「下划线分隔的行」，和模型卡不统一，也读不出边界） */
.dbg-account{padding:12px;margin-bottom:8px;border-radius:10px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));border-bottom:0;transition:background-color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast)}
.dbg-account:last-child{margin-bottom:0}
.dbg-account:hover{box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f))}
/*
 * Pointer 拖拽：被拖行脱离文档流跟手，原位由 placeholder 占住；其余行 FLIP。
 * transition 必须清空，否则 background/box-shadow 的 --dbg-anim-fast 会把 transform
 * 也补间成 160ms，拖拽会有滞后。
 */
/* 拖行车相对账号列表绝对定位：fixed 会被宿主设置弹窗的 transform 祖先
   改变参照物，拖影会整体偏移（实测"拖拽飘了"）。absolute 不受祖先影响。 */
.dbg-account.dbg-account-pointer-drag{position:absolute;z-index:20;margin:0;opacity:1;cursor:grabbing;transition:none;box-shadow:0 12px 32px light-dark(rgba(16,24,20,.18),rgba(0,0,0,.55));pointer-events:none}
.dbg-account-placeholder{border:1px dashed var(--dsw-alias-border-l3,light-dark(#00000033,#ffffff42));border-radius:10px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));opacity:.5;pointer-events:none}
.dbg-account:last-child{border-bottom:0}
.dbg-account.bad b{color:light-dark(#a40e26,#ffb3ad)}
.dbg-account-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0}
.dbg-account-head b{min-width:0;overflow-wrap:anywhere}
/* 输入框不再只靠一条下划线：描边 + 浅底 + 圆角，暗色主题同样有明确边界。 */
.dbg-input,.dbg-select{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));border-radius:9px;color:inherit;font:inherit;font-size:12.5px;padding:6px 10px;min-width:0;min-height:32px;max-width:100%;transition:background-color var(--dbg-anim-fast),border-color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast)}
.dbg-input::placeholder{color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8))}
.dbg-input:hover,.dbg-select:hover{border-color:var(--dsw-alias-border-l3,light-dark(#00000033,#ffffff42))}
.dbg-input:focus,.dbg-select:focus{outline:none;border-color:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));box-shadow:0 0 0 3px light-dark(rgba(15,17,21,.07),rgba(255,255,255,.09))}
.dbg-input:focus-visible,.dbg-select:focus-visible,.dbg-textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:1px}
.dbg-input{width:200px}
/* 拖拽手柄（账号排序）：握这里才拖动，避开行内按钮与文本选择 */
.dbg-grip{
  cursor:grab;
  color:var(--dsw-alias-text-weak,light-dark(#8a8f9a,#8a8f9a));
  font-size:14px;
  line-height:1;
  letter-spacing:-1px;
  user-select:none;
  flex:0 0 auto;
  /* 指针拖拽期间不要滚页；同时给 18px 最小命中区 */
  touch-action:none;
  min-width:18px;
  min-height:18px;
  display:inline-flex;
  align-items:center;
  justify-content:center;
}
.dbg-grip:active{cursor:grabbing}
.dbg-grip:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));outline-offset:2px;border-radius:4px}
/* 拖起来时给手柄一个更明显的视觉反馈 —— 默认的 cursor:grab 在快速拖动时
   容易看不出"已经抓起来了"，加个底色让眼手对齐。 */
.dbg-grip:active,.dbg-grip:focus-visible{background:var(--dsw-alias-border-l2,light-dark(#0000000a,#ffffff10));border-radius:4px}
/* 账号卡片的新三段布局：head(head) / sub(notes) / toolbar(次要操作)——
   把「上移/下移/隐藏」从 head 拆出来独占一行，head 就不会因为按钮一多就乱折行。 */
.dbg-account-title{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;flex-wrap:wrap}
.dbg-account-title b{min-width:0;overflow-wrap:anywhere}
.dbg-account-primary{display:flex;align-items:center;gap:6px;flex:0 0 auto;flex-shrink:0}
.dbg-account-sub{color:var(--dsw-alias-text-weak,light-dark(#5b6271,#a0a4ad));font-size:11.5px;line-height:1.55;margin-top:4px;overflow-wrap:anywhere}
.dbg-account-toolbar{display:flex;align-items:center;justify-content:flex-end;gap:6px;margin-top:6px;flex-wrap:wrap}
/* 次要操作的小号按钮：和「改名/切换」主按钮区分开，但同款 dbg-btn 形状 */
.dbg-btn.is-sm{font-size:11.5px;padding:2px 9px;min-height:24px;border-radius:4px;color:var(--dsw-alias-text-weak,light-dark(#3b3f48,#c2c5cc))}
.dbg-btn.is-sm.primary{color:light-dark(#fff,#0f1115)}
.dbg-account-toolbar .dbg-input{font-size:12px;padding:3px 8px;min-height:24px}

/*
 * 生效账号那一行上的「额度上限 + 恢复时间」。
 *
 * 用 warn 色而不是普通弱化色：这是一条**会让请求失败**的状态，
 * 和「剩余 29 天」那种纯信息不是一个重量级。
 */
.dbg-account-limit{color:var(--dsw-alias-text-warning,light-dark(#9a5b00,#ffc46b));font-weight:500}
.dbg-account-limit-label{font-weight:600}

/*
 * 「备份与找回」区：与上面的账号列表**视觉上必须是两件事**。
 *
 * 第一版把两个按钮直接塞在列表控件后面，实拍截图里它们贴着账号卡片、
 * 与「刷新」同一重量 —— 用户根本认不出这是另一个功能。所以给它一条
 * 分隔线 + 小标题 + 自己的呼吸空间。
 */
.dbg-account-recover{margin-top:14px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2,light-dark(#00000014,#ffffff1f))}
.dbg-account-recover-title{margin:0 0 8px;font-size:12px;font-weight:600;color:var(--dsw-alias-text-weak,light-dark(#3b3f48,#c2c5cc))}
.dbg-account-recover-note{margin:6px 0 0}

/* 已隐藏的账号：压暗 + 虚线边，一眼看出它不在默认列表里 */
.dbg-account-hidden{opacity:.62;border-style:dashed}
/* 插件登录：卡片内部的节距与分组，避免每个元素自己写内联 margin */
.dbg-login-intro{margin:0 0 12px}
.dbg-login-toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;min-height:32px}
.dbg-login-toolbar>.dbg-note{margin:0}
.dbg-login-toolbar+.dbg-login-toolbar{margin-top:10px}
.dbg-login-toolbar .dbg-segmented-wrap{flex:0 1 auto;min-width:0}
.dbg-login-pending{margin-top:12px;padding:12px;border-radius:10px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14))}
.dbg-login-pending .dbg-note{margin:0 0 8px}
.dbg-login-pending a{word-break:break-all;color:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb))}
.dbg-login-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.dbg-login-warning{margin-top:10px}
/* 原生箭头在 Windows/暗色下粗细和位置不一致，统一关掉后自己画一个小箭头。 */
.dbg-select{appearance:none;-webkit-appearance:none;background-color:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));background-image:linear-gradient(45deg,transparent 50%,var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8)) 50%),linear-gradient(135deg,var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8)) 50%,transparent 50%);background-position:calc(100% - 14px) calc(50% + 1px),calc(100% - 9px) calc(50% + 1px);background-size:5px 5px;background-repeat:no-repeat;color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));border-radius:9px;padding:6px 30px 6px 10px;cursor:pointer;transition:background-color var(--dbg-anim-fast),border-color var(--dbg-anim-fast),color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast),opacity var(--dbg-anim-fast),transform var(--dbg-anim-fast)}
.dbg-select:hover{background-color:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));border-color:var(--dsw-alias-border-l3,light-dark(#00000033,#ffffff42))}
.dbg-select:focus{outline:none;border-color:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));box-shadow:0 0 0 3px light-dark(rgba(15,17,21,.07),rgba(255,255,255,.09))}
.dbg-select:disabled{opacity:.55;cursor:not-allowed}
.dbg-select option{background:light-dark(#ffffff,#202226);color:light-dark(#0f1115,#f9fafb)}
.dbg-hidden-select{position:absolute!important;width:1px!important;height:1px!important;padding:0!important;margin:-1px!important;overflow:hidden!important;clip:rect(0,0,0,0)!important;white-space:nowrap!important;border:0!important;opacity:0!important;pointer-events:none!important}
/* 分段胶囊选择器 (全圆角 9999px，带平移动画) */
.dbg-segmented-wrap{display:inline-flex;position:relative;align-items:center}
.dbg-segmented{position:relative;display:inline-flex;align-items:center;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));border:.5px solid var(--dsw-alias-border-l1,light-dark(#00000010,#ffffff1a));border-radius:9999px;padding:2px;gap:2px;user-select:none;max-width:100%;flex-wrap:wrap}
.dbg-segmented-indicator{position:absolute;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));border-radius:9999px;box-shadow:0 1px 3px light-dark(rgba(0,0,0,0.08),rgba(0,0,0,0.35));transition:left .22s cubic-bezier(0.16,1,0.3,1),top .22s cubic-bezier(0.16,1,0.3,1),width .22s cubic-bezier(0.16,1,0.3,1),height .22s cubic-bezier(0.16,1,0.3,1),opacity .15s ease;pointer-events:none;z-index:0}
.dbg-segmented-item{position:relative;z-index:1;appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));border-radius:9999px;padding:3px 10px;font:inherit;font-size:12px;line-height:16px;cursor:pointer;white-space:nowrap;transition:color .16s ease,transform .12s ease}
.dbg-segmented-item:hover{color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb))}
.dbg-segmented-item:active{transform:scale(0.96)}
.dbg-segmented-item.on{color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));font-weight:600}
.dbg-segmented:not(.has-indicator) .dbg-segmented-item.on{background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));box-shadow:0 1px 3px light-dark(rgba(0,0,0,0.08),rgba(0,0,0,0.35))}
.dbg-segmented.has-indicator .dbg-segmented-item.on{background:transparent;box-shadow:none}
@media (prefers-reduced-motion: reduce){.dbg-segmented-indicator{transition:none}}
/* 多模型对比条与图例 */
.dbg-prop-bar{display:flex;width:100%;height:10px;border-radius:5px;overflow:hidden;background:var(--dsw-alias-interactive-bg-active,light-dark(#2631481a,#ffffff24));margin:8px 0;box-shadow:inset 0 1px 2px light-dark(rgba(0,0,0,0.06),rgba(0,0,0,0.2))}
.dbg-prop-bar.is-compact{height:6px;border-radius:999px;margin:7px 0 12px}
.dbg-usage-model-donut-wrap{display:flex;align-items:center;gap:16px;flex-wrap:wrap;padding:8px 0 12px;border-bottom:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-usage-model-donut{position:relative;width:136px;height:136px;flex:none}
.dbg-usage-model-donut svg{display:block;width:100%;height:100%}
.dbg-usage-model-donut-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none}
.dbg-usage-model-donut-center span{font-size:10px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8))}
.dbg-usage-model-donut-center strong{max-width:92px;font-size:18px;line-height:22px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;text-align:center}
.dbg-usage-model-donut-legend{flex:1 1 190px;min-width:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 12px}
.dbg-usage-model-donut-legend>div{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;line-height:17px}
.dbg-usage-model-donut-legend i{width:7px;height:7px;border-radius:50%;flex:none}
.dbg-usage-model-donut-legend span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-usage-model-donut-legend b{flex:none;font-variant-numeric:tabular-nums;font-size:10.5px}
.dbg-prop-seg{height:100%;transition:width .45s cubic-bezier(0.16,1,0.3,1),opacity .2s ease,transform .2s ease;cursor:pointer;will-change:width}
.dbg-prop-seg:hover{filter:brightness(1.15)}
.dbg-prop-legend{display:flex;flex-wrap:wrap;gap:8px 12px;margin-bottom:10px;font-size:11.5px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-prop-legend-item{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a));border:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff10));cursor:pointer;user-select:none;transition:background-color var(--dbg-anim-fast),border-color var(--dbg-anim-fast),color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast),opacity var(--dbg-anim-fast),transform var(--dbg-anim-fast)}
.dbg-prop-legend-item:hover{background:var(--dsw-alias-interactive-bg-active,light-dark(#26314814,#ffffff18));border-color:var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff24))}
.dbg-prop-legend-item.on{border-color:var(--dsw-alias-brand-primary,#4f6bd8);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary,#4f6bd8)}
.dbg-prop-legend-dot{width:7px;height:7px;border-radius:50%;flex:none;transition:transform .2s ease}
.dbg-prop-legend-item:hover .dbg-prop-legend-dot{transform:scale(1.2)}
.dbg-prop-legend-val{color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));font-weight:600;margin-left:2px}
/* 用量面板工具栏与图表容器进场动画与长度过渡 */
.dbg-usage-toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:12px;border-bottom:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000f,#ffffff14))}
.dbg-usage-range-wrap{display:flex;align-items:center;gap:10px 12px;flex-wrap:wrap;min-width:0}
.dbg-usage-range-label{font-size:10.5px;line-height:16px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-variant-numeric:tabular-nums;white-space:nowrap}
.dbg-usage-range-label.is-loading{color:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb))}
.dbg-chart-wrap{min-width:0;position:relative}
.dbg-chart-tooltip{position:absolute;top:2px;transform:translateX(-50%);z-index:3;min-width:150px;max-width:250px;padding:8px 10px;border-radius:10px;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));box-shadow:0 8px 22px light-dark(rgba(16,24,40,.14),rgba(0,0,0,.42));pointer-events:none;font-size:10.5px;line-height:16px}
.dbg-chart-tooltip>strong{display:block;margin-bottom:4px;font-size:11px}
.dbg-chart-tooltip>div{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:1px 0;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-chart-tooltip>div>span{flex:1;min-width:0;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-chart-tooltip>div>b{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));font-weight:650;white-space:nowrap}
.dbg-chart-tooltip>div>i{display:inline-block;width:6px;height:6px;border-radius:50%;flex:none}
.dbg-chart-tooltip>small{display:block;margin-top:3px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:10px;font-variant-numeric:tabular-nums}
.dbg-chart-legend{display:flex;align-items:center;gap:6px 14px;flex-wrap:wrap;margin-top:6px;font-size:10.5px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-chart-legend span{display:inline-flex;align-items:center;gap:5px}
.dbg-chart-legend i{display:inline-block;width:12px;height:3px;border-radius:999px;flex:none}
.dbg-curve-enter{animation:dbg-curve-fade-in .32s cubic-bezier(0.16,1,0.3,1) both;transform-origin:bottom center}
.dbg-bar-rect{transition:width .45s cubic-bezier(0.16,1,0.3,1),fill .2s ease,opacity .2s ease;will-change:width}
@keyframes dbg-curve-fade-in{0%{opacity:0.12;transform:scaleY(0.93)}100%{opacity:1;transform:scaleY(1)}}
@media (prefers-reduced-motion: reduce){.dbg-curve-enter{animation:none}.dbg-prop-seg,.dbg-bar-rect{transition:none}}
/* 自定义圆角悬浮下拉菜单 (10px) */
.dbg-dropdown{position:relative;display:inline-block;min-width:0}
.dbg-dropdown-trigger{display:inline-flex;align-items:center;justify-content:space-between;gap:6px;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));border-radius:9px;padding:6px 10px;font:inherit;font-size:12px;line-height:18px;min-height:32px;cursor:pointer;box-shadow:0 1px 2px light-dark(rgba(16,24,20,.035),rgba(0,0,0,.2));transition:background-color var(--dbg-anim-fast),border-color var(--dbg-anim-fast),color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast),opacity var(--dbg-anim-fast),transform var(--dbg-anim-fast);min-width:110px;max-width:280px;text-align:left}
.dbg-dropdown-trigger:hover{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));border-color:var(--dsw-alias-border-l3,light-dark(#00000033,#ffffff42))}
.dbg-dropdown-trigger:disabled{opacity:.55;cursor:not-allowed;background:transparent;box-shadow:none}
.dbg-dropdown-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:1px}
.dbg-dropdown-arrow{font-size:9px;color:var(--dsw-alias-label-tertiary,#adb2b8);margin-left:auto;transition:transform var(--dbg-anim-fast);flex:none}
.dbg-dropdown.open .dbg-dropdown-arrow{transform:rotate(180deg)}
.dbg-dropdown-menu{position:absolute;top:calc(100% + 4px);left:0;z-index:999;min-width:100%;max-width:320px;max-height:240px;overflow-y:auto;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));border-radius:10px;box-shadow:0 8px 24px light-dark(rgba(0,0,0,0.15),rgba(0,0,0,0.5));padding:4px;display:flex;flex-direction:column;gap:2px;animation:dbg-dropdown-pop .16s cubic-bezier(0.16,1,0.3,1) both;transform-origin:top left}
.dbg-dropdown.drop-up .dbg-dropdown-menu{top:auto;bottom:calc(100% + 4px);box-shadow:0 -8px 24px light-dark(rgba(0,0,0,0.15),rgba(0,0,0,0.5));animation-name:dbg-dropdown-pop-up;transform-origin:bottom left}
@keyframes dbg-dropdown-pop{from{opacity:0;transform:translateY(-6px) scale(0.97)}to{opacity:1;transform:none}}
@keyframes dbg-dropdown-pop-up{from{opacity:0;transform:translateY(6px) scale(0.97)}to{opacity:1;transform:none}}
.dbg-dropdown-menu::-webkit-scrollbar{width:5px}
.dbg-dropdown-menu::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2,light-dark(#00000028,#ffffff33));border-radius:999px}
.dbg-dropdown-menu::-webkit-scrollbar-track{background:transparent}
.dbg-dropdown-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;border-radius:6px;font-size:12px;cursor:pointer;color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));transition:background-color var(--dbg-anim-fast);user-select:none;border:0;background:transparent;width:100%;text-align:left;font:inherit}
.dbg-dropdown-item:hover{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14))}
.dbg-dropdown-item.on{background:var(--dsw-alias-interactive-bg-active,light-dark(#2631481a,#ffffff24));font-weight:600}
.dbg-dropdown-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:-2px}
/* 上下文长度：滑块 + 刻度。官方 GUI 是连续滑杆，这里按**目录里真实存在的档位**
   吸附（自动 / 300K / 600K / 1M…），既不会滑出一个模型不支持的中间值，也保留
   一眼能看懂的梯度。 */
.dbg-context-block{display:flex;flex-direction:column;gap:2px;margin-bottom:10px;min-width:0}
.dbg-context-slider-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.dbg-context-value{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));min-width:72px;font-variant-numeric:tabular-nums}
.dbg-context-control{display:flex;flex-direction:column;gap:1px;flex:1 1 260px;min-width:200px;max-width:430px}
.dbg-range{-webkit-appearance:none;appearance:none;width:100%;height:18px;margin:0;background:transparent;cursor:pointer}
.dbg-range::-webkit-slider-runnable-track{height:4px;border-radius:999px;background:linear-gradient(to right,var(--dsw-alias-brand-primary,#6366f1) 0%,var(--dsw-alias-brand-primary,#6366f1) var(--dbg-pct,0%),var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e)) var(--dbg-pct,0%),var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e)) 100%)}
.dbg-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-module-platform,light-dark(#fff,#202226));border:2px solid var(--dsw-alias-brand-primary,#6366f1);margin-top:-5px;box-shadow:0 1px 3px light-dark(rgba(0,0,0,.18),rgba(0,0,0,.45));transition:transform var(--dbg-anim-fast)}
.dbg-range::-webkit-slider-thumb:hover{transform:scale(1.12)}
.dbg-range:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:3px;border-radius:999px}
.dbg-range:disabled{opacity:.55;cursor:not-allowed}
.dbg-range::-moz-range-track{height:4px;border-radius:999px;background:var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e))}
.dbg-range::-moz-range-progress{height:4px;border-radius:999px;background:var(--dsw-alias-brand-primary,#6366f1)}
.dbg-range::-moz-range-thumb{width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-module-platform,light-dark(#fff,#202226));border:2px solid var(--dsw-alias-brand-primary,#6366f1);box-shadow:0 1px 3px light-dark(rgba(0,0,0,.18),rgba(0,0,0,.45))}
.dbg-context-ticks{position:relative;height:17px;margin:0 7px;font-size:11px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));overflow:hidden}
.dbg-context-tick-mark{position:absolute;top:-1px;width:1px;height:4px;background:var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));transform:translateX(-50%)}
.dbg-context-tick-label{position:absolute;top:4px;transform:translateX(-50%);white-space:nowrap;font-variant-numeric:tabular-nums;line-height:12px}
.dbg-context-tick-label.first{left:0!important;transform:none}
.dbg-context-tick-label.last{left:auto!important;right:0;transform:none}
.dbg-context-tick-label.on{color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb));font-weight:600}
/* 上下文窗口（Token）：输入/输出两行共用“滑块粗选 + 数值框精确”。 */
.dbg-token-section{display:flex;flex-direction:column;gap:2px;min-width:0}
.dbg-token-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;min-width:0}
.dbg-token-head>.dbg-note{margin:0}
.dbg-token-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;margin-top:6px}
.dbg-token-label{min-width:96px}
.dbg-token-control{display:flex;flex-direction:column;gap:1px;flex:1 1 260px;min-width:200px;max-width:430px}
.dbg-token-input{width:112px;font-variant-numeric:tabular-nums}
.dbg-token-warn{color:light-dark(#8a5a00,#ffd28a)}
.dbg-token-problem{color:light-dark(#a40e26,#ffb3ad)}
.dbg-token-savebar{display:flex;flex-direction:column;gap:2px;margin-top:12px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#00000014,#ffffff1f))}
@media (max-width: 560px){.dbg-token-row>.dbg-token-label{flex:1 1 100%}}
.dbg-check{display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));white-space:nowrap;cursor:pointer;user-select:none}
.dbg-log{margin:0;max-height:360px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:17px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#00000028));border-radius:8px;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-chat{display:flex;flex-direction:column;gap:8px;max-height:420px;overflow:auto;padding:4px 2px;min-width:0}
.dbg-msg{padding:8px 12px;border-radius:12px;font-size:12.5px;white-space:pre-wrap;overflow-wrap:anywhere;max-width:88%;line-height:19px;box-shadow:0 1px 2px light-dark(rgba(0,0,0,0.04),rgba(0,0,0,0.15))}
.dbg-msg.user{align-self:flex-end;background:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));color:var(--dsw-alias-label-primary-foreground,light-dark(#ffffff,#0f1115))}
.dbg-msg.assistant{align-self:flex-start;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));border:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-msg.meta{align-self:center;background:transparent;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:11.5px;padding:0;box-shadow:none;border:0}
.dbg-msg-meta{display:block;margin-top:6px;padding-top:5px;border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#00000014,#ffffff1a));color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:11px;font-variant-numeric:tabular-nums}
.dbg-textarea{display:block;width:100%;max-width:100%;min-height:64px;resize:vertical;background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14));border:.5px solid var(--dsw-alias-border-l1,light-dark(#00000010,#ffffff14));border-radius:10px;color:inherit;font:inherit;font-size:12.5px;padding:8px 10px;margin:0;transition:border-color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast)}
.dbg-textarea:focus{outline:none;border-color:var(--dsw-alias-brand-primary,light-dark(#0f1115,#f9fafb));box-shadow:0 0 0 2px light-dark(rgba(0,0,0,0.06),rgba(255,255,255,0.1))}
.dbg-grid{display:grid;grid-template-columns:repeat(6,1fr);gap:10px}
/* 用量页指标更多（模型/搜索/失败/积分），单独用 4 列，避免 3 列时最后一行空一格 */
.dbg-usage-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
@media (max-width: 920px){.dbg-grid{grid-template-columns:repeat(3,1fr)}}
@media (max-width: 700px){.dbg-usage-grid{grid-template-columns:repeat(2,1fr)}}
@media (max-width: 540px){.dbg-grid{grid-template-columns:repeat(2,1fr)}}
.dbg-metric{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480c,#ffffff10));border:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000d,#ffffff14));border-radius:12px;padding:10px 12px;min-width:0;transition:transform var(--dbg-anim-fast),background-color var(--dbg-anim-fast),box-shadow var(--dbg-anim-fast),border-color var(--dbg-anim-fast)}
.dbg-metric:hover{transform:translateY(-2px);background:var(--dsw-alias-interactive-bg-active,light-dark(#26314814,#ffffff18));box-shadow:0 3px 10px light-dark(rgba(0,0,0,0.04),rgba(0,0,0,0.25))}
.dbg-metric b{display:block;font-size:18px;font-weight:600;margin-top:4px;overflow-wrap:anywhere;letter-spacing:-0.01em;font-variant-numeric:tabular-nums}
.dbg-metric span{color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:11.5px;font-weight:500}
.dbg-metric.warn{border-color:light-dark(#fca5a5,#7f1d1d);background:light-dark(#fff5f5,#2c1414)}
.dbg-metric.warn b{color:light-dark(#dc2626,#f87171)}
.dbg-metric.brand b{color:var(--dsw-alias-brand-primary,#4f6bd8)}
.dbg-bar{height:6px;border-radius:3px;background:var(--dsw-alias-interactive-bg-active,light-dark(#2631481a,#ffffff24));overflow:hidden;margin-top:6px}
.dbg-bar i{display:block;height:100%;background:#2ea043;transition:width .45s cubic-bezier(0.16,1,0.3,1);will-change:width}
.dbg-bar i.warn{background:#d29922}
.dbg-bar i.bad{background:#e5534b}
/* 积分卡：概览页的头条指标 */
.dbg-quota{background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226))}
.dbg-quota-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dbg-quota-label{color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:12px;letter-spacing:.04em}
.dbg-quota-total{font-size:38px;line-height:1.15;font-weight:700;font-variant-numeric:tabular-nums;margin-top:2px;overflow-wrap:anywhere}
.dbg-quota-pkgs{display:flex;flex-direction:column;margin-top:14px;border-top:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f))}
.dbg-quota-pkg{padding:11px 0 12px;min-width:0;border-bottom:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f))}
.dbg-quota-pkg:last-child{border-bottom:0}
.dbg-quota-pkg-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}
.dbg-quota-pkg-name{font-size:12.5px;font-weight:550;min-width:0;overflow-wrap:anywhere}
.dbg-quota-pkg-num{font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));white-space:nowrap}
.dbg-quota-pkg-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:6px 0 0}
.dbg-quota-expiry{display:inline-flex;align-items:center;gap:6px;min-width:0;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));overflow-wrap:anywhere}
.dbg-quota-expiry-dot{width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.55;flex:none}
.dbg-quota-expiry.dbg-expiry-soon .dbg-quota-expiry-dot,.dbg-quota-expiry.dbg-expiry-urgent .dbg-quota-expiry-dot{opacity:1}
.dbg-quota-more{appearance:none;border:0;background:light-dark(#00000007,#ffffff10);color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font:inherit;font-size:11px;line-height:16px;cursor:pointer;padding:3px 9px;border-radius:999px;display:inline-flex;align-items:center;gap:4px;margin-left:auto;flex:none;transition:background var(--dbg-anim-fast),color var(--dbg-anim-fast)}
.dbg-quota-more:hover{background:light-dark(#0000000f,#ffffff1c);color:var(--dsw-alias-label-primary,light-dark(#1f2328,#f0f1f3))}
.dbg-quota-more:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:2px}
.dbg-quota-chevron{font-size:9px;line-height:1;opacity:.7;transform:translateY(-.5px)}
.dbg-quota-batches{margin:8px 0 0;padding:8px;border-radius:12px;background:light-dark(#f5f5f4,#17181b);display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;max-height:340px;overflow:auto;overscroll-behavior:contain;animation:dbg-quota-reveal .18s ease-out}
.dbg-quota-batch{display:flex;flex-direction:column;gap:5px;min-width:0;padding:8px 9px 9px;border-radius:9px;background:light-dark(#ffffff,#202226);box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2,light-dark(#00000014,#ffffff1f));font-variant-numeric:tabular-nums}
.dbg-quota-batch-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}
.dbg-quota-batch-date{min-width:0;white-space:nowrap;font-size:11.5px;font-weight:550;line-height:16px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-quota-batch-rel{min-width:0;font-size:10.5px;line-height:14px;color:var(--dsw-alias-label-tertiary,light-dark(#8a8f94,#9aa0a6));overflow-wrap:anywhere}
.dbg-quota-batch-bar{width:100%;height:3px;margin-top:1px;border-radius:999px;background:light-dark(#00000014,#ffffff1f);overflow:hidden}
.dbg-quota-batch-bar i{display:block;height:100%;border-radius:999px;background:#2ea043}
.dbg-quota-batch-bar i.warn{background:#d29922}
.dbg-quota-batch-bar i.bad{background:#e5534b}
.dbg-quota-batch-amt{flex:none;white-space:nowrap;text-align:right;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
@keyframes dbg-quota-reveal{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}

.dbg-expiry-notice{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:10px 0 0;padding:8px 10px;border-radius:9px;font-size:12px;line-height:18px;background:light-dark(#fff8e1,#3a2f10);color:light-dark(#6b4e00,#f0d38a);border:.5px solid light-dark(#fde68a,#544416)}
.dbg-expiry-notice.bad{background:light-dark(#ffebe9,#3d1d1b);color:light-dark(#a40e26,#ffb3ad);border-color:light-dark(#fecaca,#5a2623)}
.dbg-expiry-text{min-width:0;overflow-wrap:anywhere}
.dbg-expiry-dismiss{appearance:none;border:0;background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer;padding:2px 6px;border-radius:6px;opacity:.75;flex:none}
.dbg-expiry-dismiss:hover{opacity:1;background:light-dark(#0000000d,#ffffff14)}
.dbg-expiry-dismiss:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6366f1);outline-offset:1px}
.dbg-expiry-soon{color:light-dark(#8a5a00,#f0d38a)}
.dbg-expiry-urgent{color:light-dark(#a40e26,#ffb3ad)}
.dbg-chart{width:100%;max-width:100%;height:auto;display:block}
/* 用量页：范围控制 → 六项指标 → 趋势 → 模型 → 明细，和 Qoder 面板同一信息节奏。 */
.dbg-usage-page{display:flex;flex-direction:column;gap:16px;min-width:0;container-type:inline-size}
/* 面板宽度不等于窗口宽度：固定三列，避免六列在设置弹窗里把数值和标签挤成竖排。 */
.dbg-usage-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.dbg-usage-kpi{padding:12px 13px;min-height:88px}
.dbg-usage-kpi b{margin-top:4px;font-size:20px;line-height:24px;white-space:nowrap;overflow-wrap:normal}
.dbg-usage-kpi-hint{display:block;margin-top:5px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:10.5px;line-height:15px;overflow-wrap:anywhere}
.dbg-usage-kpi.warn{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480c,#ffffff10));border-color:light-dark(#fca5a5,#7f1d1d)}
.dbg-usage-kpi.warn b{color:light-dark(#a40e26,#ffb3ad)}
.dbg-usage-kpi.bad{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480c,#ffffff10));border-color:light-dark(#fca5a5,#7f1d1d)}
.dbg-usage-kpi.bad b{color:light-dark(#a40e26,#ffb3ad)}
.dbg-usage-kpi.attention{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480c,#ffffff10));border-color:light-dark(#eac77a,#6b5420)}
.dbg-usage-kpi.attention b{color:light-dark(#8a5a00,#f0c36d)}
.dbg-usage-kpi.brand b{color:light-dark(#3f5cc4,#8fb0ff)}
.dbg-usage-kpi.has-extra{position:relative;padding-right:60px}
.dbg-usage-kpi-ring{position:absolute;right:11px;top:50%;width:44px;height:44px;transform:translateY(-50%)}
.dbg-usage-kpi-ring>svg{display:block;width:100%;height:100%}
.dbg-usage-kpi-ring-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none}
.dbg-usage-kpi-ring-center strong{font-size:11px;line-height:13px;font-weight:650;font-variant-numeric:tabular-nums}
.dbg-usage-kpi-ring-center span{font-size:8px;line-height:10px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8))}
.dbg-usage-card-note{margin:-6px 0 12px}
.dbg-chart-wrap+.dbg-usage-card-note{margin-top:12px}
.dbg-usage-section-bar{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;margin-bottom:12px}
.dbg-usage-section-left{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;min-width:0}
.dbg-usage-details{margin-top:14px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));border-radius:10px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a));overflow:hidden}
.dbg-usage-details>summary{padding:8px 11px;cursor:pointer;user-select:none;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:11.5px;font-weight:600}
.dbg-usage-details>summary:hover{color:var(--dsw-alias-label-primary,light-dark(#0f1115,#f9fafb))}
.dbg-usage-details[open]>summary{border-bottom:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-usage-details-body{padding:9px 11px}
.dbg-usage-details-body .dbg-note{margin:0 0 5px;font-size:11.5px;line-height:17px}
.dbg-usage-details-body .dbg-note:last-child{margin-bottom:0}
.dbg-usage-model-list{margin-top:4px;border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f));max-height:520px;overflow:auto;overscroll-behavior:contain}
.dbg-usage-model-more{display:flex;align-items:center;justify-content:center;padding:10px 0 2px}
.dbg-usage-model-more-count{margin-left:5px;padding:0 6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-active,light-dark(#2631481a,#ffffff24));font-size:10px;line-height:16px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-usage-model-row{padding:11px 2px;border-bottom:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-usage-model-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;min-width:0}
.dbg-usage-model-name{display:flex;align-items:center;gap:7px;min-width:0}
.dbg-usage-model-name strong{min-width:0;overflow-wrap:anywhere;font-size:12.5px;line-height:18px}
.dbg-usage-model-dot{width:7px;height:7px;border-radius:50%;flex:none}
.dbg-usage-model-nums{display:flex;align-items:baseline;gap:8px;flex:none;font-variant-numeric:tabular-nums}
.dbg-usage-model-nums b{font-size:12.5px}
.dbg-usage-model-nums span{font-size:11px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-usage-model-track{height:5px;margin-top:8px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-interactive-bg-active,light-dark(#2631481a,#ffffff24))}
.dbg-usage-model-track i{display:block;height:100%;min-width:0;border-radius:999px;transition:width .45s var(--dbg-ease)}
.dbg-usage-model-meta{display:flex;align-items:center;gap:4px 12px;flex-wrap:wrap;margin-top:6px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}
.dbg-usage-trend-facts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:0 0 12px;padding:9px 10px;border-radius:10px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-usage-trend-facts>div{min-width:0;padding:0 4px}
.dbg-usage-trend-facts>div+div{border-left:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-usage-trend-facts span{display:block;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:10.5px;line-height:15px}
.dbg-usage-trend-facts strong{display:block;margin-top:2px;font-size:13px;line-height:18px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.dbg-usage-structure{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;align-items:stretch}
.dbg-usage-structure-panel{min-width:0;padding:14px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:12px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a));box-shadow:0 1px 2px light-dark(rgba(16,24,20,.03),rgba(0,0,0,.16))}
.dbg-usage-panel-title{margin:0 0 2px;font-size:12px;font-weight:650}
.dbg-usage-panel-sub{margin:0 0 10px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:10.5px;line-height:15px}
.dbg-usage-donut-wrap{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.dbg-usage-donut{position:relative;width:124px;height:124px;flex:none}
.dbg-usage-donut svg{display:block;width:100%;height:100%}
.dbg-usage-donut-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none}
.dbg-usage-donut-center span{font-size:10px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8))}
.dbg-usage-donut-center strong{font-size:18px;line-height:22px;font-variant-numeric:tabular-nums}
.dbg-usage-donut-legend{flex:1 1 120px;min-width:110px;display:flex;flex-direction:column;gap:8px}
.dbg-usage-donut-legend>div{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 10px;align-items:baseline}
.dbg-usage-donut-name{display:flex;align-items:center;gap:5px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:11px}
.dbg-usage-donut-name i{width:7px;height:7px;border-radius:50%;flex:none}
.dbg-usage-donut-legend strong{font-size:12px;font-variant-numeric:tabular-nums}
.dbg-usage-donut-legend small{grid-column:2;text-align:right;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:10px}
.dbg-usage-donut-legend .dbg-note{margin:2px 0 0;font-size:10.5px;line-height:16px}
.dbg-usage-bars{min-width:0}
.dbg-usage-bar-tooltip{top:8px}
.dbg-usage-bars-legend{display:flex;align-items:center;gap:14px;margin-top:5px;font-size:10.5px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6))}
.dbg-usage-bars-legend span{display:inline-flex;align-items:center;gap:5px}
.dbg-usage-bars-legend i{width:8px;height:8px;border-radius:2px;display:inline-block}
.dbg-usage-extra-groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px}
.dbg-usage-extra-group{min-width:0;padding:12px;border:.5px solid var(--dsw-alias-border-l2,light-dark(#0000001a,#ffffff1f));border-radius:12px;background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a))}
.dbg-usage-extra-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:9px}
.dbg-usage-extra-head strong{font-size:12px;line-height:18px}
.dbg-usage-extra-head span{font-size:10.5px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-variant-numeric:tabular-nums;white-space:nowrap}
.dbg-usage-extra-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(84px,1fr));gap:8px}
.dbg-usage-extra-stats>div{min-width:0;padding:7px 8px;border-radius:8px;background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));border:.5px solid var(--dsw-alias-border-l1,light-dark(#0000000a,#ffffff0f))}
.dbg-usage-extra-stats span{display:block;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-size:10px;line-height:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbg-usage-extra-stats b{display:block;margin-top:2px;font-size:15px;line-height:20px;font-variant-numeric:tabular-nums;white-space:nowrap}
.dbg-usage-share-bar{display:flex;width:100%;height:6px;margin-top:10px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-interactive-bg-active,light-dark(#2631481a,#ffffff24))}
.dbg-usage-share-bar i{display:block;height:100%}
.dbg-usage-extra-group .dbg-note{margin:8px 0 0;font-size:10.5px;line-height:16px}
.dbg-usage-footnote{margin:0;font-size:11px}
@media (max-width:920px){.dbg-usage-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (max-width:760px){.dbg-usage-structure{grid-template-columns:minmax(0,1fr)}.dbg-usage-trend-facts{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:560px){.dbg-usage-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.dbg-usage-kpi b{font-size:18px}.dbg-usage-model-head{align-items:flex-start}.dbg-usage-model-nums{flex-direction:column;align-items:flex-end;gap:0}}
@container (max-width:560px){.dbg-usage-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.dbg-usage-trend-facts{grid-template-columns:repeat(2,minmax(0,1fr))}.dbg-usage-structure{grid-template-columns:minmax(0,1fr)}}
/* 统一的"正在加载"占位 */
.dbg-loading{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:12.5px;padding:14px 2px}
.dbg-spinner{width:13px;height:13px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff2e));border-top-color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));animation:dbg-spin .7s linear infinite;flex:none}
@keyframes dbg-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.dbg-spinner{animation-duration:2s}}
/*
 * 统一降级：设置页挂在 .dbg-root 下；对话页组件不在 .dbg-root 里，用 dbg-chat-* /
 * dbg-turn-cost 前缀单独兜住。**不要写裸星号选择器** —— 这页 CSS 是全局注入的，
 * 会把 dsh 宿主自己的动画也一起关掉。
 *
 * 只压时长、不删动画名，依赖 animationend/transitionend 的逻辑仍能收到事件；
 * 加载 spinner 是必要信息，保留 2s 慢转。
 */
@media (prefers-reduced-motion: reduce){
  .dbg-root,.dbg-root *,
  [class^="dbg-chat-"],[class*=" dbg-chat-"],[class^="dbg-chat-"] *,[class*=" dbg-chat-"] *,
  .dbg-turn-cost,.dbg-turn-cost *{
    animation-duration:.01ms!important;
    animation-delay:0ms!important;
    animation-iteration-count:1!important;
    transition-duration:.01ms!important;
    transition-delay:0ms!important;
    scroll-behavior:auto!important;
  }
  .dbg-root .dbg-spinner{animation-duration:2s!important}
  .dbg-metric:hover,.dbg-prop-legend-item:hover .dbg-prop-legend-dot,.dbg-range::-webkit-slider-thumb:hover,
  .dbg-tab:active,.dbg-btn:active:not(:disabled),.dbg-segmented-item:active{transform:none}
}
/* 触摸/粗指针：hover 会粘住，位移与缩放收掉，颜色和边框反馈保留 */
@media (hover: none){
  .dbg-metric:hover,.dbg-prop-legend-item:hover .dbg-prop-legend-dot,.dbg-range::-webkit-slider-thumb:hover{transform:none}
}

/*
 * ───────────────── 右侧栏（sidebar.right）的宽度适配 ─────────────────
 *
 * 右栏**不是固定宽度**：默认 320px、可拖宽，窄屏下会全屏、还能拖成任意大小的
 * 浮动面板。同一份内容要在 240px 到 1400px 之间都成立，所以这里按**容器宽度**
 * 分四档（container query，不是 media query —— 窗口 1400px 时右栏仍可能只有
 * 320px，看视口会判错）。
 *
 *   ≥ 620px   宽（全屏右栏 / 大浮动窗）：清单双栏，控件不再撑满整行
 *   ≥ 460px   中（拖宽后的停靠栏）：内边距与字号上调，按钮并排
 *   ≥ 300px   常规（默认停靠宽度 320px）：本文件下面的基线
 *   <  300px  极窄（拖到最窄 / 小窗浮动）：只做减法 —— 控件铺满、副标题让位
 *
 * ## 四个必须这样做、不能"看起来等价"的细节
 *
 * 1. **容器必须是 .dbg-rail，内边距必须在 .dbg-rail-body 上。**
 *    container-type: inline-size 量的是容器自己的**内容盒**。如果把 padding
 *    一起写在容器上，320px 的右栏内容盒只有 296px，会掉进"极窄"档；
 *    更糟的是各档改 padding 会反过来改量到的宽度，档位来回跳（反馈环）。
 * 2. **滚动条也必须下沉到 .dbg-rail-body。**
 *    实测（本轮）：overflow: auto 写在容器上时，纵向滚动条会占掉内容盒约
 *    15px —— 拖到 300px 量到 285px，CSS 与 JS 一起判成"极窄"，正好差一档。
 * 3. **必须显式 padding:0 覆盖 .dbg-root。**
 *    本组件同时挂了 dbg-root（拿基础字号与变量）与 dbg-rail（当容器）。
 *    dbg-root 带 padding: 4px 2px 28px，同权重、且它在样式表里更靠前 —— 但
 *    两条规则都命中同一个元素时**后者才生效**，而 dbg-rail 早先把 padding
 *    删了（挪去 body），于是 dbg-root 那 2px 左右内边距又回来了：内容盒少 4px。
 *    实测后果：300 / 460 / 620 三个阈值**全部差一档** —— 拖到 300 还是窄版、
 *    拖到 620 还没到双栏。容器这一层的内边距必须是 0，一个像素都不能留。
 * 4. **宽度不只是 CSS 的事。** 极窄档要换的是**文案**（标题太长会挤成省略号），
 *    这类只能用 JS 判档 —— 见 useRailTier。CSS 管排版，JS 管内容。
 */
.dbg-rail{
  container-type:inline-size;
  container-name:dbg-rail;
  display:flex;flex-direction:column;
  height:100%;min-height:0;box-sizing:border-box;overflow:hidden;
  /* 覆盖 dbg-root 的 padding：容器留白会把 @container 量到的宽度改小（见上） */
  padding:0;margin:0;gap:0;
  font-size:12.5px;
  /* 字号也跨档变（12 / 12.5 / 13）—— 不插值的话拖宽时文字会"跳一级" */
  transition:font-size .18s var(--dbg-ease);
}
.dbg-rail-body{
  display:flex;flex-direction:column;gap:10px;
  /* 上下边距**各档一致**（12 / 18）：窄档只该收横向留白，纵向留白一缩，
     内容就贴到 tab 条与底边上了 —— 早先极窄档写成 10/14 就是这个观感问题。 */
  padding:12px 12px 18px;box-sizing:border-box;flex:1 1 auto;min-height:0;overflow:auto;
  /* 档位是硬阈值（container query 不插值），所以把**会变的几何量**做成过渡：
     拖宽跨过 300 / 460 / 620 时不会再"啪"地跳一下。 */
  transition:padding .18s var(--dbg-ease),gap .18s var(--dbg-ease);
}
/*
 * 矮面板：body 自己**不再滚动** —— 滚动交给 .dbg-rail-scroll，dock 留在
 * body 的正常流里。两者都 overflow:auto 时，body 会先按内容撑出滚动区，
 * dock 落在 body 的 padding-bottom 里，被容器的 overflow:hidden 裁掉一半
 * （实测：dock 上缘可见、按钮只露出几个像素）。
 */
@container dbg-rail (max-height:419px){
  .dbg-rail-body{overflow:hidden;padding-bottom:8px}
}
.dbg-rail-inner{display:flex;flex-direction:column;gap:10px;min-width:0;min-height:0;flex:1 1 auto;transition:gap .18s var(--dbg-ease),max-width .18s var(--dbg-ease)}
/*
 * 滚动区 + 常驻操作条。
 *
 * .dbg-rail-scroll 吃掉剩余高度并自己滚（min-height:0 是关键：flex 子项默认
 * min-height 等于内容高度，省了它滚动区会被内容顶开、底部条照样被推出视口）。
 * .dbg-rail-dock 不参与压缩，永远贴在面板底部。
 *
 * 为什么不用 position:sticky 让卡片里的操作条"贴底"：操作条在卡片内部，粘性
 * 被卡片边界夹住，滚出卡片就跟着走了（实测无效）。只能真的提到滚动区之外。
 *
 * ⚠️ 这条 .dbg-rail-page 必须把**几何**写全（flex:1 / min-height:0 / gap），
 * 因为下面还有一条同名规则专门管**入场动画**。两条规则同权重、后者生效 ——
 * 早期只在动画那条里写了 display:flex，几何全丢，结果整页按内容撑高，
 * dock 被推到容器外（实拍：320px 高时底部操作条完全看不见）。
 */
/*
 * 高度链必须**一路不断**：.dbg-rail-body → .dbg-rail-inner → .dbg-rail-page → .dbg-rail-scroll。
 * 每一层都要 min-height:0，否则 flex 子项会按内容高度撑开，整条链就"漏"了 ——
 * 实测：把内容包进 .dbg-rail-inner（宽档限宽需要）之后忘了给 inner 加 min-height:0，
 * 结果矮面板里内容把容器撑到 640px（可视 300），滚动区与底部条全被顶出去。
 */
.dbg-rail-page{display:flex;flex-direction:column;gap:0;min-height:0;flex:1 1 auto;min-width:0}
/*
 * 滚动容器**不能靠 padding-right 给滚动条让位**。
 *
 * 那 2px 会把里面的卡片压窄（实测：卡片 314px，而不在滚动区里的分段控件
 * 是 316px），于是页面出现"三段控件比卡片宽 2px"的错位 —— 一眼能看出来。
 *
 * 也不能用 scrollbar-gutter: stable：它会**无条件**预留 15px 槽位
 * （没有滚动条时也留），卡片反而缩到 301px，差得更多（实测）。
 *
 * 所以：滚动条用 overlay 形态（覆盖在内容上，不占宽度）。Windows Chrome 上
 * 需要给 webkit-scrollbar 配成透明轨道才真的不占位，见下一条规则。
 */
.dbg-rail-scroll{
  display:flex;flex-direction:column;gap:10px;min-height:0;flex:1 1 auto;
  overflow:auto;
  padding-right:0;
}
/*
 * overlay 滚动条：拇指半透明、轨道透明、不占布局宽度。
 * 这样卡片和滚动区外的分段控件**右边界严格对齐**，滚动时也只盖住几像素。
 */
.dbg-rail-scroll::-webkit-scrollbar{width:8px;height:8px;background:transparent}
.dbg-rail-scroll::-webkit-scrollbar-track{background:transparent;border:0}
.dbg-rail-scroll::-webkit-scrollbar-thumb{
  background:light-dark(rgba(0,0,0,.18),rgba(255,255,255,.22));
  border-radius:999px;
  /* 用透明边框把拇指收窄，视觉上更细，且不额外占位 */
  border:2px solid transparent;
  background-clip:content-box;
}
.dbg-rail-scroll::-webkit-scrollbar-thumb:hover{
  background:light-dark(rgba(0,0,0,.28),rgba(255,255,255,.32));
  background-clip:content-box;
}
.dbg-rail-scroll>.dbg-card{flex:none}
.dbg-rail-dock{
  flex:none;display:flex;align-items:center;gap:6px;flex-wrap:wrap;
  /* 下边距给足：dock 是**常驻**的，贴着容器底边会被裁掉一半（实测过） */
  padding:8px 0 10px;margin-top:2px;
  border-top:.5px solid var(--dsw-alias-border-l1,light-dark(#00000010,#ffffff1a));
  background:var(--dsw-alias-bg-module-platform,light-dark(#ffffff,#202226));
}
.dbg-rail-dock .dbg-btn{flex:0 0 auto}
.dbg-rail-dockinfo{
  flex:1 1 auto;min-width:0;text-align:right;
  font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.dbg-rail-head{display:flex;align-items:center;gap:8px;min-width:0}
.dbg-rail-title{flex:1 1 auto;min-width:0;font-size:13px;font-weight:650;letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;transition:font-size .18s var(--dbg-ease)}
/*
 * 切页时的入场：极短、极小位移 —— 只为了"这一页换了"，不是特效。
 *
 * 这条**只管动画**：几何（flex / min-height / gap）在上面那条规则里。
 * 同权重两条规则，后者生效，所以这里绝不能重写 display / gap ——
 * 早期就是在这里补了 display:flex 却丢了 min-height:0，整页按内容撑高，
 * 底部常驻操作条被推出容器（实拍：320px 高时完全看不见）。
 */
.dbg-rail-page{animation:dbg-rail-page-in .16s var(--dbg-ease) both}
@keyframes dbg-rail-page-in{from{opacity:.45;transform:translate3d(0,2px,0)}to{opacity:1;transform:none}}
/* 右栏自己的 reduced-motion 兜底：文件末尾那条通用规则只覆盖 .dbg-root 及其
   子元素，而 --dbg-ease 在这里是新声明的，动画仍会跑 —— 这里显式关掉。 */
@media (prefers-reduced-motion: reduce){
  .dbg-rail,.dbg-rail *{animation-duration:.01ms!important;transition-duration:.01ms!important}
  .dbg-rail-page{animation:none}
}
.dbg-rail .dbg-card{padding:12px;border-radius:12px;transition:padding .18s var(--dbg-ease),border-radius .18s var(--dbg-ease),border-color var(--dbg-anim-normal),box-shadow var(--dbg-anim-normal)}
.dbg-rail .dbg-card h3{margin:0 0 10px;font-size:12.5px}
.dbg-rail .dbg-row{min-height:30px;padding:3px 0;gap:8px;font-size:12px}
.dbg-rail .dbg-stats{gap:16px;margin:8px 0 10px}
.dbg-rail .dbg-stat{min-width:64px}
.dbg-rail .dbg-stat b{font-size:18px}
.dbg-rail .dbg-stat span{font-size:11px;line-height:15px}
.dbg-rail .dbg-note{margin:6px 0 0;font-size:11.5px;line-height:17px}
.dbg-rail .dbg-alert{margin:0 0 8px;padding:8px 10px;font-size:11.5px;line-height:17px}
.dbg-rail .dbg-actions{gap:6px}
.dbg-rail .dbg-btn{padding:5px 10px;font-size:12px}
.dbg-rail .dbg-input,.dbg-rail .dbg-select{width:100%;font-size:12px;min-height:30px;padding:5px 9px}
/*
 * 三段控件要与卡片**左右边界严格对齐**。
 *
 * 实测（340px 栏）：不加 box-sizing:border-box 时 .dbg-segmented 的
 * 0.5px 边框会被算在 100% 之外，整条比卡片宽 2px —— 右边缘突出来一格。
 * 同理 .dbg-segmented-wrap 也要 border-box，否则外层再套一圈时同样溢出。
 */
.dbg-rail .dbg-segmented-wrap{display:flex;width:100%;box-sizing:border-box;min-width:0}
.dbg-rail .dbg-segmented{display:flex;width:100%;box-sizing:border-box;min-width:0}
.dbg-rail .dbg-segmented-item{flex:1 1 0;justify-content:center;text-align:center;padding:4px 8px}
.dbg-rail .dbg-dropdown{display:block;width:100%}
.dbg-rail .dbg-dropdown-trigger{width:100%;min-height:30px;font-size:12px}
.dbg-rail .dbg-dropdown-menu{min-width:100%;max-width:100%;max-height:280px}
.dbg-rail .dbg-pill{font-size:11px;padding:1px 8px}
.dbg-rail .dbg-acct{padding:8px 10px;border-radius:9px}
.dbg-rail .dbg-acct+.dbg-acct{margin-top:6px}
.dbg-rail .dbg-acct-name{font-size:12px}
.dbg-rail .dbg-acct-sub{font-size:11px}
.dbg-rail .dbg-meter{margin:0 0 10px}
/* 行式清单：模型勾选与账号列表共用。滚动交给它自己，卡片高度才稳定 */
.dbg-rail-list{display:flex;flex-direction:column;gap:1px;max-height:238px;overflow:auto;margin:0 -4px;padding:1px 4px}
.dbg-rail-item{display:flex;align-items:center;gap:8px;min-width:0;padding:5px 7px;border-radius:8px;transition:background-color var(--dbg-anim-fast),padding .18s var(--dbg-ease)}
.dbg-rail-item-name,.dbg-rail-item-sub{transition:font-size .18s var(--dbg-ease),line-height .18s var(--dbg-ease)}
/* 勾选态：给一个几乎察觉不到的缩放，把"这一行现在被选中了"说清楚 */
.dbg-rail-item>input[type="checkbox"]{transition:transform .14s var(--dbg-ease)}
.dbg-rail-item>input[type="checkbox"]:active{transform:scale(0.92)}
.dbg-rail-item:hover{background:var(--dsw-alias-interactive-bg-hover,light-dark(#2631480f,#ffffff14))}
.dbg-rail-item.on{background:var(--dsw-alias-interactive-bg-active,light-dark(#2631481a,#ffffff24))}
.dbg-rail-item-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}
.dbg-rail-item-name{font-size:12.5px;font-weight:550;line-height:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbg-rail-item-sub{font-size:10.5px;line-height:14px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbg-rail-item-side{flex:0 0 auto;display:flex;align-items:center;gap:5px}
.dbg-rail-item .dbg-check{gap:0}
.dbg-rail-empty{padding:12px 6px;text-align:center;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-size:11.5px;line-height:17px}
.dbg-rail-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbg-rail-foot{display:flex;align-items:center;gap:6px;margin-top:9px;flex-wrap:wrap}
.dbg-rail-foot .dbg-note{margin:0;flex:1 1 100%}
/* 卡片标题右侧的次级信息（当前默认模型之类），窄时自动换到下一行 */
.dbg-rail-cardhead{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:0 0 10px}
.dbg-rail-cardhead h3{margin:0}
.dbg-rail-cardmeta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));font-variant-numeric:tabular-nums;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 卡片内的小结行：已选 N/M + 草稿态胶囊。它替代了原来一句长说明，
   信息密度更高且一眼能看出"改了没保存"。 */
.dbg-rail-sumbar{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;margin:6px 0 2px}
.dbg-rail-count{font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary,light-dark(#61666b,#cfd3d6));font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dbg-rail-sumbar .dbg-pill{flex:none}

/*
 * 用量上限：**每个账号一张小卡**。
 *
 * 为什么分组而不是拉一条平铺列表：一个账号常有好几个模型同时触顶，平铺时
 * 读不出"这是同一个号的几件事"。卡片把账号名做成标题，下面挂它自己的条目。
 *
 * 卡片本身不再套一层 .dbg-card —— 那会在一张卡里套一张卡（重边框 + 双份内边距），
 * 窄栏里特别臃肿。这里只用一条左侧色带 + 轻底色区分账号。
 */
.dbg-limit-acct{
  border-left:2px solid var(--dsw-alias-border-l2,light-dark(#0000001f,#ffffff26));
  background:var(--dsw-alias-interactive-bg-hover,light-dark(#26314808,#ffffff0a));
  border-radius:0 9px 9px 0;
  /*
   * 内边距只有**一份**（左右 8px），卡头与条目共用它 —— 不再给卡头或
   * 条目各加一层横向 padding，否则会出现"名字 307 / 条目 314"这种两级缩进，
   * 左右边界全都不齐（实测过）。
   */
  padding:7px 8px 6px;
  margin:0 0 8px;
  min-width:0;
  box-sizing:border-box;
}
.dbg-limit-acct:last-child{margin-bottom:0}
.dbg-limit-acct-head{
  display:flex;align-items:center;gap:6px;min-width:0;
  margin:0 0 4px;
  /* 与下面的清单同宽、同左边界 */
  padding:0;
}
.dbg-limit-acct-name{
  flex:0 1 auto;min-width:0;
  font-size:12px;font-weight:650;line-height:17px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.dbg-limit-acct-count{
  flex:none;margin-left:auto;
  font-size:11px;line-height:16px;
  color:var(--dsw-alias-label-tertiary,light-dark(#81858c,#adb2b8));
  font-variant-numeric:tabular-nums;white-space:nowrap;
}
/*
 * 卡片内的清单不再自己滚：整张卡的内容都很短，多一层滚动条反而割裂。
 *
 * 同时把条目横向内边距归零：.dbg-rail-item 默认有 7px 左右 padding，
 * 叠在卡片的 8px 上会让条目的名字比卡头再缩进 7px，而右侧胶囊又比"3 条"
 * 多缩 7px —— 两列都不在一条竖线上。归零后卡片内所有内容共用同一条基准。
 */
.dbg-limit-acct .dbg-rail-list{max-height:none;overflow:visible;margin:0;padding:0}
.dbg-limit-acct .dbg-rail-item{padding-left:0;padding-right:0}

/* ── 常规档（≥300px，默认停靠 320px）：基线已覆盖，只补列表高度 ── */
@container dbg-rail (min-width:300px){
  .dbg-rail-list{max-height:min(46vh,320px)}
}

/* ── 中档（≥460px，拖宽后的停靠栏 / 中等浮动窗）──
   纵向留白保持 12/18（与常规档一致），只放大横向与内部间距：档位切换时
   内容不该上下"抽动"，那是比宽度跳变更刺眼的抖动。 */
@container dbg-rail (min-width:460px){
  .dbg-rail-body{padding:12px 16px 18px;gap:12px}
  .dbg-rail-inner{gap:12px}
  .dbg-rail{font-size:13px}
  .dbg-rail .dbg-card{padding:14px 16px;border-radius:14px}
  .dbg-rail .dbg-card h3{font-size:13px}
  .dbg-rail .dbg-stat b{font-size:21px}
  .dbg-rail .dbg-stat span{font-size:12px;line-height:16px}
  .dbg-rail .dbg-stats{gap:22px}
  .dbg-rail-item{padding:6px 8px}
  .dbg-rail-item-name{font-size:13px;line-height:18px}
  .dbg-rail-item-sub{font-size:11px;line-height:15px}
  .dbg-rail-list{max-height:min(48vh,360px)}
  /* 空间够了：按钮不必再铺满整行（极窄档那条 width:100% 不在此档生效） */
  .dbg-rail-foot .dbg-btn,.dbg-rail .dbg-actions .dbg-btn{width:auto}
}

/* ── 宽档（≥620px，全屏右栏 / 大浮动窗）──
   两个约束：内容不拉满（一行 900px 读起来很累），只有**长清单**才双栏。 */
@container dbg-rail (min-width:620px){
  .dbg-rail-body{padding:12px 20px 18px;gap:14px}
  /* 内容跟着居中的最大宽度走；否则 Row 的 space-between 会把 label 和值
     拉到两端、中间空出一大片。 */
  .dbg-rail-inner{max-width:760px;width:100%;margin:0 auto;display:flex;flex-direction:column;gap:14px}
  /* 只有模型勾选清单值得双栏（几十项，一列太长）。账号 / 凭据通常 2–5 行，
     双栏只会把「名字」和「切换按钮」分到两块、读起来要来回扫。 */
  .dbg-rail-list.is-grid{
    display:grid;
    grid-template-columns:repeat(2,minmax(0,1fr));
    column-gap:10px;
    max-height:min(50vh,420px);
  }
  .dbg-rail .dbg-segmented-wrap{width:auto;max-width:420px;min-width:280px}
  .dbg-rail .dbg-segmented{width:100%}
  .dbg-rail .dbg-dropdown,.dbg-rail .dbg-input{max-width:420px}
  .dbg-rail-head{gap:10px}
  .dbg-rail-title{font-size:14px}
  .dbg-rail .dbg-dropdown-menu{min-width:0;width:100%;max-width:420px}
  /*
   * 宽档里 Row 的 space-between 会把 label 与值拉到卡片两端 —— 中间空出
   * 一大片，「当前默认」和它的值看着像两件不相关的东西。这里改成一组靠左，
   * 值与标签之间用固定间距，读起来仍是一句话。
   */
  .dbg-rail .dbg-row{justify-content:flex-start}
  .dbg-rail .dbg-value{flex:0 1 auto;text-align:left;margin-left:2px}
  .dbg-rail .dbg-row .dbg-value{max-width:100%}
  /* 搜索框跟随卡片宽度（清单是双栏，框只有半宽会显得断掉） */
  .dbg-rail .dbg-input{max-width:none}
}

/* ── 极窄档（<300px，拖到最窄 / 小窗浮动）──
   只做减法：收横向留白、控件铺满、副标题与说明让位给主值。
   **纵向留白不动**（仍是 12/18）—— 窄档最不该丢的正是上下呼吸空间。 */
@container dbg-rail (max-width:299px){
  .dbg-rail-body{padding:12px 8px 18px;gap:8px}
  .dbg-rail-inner{gap:8px}
  .dbg-rail{font-size:12px}
  .dbg-rail .dbg-card{padding:10px;border-radius:10px}
  .dbg-rail .dbg-card h3{margin:0 0 8px}
  .dbg-rail-head{gap:6px}
  .dbg-rail-title{font-size:12.5px}
  /* 按钮排两列：一列四个按钮在 240px 下要吃掉 4 行高度，
     两列两行就够，且每个仍有 ~100px 宽、点得到。 */
  .dbg-rail .dbg-actions,.dbg-rail-foot{gap:5px}
  .dbg-rail-foot .dbg-btn,.dbg-rail .dbg-actions .dbg-btn{
    flex:1 1 calc(50% - 5px);width:auto;min-width:0;text-align:center;
  }
  /* 单个按钮（比如「刷新」）独占一行时仍铺满，别缩成一个小方块 */
  .dbg-rail-foot .dbg-btn:only-child{flex:1 1 100%}
  /* Row 改成上下两行：label 与值并排时，值只剩几个字符宽 */
  .dbg-rail .dbg-row{flex-direction:column;align-items:flex-start;gap:2px;min-height:0;padding:5px 0}
  .dbg-rail .dbg-value{text-align:left;width:100%}
  .dbg-rail .dbg-label{white-space:normal}
  .dbg-rail .dbg-stats{gap:12px;margin:6px 0 8px}
  .dbg-rail .dbg-stat{min-width:0;flex:1 1 40%}
  .dbg-rail .dbg-stat b{font-size:17px}
  /* 副标题（模型 id / 域名 / 有效期）在最窄档只剩三个省略号，让位 */
  .dbg-rail-item-sub{display:none}
  .dbg-rail-item{padding:6px;gap:6px}
  .dbg-rail-item-name{font-size:12px}
  .dbg-rail-item-side{gap:4px}
  .dbg-rail-item-side .dbg-pill{font-size:10.5px;padding:1px 6px}
  .dbg-rail-list{max-height:min(44vh,260px);margin:0 -2px;padding:1px 2px}
  .dbg-rail .dbg-pill{font-size:10.5px;padding:1px 6px}
  .dbg-rail .dbg-segmented-item{padding:4px;font-size:11.5px}
  .dbg-rail .dbg-dropdown-trigger,.dbg-rail .dbg-input,.dbg-rail .dbg-select{min-height:28px;font-size:11.5px}
  .dbg-rail .dbg-alert,.dbg-rail .dbg-note{font-size:11px;line-height:16px}
  .dbg-rail-empty{padding:10px 2px;font-size:11px}
  .dbg-rail-cardmeta{display:none}
}

/* ═════════════ 高度档位（右栏也可以被拖矮 / 半屏 / 浮动小窗）═════════════
 *
 * 宽度分档解决"横向挤"，高度不够是另一类故障：清单把下面的按钮挤出可视区，
 * 用户以为"没有保存按钮"。实测过（320px 高、5 个按钮）只有 1 个能滚到 ——
 * 这就是这一档必须存在的理由。三档与 JS 的 RAIL_HEIGHT_TIERS 同值：
 *
 *   short   < 420px  主操作**永远在视口内**：卡片头让位、清单变矮、说明隐去
 *   normal  ≥ 420px  默认
 *   tall    ≥ 720px  清单放长，一次看更多
 *
 * ## 矮面板的关键做法：让页面自己排成"头 / 可滚 / 操作"三段
 *
 * 只把清单压矮是不够的 —— 摘要 + 统计 + 说明叠起来仍然会把操作推出去。所以
 * 短档把操作条做成粘性：滚动时贴在容器底部，正常高度下仍在卡片原位。
 */
@container dbg-rail (max-height:419px){
  /* 矮面板：先把纵向留白收紧（横向不动），再压清单 */
  .dbg-rail-body{padding:8px 12px 12px;gap:6px}
  .dbg-rail-inner{gap:6px}
  .dbg-rail .dbg-card{padding:9px 10px;border-radius:10px}
  .dbg-rail .dbg-card h3{margin:0 0 6px}
  .dbg-rail .dbg-stats{margin:4px 0 6px;gap:12px}
  .dbg-rail .dbg-stat b{font-size:16px}
  .dbg-rail .dbg-row{min-height:0;padding:4px 0}
  .dbg-rail .dbg-note{margin:4px 0 0}
  /* 清单是吃掉高度的大头：给它一个随容器收缩的上限 */
  .dbg-rail-list{max-height:min(34%, 160px)}
  .dbg-rail-empty{padding:8px 4px}
}
@container dbg-rail (min-height:720px){
  /* 高面板：清单可以长一些，一次看更多；卡片间距也舒展一点 */
  .dbg-rail-list{max-height:min(52vh,460px)}
  .dbg-rail .dbg-card+.dbg-card{margin-top:2px}
}

/* 矮 + 窄同时成立时（小浮动窗），按钮两列的规则已经够用，这里只补一条：
   标题行让位给页签 —— 否则两行头把本就不高的可视区吃掉一截。 */
@container dbg-rail (max-height:340px){
  .dbg-rail-head{display:none}
}
`

// 这个片段只做一件事：告诉构建脚本"CSS 插在这里"。
// 构建时会把 src/panel.css 原样嵌成 `const CSS = \`…\``（见 build-client.mjs）。

  // ═══════════════════ src/10-net.js ═══════════════════

// ───────────────────────── 取数层 ─────────────────────────
//
// 两条路，跟插件原来的做法一致：
//   1) `/doubao-gateway/api/*` —— 宿主 webServer 的同源路由（DSH 页面里首选）；
//   2) `http://127.0.0.1:7866/api/*` —— 兜底独立端口（预览页 / 命令行 / 桌面端 fetch 桥挡掉同源时）。
// 同源失败才回落，且回落成功后记住这条"当前可用基址"，后面都走它（免得每次都先失败一次）。

let ACTIVE_BASE = ''

function requestSignal(ms) {
  const timeout = Number(ms) || 20000
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(timeout)
    }
  } catch (e) { /* 老浏览器没有 AbortSignal.timeout */ }
  try {
    if (typeof AbortController === 'function') {
      const ac = new AbortController()
      setTimeout(() => { try { ac.abort() } catch (e) { /* ignore */ } }, timeout)
      return ac.signal
    }
  } catch (e) { /* ignore */ }
  return undefined
}

async function readJson(response) {
  const text = await response.text()
  if (!text) return { body: null, text: '' }
  try {
    return { body: JSON.parse(text), text }
  } catch (e) {
    return { body: null, text }
  }
}

/**
 * 发一次请求。返回 `{ ok, status, body, text, error }`。
 *
 * 注意 `ok` 的语义：**HTTP 通了且业务没报错**。宿主路由在失败时会用 200 + `{ok:false}`
 * 回（它自己已经处理过上游异常），所以业务失败也要落进 `ok:false`，否则按钮会把
 * "没成功"当"成功"报给用户。
 */
async function fetchJson(path, init) {
  const options = Object.assign({ cache: 'no-store' }, init || {})
  if (!options.signal) options.signal = requestSignal()
  if (options.body && !options.headers) options.headers = { 'content-type': 'application/json' }
  const bases = ACTIVE_BASE ? [ACTIVE_BASE] : [ROUTE, FALLBACK]
  let lastError = ''
  for (const base of bases) {
    const url = base + path
    let response
    try {
      response = await fetch(url, options)
    } catch (error) {
      lastError = (error && error.message) ? error.message : String(error)
      continue
    }
    const { body, text } = await readJson(response)
    if (base !== ROUTE) ACTIVE_BASE = base
    if (!response.ok) {
      const message = (body && (body.error || body.message)) || text || `HTTP ${response.status}`
      return { ok: false, status: response.status, body, text, error: String(message).slice(0, 400) }
    }
    if (body && body.ok === false) {
      return { ok: false, status: response.status, body, text, error: String(body.error || body.message || '上游返回失败').slice(0, 400) }
    }
    return { ok: true, status: response.status, body, text, error: '' }
  }
  return { ok: false, status: 0, body: null, text: '', error: lastError || '请求没有发出去' }
}

/** 读：失败时抛错（调用方要自己 catch 才能给出可行动提示）。 */
async function getJson(path, init) {
  const out = await fetchJson(path, Object.assign({ method: 'GET' }, init || {}))
  if (!out.ok) throw new Error(out.error || '读取失败')
  return out.body
}
/** 写：同 getJson。 */
async function postJson(path, payload, init) {
  const out = await fetchJson(path, Object.assign({ method: 'POST', body: JSON.stringify(payload || {}) }, init || {}))
  if (!out.ok) throw new Error(out.error || '操作失败')
  return out.body
}

/**
 * 面板的通用取数钩子。
 *
 * 语义照 workbuddy 面板的 `useJson`：
 *   - `data` 是**上一次成功**的值（失败时不清空：宁可显示旧数据 + 错误条，也不要突然空白）；
 *   - `status` 保留 HTTP 状态码，调用方据此区分 404（宿主旧构建）/ 503（网关没起）/ 0（网络）；
 *   - `reload()` 手动重取；`opts.intervalMs` 给了就轮询（页面不可见时自动停，见
 *     `document.visibilityState` —— 后台标签页里每 30 秒打一次网关毫无意义）。
 */
function useJson(path, opts) {
  const options = opts || {}
  const [state, setState] = useState({ data: options.initial === undefined ? null : options.initial, error: '', status: 0, loading: true, at: 0 })
  const aliveRef = useRef(true)
  const seqRef = useRef(0)

  const load = useCallback(async () => {
    if (!path || options.enabled === false) return null
    const seq = ++seqRef.current
    setState((prev) => ({ ...prev, loading: true }))
    const out = await fetchJson(path, { method: 'GET' })
    if (!aliveRef.current || seq !== seqRef.current) return null
    if (out.ok) {
      setState({ data: out.body, error: '', status: out.status, loading: false, at: Date.now() })
      return out.body
    }
    setState((prev) => ({ ...prev, error: out.error, status: out.status, loading: false, at: Date.now() }))
    return null
  }, [path, options.enabled])

  useEffect(() => {
    aliveRef.current = true
    void load()
    return () => { aliveRef.current = false }
  }, [load])

  useEffect(() => {
    const interval = Number(options.intervalMs) || 0
    if (!interval || !path || options.enabled === false) return undefined
    if (typeof setInterval !== 'function') return undefined
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState && document.visibilityState !== 'visible') return
      void load()
    }, interval)
    if (timer && typeof timer.unref === 'function') timer.unref()
    return () => clearInterval(timer)
  }, [load, options.intervalMs, options.enabled, path])

  /** 直接接管一份"刚拿到的"数据（写操作回填的 `body.state` 走这条，不必等轮询）。 */
  const setData = useCallback((next) => {
    if (!aliveRef.current) return
    seqRef.current += 1 // 让还在飞的旧请求不要覆盖刚写进来的值
    setState((prev) => ({ ...prev, data: next, error: '', loading: false, at: Date.now() }))
  }, [])

  return { data: state.data, error: state.error, status: state.status, loading: state.loading, at: state.at, reload: load, setData }
}

  // ═══════════════════ src/20-actions.js ═══════════════════

// ───────────────────────── 动作层（写操作都在这儿） ─────────────────────────
//
// 面板上每一个按钮最终都落到这里的一个函数：路径、入参、成功口径全部集中，
// 分区组件只管"点了调谁、成功后怎么显示"。
//
// 一条约定贯穿全文件：**写操作只在网关实测通过后才算成功**。宿主路由大多会把
// 最新的 `/api/state` 一起回（`body.state`），拿到就立刻 adopt 进页面 —— 这样
// "按钮点了 → 卡片立刻变" 与 "值真的来自网关" 两件事同时成立，不会有中间那种
// 「先乐观改成已签到、两秒后又弹回去」的假成功。

/** 给动作结果统一成 `{ ok, error, body }`：调用方只需要看这两个字段。 */
function actionOutcome(body, fallbackError) {
  if (!body) return { ok: false, error: fallbackError || '上游没有返回内容', body: null }
  if (body.ok === false) return { ok: false, error: body.error || body.message || fallbackError || '操作失败', body }
  return { ok: true, error: '', body }
}

/* ── 电源 ── */
async function apiPower(action) {
  const body = await postJson('/api/power', { action })
  const out = actionOutcome(body, '网关没有响应')
  // start/stop 的 result 里就带 ok；再叠一层"实测 readyz 才算成功"的语义由宿主保证。
  return Object.assign(out, { power: body && body.power, state: body && body.state })
}
/* ── 路由开关 ── */
async function apiRouting(off) {
  const body = await postJson('/api/routing', { off: !!off })
  return Object.assign(actionOutcome(body, '路由切换失败'), { state: body })
}
/* ── 签到 ── */
async function apiCheckin(ids, opts) {
  const options = opts || {}
  const body = await postJson('/api/checkin', { ids: ids || [], claim: options.claim !== false })
  const out = actionOutcome(body, '签到失败')
  return Object.assign(out, { summary: body && body.summary, rows: body && body.rows, state: body && body.state })
}
/* ── 测活 ── */
async function apiLiveness(id, model) {
  const body = await postJson('/api/liveness', { id, model })
  return Object.assign(actionOutcome(body, '测活失败'), { result: body && body.result, state: body && body.state })
}
/* ── 额度 ── */
async function apiQuota(id) {
  const body = await postJson('/api/quota', { id })
  return Object.assign(actionOutcome(body, '额度刷新失败'), { quota: body, state: body && body.state })
}
/* ── 任务 ── */
async function apiTasks(id) {
  const body = await postJson('/api/tasks', { id })
  return Object.assign(actionOutcome(body, '任务读取失败'), { tasks: body })
}
/* ── 账号详情 ── */
async function apiDetail(id) {
  const body = await postJson('/api/detail', { id })
  return Object.assign(actionOutcome(body, '详情读取失败'), { detail: body })
}
/* ── 改名 ── */
async function apiRename(id, name) {
  const body = await postJson('/api/rename', { id, name })
  return Object.assign(actionOutcome(body, '改名失败'), { state: body && body.state })
}
/* ── 账号动作（暂停 / 恢复 / 停派发 / 恢复派发 / 优先级 / 分组 / 屏蔽模型）── */
async function apiAccount(ids, action, extra) {
  const body = await postJson('/api/account', Object.assign({ ids: ids || [], action }, extra || {}))
  const out = actionOutcome(body, '账号动作失败')
  return Object.assign(out, { result: body && body.result, state: body && body.state })
}
/* ── 巡检（保活 / 活动 / 旅行巡检 / 全部测活）── */
async function apiOps(action) {
  const body = await postJson('/api/ops', { action })
  return Object.assign(actionOutcome(body, '巡检失败'), { rows: body && body.rows, summary: body && body.summary, state: body && body.state })
}
/* ── 排程（自动签到 / 保活 / 额度刷新）── */
async function apiSchedule(patch) {
  const body = await postJson('/api/schedule', patch || {})
  const out = actionOutcome(body, '排程保存失败')
  return Object.assign(out, { schedule: body && body.schedule, restartRequired: body && body.restartRequired, state: body && body.state })
}
/* ── 启动签到校验 ── */
async function apiStartup(force) {
  const body = await postJson('/api/startup', { force: force !== false, reason: 'manual' })
  return Object.assign(actionOutcome(body, '启动签到失败'), { record: body, state: body && body.state })
}
/* ── 日志 ── */
async function apiLogs(filter) {
  const f = filter || {}
  const qs = new URLSearchParams()
  if (f.lines) qs.set('lines', String(f.lines))
  if (f.level) qs.set('level', String(f.level))
  if (f.channel) qs.set('channel', String(f.channel))
  if (f.q) qs.set('q', String(f.q))
  const path = '/api/logs' + (String(qs).length ? '?' + String(qs) : '')
  const body = await getJson(path)
  return actionOutcome(body, '日志读取失败')
}
/* ── 观测（密钥 / 签到流水 / 最近日志）── */
async function apiInsights() {
  const body = await getJson('/api/insights')
  return actionOutcome(body, '观测读取失败')
}

/**
 * 面板的状态容器。
 *
 * 三件事集中在这一个钩子里，分区组件不各自维护：
 *   1. **状态与电源**：`/api/state` 15 秒、`/api/power` 12 秒轮询；写操作回来的
 *      `body.state` 立刻 adopt（`adopt`），不必等下一轮。
 *   2. **忙碌位**：`busy` 是"当前正在跑哪个动作"的字符串（`checkin:<id>`、
 *      `ops:liveness`…），按钮据此显示"签到中…"并禁用 —— 用布尔量的话，
 *      两个号同时点签到会互相把对方的按钮锁上。
 *   3. **提示条**：`notice` 一条内联 Alert（成功/失败），带 4 秒自动消退；
 *      失败不自动消退（用户的习惯是"再读一遍错误"）。
 */
function useGatewayStore() {
  const state = useJson('/api/state', { intervalMs: 15000 })
  const power = useJson('/api/power', { intervalMs: 12000 })
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState({ text: '', bad: false })

  const pushNotice = useCallback((text, bad) => {
    setNotice({ text: String(text || ''), bad: !!bad })
    if (bad) return
    if (typeof setTimeout !== 'function') return
    const timer = setTimeout(() => setNotice({ text: '', bad: false }), 4000)
    if (timer && typeof timer.unref === 'function') timer.unref()
  }, [])

  const adopt = useCallback((next) => {
    if (next && typeof state.setData === 'function' && next.accounts) state.setData(next)
  }, [state])

  const refresh = useCallback(async () => {
    await Promise.all([state.reload(), power.reload()])
  }, [state, power])

  /**
   * 跑一个写动作。`key` 是忙碌位标签，`fn` 拿到的是动作函数本身。
   * 统一的收尾：adopt 状态、提示结果、清忙碌位 —— 分区里只写"成功后的文案"。
   */
  const run = useCallback(async (key, fn, texts) => {
    if (busy) return { ok: false, error: '另一个动作还在跑', skipped: true }
    setBusy(key)
    try {
      const out = await fn()
      const label = texts && typeof texts === 'object' ? texts : {}
      if (out && out.state && out.state.accounts) adopt(out.state)
      if (!out || out.ok === false) {
        pushNotice((label.fail || '操作失败') + (out && out.error ? '：' + out.error : ''), true)
        return out || { ok: false }
      }
      const okText = typeof label.ok === 'function' ? label.ok(out) : (label.ok || '已完成')
      if (okText) pushNotice(okText, false)
      if (label.after) label.after(out)
      return out
    } catch (error) {
      pushNotice((texts && texts.fail ? texts.fail : '操作失败') + '：' + ((error && error.message) || String(error)), true)
      return { ok: false, error: (error && error.message) || String(error) }
    } finally {
      setBusy('')
    }
  }, [busy, adopt, pushNotice])

  return {
    state, power, busy, notice, pushNotice, adopt, run, refresh,
    get running() {
      // 以 /api/power 为准：网关进程在不在，是这张面板所有数据的前提。
      return !!(power.data && power.data.running)
    },
  }
}

  // ═══════════════════ src/30-ui.js ═══════════════════

// ───────────────────────── 基础组件 ─────────────────────────
//
// 全部按 src/panel.css 里的类写到"结构对得上"为止：类名就是契约，行高/圆角/阴影全在
// CSS 里，组件只负责 DOM 结构与状态，不内联样式（内联样式会和容器查询档位打架）。
//
// 这一层与 dsh-plugin-workbuddy 面板的同名组件一一对应：Card / Row / Pill / Btn /
// Alert / Note / Segmented / Tabs / Table / Metric / Badge / Meter / Stats / Loading。

/** 卡片：面板里所有内容的唯一容器（.dbg-card + h3 标题 + 内边距 18/20）。 */
function Card(props) {
  return h('div', { className: cls2('dbg-card', props.className) },
    props.title ? h('h3', null, props.title) : null,
    props.actions ? h('div', { className: 'dbg-actions' }, props.actions) : null,
    props.children)
}

/** 统一的"正在加载"占位（首帧闪空表格会被当成坏了）。 */
function Loading(props) {
  return h('div', { className: 'dbg-loading' },
    h('span', { className: 'dbg-spinner' }),
    h('span', null, (props && props.text) || '正在读取…'))
}

/** 空态：一句话 + 可选动作。 */
function Empty(props) {
  return h('div', { className: 'dbg-loading', style: { color: 'var(--dsw-alias-label-tertiary)' } },
    h('span', { className: 'dbg-dot' }),
    h('span', null, props.text || '暂无内容'),
    props.action ? h('span', { style: { marginInlineStart: 'auto' } }, props.action) : null)
}

/** 一行 label …… value。值允许是节点（按钮、药丸、进度条）。 */
function Row(props) {
  return h('div', { className: 'dbg-row' },
    h('span', { className: 'dbg-label' }, props.label),
    h('span', { className: 'dbg-value', ...(props.align ? { style: { textAlign: props.align } } : {}) }, props.children))
}

/**
 * 「需要你动手」的一条待办：文案可能很长，所以不能复用 Row（Row 的 space-between
 * 会把右侧按钮挤出卡片边界 —— 参考件踩过，实拍里按钮被裁掉一半）。
 */
function AlertRow(props) {
  return h('div', { className: 'dbg-alert-row' },
    h('div', { className: 'dbg-alert-text' }, props.text),
    props.action ? h('div', { className: 'dbg-alert-action' }, props.action) : null)
}

/** 药丸：状态点 + 文案，永不换行。tone = ok / warn / bad / '' */
function Pill(props) {
  return h('span', { className: cls2('dbg-pill', props.className), ...(props.title ? { title: props.title } : {}) },
    props.dot === false ? null : h('span', { className: cls2('dbg-dot', props.tone) }),
    props.text !== undefined ? props.text : props.children)
}

function Badge(props) {
  return h('span', { className: cls2('dbg-badge', props.tone), title: props.title }, props.children)
}

function Btn(props) {
  return h('button', {
    // 对话页的 hero / header 可能被宿主包在 form 里：没有 type 的按钮默认 submit。
    type: 'button',
    className: cls2('dbg-btn', props.primary ? 'primary' : null, props.className),
    disabled: !!props.disabled,
    onClick: props.onClick,
    title: props.title,
    'aria-label': props['aria-label'],
    'aria-pressed': props['aria-pressed'],
    'aria-expanded': props['aria-expanded'],
  }, props.children)
}

function Alert(props) {
  return h('p', {
    className: cls2('dbg-alert', props.bad ? 'bad' : null),
    role: props.bad ? 'alert' : 'status',
    'aria-live': props.bad ? 'assertive' : 'polite',
  }, props.children)
}

function Note(props) {
  return h('p', { className: cls2('dbg-note', props.className) }, props.children)
}

function SectionTitle(props) {
  return h('div', { className: 'dbg-section-title' }, props.children)
}

function Actions(props) {
  return h('div', { className: cls2('dbg-actions', props.split ? 'split' : null) },
    props.left ? h('div', { className: 'dbg-actions-group' }, props.left) : null,
    props.children,
    props.right ? h('div', { className: 'dbg-actions-group' }, props.right) : null)
}

/** 大号读数 + 小字说明。几个并排回答"整体怎么样"，明细才逐行展开。 */
function Stats(props) {
  return h('div', { className: 'dbg-stats' }, (props.items || []).map((item, index) =>
    h('div', { className: 'dbg-stat', key: item.key || index },
      h('b', { ...(item.tone === 'bad' ? { style: { color: 'light-dark(#dc2626,#f87171)' } } : item.tone === 'warn' ? { style: { color: 'light-dark(#a15c00,#e8a33d)' } } : {}) }, item.value),
      h('span', null, item.label))))
}

/** 进度条：value/max 都给不出比例时退化成 0 宽的条，不显示假进度。 */
/**
 * 进度条。
 *
 * 参考件（workbuddy 面板）的同类组件没有 ole="progressbar" / ria-valuenow，
 * 读屏读到的是一个空 div。复刻时补上：语义、可见数值、标题三者都给。
 */
function Meter(props) {
  const pct = fmtPct(props.value, props.max)
  return h('div', {
    className: 'dbg-meter',
    role: 'progressbar',
    'aria-valuemin': 0,
    'aria-valuemax': 100,
    'aria-valuenow': pct == null ? 0 : pct,
    'aria-label': props.title || undefined,
    title: props.title || undefined,
  }, h('i', { style: { width: (pct == null ? 0 : pct) + '%' } }))
}

function Metric(props) {
  return h('div', { className: cls2('dbg-metric', props.tone) },
    h('span', null, props.label),
    h('b', null, props.value))
}

function Table(props) {
  return h('div', { className: 'dbg-scroll' },
    h('table', { className: cls2('dbg-table', props.className) },
      props.head ? h('thead', null, h('tr', null, props.head.map((cell, index) =>
        h('th', { key: index, className: typeof cell === 'object' && cell ? cell.className : undefined }, typeof cell === 'object' && cell ? cell.text : cell)))) : null,
      h('tbody', null, props.children)))
}

function Input(props) {
  return h('input', {
    type: props.type || 'text',
    className: cls2('dbg-input', props.className),
    value: props.value == null ? '' : props.value,
    placeholder: props.placeholder,
    disabled: props.disabled,
    spellCheck: false,
    style: props.style,
    'aria-label': props['aria-label'],
    onChange: (e) => { if (props.onChange) props.onChange(e.target.value, e) },
    onKeyDown: props.onKeyDown,
  })
}

function Select(props) {
  return h('select', {
    className: cls2('dbg-select', props.className),
    value: props.value == null ? '' : String(props.value),
    disabled: props.disabled,
    'aria-label': props['aria-label'],
    onChange: (e) => { if (props.onChange) props.onChange(e.target.value, e) },
  }, (props.options || []).map((opt) =>
    h('option', { key: String(opt.value), value: String(opt.value) }, opt.label == null ? String(opt.value) : opt.label)))
}

function Textarea(props) {
  return h('textarea', {
    className: cls2('dbg-textarea', props.className),
    value: props.value == null ? '' : props.value,
    placeholder: props.placeholder,
    disabled: props.disabled,
    rows: props.rows || 3,
    style: props.style,
    'aria-label': props['aria-label'],
    onChange: (e) => { if (props.onChange) props.onChange(e.target.value, e) },
    onKeyDown: props.onKeyDown,
  })
}

/**
 * 量一下"当前选中项"的几何，把指示框挪过去。
 *
 * 为什么不用纯 CSS：指示框要**滑过去**（transition left/top/width），纯 CSS 只能靠
 * 兄弟选择器猜位置。参考件两个地方都踩过同一个坑 —— 选项文字宽度变了（切语言 /
 * 数据刷新后数字变长）而 value 没变，effect 不重跑，指示框就停在旧宽度上。所以这里
 * 同时监听 resize 与 ResizeObserver，并且扫描自身容器的尺寸变化。
 */
function useIndicator(deps) {
  const containerRef = useRef(null)
  const [style, setStyle] = useState({ opacity: 0 })
  useEffect(() => {
    if (!containerRef.current || typeof window === 'undefined') return undefined
    const update = () => {
      const root = containerRef.current
      if (!root) return
      const active = root.querySelector('.on')
      if (!active) { setStyle({ opacity: 0 }); return }
      setStyle({
        left: active.offsetLeft + 'px',
        top: active.offsetTop + 'px',
        width: active.offsetWidth + 'px',
        height: active.offsetHeight + 'px',
        opacity: 1,
      })
    }
    update()
    const timer = setTimeout(update, 30)
    window.addEventListener('resize', update)
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    if (ro) ro.observe(containerRef.current)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', update)
      if (ro) ro.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps || [])
  return { containerRef, style }
}

/** 分段胶囊选择器（等比原生 select 好用，同时同步渲染一个隐藏 select 兼容自动化）。 */
function Segmented(props) {
  const options = props.options || []
  const selectRef = useRef(null)
  const { containerRef, style } = useIndicator([props.value, options.map((o) => o.label).join('|')])
  return h('div', { className: cls2('dbg-segmented-wrap', props.className) },
    h('select', {
      ref: selectRef,
      className: 'dbg-select dbg-hidden-select',
      value: String(props.value),
      'aria-label': props.ariaLabel,
      onChange: (e) => { if (props.onChange) props.onChange(e) },
    }, options.map((opt) => h('option', { key: String(opt.value), value: String(opt.value) }, opt.label))),
    h('div', { ref: containerRef, className: cls2('dbg-segmented', style.opacity ? 'has-indicator' : null), role: 'radiogroup', 'aria-label': props.ariaLabel },
      style.opacity ? h('div', { className: 'dbg-segmented-indicator', style }) : null,
      options.map((opt) => h('button', {
        type: 'button',
        key: String(opt.value),
        className: cls2('dbg-segmented-item', String(opt.value) === String(props.value) ? 'on' : null),
        onClick: () => {
          if (selectRef.current) selectRef.current.value = String(opt.value)
          if (props.onChange) props.onChange({ target: { value: opt.value } })
        },
      }, opt.label))))
}

/** 顶部标签栏（比分段控件更"页级"）：下划线指示条 + 页切换动画）。 */
function Tabs(props) {
  const options = props.options || []
  const { containerRef, style } = useIndicator([props.value, options.map((o) => o.label).join('|')])
  return h('div', { ref: containerRef, className: cls2('dbg-tabs', style.opacity ? 'has-indicator' : null), role: 'tablist' },
    style.opacity ? h('div', { className: 'dbg-tab-indicator', style }) : null,
    options.map((opt) => h('button', {
      type: 'button',
      key: String(opt.value),
      role: 'tab',
      'aria-selected': String(opt.value) === String(props.value) ? 'true' : 'false',
      className: cls2('dbg-tab', String(opt.value) === String(props.value) ? 'on' : null),
      onClick: () => { if (props.onChange) props.onChange(opt.value) },
    }, opt.label, opt.count ? h('span', { className: 'dbg-badge' }, String(opt.count)) : null)))
}

/** 圆角悬浮下拉（长列表用；原生 select 在 Windows 是直角菜单，风格割裂）。 */
function Dropdown(props) {
  const options = props.options || []
  const [open, setOpen] = useState(false)
  const [dropUp, setDropUp] = useState(false)
  const wrapRef = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDocDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKey)
    const rect = wrapRef.current ? wrapRef.current.getBoundingClientRect() : null
    if (rect && typeof window !== 'undefined' && rect.bottom + 260 > window.innerHeight) setDropUp(true)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  const current = options.find((opt) => String(opt.value) === String(props.value))
  return h('div', { ref: wrapRef, className: cls2('dbg-dropdown', open ? 'open' : null, dropUp ? 'drop-up' : null) },
    h('button', {
      type: 'button',
      className: 'dbg-dropdown-trigger',
      disabled: props.disabled,
      'aria-haspopup': 'listbox',
      'aria-expanded': open ? 'true' : 'false',
      onClick: () => setOpen((v) => !v),
    }, h('span', null, current ? current.label : (props.placeholder || '请选择')), h('span', { className: 'dbg-dropdown-arrow' }, '▾')),
    open ? h('div', { className: 'dbg-dropdown-menu', role: 'listbox' }, options.map((opt) =>
      h('button', {
        type: 'button',
        key: String(opt.value),
        role: 'option',
        'aria-selected': String(opt.value) === String(props.value) ? 'true' : 'false',
        className: cls2('dbg-dropdown-item', String(opt.value) === String(props.value) ? 'on' : null),
        onClick: () => {
          setOpen(false)
          if (props.onChange) props.onChange(opt.value)
        },
      }, opt.label, opt.hint ? h('span', { className: 'dbg-note', style: { margin: 0 } }, opt.hint) : null))) : null)
}

/** 复制按钮：点了给一次可见反馈（右栏 / 卡片里都在用）。 */
function CopyBtn(props) {
  const [done, setDone] = useState('')
  return h(Btn, {
    title: props.title || '复制',
    onClick: async () => {
      try {
        await copyText(props.text)
        setDone('已复制')
        if (props.onDone) props.onDone(true)
      } catch (error) {
        setDone('复制失败')
        if (props.onDone) props.onDone(false)
      }
      setTimeout(() => setDone(''), 1400)
    },
  }, done || props.label || '复制')
}

  // ═══════════════════ src/40-shell.js ═══════════════════

// ───────────────────────── 面板外壳 ─────────────────────────
//
// 结构照 `dsh-plugin-workbuddy` 的设置分区页：
//
//   .dbg-root
//     .dbg-head        标题 + 两行说明                 + 右侧状态药丸（运行中 / 路由）
//     Alert            错误（常驻，不自动消退）
//     Alert            动作结果（4 秒消退）
//     .dbg-tabs        页签（下划线/胶囊指示条跟着当前页滑）+ 键盘左右/Home/End
//     .dbg-tab-panel   当前页（key=tab，切页时整棵子树替换 → 入场动画重放）
//
// 三件"看起来无关紧要、但少了就不像"的事情：
//   1. 页签指示条要**量真实几何**（文字变长/换行都要重新量），不能靠 CSS 猜；
//   2. 切页要重放 160ms / 10px 的位移，且方向跟着"往左还是往右切"；
//   3. 面板根要读宿主的实际前景色来决定 color-scheme，否则暗色主题下
//      `light-dark()` 会按系统偏好而不是按 DSH 主题取值（用户会看到白底黑字）。

/** 页签 → 分区组件。函数声明会提升，所以这里可以放在分区文件之前。 */
function paneComponent(id) {
  switch (id) {
    case 'overview': return OverviewPane
    case 'accounts': return AccountsPane
    case 'checkin': return CheckinPane
    case 'usage': return UsagePane
    case 'models': return ModelsPane
    case 'keys': return KeysPane
    case 'logs': return LogsPane
    case 'diag': return DiagPane
    case 'chat': return ChatPane
    default: return OverviewPane
  }
}

/** 页签键盘导航：WAI-ARIA tabs 的常规行为（左右切、Home/End 跳首尾）。 */
function tabsKeyHandler(tabId, switchTab) {
  return (event) => {
    const index = PANES.findIndex((p) => p.id === tabId)
    if (index < 0) return
    let next = -1
    if (event.key === 'ArrowRight') next = (index + 1) % PANES.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + PANES.length) % PANES.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = PANES.length - 1
    if (next < 0) return
    event.preventDefault()
    switchTab(PANES[next].id)
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        try {
          const el = document.getElementById('dbg-tab-' + PANES[next].id)
          if (el) el.focus()
        } catch (e) { /* 卸载中 */ }
      })
    }
  }
}

function DoubaoGatewayPanel() {
  const g = useGatewayStore()
  const [tab, setTab] = useState('overview')
  const [prevTab, setPrevTab] = useState('overview')
  const rootRef = useRef(null)
  /*
   * 对话测试的模型 / 消息 / 参数由**外壳**持有。
   * 放在「对话」页里的话，去「账号」页看一眼再回来就全清空了 —— 参考件踩过这个坑，
   * 它把 chatModel / chatMessages / chatParams / chatInput / chatStreaming 全提到了容器。
   */
  const [chat, setChat] = useState({
    model: '',
    messages: [],
    input: '',
    maxTokens: '512',
    temperature: '',
    streaming: false,
    error: '',
  })

  const switchTab = useCallback((nextId) => {
    setTab((current) => {
      if (current === nextId) return current
      setPrevTab(current)
      return nextId
    })
  }, [])

  /* 根元素按宿主实际前景色定 color-scheme：`light-dark()` 才会跟 DSH 主题走。 */
  useEffect(() => {
    if (!rootRef.current || typeof window === 'undefined' || !window.getComputedStyle) return
    try {
      const host = rootRef.current.parentElement || rootRef.current
      const color = window.getComputedStyle(host).color || ''
      const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
      if (!m) return
      const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])
      rootRef.current.style.colorScheme = lum > 140 ? 'dark' : 'light'
    } catch (e) { /* 拿不到样式就交给系统偏好 */ }
  }, [])

  const data = g.state.data
  const power = g.power.data
  const running = !!(power && power.running)
  const gw = data && data.gateway ? data.gateway : null
  const routingOff = !!(gw && gw.routingOff)
  const accounts = (data && data.accounts) || []

  const tabIndex = PANES.findIndex((p) => p.id === tab)
  const prevIndex = PANES.findIndex((p) => p.id === prevTab)
  const slideDir = tabIndex >= prevIndex ? 'right' : 'left'

  /* ── 头部 ── */
  const head = h('div', { className: 'dbg-head' },
    h('div', null,
      h('h3', { className: 'dbg-title' }, '豆包网关'),
      // 两段分开传：一句说边界（谁是权威），一句说"两边同步"，别拼成一句话读不完。
      h('p', { className: 'dbg-sub' },
        '网关（DoubaoWork2API）是唯一权威：账号池、额度、签到、路由都在它那边；',
        '这一页只读它、写它也走它的面板接口 —— 两边看到的结果永远一致。')),
    h('div', { className: 'dbg-actions' },
      g.power.loading && !power
        ? h(Pill, { tone: '', text: '读取中…' })
        : running
          ? h(Pill, { tone: 'ok', text: '网关运行中' })
          : h(Pill, { tone: 'bad', text: '网关已关闭' }),
      running
        ? (routingOff ? h(Pill, { tone: 'warn', text: '路由已关闭' }) : h(Pill, { tone: 'ok', text: '路由在服务' }))
        : null,
      data && data.panelUrl
        ? h('a', {
          className: 'dbg-btn',
          href: data.panelUrl,
          target: '_blank',
          rel: 'noreferrer',
          style: { display: 'inline-flex', alignItems: 'center', textDecoration: 'none' },
          title: '打开网关自带的完整面板（表单型操作都在那边）',
        }, '完整面板 ↗')
        : null,
      h('button', {
        type: 'button',
        className: 'dbg-lang',
        title: '重新读取网关状态与电源',
        'aria-label': '刷新',
        onClick: () => { void g.refresh() },
      }, g.state.loading ? '…' : '⟳')))

  /* ── 未就绪时的统一说明（不占满整页，只在相应分区里出一句） ── */
  const notReady = g.state.status === 0 && g.state.error
    ? '宿主路由读不到（' + g.state.error + '）：确认 dsh 已加载本插件；宿主端改动要重启一次 DeepSeek。'
    : !running
      ? '网关进程没有在跑：到「概览」点「启动网关」。其余分区的数据都来自网关，先把它拉起来。'
      : !data
        ? '正在读取网关状态…'
        : ''

  return h('div', { className: 'dbg-root', ref: rootRef, 'data-build': BUILD },
    head,
    g.notice.text ? h(Alert, { bad: g.notice.bad }, g.notice.text) : null,
    g.state.error && g.state.data
      ? h(Alert, { bad: true }, '状态刷新失败（页面显示的是上一次的值）：' + g.state.error)
      : null,
    h('div', { className: 'dbg-tabs', role: 'tablist', 'aria-label': '豆包网关分区', onKeyDown: tabsKeyHandler(tab, switchTab) },
      PANES.map((pane) => h('button', {
        key: pane.id,
        id: 'dbg-tab-' + pane.id,
        type: 'button',
        role: 'tab',
        className: cls2('dbg-tab', tab === pane.id ? 'on' : null),
        'aria-selected': tab === pane.id ? 'true' : 'false',
        'aria-controls': 'dbg-panel-' + pane.id,
        tabIndex: tab === pane.id ? 0 : -1,
        onClick: () => switchTab(pane.id),
      },
        pane.glyph ? h('span', { 'aria-hidden': 'true', style: { marginInlineEnd: 6, opacity: 0.75 } }, pane.glyph) : null,
        pane.label,
        pane.id === 'accounts' && accounts.length
          ? h('span', { className: 'dbg-badge' }, String(accounts.length))
          : null))),
    h('div', {
      key: tab,
      id: 'dbg-panel-' + tab,
      role: 'tabpanel',
      'aria-labelledby': 'dbg-tab-' + tab,
      tabIndex: 0,
      className: 'dbg-tab-panel dbg-slide-' + slideDir,
    },
      notReady && tab !== 'overview' && tab !== 'diag'
        ? h(Card, null, h(Alert, null, notReady))
        : null,
      (() => {
        const Pane = paneComponent(tab)
        return h(Pane, {
          g,
          data,
          running,
          gw,
          accounts,
          notReady,
          chat,
          setChat,
          onOpenPanel: data && data.panelUrl ? () => { try { window.open(data.panelUrl, '_blank', 'noreferrer') } catch (e) { /* ignore */ } } : null,
        })
      })()))
}

  // ═══════════════════ src/45-panelcard.js ═══════════════════

// ───────────────────────── 设置页：控制卡 + 面板 iframe ─────────────────────────
//
// 这一套是照 `dsh-wb2api-panel`（WorkBuddy2API 的 DSH 插件）的设置页 1:1 复刻的：
//
//   ┌ 控制卡 ────────────────────────────────────────────────┐
//   │ 豆包网关  [运行中]  v1.16.0 · 已运行 1 小时 · 2 个账号  [开关] [重启] [刷新] [↗] │
//   └────────────────────────────────────────────────────────┘
//   ┌ 面板本体（iframe → 宿主反代 127.0.0.1:7867 → 网关自带面板 /panel/）┐
//
// 为什么用 iframe 而不是把面板重画一遍：网关自带的面板是它自己的 UI（侧栏 + 顶栏 + 10 个页），
// 重画只会得到"像但不一样"的东西。反代那侧已经把 `X-Frame-Options: DENY` 与
// `frame-ancestors` 剥掉、并把 api_key 注入进去 —— 所以嵌进来就是**已登录的原面板**，
// 一个像素都不差。
//
// 控制卡的动作走两条通道（先同源后直连）：
//   1. `/__doubaogw/*`：Dsh 宿主 webServer 上的同源路由，不跨端口、不需要 CORS；
//   2. `http://127.0.0.1:7867/__gateway/*`：同源路由没注册上（旧宿主）时的兜底。
// 密钥、进程、启动脚本全在宿主侧，网页侧一个字都不碰。

const PANEL_PROXY_BASE = 'http://127.0.0.1:7867'
const PANEL_URL = PANEL_PROXY_BASE + '/panel/#/accounts'
const CONTROL_SAME_ORIGIN = '/__doubaogw'
const CONTROL_DIRECT = PANEL_PROXY_BASE + '/__gateway'
const POLL_OK_MS = 15000
const POLL_RETRY_MS = 4000

const PANEL_CARD_CSS = `
.dgp-root{display:flex;flex-direction:column;gap:12px;width:100%;height:100%;min-height:420px;min-width:0;
  font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}

/* 控制卡：一整张浅卡片，信息一行、进度一行 */
.dgp-card{flex:none;display:flex;flex-direction:column;gap:6px;padding:12px 14px 11px;
  border:.5px solid var(--dsw-alias-border-l3);border-radius:14px;background:var(--dsw-alias-bg-layer-2)}
.dgp-row{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:nowrap}
.dgp-title{flex:none;font-size:14px;font-weight:600;letter-spacing:.1px;white-space:nowrap}
.dgp-pill{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 8px;border-radius:999px;font-size:12px;
  font-weight:500;line-height:18px;white-space:nowrap;flex:none;border:.5px solid transparent}
.dgp-pill[data-tone="on"]{color:#15803d;background:rgba(34,197,94,.12);border-color:rgba(34,197,94,.32)}
.dgp-pill[data-tone="warn"]{color:#b45309;background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.32)}
.dgp-pill[data-tone="off"]{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-3,rgba(0,0,0,.05));
  border-color:var(--dsw-alias-border-l3)}
.dgp-pill[data-tone="bad"]{color:#c93b3b;background:rgba(224,85,85,.12);border-color:rgba(224,85,85,.32)}
.dgp-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none;opacity:.9}
.dgp-pill[data-tone="on"] .dgp-dot{background:#22c55e}
.dgp-meta{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  color:var(--dsw-alias-label-tertiary);font-size:12px}
.dgp-spacer{flex:1}

/* 开关：关是中性灰，开是绿色（和面板里的绿灯一致） */
.dgp-switch{position:relative;flex:none;box-sizing:border-box;width:40px;height:22px;padding:0;border-radius:999px;
  cursor:pointer;border:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-3,#d8dadd);
  transition:background .18s ease,border-color .18s ease}
.dgp-switch[data-on="1"]{background:#22c55e;border-color:#22c55e}
.dgp-switch:disabled{opacity:.5;cursor:default}
.dgp-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;
  box-shadow:0 1px 2px rgba(0,0,0,.28);transition:transform .18s ease}
.dgp-switch[data-on="1"]::after{transform:translateX(18px)}

.dgp-btn{box-sizing:border-box;height:28px;padding:0 12px;border-radius:8px;font:inherit;font-size:12px;flex:none;
  color:var(--dsw-alias-label-primary);background:transparent;border:.5px solid var(--dsw-alias-border-l3);
  cursor:pointer;white-space:nowrap;transition:background .12s ease}
.dgp-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dgp-btn:disabled{opacity:.42;cursor:default}
.dgp-btn[data-primary="1"]{background:var(--dsw-alias-button-primary-fill);border-color:transparent;
  color:var(--dsw-alias-label-primary-foreground);font-weight:500}
.dgp-btn[data-primary="1"]:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.dgp-icon{box-sizing:border-box;flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;
  border-radius:8px;border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);text-decoration:none;
  cursor:pointer;font-size:13px;line-height:1;transition:background .12s ease,color .12s ease;background:transparent}
.dgp-icon:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dgp-path{color:var(--dsw-alias-label-tertiary);font-size:11.5px;line-height:16px;overflow:hidden;text-overflow:ellipsis;
  white-space:nowrap}

.dgp-frame{flex:1;width:100%;min-height:0;border:0;display:block;border-radius:12px;background:transparent}
.dgp-empty{flex:1;min-height:220px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;
  border:.5px dashed var(--dsw-alias-border-l3);border-radius:12px;color:var(--dsw-alias-label-tertiary);font-size:13px}
.dgp-err{flex:none;border:.5px solid rgba(224,85,85,.45);border-radius:12px;padding:8px 12px;color:#c93b3b;
  background:rgba(224,85,85,.07);font-size:12px;overflow-wrap:anywhere}

/* 底部气泡：圆角胶囊 + 细边 + 轻阴影（不挂 portal，直接 fixed，视觉效果一致） */
.dgp-toasts{position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:2000;display:flex;flex-direction:column;
  align-items:center;gap:8px;pointer-events:none}
.dgp-toast{pointer-events:auto;display:flex;align-items:center;gap:8px;max-width:min(560px,80vw);padding:9px 15px;
  border-radius:999px;background:var(--dsw-alias-bg-layer-1,#fff);border:.5px solid var(--dsw-alias-border-l3);
  box-shadow:0 10px 28px rgba(0,0,0,.16);font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.dgp-toast[data-tone="error"]{color:#c93b3b;border-color:rgba(224,85,85,.4)}
.dgp-toast .dgp-dot{background:#22c55e}
.dgp-toast[data-tone="error"] .dgp-dot{background:#e05555}
`

function ensurePanelCardStyle() {
  if (typeof document === 'undefined' || !document.head) return
  if (document.getElementById('dsh-doubao-gateway-card-style')) return
  const el = document.createElement('style')
  el.id = 'dsh-doubao-gateway-card-style'
  el.textContent = PANEL_CARD_CSS
  document.head.appendChild(el)
}

function fmtCardUptime(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return ''
  if (sec < 60) return Math.round(sec) + ' 秒'
  const min = Math.floor(sec / 60)
  if (min < 60) return min + ' 分钟'
  const hour = Math.floor(min / 60)
  if (hour < 24) return min % 60 ? hour + ' 小时 ' + (min % 60) + ' 分' : hour + ' 小时'
  return Math.floor(hour / 24) + ' 天 ' + (hour % 24) + ' 小时'
}

function fmtCardSeconds(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
  return ms < 1000 ? Math.round(ms) + ' 毫秒' : (ms / 1000).toFixed(1) + ' 秒'
}

/**
 * 调宿主控制接口：先同源，再直连反代端口；两条都挂时把各自原因拼起来，方便定位。
 * 每次请求都带超时 —— 卡住不回的那一次会把整张卡锁死（按钮全 disabled），
 * 参考件就是踩了这个坑才加上限的。
 */
async function controlRequest(path, method) {
  const errors = []
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(120000)
    : undefined
  for (const base of [CONTROL_SAME_ORIGIN, CONTROL_DIRECT]) {
    try {
      const res = await fetch(base + path, { method: method || 'GET', cache: 'no-store', credentials: 'same-origin', signal })
      if (res.status === 404 && base === CONTROL_SAME_ORIGIN) {
        errors.push(base + ': 同源控制路由不存在')
        continue
      }
      const text = await res.text()
      let body = null
      try {
        body = text ? JSON.parse(text) : null
      } catch {
        throw new Error('返回了非 JSON（HTTP ' + res.status + '）：' + text.slice(0, 120))
      }
      if (!body) throw new Error('空响应（HTTP ' + res.status + '）')
      if (body.ok === false) throw new Error(body.error || 'HTTP ' + res.status)
      return { state: body.state || body, channel: base === CONTROL_SAME_ORIGIN ? 'same-origin' : 'direct' }
    } catch (error) {
      errors.push(base + ': ' + ((error && error.message) || String(error)))
    }
  }
  const origin = typeof location !== 'undefined' ? location.origin : '?'
  throw new Error('宿主接口没响应（页面来源 ' + origin + '）：' + (errors.length ? errors.join(' ｜ ') : '未知错误'))
}

let cardToastSeq = 0

function CardToasts(props) {
  if (typeof document === 'undefined' || !props.items.length) return null
  return h('div', { className: 'dgp-toasts' }, props.items.map((item) =>
    h('div', {
      key: item.id,
      className: 'dgp-toast',
      'data-tone': item.tone,
      role: 'status',
      onClick: () => props.onDismiss(item.id),
    }, h('span', { className: 'dgp-dot' }), h('span', null, item.text))))
}

function CardStatusPill(props) {
  return h('span', { className: 'dgp-pill', 'data-tone': props.tone }, h('span', { className: 'dgp-dot' }), props.label)
}

/**
 * 设置页「豆包网关」= 控制卡 + 面板 iframe。
 *
 * 与参考件（dsh-wb2api-panel 的 Section）逐条对齐：
 *   · 轮询 15 秒 / 出错 4 秒；忙的时候每秒重算"已等几秒"；
 *   · 动作是否完成**不看请求回没回**，看后端真实状态（running / pid 变化），
 *     所以即使某次请求一直 pending，界面 1~2 秒内也会自动解锁；
 *   · 忙的时候点开关 = 取消等待（后端动作照常跑完）；
 *   · 成功后 iframe 换 key 重载，保证看到的是最新状态。
 */
function PanelCardSection() {
  const [state, setState] = React.useState({ phase: 'loading', data: null, error: '', channel: '' })
  const [busy, setBusy] = React.useState('')
  const [busySince, setBusySince] = React.useState(0)
  const [toasts, setToasts] = React.useState([])
  const [frameKey, setFrameKey] = React.useState(0)
  const [native, setNative] = React.useState(false)
  const [, tick] = React.useState(0)

  React.useEffect(() => { ensurePanelCardStyle() }, [])

  React.useEffect(() => {
    if (!busy) return undefined
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [busy])

  const pushToast = React.useCallback((tone, text) => {
    const id = ++cardToastSeq
    setToasts((prev) => prev.concat([{ id, tone, text }]).slice(-3))
    setTimeout(() => setToasts((prev) => prev.filter((item) => item.id !== id)), tone === 'error' ? 6000 : 3200)
  }, [])

  const dismiss = React.useCallback((id) => setToasts((prev) => prev.filter((item) => item.id !== id)), [])

  const load = React.useCallback(async (opts) => {
    const silent = !!(opts && opts.silent)
    if (!silent) setState((prev) => Object.assign({}, prev, { phase: prev.data ? 'refreshing' : 'loading' }))
    try {
      const out = await controlRequest('/status')
      setState({ phase: 'ready', data: out.state, error: '', channel: out.channel })
      return out.state
    } catch (error) {
      const msg = (error && error.message) || String(error)
      setState((prev) => ({ phase: 'error', data: null, error: msg, channel: prev.channel }))
      return null
    }
  }, [])

  React.useEffect(() => {
    let cancelled = false
    let timer = null
    const poll = async () => {
      const next = await load({ silent: true })
      if (cancelled) return
      timer = setTimeout(poll, next ? POLL_OK_MS : POLL_RETRY_MS)
    }
    void poll()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [load])

  const dataRef = React.useRef(null)
  const baselinePids = React.useRef([])
  React.useEffect(() => { dataRef.current = state.data }, [state.data])

  React.useEffect(() => {
    if (!busy) return undefined
    let stopped = false
    const check = async () => {
      const next = await load({ silent: true })
      if (stopped || !next) return
      if (next.busyRoute) return
      const baseline = baselinePids.current || []
      const now = Array.isArray(next.pids) ? next.pids : []
      const pidChanged = baseline.length === 0 || now.some((pid) => baseline.indexOf(pid) < 0)
      const done = busy === 'stop'
        ? !next.running && !next.processRunning
        : busy === 'restart'
          ? next.running && pidChanged
          : next.running
      if (!done) return
      setBusy('')
      setBusySince(0)
      setFrameKey((n) => n + 1)
      pushToast('success', busy === 'stop' ? '网关已关闭' : busy === 'restart' ? '网关已重启' : '网关已开启')
    }
    const timer = setInterval(() => { void check() }, 1200)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [busy, load, pushToast])

  const act = React.useCallback(async (kind, path, okText) => {
    const current = dataRef.current
    baselinePids.current = current && Array.isArray(current.pids) ? current.pids.slice() : []
    setBusy(kind)
    setBusySince(Date.now())
    try {
      const out = await controlRequest(path, 'POST')
      const next = out.state || {}
      setState({ phase: 'ready', data: next, error: '', channel: out.channel })
      setFrameKey((n) => n + 1)
      const detail = []
      if (kind !== 'stop') {
        if (next.version) detail.push('v' + next.version)
        if (typeof next.accounts === 'number') detail.push(next.accounts + ' 个账号')
      }
      if (next.elapsedMs) detail.push('用时 ' + fmtCardSeconds(next.elapsedMs))
      pushToast('success', okText + (detail.length ? '（' + detail.join(' · ') + '）' : ''))
    } catch (error) {
      const verb = kind === 'stop' ? '关闭' : kind === 'restart' ? '重启' : '开启'
      pushToast('error', verb + '失败：' + ((error && error.message) || String(error)))
      void load()
    } finally {
      setBusy('')
      setBusySince(0)
    }
  }, [load, pushToast])

  const cancelWait = React.useCallback(() => {
    setBusy('')
    setBusySince(0)
    pushToast('success', '已取消等待；后端动作可能还在跑，状态会自动刷新')
    void load()
  }, [load, pushToast])

  const data = state.data
  const running = !!(data && data.running)
  const working = !!busy

  const metaBits = []
  if (data) {
    if (data.version) metaBits.push('v' + data.version)
    if (running && typeof data.uptimeSec === 'number') metaBits.push('已运行 ' + fmtCardUptime(data.uptimeSec))
    if (running && typeof data.accounts === 'number') metaBits.push(data.accounts + ' 个账号')
    if (running && data.pids && data.pids.length) metaBits.push('pid ' + data.pids.join('/'))
    if (!running && data.processRunning) metaBits.push('进程在但面板没响应')
  }

  const pill = data
    ? running
      ? { tone: 'on', label: '运行中' }
      : data.processRunning
        ? { tone: 'warn', label: '无响应' }
        : { tone: 'off', label: '已停止' }
    : state.phase === 'error'
      ? { tone: 'bad', label: '宿主未就绪' }
      : { tone: 'off', label: '读取中…' }

  const card = h('div', { className: 'dgp-card' },
    h('div', { className: 'dgp-row' },
      h('span', { className: 'dgp-title' }, '豆包网关'),
      h(CardStatusPill, pill),
      h('span', { className: 'dgp-meta' }, metaBits.join(' · ')),
      h('span', { className: 'dgp-spacer' }),
      h('button', {
        type: 'button',
        className: 'dgp-switch',
        role: 'switch',
        'aria-checked': running ? 'true' : 'false',
        'aria-label': working ? '取消等待' : running ? '关闭豆包网关' : '开启豆包网关',
        title: working ? '取消等待（不中断后端动作）' : running ? '关闭网关（7865 停止服务）' : '开启网关（启动 wb2api-panel.exe）',
        'data-on': running ? '1' : '0',
        disabled: state.phase === 'loading' && !data,
        onClick: () => {
          if (working) { cancelWait(); return }
          if (running) void act('stop', '/stop', '网关已关闭')
          else void act('start', '/start', '网关已开启')
        },
      }),
      h('button', {
        type: 'button',
        className: 'dgp-btn',
        disabled: working || !data,
        title: '先停再起（会短暂中断正在跑的模型请求）',
        onClick: () => void act('restart', '/restart', '网关已重启'),
      }, busy === 'restart' ? '重启中…' : '重启'),
      h('button', {
        type: 'button',
        className: 'dgp-btn',
        disabled: state.phase === 'loading' && !data,
        onClick: () => void load(),
      }, state.phase === 'refreshing' ? '刷新中…' : '刷新'),
      h('button', {
        type: 'button',
        className: 'dgp-icon',
        title: native ? '回到内嵌面板（网关自带控制台）' : '原生视图（DSH 里重画的九页签面板）',
        'aria-label': native ? '回到内嵌面板' : '原生视图',
        'aria-pressed': native ? 'true' : 'false',
        onClick: () => setNative((v) => !v),
      }, native ? '▣' : '⊞'),
      running
        ? h('a', {
          className: 'dgp-icon',
          href: PANEL_URL,
          target: '_blank',
          rel: 'noreferrer',
          title: '在独立窗口打开（空间更大）',
          'aria-label': '在独立窗口打开',
        }, '↗')
        : null),
    busy
      ? h('div', { className: 'dgp-path' },
        (busy === 'stop' ? '正在停止' : busy === 'restart' ? '正在重启' : '正在启动') + '…'
        + (busySince ? '已等 ' + Math.max(0, Math.round((Date.now() - busySince) / 1000)) + ' 秒' : '')
        + (data && data.busyRoute && data.busyRoute !== busy
          ? ' · 后端还在跑 ' + data.busyRoute + '（' + (data.busySecs || 0) + 's）'
          : '')
        + '（点开关可取消等待）')
      : data && data.busyRoute
        ? h('div', { className: 'dgp-path' }, '后端仍在执行 ' + data.busyRoute + '（已 ' + (data.busySecs || 0) + ' 秒）')
        : null)

  const body = []
  if (state.phase === 'error' && state.error) {
    body.push(h('div', { key: 'err', className: 'dgp-err' }, state.error + ' —— 会自动重试；一直这样就把 DSH 重启一次。'))
  }

  if (native) {
    // 原生视图：DSH 里重画的那套面板（九页签 + 右栏）。数据走 /doubao-gateway/api/*。
    body.push(h('div', { key: 'native', style: { flex: '1 1 auto', minHeight: 0, overflow: 'auto' } },
      h(DoubaoGatewayPanel)))
  } else if (running) {
    const src = frameKey === 0 ? PANEL_URL : PANEL_PROXY_BASE + '/panel/?_r=' + frameKey + '#/accounts'
    body.push(h('iframe', {
      key: frameKey,
      className: 'dgp-frame',
      src,
      title: '豆包网关控制台',
      allow: 'clipboard-read; clipboard-write',
    }))
  } else {
    body.push(h('div', { key: 'empty', className: 'dgp-empty' },
      h('div', null, state.phase === 'error'
        ? '宿主接口还没接上，正在自动重试…'
        : data
          ? '网关当前是关闭状态（7865 无服务）'
          : '正在读取网关状态…'),
      data
        ? h('button', {
          type: 'button',
          className: 'dgp-btn',
          'data-primary': '1',
          disabled: working,
          onClick: () => void act('start', '/start', '网关已开启'),
        }, busy === 'start' ? '启动中…' : '开启网关')
        : null,
      data && data.exeExists === false
        ? h('div', { className: 'dgp-path' }, '没找到网关可执行文件：' + (data.exe || '（未定位到 config.json）'))
        : null))
  }

  return h('div', { className: 'dgp-root' }, card, body, h(CardToasts, { key: 'toasts', items: toasts, onDismiss: dismiss }))
}

  // ═══════════════════ src/50-overview.js ═══════════════════

// ───────────────────────── 概览 ─────────────────────────
//
// 这一页回答三个问题，顺序也照这个来：
//   1. 网关活着吗、能不能对外服务（开关卡 + 药丸）
//   2. 池子整体怎么样（大号读数：号数 / 可用 / 冷却 / 今日签到）
//   3. 有没有"需要我现在动手"的事（待办条：掉登录态、今日未签、路由被关）
//
// 参考件（workbuddy 的概览页）把"桥的状态"和"账号池的读数"分成两张卡、把待办单独
// 一条一条列出来。这里保持同样的切法：**状态归状态、读数归读数、待办归待办**，
// 混在一张卡里会变成一屏 20 行同构的 Row，谁也扫不出来。

function OverviewPane(props) {
  const { g, data, running, gw, accounts, notReady, onOpenPanel } = props
  const power = g.power.data
  const busy = g.busy

  const routingOff = !!(gw && gw.routingOff)
  const availCount = accounts.filter((a) => !a.disabled && !a.paused).length
  const disabledCount = accounts.filter((a) => a.disabled).length
  const pausedCount = accounts.filter((a) => !a.disabled && a.paused).length
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

  /* ── 今日签到分布 ── */
  const checkinBuckets = { confirmed: 0, completed: 0, pending: 0, failed: 0, missing: 0 }
  for (const account of accounts) {
    const ck = account.checkin
    if (!ck || !ck.status || ck.date !== todayKey) { checkinBuckets.missing += 1; continue }
    if (ck.status === 'confirmed' || ck.status === 'completed') checkinBuckets[ck.status] += 1
    else if (ck.status === 'pending') checkinBuckets.pending += 1
    else if (ck.status === 'failed' || ck.status === 'error') checkinBuckets.failed += 1
    else checkinBuckets.missing += 1
  }
  const checkedToday = checkinBuckets.confirmed + checkinBuckets.completed

  /* ── 登录态最紧的号（≤7 天进待办） ── */
  const expiring = accounts
    .map((a) => ({ account: a, days: daysLeft(a.sessionExpiresAt) }))
    .filter((row) => row.days != null && row.days <= 7)
    .sort((a, b) => a.days - b.days)

  /* ── 开关卡 ── */
  const powerCard = h(Card, { title: '网关' },
    h(Row, { label: '进程' },
      g.power.loading && !power
        ? '正在读取…'
        : running
          ? h(Pill, { tone: 'ok', text: '运行中' })
          : h(Pill, { tone: 'bad', text: '已关闭' })),
    data
      ? h(Row, { label: '接口地址' }, h('span', { className: 'dbg-mono' }, data.baseUrl || '—'))
      : null,
    gw
      ? h(Row, { label: '版本 / 运行时长' },
        `${gw.version ? 'v' + gw.version : '—'} · ${gw.uptimeSec != null ? fmtUptime(gw.uptimeSec) : '—'}`)
      : null,
    gw
      ? h(Row, { label: '路由' },
        routingOff
          ? h(Pill, { tone: 'warn', text: '已关闭（/v1 不对外）' })
          : h(Pill, { tone: 'ok', text: '在服务' }))
      : null,
    power && power.basePort ? h(Row, { label: '端口' }, String(power.basePort)) : null,
    power && power.stopMarker ? h(Row, { label: '停止标记' }, h('span', null, h(Badge, { tone: 'warn' }, '存在'), h('span', { className: 'dbg-note', style: { margin: 0, display: 'inline', marginInlineStart: 6 } }, '网关不会自动拉起'))) : null,
    h(Actions, null,
      !running
        ? h(Btn, {
          primary: true,
          disabled: busy === 'power:start',
          onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
        }, busy === 'power:start' ? '启动中…' : '启动网关')
        : h(Btn, {
          primary: true,
          disabled: !!busy,
          onClick: () => void g.run('power:restart', () => apiPower('restart'), { ok: '网关已重启（接口已就绪）', fail: '重启失败' }),
        }, busy === 'power:restart' ? '重启中…' : '重启网关'),
      running
        ? h(Btn, {
          disabled: !!busy,
          title: '会中断正在跑的请求',
          onClick: () => {
            if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm('确定关闭网关？正在进行的请求会被中断，客户端会立刻 503。')) return
            void g.run('power:stop', () => apiPower('stop'), { ok: '网关已关闭', fail: '关闭失败' })
          },
        }, busy === 'power:stop' ? '关闭中…' : '关闭网关')
        : null,
      running
        ? h(Btn, {
          disabled: !!busy || !gw,
          onClick: () => void g.run('routing', () => apiRouting(!routingOff), {
            ok: routingOff ? '已开启路由' : '已关闭路由',
            fail: '路由切换失败',
          }),
        }, busy === 'routing' ? '切换中…' : routingOff ? '开启路由' : '关闭路由')
        : null,
      h(Btn, { disabled: g.state.loading, onClick: () => { void g.refresh() } }, g.state.loading ? '刷新中…' : '刷新')))

  /* ── 读数卡 ── */
  const statsCard = data
    ? h(Card, { title: '账号池' },
      h(Stats, {
        items: [
          { key: 'total', label: '账号总数', value: fmtInt(accounts.length) },
          { key: 'avail', label: '可用（未停未暂停）', value: fmtInt(availCount) },
          { key: 'cooling', label: '冷却中', value: fmtInt(gw && gw.cooling), tone: gw && gw.cooling ? 'warn' : '' },
          { key: 'today', label: '今日已签', value: fmtInt(checkedToday), tone: checkedToday && checkedToday === accounts.length ? '' : 'warn' },
          { key: 'pending', label: '待确认', value: fmtInt(checkinBuckets.pending), tone: checkinBuckets.pending ? 'warn' : '' },
          { key: 'missing', label: '今日未签', value: fmtInt(checkinBuckets.missing), tone: checkinBuckets.missing ? 'warn' : '' },
        ],
      }),
      h(Row, { label: '停派发 / 暂停选号' }, `${fmtInt(disabledCount)} / ${fmtInt(pausedCount)}`),
      h(Row, { label: '粘性会话' }, fmtInt(gw && gw.stickySessions)),
      data.usage && data.usage.requests != null
        ? h(Row, { label: '累计请求 / tokens' }, `${fmtInt(data.usage.requests)} / ${fmtInt(data.usage.tokens)}`)
        : h(Row, { label: '累计请求' }, h('span', { className: 'dbg-note', style: { margin: 0 } }, '网关没有返回用量')),
      h(Actions, null,
        h(Btn, {
          disabled: !!busy || !accounts.length,
          onClick: () => void g.run('checkin:all', () => apiCheckin([], { claim: true }), {
            ok: (out) => `签到完成：到账 ${out.summary.settled ?? 0}/${out.summary.total} · 待确认 ${out.summary.pending} · 失败 ${out.summary.failed}`,
            fail: '全部签到失败',
          }),
        }, busy === 'checkin:all' ? '签到中…' : '全部签到'),
        h(Btn, {
          disabled: !!busy || !accounts.length,
          title: '给每个号发一条最短对话，验证凭证还能用',
          onClick: () => void g.run('ops:liveness', () => apiOps('liveness'), {
            ok: '全部测活完成', fail: '全部测活失败',
          }),
        }, busy === 'ops:liveness' ? '测活中…' : '全部测活'),
        onOpenPanel ? h(Btn, { onClick: onOpenPanel, title: '表单型操作（加号、绑代理、分组、屏蔽模型）在完整面板里' }, '完整面板 ↗') : null))
    : null

  /* ── 待办 ── */
  const todos = []
  if (!running) {
    todos.push(h(AlertRow, {
      key: 'power',
      text: '网关进程没在跑：账号池、签到、路由都用不了。',
      action: h(Btn, {
        primary: true,
        disabled: busy === 'power:start',
        onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
      }, '启动网关'),
    }))
  }
  if (running && routingOff) {
    todos.push(h(AlertRow, {
      key: 'routing',
      text: '路由被关掉了：网关在跑，但 /v1 与 /mcp 不对外，客户端会全部失败。',
      action: h(Btn, { disabled: !!busy, onClick: () => void g.run('routing', () => apiRouting(false), { ok: '已开启路由', fail: '开启路由失败' }) }, '开启路由'),
    }))
  }
  if (data && !accounts.length) {
    todos.push(h(AlertRow, {
      key: 'noacct',
      text: '网关里还没有账号：需要一个豆包工作（doubaowork:cn）账号才能派发请求。',
      action: onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '去加号 ↗') : null,
    }))
  }
  if (data && accounts.length && checkinBuckets.missing) {
    todos.push(h(AlertRow, {
      key: 'checkin',
      text: `今天还有 ${checkinBuckets.missing} 个号没签到（签到会刷新额度，晚了可能撞上限流）。`,
      action: h(Btn, {
        disabled: !!busy,
        onClick: () => void g.run('checkin:all', () => apiCheckin([], { claim: true }), {
          ok: (out) => `签到完成：已签 ${out.summary.confirmed} · 待确认 ${out.summary.pending} · 失败 ${out.summary.failed}`,
          fail: '签到失败',
        }),
      }, '全部签到'),
    }))
  }
  if (checkinBuckets.failed) {
    todos.push(h(AlertRow, {
      key: 'failed',
      text: `${checkinBuckets.failed} 个号今天签到失败：多半是登录态失效或上游风控，到「账号」页逐个测活。`,
      action: null,
    }))
  }
  for (const row of expiring.slice(0, 3)) {
    const bad = row.days <= 0
    todos.push(h(AlertRow, {
      key: 'exp:' + row.account.id,
      text: `${row.account.name} 的登录态${bad ? '已经过期' : `还剩 ${row.days} 天`}（${fmtDate(row.account.sessionExpiresAt)}）—— 过期后这个号会一直 401。`,
      action: onOpenPanel
        ? h(Btn, { onClick: onOpenPanel, title: '重新登录在完整面板的账号页' }, bad ? '去重新登录 ↗' : '处理 ↗')
        : null,
    }))
  }

  const todoCard = todos.length
    ? h(Card, { title: `需要动手（${todos.length}）` }, todos)
    : data
      ? h(Card, { title: '需要动手' }, h(Note, null, '没有待办：网关在跑、路由在服务、今日签到齐全、登录态都不紧张。'))
      : null

  /* ── 最近一次启动签到（附在概览里：它是"今天到底有没有真的签到"的硬证据） ── */
  const startup = data && data.startupCheckin ? data.startupCheckin : null
  const startupCard = startup && startup.at
    ? h(Card, { title: '最近一次启动签到' },
      h(Row, { label: '时间 / 耗时' }, `${fmtTime(startup.at)} · ${fmtDuration(startup.ms)}`),
      h(Row, { label: '结果' },
        startup.verified
          ? h(Pill, { tone: 'ok', text: '已实测核对' })
          : h(Pill, { tone: 'warn', text: '未核对' })),
      startup.summary
        ? h(Row, { label: '构成' },
          `到账 ${startup.settled ?? '—'}/${startup.summary.total} · 回执已签 ${startup.summary.confirmed} · 待确认 ${startup.summary.pending} · 到上限 ${startup.summary.completed} · 失败 ${startup.summary.failed}`)
        : null,
      startup.note ? h(Note, null, startup.note) : null,
      startup.debug && startup.debug.lastError
        ? h(Alert, { bad: true }, '排程侧报错：' + startup.debug.lastError)
        : null)
    : null

  /* ── 渲染 ── */
  if (notReady && !data) {
    return h(Fragment, null,
      h(Card, { title: '网关概览' },
        h(Alert, { bad: !running }, notReady),
        h(Actions, null,
          !running
            ? h(Btn, {
              primary: true,
              disabled: busy === 'power:start',
              onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
            }, busy === 'power:start' ? '启动中…' : '启动网关')
            : h(Btn, { disabled: g.state.loading, onClick: () => { void g.refresh() } }, '重试读取')),
        g.state.error ? h(Note, null, '宿主路由报错：' + g.state.error) : null))
  }

  return h(Fragment, null,
    powerCard,
    statsCard,
    todoCard,
    startupCard,
    h(Card, { title: '入口' },
      h(Note, null, '这一页只做"看"和"点一下就能做完"的事。表单型操作（加号 / 绑代理 / 分组 / 屏蔽模型 / 导入导出 / 密钥增删）在网关自带的完整面板里，两边读写同一份状态。'),
      h(Actions, null,
        onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '打开完整面板 ↗') : null,
        data && data.taskCenterUrl
          ? h('a', {
            className: 'dbg-btn',
            href: data.taskCenterUrl,
            target: '_blank',
            rel: 'noreferrer',
            style: { display: 'inline-flex', alignItems: 'center', textDecoration: 'none' },
            title: '用浏览器里已登录的豆包账号打开任务中心',
          }, '豆包任务中心 ↗')
          : null,
        data && data.keySource === 'missing'
          ? h(Btn, { onClick: () => { void copyText('$DSH_HOME/doubao-gateway.json  →  {"apiKey":"<网关 config.json 里的 api_key>"}') } }, '复制配置路径')
          : null),
      data && data.at ? h(Note, null, `读数时间 ${fmtTime(data.at)} · 客户端 build ${BUILD}`) : null))
}

  // ═══════════════════ src/51-accounts.js ═══════════════════

// ───────────────────────── 账号 ─────────────────────────
//
// 参考件（workbuddy 的账号页）的信息层次，这里照抄：
//
//   工具条（全量动作 + 选择模式）
//   ├─ 每个号一张卡：名称/状态 → 身份与凭证 → 额度与签到 → 动作排
//   └─ 展开的详情：状态/分组/额度包/用量/最近测活/签到/任务（一次只展开一个）
//
// 几条必须守住的口径：
//   1. **"暂停"不等于"停派发"**。暂停（pause）只是暂时不选它，恢复点一下就好；
//      停派发（disable）会让号彻底退出池子。两者在界面上文案必须区分开，
//      而且 disable 要二次确认 —— 参考件就是把它藏进"设置"里避免误点。
//   2. 签到/测活/额度都是**打上游**的动作：结果只有网关实测通过才算成功
//      （`g.run` 里 adopt 回来的 state 才是最终显示的值）。
//   3. 表单型操作（绑代理、分组、屏蔽模型、导出入）不在这里做 —— 一跳完整面板。

function AccountsPane(props) {
  const { g, data, running, accounts, notReady, onOpenPanel } = props
  const busy = g.busy
  const [filter, setFilter] = useState('all')
  const [sortBy, setSortBy] = useState('risk')
  const [selectMode, setSelectMode] = useState(false)
  const [picked, setPicked] = useState({})
  const [openId, setOpenId] = useState('')
  const [detail, setDetail] = useState(null)
  const [detailError, setDetailError] = useState('')
  const [detailBusy, setDetailBusy] = useState(false)
  const [tasksFor, setTasksFor] = useState('')
  const [tasks, setTasks] = useState(null)
  const [renameId, setRenameId] = useState('')
  const [renameValue, setRenameValue] = useState('')

  const todayKey = (() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()

  /* ── 过滤与排序 ── */
  const visible = useMemo(() => {
    const list = accounts.filter((a) => {
      if (filter === 'avail') return !a.disabled && !a.paused
      if (filter === 'paused') return !a.disabled && a.paused
      if (filter === 'disabled') return !!a.disabled
      if (filter === 'risk') {
        const days = daysLeft(a.sessionExpiresAt)
        return (days != null && days <= 7) || (a.checkin && (a.checkin.status === 'failed' || a.checkin.status === 'pending'))
      }
      return true
    })
    const sorted = list.slice()
    if (sortBy === 'balance') sorted.sort((a, b) => (b.balance || 0) - (a.balance || 0))
    else if (sortBy === 'name') sorted.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'))
    else if (sortBy === 'expiry') sorted.sort((a, b) => (daysLeft(a.sessionExpiresAt) ?? 9e9) - (daysLeft(b.sessionExpiresAt) ?? 9e9))
    else if (sortBy === 'risk') {
      // 风险优先：先按"登录态多快过期"，再按"今天签到状态"，最后按余额低
      sorted.sort((a, b) => {
        const da = daysLeft(a.sessionExpiresAt) ?? 9e9
        const db = daysLeft(b.sessionExpiresAt) ?? 9e9
        if (da !== db) return da - db
        const ra = a.checkin && a.checkin.status === 'confirmed' ? 1 : 0
        const rb = b.checkin && b.checkin.status === 'confirmed' ? 1 : 0
        if (ra !== rb) return ra - rb
        return (a.balance || 0) - (b.balance || 0)
      })
    }
    return sorted
  }, [accounts, filter, sortBy])

  const pickedIds = Object.keys(picked).filter((id) => picked[id])
  const clearPicked = () => setPicked({})

  /* ── 单号动作 ── */
  const doCheckin = (account) => g.run('checkin:' + account.id, () => apiCheckin([account.id], { claim: true }), {
    ok: (out) => {
      const first = out.rows && out.rows[0]
      if (!first) return '签到完成'
      if (first.pending) return '签到已提交（待确认）'
      return first.checkedInToday ? `已签到${first.reward ? ' +' + first.reward : ''}` : '签到完成'
    },
    fail: '签到失败',
  })

  const doQuota = (account) => g.run('quota:' + account.id, () => apiQuota(account.id), {
    ok: (out) => {
      const after = out.quota && out.quota.after
      if (!after) return '额度刷新完成'
      const text = `${fmtNum(after.balance)} ${after.unit || ''}`.trim()
      return out.quota.changed ? `额度已更新：${text}` : `额度未变化：${text}`
    },
    fail: '额度刷新失败',
  })

  const doLiveness = (account) => g.run('liveness:' + account.id, () => apiLiveness(account.id), {
    ok: (out) => {
      const r = out.result
      if (!r) return '测活通过'
      return `测活通过：${r.model || ''} HTTP ${r.status || ''} ${r.ttfbMs ? fmtDuration(r.ttfbMs) : ''}`.trim()
    },
    fail: '测活失败',
  })

  const doAccount = (account, action, confirmText) => {
    if (confirmText && typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(confirmText)) return
    const labels = { pause: '已暂停选号', resume: '已恢复选号', disable: '已停派发', revive: '已恢复派发' }
    return g.run(action + ':' + account.id, () => apiAccount([account.id], action), {
      ok: labels[action] || '已完成',
      fail: '账号动作失败',
    })
  }

  const openDetailFor = async (account) => {
    if (openId === account.id) {
      setOpenId('')
      setDetail(null)
      setDetailError('')
      return
    }
    setOpenId(account.id)
    setDetail(null)
    setDetailError('')
    setDetailBusy(true)
    try {
      const out = await apiDetail(account.id)
      if (out.ok && out.detail) setDetail(out.detail)
      else setDetailError(out.error || '详情读取失败')
    } catch (error) {
      setDetailError((error && error.message) || String(error))
    } finally {
      setDetailBusy(false)
    }
  }

  const openTasksFor = async (account) => {
    if (tasksFor === account.id) { setTasksFor(''); setTasks(null); return }
    setTasksFor(account.id)
    setTasks(null)
    try {
      const out = await apiTasks(account.id)
      if (out.ok) setTasks(out.tasks)
      else g.pushNotice('任务读取失败：' + (out.error || ''), true)
    } catch (error) {
      g.pushNotice('任务读取失败：' + ((error && error.message) || String(error)), true)
    }
  }

  /* ── 批量动作 ── */
  const batchCheckin = () => {
    if (!pickedIds.length) return
    void g.run('checkin:batch', () => apiCheckin(pickedIds, { claim: true }), {
      ok: (out) => `签到完成：到账 ${out.summary.settled ?? 0}/${out.summary.total} · 待确认 ${out.summary.pending} · 失败 ${out.summary.failed}`,
      fail: '批量签到失败',
      after: () => clearPicked(),
    })
  }
  const batchAccount = (action) => {
    if (!pickedIds.length) return
    if (action === 'disable' && typeof window !== 'undefined' && typeof window.confirm === 'function'
      && !window.confirm(`确定让这 ${pickedIds.length} 个号停止派发？它们会立刻退出池子。`)) return
    void g.run(action + ':batch', () => apiAccount(pickedIds, action), {
      ok: `已对 ${pickedIds.length} 个号执行「${{ pause: '暂停选号', resume: '恢复选号', disable: '停派发', revive: '恢复派发' }[action]}」`,
      fail: '批量动作失败',
      after: () => clearPicked(),
    })
  }
  const batchOps = (kind) => {
    if (!pickedIds.length) return
    void g.run('ops:' + kind, () => apiOps(kind), {
      ok: (out) => `巡检完成：${(out.rows || []).filter((r) => r.ok !== false).length}/${(out.rows || []).length} 成功`,
      fail: '巡检失败',
    })
  }

  /* ── 顶部工具条 ── */
  const filterOptions = [
    { value: 'all', label: `全部 ${accounts.length}` },
    { value: 'avail', label: `可用 ${accounts.filter((a) => !a.disabled && !a.paused).length}` },
    { value: 'risk', label: `有风险 ${accounts.filter((a) => {
      const days = daysLeft(a.sessionExpiresAt)
      return (days != null && days <= 7) || (a.checkin && (a.checkin.status === 'failed' || a.checkin.status === 'pending'))
    }).length}` },
    { value: 'paused', label: `暂停 ${accounts.filter((a) => !a.disabled && a.paused).length}` },
    { value: 'disabled', label: `停派发 ${accounts.filter((a) => a.disabled).length}` },
  ]
  const sortOptions = [
    { value: 'risk', label: '风险优先' },
    { value: 'balance', label: '额度高在前' },
    { value: 'expiry', label: '先到期在前' },
    { value: 'name', label: '按名称' },
  ]

  const toolbar = h(Card, { title: '账号池' },
    h(Actions, { split: true },
      h(Segmented, { value: filter, options: filterOptions, onChange: (e) => setFilter(e.target.value), ariaLabel: '筛选' }),
      h('div', { className: 'dbg-actions-group' },
        h(Select, { value: sortBy, options: sortOptions, onChange: setSortBy, 'aria-label': '排序' }),
        h(Btn, {
          'aria-pressed': selectMode ? 'true' : 'false',
          onClick: () => { setSelectMode(!selectMode); clearPicked() },
        }, selectMode ? '退出选择' : '选择模式'))),
    h(Actions, null,
      h(Btn, {
        disabled: !!busy || !accounts.length,
        onClick: () => void g.run('checkin:all', () => apiCheckin([], { claim: true }), {
          ok: (out) => `签到完成：到账 ${out.summary.settled ?? 0}/${out.summary.total} · 待确认 ${out.summary.pending} · 失败 ${out.summary.failed}`,
          fail: '全部签到失败',
        }),
      }, busy === 'checkin:all' ? '签到中…' : '全部签到'),
      h(Btn, { disabled: !!busy || !accounts.length, onClick: () => void g.run('ops:liveness', () => apiOps('liveness'), { ok: '全部测活完成', fail: '全部测活失败' }) }, busy === 'ops:liveness' ? '测活中…' : '全部测活'),
      h(Btn, { disabled: !!busy || !accounts.length, title: '强制每个号查一次额度（顺带续期凭证）', onClick: () => void g.run('ops:keepalive', () => apiOps('keepalive'), { ok: '全部保活完成', fail: '全部保活失败' }) }, busy === 'ops:keepalive' ? '保活中…' : '全部保活'),
      h(Btn, { disabled: !!busy || !accounts.length, title: '额度 + 签到状态一起巡检', onClick: () => void g.run('ops:travel', () => apiOps('travel'), { ok: '巡检完成', fail: '巡检失败' }) }, busy === 'ops:travel' ? '巡检中…' : '巡检'),
      h(Btn, { disabled: g.state.loading, onClick: () => { void g.refresh() } }, '刷新'),
      onOpenPanel ? h(Btn, { onClick: onOpenPanel, title: '加号 / 绑代理 / 分组 / 屏蔽模型 / 导入导出 都在完整面板' }, '完整面板 ↗') : null),
    h(Note, null, '「暂停」只是暂时不选它，点一下恢复；「停派发」会让号彻底退出池子，需要二次确认。改派发细节（分组、优先级、绑代理、屏蔽模型）在完整面板。'))

  /* ── 批量浮条 ── */
  const batchBar = selectMode && pickedIds.length
    ? h('div', { className: 'dbg-actions', style: { position: 'sticky', bottom: 8, zIndex: 4, background: 'var(--dsw-alias-bg-module-platform, light-dark(#fff, #202226))', padding: '8px 10px', borderRadius: 12, boxShadow: 'inset 0 0 0 .5px var(--dsw-alias-border-l2), 0 6px 18px light-dark(rgba(0,0,0,.08), rgba(0,0,0,.4))' } },
      h('span', { className: 'dbg-note', style: { margin: 0 } }, `已选 ${pickedIds.length} 个`),
      h(Btn, { disabled: !!busy, onClick: batchCheckin }, '签到'),
      h(Btn, { disabled: !!busy, onClick: () => batchOps('liveness') }, '测活'),
      h(Btn, { disabled: !!busy, onClick: () => batchOps('keepalive') }, '保活'),
      h(Btn, { disabled: !!busy, onClick: () => batchAccount('pause') }, '暂停'),
      h(Btn, { disabled: !!busy, onClick: () => batchAccount('resume') }, '恢复'),
      h(Btn, { disabled: !!busy, onClick: () => batchAccount('disable') }, '停派发'),
      h(Btn, { disabled: !!busy, onClick: () => batchAccount('revive') }, '恢复派发'),
      h('span', { className: 'dbg-spacer' }),
      h(Btn, { onClick: clearPicked }, '清空'))
    : null

  /* ── 单卡 ── */
  function accountCard(account) {
    const days = daysLeft(account.sessionExpiresAt)
    const expired = days != null && days <= 0
    const soon = days != null && days > 0 && days <= 7
    const checked = account.checkin && account.checkin.status
    const checkinToday = account.checkin && account.checkin.date === todayKey
    const keyBusy = (name) => busy === name + ':' + account.id
    const isPicked = !!picked[account.id]
    return h('div', { key: account.id, className: 'dbg-acct', style: { flexDirection: 'column', alignItems: 'stretch', gap: 8 } },
      /* 主行：选择框 / 名称 / 状态 / 主操作 */
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 } },
        selectMode
          ? h('input', {
            type: 'checkbox',
            checked: isPicked,
            'aria-label': '选择 ' + account.name,
            onChange: () => setPicked((prev) => { const next = { ...prev }; if (next[account.id]) delete next[account.id]; else next[account.id] = true; return next }),
          })
          : null,
        h('div', { className: 'dbg-acct-main' },
          h('div', { className: 'dbg-acct-name' },
            renameId === account.id
              ? h(Input, {
                value: renameValue,
                style: { width: 200 },
                onChange: setRenameValue,
                onKeyDown: (e) => {
                  if (e.key === 'Enter') {
                    void g.run('rename:' + account.id, () => apiRename(account.id, renameValue), {
                      ok: '已改名', fail: '改名失败', after: () => setRenameId(''),
                    })
                  } else if (e.key === 'Escape') setRenameId('')
                },
              })
              : h('span', { title: account.name }, account.name),
            account.disabled ? h(Badge, { tone: 'bad' }, '停派发') : null,
            account.paused ? h(Badge, { tone: 'warn' }, '暂停') : null,
            account.inFlight ? h(Badge, null, `在用 ${account.inFlight}`) : null,
            account.priority ? h(Badge, null, `优先级 ${account.priority}`) : null),
          h('div', { className: 'dbg-acct-sub' },
            [
              account.target || '未知产品',
              account.identity && account.identity.uidShort ? 'uid ' + account.identity.uidShort : '',
              account.identity && account.identity.sessionPrefix ? 'session ' + account.identity.sessionPrefix : '',
              account.groups && account.groups.length ? '分组 ' + account.groups.join('/') : '',
            ].filter(Boolean).join(' · '))),
        h('div', { className: 'dbg-acct-side' },
          expired ? h(Pill, { tone: 'bad', text: '登录态已过期' })
            : soon ? h(Pill, { tone: 'warn', text: `登录态剩 ${days} 天` })
              : days != null ? h(Pill, { tone: 'ok', text: `登录态剩 ${days} 天` })
                : h(Pill, { tone: '', text: '登录态未知' }),
          checkinToday && checked === 'confirmed' ? h(Pill, { tone: 'ok', text: '今日已签' })
            : checkinToday && checked === 'completed' ? h(Pill, { tone: '', text: '今日到上限·动作照做' })
              : checkinToday && checked === 'pending' ? h(Pill, { tone: 'warn', text: '待确认（未到账）' })
                : checkinToday && (checked === 'failed' || checked === 'error') ? h(Pill, { tone: 'bad', text: '今日签到失败' })
                  : h(Pill, { tone: '', text: '今日未签' }))),

      /* 读数行：额度 / 额度包到期 / 最近测活 */
      h('div', { className: 'dbg-acct-sub', style: { display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' } },
        h('span', null, `额度 ${account.balance == null ? '—' : fmtNum(account.balance)} ${account.balanceUnit || ''}`),
        account.balanceAt ? h('span', null, `刷新 ${fmtRelative(account.balanceAt)}`) : null,
        account.packages && account.packages.length
          ? h('span', null, `额度包 ${account.packages.length} 个 · 最近到期 ${fmtDate(
            account.packages.map((p) => p.expiresAt).filter(Boolean).sort()[0])}`)
          : null,
        account.liveness
          ? h('span', null, `测活 ${account.liveness.ok ? '通过' : '失败'} ${account.liveness.ttfbMs ? fmtDuration(account.liveness.ttfbMs) : ''} · ${fmtRelative(account.liveness.at)}`)
          : h('span', null, '还没测过活'),
        account.livenessModel ? h('span', null, '测活模型 ' + account.livenessModel) : null,
        account.blockedModels && account.blockedModels.length ? h('span', null, `屏蔽模型 ${account.blockedModels.length}`) : null),

      /* 动作排 */
      h(Actions, null,
        h(Btn, {
          primary: !checkinToday || checked === 'pending',
          disabled: !!busy,
          title: checkinToday && checked === 'confirmed' ? '已经签过：再点会重新签到并刷新额度' : '签到（刷新额度）',
          onClick: () => void doCheckin(account),
        }, keyBusy('checkin') ? '签到中…' : checkinToday && checked === 'confirmed' ? '重新签到' : '签到'),
        h(Btn, { disabled: !!busy, onClick: () => void doQuota(account) }, keyBusy('quota') ? '查询中…' : '额度'),
        h(Btn, { disabled: !!busy, title: account.livenessModel ? '用配置的测活模型发一条最短对话' : '没配测活模型：用网关默认 auto 模型发一条最短对话', onClick: () => void doLiveness(account) }, keyBusy('liveness') ? '测活中…' : '测活'),
        account.paused
          ? h(Btn, { disabled: !!busy, onClick: () => void doAccount(account, 'resume') }, '恢复选号')
          : h(Btn, { disabled: !!busy, onClick: () => void doAccount(account, 'pause') }, '暂停选号'),
        account.disabled
          ? h(Btn, { disabled: !!busy, onClick: () => void doAccount(account, 'revive') }, '恢复派发')
          : h(Btn, { disabled: !!busy, onClick: () => void doAccount(account, 'disable', `确定让「${account.name}」停止派发？它会把手上正在跑的请求做完后退出池子。`) }, '停派发'),
        h(Btn, { disabled: !!busy, onClick: () => void openTasksFor(account) }, tasksFor === account.id ? '收起任务' : '任务'),
        h(Btn, { onClick: () => void openDetailFor(account) }, openId === account.id ? '收起详情' : '详情'),
        h(Btn, {
          onClick: () => {
            setRenameId(account.id)
            setRenameValue(account.name)
          },
        }, '改名')),

      /* 任务（行内展开：任务只有一个短列表，弹窗是多余的） */
      tasksFor === account.id
        ? h('div', { className: 'dbg-detail' },
          tasks && Array.isArray(tasks.tasks) && tasks.tasks.length
            ? h(Table, {
              head: ['任务', { text: '状态', className: 'num' }, { text: '奖励', className: 'num' }],
            }, tasks.tasks.slice(0, 20).map((task, index) =>
              h('tr', { key: index },
                h('td', { className: 'wrap' }, String(task.name || task.title || task.id || '任务')),
                h('td', { className: 'num' }, String(task.status || task.state || '—')),
                h('td', { className: 'num' }, task.reward != null ? String(task.reward) : '—'))))
            : h(Note, null, tasks ? '网关没有返回任务列表（这个号今天可能没有可做的任务）。' : '正在读取任务…'),
          tasks && tasks.note ? h(Note, null, tasks.note) : null)
        : null,

      /* 详情（行内展开，一次只开一个号 —— 展开两个会让人以为那是同一个号的字段） */
      openId === account.id
        ? h('div', { className: 'dbg-detail' }, detailBusy
          ? h(Loading, { text: '正在读取账号详情…' })
          : detailError
            ? h(Alert, { bad: true }, detailError)
            : detail
              ? h(Fragment, null,
                h('div', { className: 'dbg-detail-section-head' },
                  h('div', null,
                    h('strong', null, '账号详情'),
                    h('p', { className: 'dbg-note' }, `${detail.name || account.name} · ${detail.target || account.target || ''} · ${detail.id}`)),
                  h(Btn, { onClick: () => { setOpenId(''); setDetail(null) } }, '关闭')),
                h('div', { className: 'dbg-detail-grid' },
                  detailRow('状态', [
                    detail.disabled ? '停派发' : '派发中',
                    detail.paused ? '暂停选号' : '',
                    detail.validated ? '已校验' : '未校验',
                    detail.coolUntil ? '冷却到 ' + fmtTime(detail.coolUntil) : '',
                    detail.inFlight ? `在用 ${detail.inFlight}` : '',
                  ].filter(Boolean).join(' · ')),
                  detailRow('优先级 / 分组', `${detail.priority} · ${detail.groups && detail.groups.length ? detail.groups.join(' / ') : '无'}`),
                  detailRow('产品 / 代理', `${detail.target || '—'} · ${detail.proxyId || '未绑代理'}`),
                  detailRow('额度', `${detail.quota && detail.quota.balance != null ? fmtNum(detail.quota.balance) : '—'} ${detail.quota && detail.quota.unit || ''}（已用 ${detail.quota && detail.quota.used != null ? fmtNum(detail.quota.used) : '—'} / 总 ${detail.quota && detail.quota.total != null ? fmtNum(detail.quota.total) : '—'}）`),
                  detailRow('额度包到期', detail.quota && detail.quota.earliestExpiry ? `${fmtDate(detail.quota.earliestExpiry)} ~ ${fmtDate(detail.quota.latestExpiry)}` : '无额度包'),
                  detailRow('登录态', detail.sessionExpiresAt ? `${fmtTime(detail.sessionExpiresAt)}（${daysLeft(detail.sessionExpiresAt)} 天）` : '未知'),
                  detailRow('最近成功', detail.lastSuccess ? `${fmtTime(detail.lastSuccess)} · ${fmtDuration(detail.lastLatencyMs)} · ${fmtNum(detail.lastTokensPerSecond)} tok/s` : '还没有成功请求'),
                  detail.usage
                    ? detailRow('用量', `${fmtInt(detail.usage.requests)} 次请求 · 成功率 ${detail.usage.successRate == null ? '—' : detail.usage.successRate + '%'} · ${fmtInt(detail.usage.totalTokens)} tokens · 积分 ${fmtNum(detail.usage.credits)}`)
                    : detailRow('用量', '网关没有返回这个号的用量'),
                  detail.checkin
                    ? detailRow('今日签到', `${detail.checkin.date || ''} ${detail.checkin.status || ''} ${detail.checkin.reward_amount != null ? '+' + detail.checkin.reward_amount : ''}`)
                    : detailRow('今日签到', '没有签到记录'),
                  detailRow('模型', `${detail.modelCount} 个可用${detail.blockedModels && detail.blockedModels.length ? ' · 屏蔽 ' + detail.blockedModels.length + ' 个' : ''}`)),
                detail.error ? h(Alert, { bad: true }, '网关侧报错：' + detail.error) : null,
                h(Note, null, '分组 / 优先级 / 屏蔽模型 / 绑代理 要写表单，去完整面板改；这里只读。'))
              : null)
        : null)
  }

  function detailRow(label, value) {
    return h('div', { className: 'dbg-detail-item', key: label },
      h('span', null, label),
      h('span', null, value))
  }

  /* ── 渲染 ── */
  if (notReady && !data) {
    return h(Card, { title: '账号池' }, h(Alert, { bad: !running }, notReady))
  }

  return h(Fragment, null,
    toolbar,
    visible.length
      ? h(Card, {
        title: `账号（${visible.length}${visible.length !== accounts.length ? ' / ' + accounts.length : ''}）`,
        actions: selectMode && visible.length
          ? h(Btn, {
            onClick: () => {
              const all = visible.every((a) => picked[a.id])
              const next = {}
              if (!all) for (const a of visible) next[a.id] = true
              setPicked(next)
            },
          }, visible.every((a) => picked[a.id]) ? '取消全选' : '全选可见')
          : null,
      }, visible.map(accountCard))
      : h(Card, { title: '账号池' },
        h(Empty, {
          text: accounts.length ? '当前筛选下没有账号（换个筛选看看）' : '网关里还没有账号：需要在完整面板里加一个豆包工作账号',
          action: onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '去加号 ↗') : null,
        })),
    batchBar)
}

  // ═══════════════════ src/52-checkin.js ═══════════════════

// ───────────────────────── 签到 ─────────────────────────
//
// 这一页把"签到"这件事拆成三块，顺序照参考件（workbuddy 的签到页）：
//   1. **排程**：什么时候自动签（网关内排程与 Windows 计划任务共用同一份 config）；
//   2. **今日结果**：每个号今天到底签没签、拿没拿到奖励、连续第几天；
//   3. **手动补齐**：立刻签到 / 重跑启动签到校验。
//
// 两个容易做错的地方：
//   - 排程是**写到网关 config.json** 的（`/api/schedule`），不是浏览器的开关。所以编辑必须
//     是"草稿 → 保存"，不能在 onChange 里直接写；否则点一下就改一次配置文件。
//   - 签到结果要区分 `confirmed`（已签且核对过）、`pending`（上游说"处理中"）、
//     `completed`（已达活动上限，也算签过）三种。把 pending 显示成"没签"会让人反复点。

function CheckinPane(props) {
  const { g, data, running, accounts, onOpenPanel } = props
  const busy = g.busy
  const schedule = data && data.schedule ? data.schedule : null

  /* ── 排程草稿 ── */
  const [draft, setDraft] = useState(null)
  useEffect(() => {
    if (!schedule) return
    setDraft({
      providerCheckinEnabled: !!schedule.providerCheckinEnabled,
      providerCheckinHours: (schedule.providerCheckinHours || []).slice(),
      includeDisabledInTasks: !!schedule.includeDisabledInTasks,
      balanceRefreshEnabled: !!schedule.balanceRefreshEnabled,
      balanceRefreshMinutes: schedule.balanceRefreshMinutes == null ? '' : String(schedule.balanceRefreshMinutes),
      keepaliveEnabled: !!schedule.keepaliveEnabled,
      keepaliveHours: (schedule.keepaliveHours || []).slice(),
    })
    // 只在网关返回的排程变化时重置草稿（同一份值不要反复覆盖用户正在改的内容）
  }, [schedule && JSON.stringify(schedule)])

  const dirty = !!(draft && schedule && JSON.stringify(draft) !== JSON.stringify({
    providerCheckinEnabled: !!schedule.providerCheckinEnabled,
    providerCheckinHours: (schedule.providerCheckinHours || []).slice(),
    includeDisabledInTasks: !!schedule.includeDisabledInTasks,
    balanceRefreshEnabled: !!schedule.balanceRefreshEnabled,
    balanceRefreshMinutes: schedule.balanceRefreshMinutes == null ? '' : String(schedule.balanceRefreshMinutes),
    keepaliveEnabled: !!schedule.keepaliveEnabled,
    keepaliveHours: (schedule.keepaliveHours || []).slice(),
  }))

  const toggleHour = (key, hour) => {
    setDraft((prev) => {
      if (!prev) return prev
      const list = (prev[key] || []).slice()
      const index = list.indexOf(hour)
      if (index >= 0) list.splice(index, 1)
      else list.push(hour)
      list.sort((a, b) => a - b)
      return { ...prev, [key]: list }
    })
  }

  const saveSchedule = () => {
    if (!draft) return
    void g.run('schedule', () => apiSchedule({
      providerCheckinEnabled: draft.providerCheckinEnabled,
      providerCheckinHours: draft.providerCheckinHours,
      includeDisabledInTasks: draft.includeDisabledInTasks,
      balanceRefreshEnabled: draft.balanceRefreshEnabled,
      balanceRefreshMinutes: draft.balanceRefreshMinutes === '' ? undefined : Number(draft.balanceRefreshMinutes),
      keepaliveEnabled: draft.keepaliveEnabled,
      keepaliveHours: draft.keepaliveHours,
    }), {
      ok: (out) => out && out.restartRequired && out.restartRequired.length
        ? `排程已保存；网关需要重启才生效（${out.restartRequired.join(', ')}）`
        : '排程已保存',
      fail: '排程保存失败',
      after: () => { void g.refresh() },
    })
  }

  /* ── 今日分布 ── */
  const todayKey = (() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const rows = accounts.map((account) => {
    const checkin = account.checkin
    const isToday = !!(checkin && checkin.date === todayKey)
    const status = !isToday ? 'missing' : (checkin.status || 'unknown')
    return { account, status, checkin, isToday }
  })
  const count = (statuses) => rows.filter((row) => statuses.includes(row.status)).length
  const confirmed = count(['confirmed'])
  const completed = count(['completed'])
  const pending = count(['pending'])
  const failed = count(['failed', 'error'])
  const missing = count(['missing', 'unknown'])
  const checkedToday = confirmed + completed

  const startup = data && data.startupCheckin ? data.startupCheckin : null

  /* ── 排程卡 ── */
  const hourRow = (label, key, hint) => h('div', { className: 'dbg-row', style: { alignItems: 'flex-start' } },
    h('span', { className: 'dbg-label', style: { paddingTop: 4 } }, label),
    h('span', { className: 'dbg-value', style: { textAlign: 'left' } },
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: 'flex-end' } },
        Array.from({ length: 24 }, (unused, hour) => {
          const on = draft && (draft[key] || []).indexOf(hour) >= 0
          return h('button', {
            key: hour,
            type: 'button',
            className: cls2('dbg-segmented-item', on ? 'on' : null),
            style: on ? { background: 'var(--dsw-alias-brand-primary, light-dark(#0f1115, #f9fafb))', color: 'var(--dsw-alias-label-primary-foreground, light-dark(#fff, #0f1115))' } : { border: '.5px solid var(--dsw-alias-border-l2)' },
            'aria-pressed': on ? 'true' : 'false',
            onClick: () => toggleHour(key, hour),
          }, String(hour))
        })),
      hint ? h('div', { className: 'dbg-note', style: { textAlign: 'right', marginTop: 4 } }, hint) : null))

  const scheduleCard = schedule && draft
    ? h(Card, { title: '自动签到排程' },
      h(AlertRow, {
        text: h(Fragment, null,
          h('div', null, '09:00 / 21:00 各一轮，每轮每号最多提交一次，签完按 credit_log 核验到账；网关内置排程已关，真正触发的是 Windows 计划任务。'),
          h('div', { className: 'dbg-note', style: { margin: 0 } },
            draft.providerCheckinEnabled
              ? `当前：每天 ${draft.providerCheckinHours.length ? draft.providerCheckinHours.map((h) => h + ':00').join(' / ') : '（未设时点）'}`
              : '当前：自动签到已关闭，只能手动点')),
        action: h('span', { className: 'dbg-pill' },
          h('span', { className: cls2('dbg-dot', draft.providerCheckinEnabled ? 'ok' : 'bad') }),
          draft.providerCheckinEnabled ? '已开' : '已关'),
      }),
      h(Row, { label: '自动签到' },
        h(Segmented, {
          value: draft.providerCheckinEnabled ? 'on' : 'off',
          ariaLabel: '自动签到开关',
          options: [{ value: 'on', label: '开' }, { value: 'off', label: '关' }],
          onChange: (e) => setDraft((prev) => ({ ...prev, providerCheckinEnabled: e.target.value === 'on' })),
        })),
      hourRow('签到时点', 'providerCheckinHours', '按本机时区整点；保存时同步改计划任务 doubaowork2api-checkin 的触发器'),
      h(Row, { label: '额度自动刷新' },
        h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center' } },
          h(Segmented, {
            value: draft.balanceRefreshEnabled ? 'on' : 'off',
            ariaLabel: '额度自动刷新开关',
            options: [{ value: 'on', label: '开' }, { value: 'off', label: '关' }],
            onChange: (e) => setDraft((prev) => ({ ...prev, balanceRefreshEnabled: e.target.value === 'on' })),
          }),
          h(Input, {
            value: draft.balanceRefreshMinutes,
            placeholder: '分钟',
            type: 'number',
            style: { width: 84 },
            onChange: (v) => setDraft((prev) => ({ ...prev, balanceRefreshMinutes: v })),
          }))),
      h(Row, { label: '保活' },
        h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center' } },
          h(Segmented, {
            value: draft.keepaliveEnabled ? 'on' : 'off',
            ariaLabel: '保活开关',
            options: [{ value: 'on', label: '开' }, { value: 'off', label: '关' }],
            onChange: (e) => setDraft((prev) => ({ ...prev, keepaliveEnabled: e.target.value === 'on' })),
          }))),
      hourRow('保活时点', 'keepaliveHours', '强制查额度并续期凭证'),
      h(Row, { label: '已停用的号也参与任务' },
        h(Segmented, {
          value: draft.includeDisabledInTasks ? 'on' : 'off',
          ariaLabel: '停用号是否参与任务',
          options: [{ value: 'on', label: '参与' }, { value: 'off', label: '跳过' }],
          onChange: (e) => setDraft((prev) => ({ ...prev, includeDisabledInTasks: e.target.value === 'on' })),
        })),
      h(Actions, null,
        h(Btn, { primary: true, disabled: !dirty || !!busy, onClick: saveSchedule }, busy === 'schedule' ? '保存中…' : dirty ? '保存排程' : '没有改动'),
        dirty ? h(Btn, { disabled: !!busy, onClick: () => { setDraft(null) }, title: '放弃改动' }, '还原') : null,
        onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '配置页 ↗') : null),
      h(Note, null, '开关与时点写进网关 config.json 的 schedule.checkin_task_enabled / provider_checkin_hours，并同步写 Windows 计划任务；改完如果提示"需要重启"，到「概览」重启一次网关。'))
    : null

  /* ── 今日结果 ── */
  const statusPill = (status) => {
    if (status === 'confirmed') return h(Pill, { tone: 'ok', text: '已签' })
    // 2026-12-06 起：活动累计上限不再等于「停签」，09:00 / 21:00 两轮照常提交。
    if (status === 'completed') return h(Pill, { tone: '', text: '到上限·动作照做' })
    if (status === 'pending') return h(Pill, { tone: 'warn', text: '待确认（未到账）' })
    if (status === 'failed' || status === 'error') return h(Pill, { tone: 'bad', text: '失败' })
    return h(Pill, { tone: '', text: '今日未签' })
  }

  const resultCard = data
    ? h(Card, { title: '今日签到' },
      h(Stats, {
        items: [
          { key: 'checked', label: '已签 / 到上限', value: fmtInt(checkedToday), tone: accounts.length && checkedToday === accounts.length ? '' : 'warn' },
          { key: 'pending', label: '待确认（未到账）', value: fmtInt(pending), tone: pending ? 'warn' : '' },
          { key: 'missing', label: '未签', value: fmtInt(missing), tone: missing ? 'warn' : '' },
          { key: 'failed', label: '失败', value: fmtInt(failed), tone: failed ? 'bad' : '' },
        ],
      }),
      rows.length
        ? h(Table, { head: ['账号', '状态', { text: '奖励', className: 'num' }, { text: '连续 / 累计', className: 'num' }, '上次签到', '上游消息', { text: '', className: 'dbg-actions-col' }] },
          rows.map((row) => h('tr', { key: row.account.id, className: row.status === 'failed' || row.status === 'error' ? 'bad' : undefined },
            h('td', { className: 'wrap' }, row.account.name),
            h('td', null, statusPill(row.status)),
            h('td', { className: 'num' }, row.checkin && row.checkin.reward != null ? '+' + fmtNum(row.checkin.reward) : '—'),
            h('td', { className: 'num' }, row.checkin && (row.checkin.continuousDays != null || row.checkin.totalDays != null)
              ? `${row.checkin.continuousDays == null ? '—' : row.checkin.continuousDays} / ${row.checkin.totalDays == null ? '—' : row.checkin.totalDays}`
              : (row.checkin && row.checkin.lastCheckinDate ? row.checkin.lastCheckinDate : '—')),
            h('td', null, row.checkin && row.checkin.lastCheckinDate ? fmtDate(row.checkin.lastCheckinDate) : '—'),
            h('td', { className: 'wrap' }, (row.checkin && row.checkin.message) || (row.checkin && row.checkin.lastQueryAt ? `查询于 ${fmtTime(row.checkin.lastQueryAt)}` : '—')),
            h('td', { className: 'dbg-actions-col' },
              h(Btn, {
                disabled: !!busy,
                onClick: () => void g.run('checkin:' + row.account.id, () => apiCheckin([row.account.id], { claim: true }), {
                  ok: '已重新签到',
                  fail: '签到失败',
                }),
              }, busy === 'checkin:' + row.account.id ? '签到中…' : row.status === 'confirmed' ? '重新签到' : '签到')))))
        : h(Empty, { text: '还没有账号可以签到', action: onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '去加号 ↗') : null }),
      h(Actions, null,
        h(Btn, {
          primary: true,
          disabled: !!busy || !accounts.length,
          onClick: () => void g.run('checkin:all', () => apiCheckin([], { claim: true }), {
            ok: (out) => `签到完成：到账 ${out.summary.settled ?? 0}/${out.summary.total} · 回执已签 ${out.summary.confirmed} · 到上限 ${out.summary.completed} · 待确认 ${out.summary.pending} · 失败 ${out.summary.failed}`,
            fail: '全部签到失败',
          }),
        }, busy === 'checkin:all' ? '签到中…' : '全部签到'),
        h(Btn, {
          disabled: !!busy || !accounts.length,
          title: '逐号发一条最短对话，确认凭证还能用（签到之外的第二道校验）',
          onClick: () => void g.run('ops:liveness', () => apiOps('liveness'), { ok: '全部测活完成', fail: '全部测活失败' }),
        }, busy === 'ops:liveness' ? '测活中…' : '全部测活')))
    : null

  /* ── 启动签到（网关启动/重启时自己跑一遍全量签到并核对结果） ── */
  const startupCard = startup && startup.at
    ? h(Card, { title: '启动签到校验' },
      h(Row, { label: '触发 / 时刻' }, `${startup.reason || '—'} · ${fmtTime(startup.at)}`),
      h(Row, { label: '结果' },
        startup.running
          ? h(Pill, { tone: 'warn', text: '正在跑' })
          : startup.verified ? h(Pill, { tone: 'ok', text: '已核对（无失败）' }) : h(Pill, { tone: 'bad', text: '有失败项' })),
      startup.summary
        ? h(Row, { label: '构成' }, `到账 ${startup.settled ?? '—'}/${startup.summary.total} · 回执已签 ${startup.summary.confirmed} · 待确认 ${startup.summary.pending} · 到上限 ${startup.summary.completed} · 失败 ${startup.summary.failed}`)
        : null,
      startup.summary
        ? h(Row, { label: '到账核验' }, startup.unsettled
          ? h(Pill, { tone: 'warn', text: `未到账 ${startup.unsettled} 个（见下表）` })
          : h(Pill, { tone: 'ok', text: 'credit_log 全部到账' }))
        : null,
      startup.ms != null ? h(Row, { label: '耗时 / 轮次' }, `${fmtDuration(startup.ms)} · ${startup.attempts || 1} 轮`) : null,
      startup.note ? h(Note, null, startup.note) : null,
      startup.debug && startup.debug.lastError ? h(Alert, { bad: true }, '排程侧报错：' + startup.debug.lastError) : null,
      startup.rows && startup.rows.length
        ? h(Table, { head: ['账号', '今日已签', { text: '奖励', className: 'num' }, { text: '连续 / 累计', className: 'num' }, '消息'] },
          startup.rows.map((row) => h('tr', { key: row.id || row.name, className: row.ok === false ? 'bad' : undefined },
            h('td', { className: 'wrap' }, row.name || row.id),
            h('td', null, row.checkedInToday ? h(Pill, { tone: 'ok', text: '是' }) : row.pending ? h(Pill, { tone: 'warn', text: '待确认' }) : h(Pill, { tone: 'bad', text: '否' })),
            h('td', { className: 'num' }, row.reward != null ? '+' + fmtNum(row.reward) : '—'),
            h('td', { className: 'num' }, `${row.continuousDays == null ? '—' : row.continuousDays} / ${row.totalDays == null ? '—' : row.totalDays}`),
            h('td', { className: 'wrap' }, row.error || row.message || '—'))))
        : null,
      h(Actions, null,
        h(Btn, {
          disabled: !!busy || (startup && startup.running),
          title: '立刻再跑一遍全量签到并核对（上游幂等，重复跑不会多发奖励）',
          onClick: () => void g.run('startup:rerun', () => apiStartup(true), {
            ok: '已重跑启动签到', fail: '启动签到失败', after: () => { void g.refresh() },
          }),
        }, busy === 'startup:rerun' ? '检测中…' : '重跑校验')))
    : null

  if (notReadyToShow(data, running)) {
    return h(Fragment, null,
      h(Card, { title: '签到' },
        h(Alert, { bad: true }, props.notReady || '网关没有在跑：签到状态来自网关，先把它拉起来。'),
        h(Actions, null,
          h(Btn, {
            primary: true,
            disabled: busy === 'power:start',
            onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
          }, busy === 'power:start' ? '启动中…' : '启动网关'))))
  }

  return h(Fragment, null, scheduleCard, resultCard, startupCard)
}

/** 页面级的"还没有数据"判据：网关没跑，或状态还没回来。 */
function notReadyToShow(data, running) {
  return !data || !running
}

  // ═══════════════════ src/53-usage.js ═══════════════════

// ───────────────────────── 用量分区（53-usage） ─────────────────────────
//
// 这一页**只读**：关键读数（`/api/usage` 的 totals）→ 逐小时请求柱图（`series`）→
// 模型用量（`by_model`）→ 账号额度构成（`/api/state` 的 accounts.balance/packages）→
// 请求最近记录（`/api/requests`）→ 积分流水（`/api/credits`）。
//
// 三条不能照抄参考件（dsh-plugin-workbuddy `client.js` 6429-7030）的地方：
//   1. 参考件的折线图指 `recharts`，这里没有那个库 —— 用**手写 SVG**（`h('rect')` 逐桶一根柱），
//      数据是宿主 `/api/usage?hours=N` 的 `series[]`（真时间序列，`t` = 本地小时桶）。
//      上游 `series` 是**稀疏**的（只有产生过请求的小时才有一行），所以这里按窗口补零对齐：
//      补的是"那小时确实没请求"，不是编造数据；稀疏桶数单独写在图例里。
//   2. KPI 不复用 `Metric` 组件：CSS `.dbg-usage-kpi` 要求 `span` + `b` + `small.dbg-usage-kpi-hint`
//      三段结构，而 `Metric` 只有 label/value 两个插槽、也不收额外 className。所以用局部组件
//      `UsageKpi` 按 CSS 拼，类名仍是 `.dbg-metric.dbg-usage-kpi`（tone 只走 CSS 定义过的
//      `.warn` / `.bad` / `.attention` / `.brand`）。
//   3. 上游对"没开 usage 记账 / 老版本"的请求**不回报 token 与扣费**：`total_tokens` 会是 0
//      而 `unknown_tokens` 不是 0。这种情况显示 `—` 并把次数写进小字，绝不把"不知道"显示成 0。

/** 上游数字口径（照宿主的 `num()`）：只认有限数字，其余一律 `null`——`null` 与 `0` 是两件事。 */
function UsageNum(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** 本地小时桶的键（与上游 `series[].t` 同格式：`2026-12-03T23`，不要拼分钟）。 */
function UsageBucketKey(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + 'T' + pad(date.getHours())
}

/** 桶的轴标签：`12-03 23 时`（比 `fmtTime` 短，柱图下面一行放得下）。 */
function UsageBucketLabel(key) {
  return String(key || '').slice(5).replace('T', ' ') + ' 时'
}

/**
 * 把稀疏的 `series[]` 铺成「最近 N 小时逐小时桶」。
 *
 * 上游只返回**有请求的小时**（实测 168 小时窗口只有 9 个桶），直接按点数画柱会把
 * 3 天的空档压成一格，看起来像"一直在用"。所以以当前整点为锚、按小时倒推补零：
 * 补出来的 0 是事实（那小时没有请求），不是编造。
 */
function UsageBuckets(series, hours) {
  const byKey = new Map()
  for (const row of series || []) {
    if (row && row.t) byKey.set(String(row.t), row)
  }
  const anchor = new Date()
  anchor.setMinutes(0, 0, 0)
  const span = Math.max(1, Math.min(720, Number(hours) || 168))
  const out = []
  for (let offset = span - 1; offset >= 0; offset -= 1) {
    const key = UsageBucketKey(new Date(anchor.getTime() - offset * 3600000))
    const row = byKey.get(key)
    out.push({
      key: key,
      label: UsageBucketLabel(key),
      requests: row ? (UsageNum(row.requests) || 0) : 0,
      errors: row ? (UsageNum(row.errors) || 0) : 0,
      latency: row ? UsageNum(row.avg_latency_ms) : null,
      sparse: !!row,
    })
  }
  return out
}

/**
 * 额度包聚合：把每个账号的 `packages[{name, total, used, expiresAt}]` 按**名称**合并。
 *
 * 同一个"每日签到额度"包在每个号上各有一条，逐号铺开只会变成一屏重复行；合并后才是
 * "这个池子总共有多少、用了多少、最近什么时候到期"。`total` / `used` 各自独立累加
 * （某条缺 total 不该把整行的 used 也吞掉），两者都拿得到才给"剩余"，否则剩余是未知。
 */
function UsagePackages(accounts) {
  const byName = new Map()
  let earliestExpiry = ''
  let earliestMs = Infinity
  for (const account of accounts || []) {
    const list = Array.isArray(account && account.packages) ? account.packages : []
    for (const pkg of list) {
      if (!pkg || typeof pkg !== 'object') continue
      const name = String(pkg.name || '未命名额度包')
      const total = UsageNum(pkg.total)
      const used = UsageNum(pkg.used)
      const expiresAt = pkg.expiresAt ? String(pkg.expiresAt) : ''
      const entry = byName.get(name) || { name: name, total: null, used: null, expiresAt: '', count: 0 }
      if (total !== null) entry.total = (entry.total === null ? 0 : entry.total) + total
      if (used !== null) entry.used = (entry.used === null ? 0 : entry.used) + used
      entry.count += 1
      if (expiresAt) {
        const ms = UsageWhen(expiresAt)
        if (Number.isFinite(ms)) {
          // 同名包在不同号上到期日不同：取**最早**那个才是要盯的
          if (!entry.expiresAt || ms < UsageWhen(entry.expiresAt)) entry.expiresAt = expiresAt
          if (ms < earliestMs) { earliestMs = ms; earliestExpiry = expiresAt }
        }
      }
      byName.set(name, entry)
    }
  }
  const items = Array.from(byName.values()).map((entry) => ({
    name: entry.name,
    total: entry.total,
    used: entry.used,
    left: entry.total !== null && entry.used !== null ? Math.max(0, entry.total - entry.used) : null,
    expiresAt: entry.expiresAt,
    count: entry.count,
  })).sort((a, b) => (b.total === null ? -1 : b.total) - (a.total === null ? -1 : a.total))
  let total = null
  let used = null
  for (const item of items) {
    if (item.total !== null) total = (total === null ? 0 : total) + item.total
    if (item.used !== null) used = (used === null ? 0 : used) + item.used
  }
  return {
    items: items,
    total: total,
    used: used,
    left: total !== null && used !== null ? Math.max(0, total - used) : null,
    earliestExpiry: earliestExpiry,
  }
}

/** 时间戳毫秒值（拿不到返回 `Infinity`，排序时垫底）。 */
function UsageWhen(value) {
  const d = toDate(value)
  return d ? d.getTime() : Infinity
}

/**
 * 到期状态：`daysLeft` 是唯一判据（与账号页、概览页同一口径）。
 * 已过期 → `.dbg-expiry-urgent`（bad 语义）；7 天内 → `.dbg-expiry-soon`（warn 语义）。
 * 两个类只改颜色，不改结构。
 */
function UsageExpiryOf(expiresAt) {
  const days = daysLeft(expiresAt)
  if (days === null) return { text: '没有到期时间', className: '' }
  if (days <= 0) return { text: fmtDate(expiresAt) + ' · 已过期 ' + Math.abs(days) + ' 天', className: 'dbg-expiry-urgent' }
  return {
    text: fmtDate(expiresAt) + ' · ' + fmtRelative(expiresAt) + '到期',
    className: days <= 7 ? 'dbg-expiry-soon' : '',
  }
}

/** 已用占比的条色：用完 = bad，85% 以上 = warn，其余走 `.dbg-bar` 的默认绿色。 */
function UsageBarTone(used, total) {
  const pct = fmtPct(used, total)
  if (pct === null) return ''
  if (pct >= 100) return 'bad'
  if (pct >= 85) return 'warn'
  return ''
}

/** 积分来源标签。只翻已知的几类（网关 schedule 里的排期类别），认不出的原样显示。 */
function UsageSourceLabel(source) {
  const key = String(source || '')
  const labels = { checkin: '签到', travel: '旅行', activity: '活动', growth: '成长任务', blackcat: '黑猫活动', keepalive: '保活', task: '任务' }
  return labels[key] || key || '—'
}

/** token 口径：`total_tokens` 有值才算知道；`unknown_tokens` 是"没回报的请求数"。 */
function UsageTokenText(totals) {
  if (!totals) return { value: '—', hint: '还没有 totals' }
  const total = UsageNum(totals.total_tokens) || 0
  const unknown = UsageNum(totals.unknown_tokens) || 0
  const prompt = UsageNum(totals.prompt_tokens) || 0
  const completion = UsageNum(totals.completion_tokens) || 0
  if (!total && !prompt && !completion) {
    return {
      value: '—',
      hint: unknown ? fmtInt(unknown) + ' 次请求未回报 token' : '网关没有回报 token',
    }
  }
  return {
    value: fmtInt(total),
    hint: fmtInt(prompt) + ' 输入 · ' + fmtInt(completion) + ' 输出' + (unknown ? ' · ' + fmtInt(unknown) + ' 次未回报' : ''),
  }
}

/** KPI 小卡：结构照 CSS `.dbg-usage-kpi`（span + b + small.dbg-usage-kpi-hint）。 */
function UsageKpi(props) {
  return h('div', { className: cls2('dbg-metric dbg-usage-kpi', props.tone || '') },
    h('span', null, props.label),
    h('b', null, props.value),
    props.hint ? h('small', { className: 'dbg-usage-kpi-hint' }, props.hint) : null)
}

/**
 * 逐小时请求柱图（手写 SVG）。
 *
 * 为什么不用 `dbg-chart-tooltip` 之外的任何现成图形：面板里没有图表库，`recharts` 也不能装。
 * 颜色一律取宿主主题变量（和 `.dbg-meter>i` 同一个 `--dsw-alias-label-primary`），
 * 不在代码里写死色值 —— 暗色主题和容器查询档位才不会错。
 */
function UsageChart(props) {
  const buckets = props.buckets || []
  const hover = props.hover
  const width = 720
  const height = 120
  const max = props.max || 1
  const step = width / Math.max(buckets.length, 1)
  const barWidth = Math.max(1, step * 0.68)
  const ink = 'var(--dsw-alias-label-primary, light-dark(#1f2328,#e8eaed))'
  const grid = 'var(--dsw-alias-border-l2, light-dark(#0000001f,#ffffff2e))'
  const hovered = hover >= 0 && hover < buckets.length ? buckets[hover] : null
  const children = [
    // 网格：0 / 50% / 100%，用类名做不到（SVG 里没有对应的 CSS 规则），只能内联主题变量
    [0, 0.5, 1].map((ratio, index) => h('line', {
      key: 'g' + index,
      x1: 0, x2: width,
      y1: height - ratio * height, y2: height - ratio * height,
      stroke: grid,
      strokeWidth: 1,
      strokeDasharray: index === 2 ? undefined : '2 3',
      vectorEffect: 'non-scaling-stroke',
    })),
    buckets.map((bucket, index) => {
      const bar = max > 0 ? (bucket.requests / max) * height : 0
      return h('rect', {
        key: 'b' + index,
        x: index * step + (step - barWidth) / 2,
        y: height - bar,
        width: barWidth,
        height: Math.max(bucket.requests > 0 ? 1 : 0, bar),
        rx: Math.min(2, barWidth / 2),
        fill: ink,
        opacity: hovered && hovered.key !== bucket.key ? 0.45 : 1,
      })
    }),
    buckets.map((bucket, index) => h('rect', {
      key: 'h' + index,
      x: index * step,
      y: 0,
      width: step,
      height: height,
      fill: 'transparent',
      onMouseEnter: () => { if (props.onHover) props.onHover(index) },
      onMouseLeave: () => { if (props.onHover) props.onHover(-1) },
    })),
  ]
  return h('div', { className: 'dbg-chart-wrap' },
    h('svg', {
      className: 'dbg-chart',
      viewBox: '0 0 ' + width + ' ' + height,
      role: 'img',
      'aria-label': '逐小时请求数',
    }, children),
    hovered
      ? h('div', {
        className: 'dbg-chart-tooltip dbg-usage-bar-tooltip',
        style: { left: ((hover + 0.5) / Math.max(buckets.length, 1)) * 100 + '%' },
      },
        h('strong', null, hovered.label),
        h('div', null, h('span', null, '请求'), h('b', null, fmtInt(hovered.requests))),
        h('div', null, h('span', null, '失败'), h('b', null, fmtInt(hovered.errors))),
        h('div', null, h('span', null, '平均延迟'), h('b', null, hovered.latency === null ? '—' : fmtInt(Math.round(hovered.latency)) + ' ms')))
      : null)
}

/**
 * 「网关没跑 / 读不到状态」的统一空态。
 * 用量这一页没有本地缓存可看：用量账本、额度快照、请求记录全在网关那边，
 * 所以这里必须是"一句为什么 + 一个能点的动作"，而不是一屏 0。
 */
function UsageOffline(props) {
  const g = props.g
  const busy = !!(g && g.busy === 'power:start')
  return h(Card, { title: '用量' },
    h(Empty, {
      text: props.reason || '网关进程没有在跑：用量账本、额度快照、请求记录都由网关持有，先把它拉起来。',
      action: h(Btn, {
        primary: true,
        disabled: busy,
        title: '启动 DoubaoWork2API 网关进程',
        onClick: () => {
          void g.run('power:start', () => apiPower('start'), {
            ok: '网关已启动',
            fail: '网关启动失败',
            after: () => { void g.refresh() },
          })
        },
      }, busy ? '启动中…' : '启动网关'),
    }),
    h(Note, null, '启动后这一页会自动出现：用量来自网关的 usage 账本，额度来自账号的额度快照（`packages`），积分流水来自签到账本（`credit_log`）。'))
}

/** 用量分区。 */
function UsagePane(props) {
  const g = props.g
  const data = props.data
  const running = !!props.running
  const accounts = Array.isArray(props.accounts) ? props.accounts : []
  const gw = props.gw || (data && data.gateway) || null

  // 五个只读接口。范围只影响 `/api/usage`；请求与积分各有自己的条目上限。
  // 网关没跑时全部禁用 —— 否则每分钟白打一堆必然失败的请求（拿到的旧值继续显示）。
  const [hours, setHours] = useState(168)
  const [hoverBucket, setHoverBucket] = useState(-1)
  const [showFailedOnly, setShowFailedOnly] = useState(false)
  const [showAllModels, setShowAllModels] = useState(false)
  const [showAllAccounts, setShowAllAccounts] = useState(false)
  const usage = useJson('/api/usage?hours=' + hours, { intervalMs: 60000, enabled: running })
  const requests = useJson('/api/requests?limit=60', { intervalMs: 15000, enabled: running })
  const credits = useJson('/api/credits?limit=50', { intervalMs: 60000, enabled: running })
  const insights = useJson('/api/insights', { intervalMs: 60000, enabled: running })

  /* ── 硬性空态：先区分"还没读到"与"网关没跑" ── */
  const stateLoading = !data && !!(g && g.state && g.state.loading)
  const powerLoading = !!(g && g.power && g.power.loading && !g.power.data)
  if (!running) {
    if (stateLoading || powerLoading) return h(Card, { title: '用量' }, h(Loading, { text: '正在读取网关状态…' }))
    return h(UsageOffline, { g: g })
  }
  if (!data) {
    if (stateLoading || powerLoading) return h(Card, { title: '用量' }, h(Loading, { text: '正在读取网关状态…' }))
    return h(UsageOffline, {
      g: g,
      reason: '读不到网关状态（' + String((g && g.state && g.state.error) || '没有返回内容') + '）：账号额度就在那份快照里，先确认网关是否还活着。',
    })
  }

  /* ── 用量账本 ── */
  const usageBody = usage.data || null
  const totals = (usageBody && usageBody.totals) || null
  const series = (usageBody && Array.isArray(usageBody.series)) ? usageBody.series : []
  const byModel = (usageBody && Array.isArray(usageBody.by_model)) ? usageBody.by_model : []
  const usagePending = !usageBody && !!usage.loading
  const buckets = UsageBuckets(series, hours)
  const bucketRequests = buckets.reduce((sum, bucket) => sum + bucket.requests, 0)
  const bucketErrors = buckets.reduce((sum, bucket) => sum + bucket.errors, 0)
  const bucketPeak = buckets.reduce((max, bucket) => (bucket.requests > max ? bucket.requests : max), 0)
  const bucketActive = buckets.filter((bucket) => bucket.requests > 0).length
  const rangeLabel = hours === 24 ? '最近 24 小时' : hours === 168 ? '最近 7 天' : '最近 30 天'

  /* ── 关键读数 ── */
  const totalRequests = totals ? UsageNum(totals.requests) : null
  const totalErrors = totals ? (UsageNum(totals.errors) || 0) : null
  const tokens = UsageTokenText(totals)
  // 成功率只用窗口内的 totals 自己算（`metrics.success_rate` 的刻度上游没写明，不去猜 0–1 还是 0–100）
  const successRate = totalRequests ? ((totalRequests - (totalErrors || 0)) / totalRequests) * 100 : null
  const creditSamples = totals ? (UsageNum(totals.credit_samples) || 0) : 0
  const totalCredits = totals ? UsageNum(totals.credits) : null
  const avgLatency = totals ? UsageNum(totals.avg_latency_ms) : null

  const usableAccounts = accounts.filter((account) => account && !account.disabled && !account.paused).length
  const stoppedAccounts = accounts.length - usableAccounts
  const stickyRaw = insights.data && insights.data.stickySessions
  const sticky = Number.isFinite(Number(stickyRaw)) ? Number(stickyRaw) : (gw ? UsageNum(gw.stickySessions) : null)
  const keySummary = (insights.data && insights.data.keys) || null
  const keyCount = keySummary ? UsageNum(keySummary.count) : null
  const keyEnabled = keySummary ? UsageNum(keySummary.enabled) : null

  const kpiGrid = usagePending
    ? h(Loading, { text: '正在读取用量账本…' })
    : h('div', { className: 'dbg-usage-kpis' },
      h(UsageKpi, {
        label: '请求数',
        value: totalRequests === null ? '—' : fmtInt(totalRequests),
        hint: totalErrors ? '失败 ' + fmtInt(totalErrors) + ' 次' : '窗口内全部成功',
        tone: totalRequests && totalErrors && totalErrors === totalRequests ? 'bad' : '',
      }),
      h(UsageKpi, { label: 'tokens', value: tokens.value, hint: tokens.hint }),
      h(UsageKpi, {
        label: '扣费（credits）',
        value: totalCredits === null || !creditSamples ? '—' : fmtNum(totalCredits),
        hint: creditSamples ? '已回报扣费 ' + fmtInt(creditSamples) + ' 次' : '网关没有回报扣费',
        tone: 'brand',
      }),
      h(UsageKpi, {
        label: '成功率',
        value: successRate === null ? '—' : successRate.toFixed(1) + '%',
        hint: totalRequests === null ? '窗口内还没有请求' : fmtInt(totalRequests) + ' 次 · 失败 ' + fmtInt(totalErrors || 0) + ' 次',
        tone: successRate === null ? '' : (successRate < 75 ? 'bad' : (successRate < 90 ? 'attention' : '')),
      }),
      h(UsageKpi, {
        label: '账号 / 可用',
        value: fmtInt(accounts.length) + ' / ' + fmtInt(usableAccounts),
        hint: !accounts.length ? '网关没有返回账号' : (stoppedAccounts ? '停用或暂停 ' + fmtInt(stoppedAccounts) + ' 个' : '全部参与派发'),
        tone: accounts.length && !usableAccounts ? 'bad' : '',
      }),
      h(UsageKpi, {
        label: '平均延迟',
        value: avgLatency === null ? '—' : fmtInt(Math.round(avgLatency)) + ' ms',
        hint: avgLatency === null ? '窗口内还没有请求' : '完整响应耗时均值',
      }))

  /* ── 逐小时柱图 ── */
  const chartBody = usagePending
    ? h(Loading, { text: '正在读取用量时间序列…' })
    : bucketRequests
      ? h(Fragment, null,
        h('div', { className: 'dbg-usage-trend-facts' },
          h('div', null, h('span', null, '合计'), h('strong', null, fmtInt(bucketRequests))),
          h('div', null, h('span', null, '峰值 / 小时'), h('strong', null, fmtInt(bucketPeak))),
          h('div', null, h('span', null, '活跃小时'), h('strong', null, fmtInt(bucketActive) + ' / ' + fmtInt(buckets.length))),
          h('div', null, h('span', null, '失败'), h('strong', null, fmtInt(bucketErrors)))),
        h(UsageChart, {
          buckets: buckets,
          max: bucketPeak,
          hover: hoverBucket,
          onHover: setHoverBucket,
        }),
        h('div', { className: 'dbg-chart-legend' },
          h('span', null, '柱 = 每小时请求数'),
          h('span', null, buckets[0] ? buckets[0].label : '—'),
          h('span', null, '→'),
          h('span', null, buckets.length ? buckets[buckets.length - 1].label : '—'),
          h('span', null, '有数据的桶 ' + fmtInt(bucketActive) + ' 个')),
        h(Note, null,
          '上游 `series` 只给**产生过请求的小时**（实测 ' + rangeLabel + ' 里 ' + fmtInt(bucketActive) + ' 个桶）：空档按 0 补，是"那小时确实没请求"，不是缺数据。',
          '要连续曲线与按天聚合，点右上角「完整面板 ↗」进网关的「用量」页。'))
      : h(Empty, { text: rangeLabel + '没有请求：网关收到模型调用后这里才会出柱。' })

  /* ── 模型用量 ── */
  const modelRows = byModel.map((row) => ({
    model: String((row && row.key) || '未知模型'),
    requests: UsageNum(row && row.requests) || 0,
    errors: UsageNum(row && row.errors) || 0,
    tokens: UsageNum(row && row.total_tokens) || 0,
    unknownTokens: UsageNum(row && row.unknown_tokens) || 0,
    credits: UsageNum(row && row.credits),
    creditSamples: UsageNum(row && row.credit_samples) || 0,
    latency: UsageNum(row && row.avg_latency_ms),
  })).sort((a, b) => b.requests - a.requests)
  const modelPeak = modelRows.reduce((max, row) => (row.requests > max ? row.requests : max), 0)
  const visibleModels = showAllModels ? modelRows : modelRows.slice(0, 8)

  const modelBody = usagePending
    ? h(Loading, { text: '正在读取模型用量…' })
    : modelRows.length
      ? h(Fragment, null,
        h('div', { className: 'dbg-usage-model-list' }, visibleModels.map((row) => h('div', { className: 'dbg-usage-model-row', key: row.model },
          h('div', { className: 'dbg-usage-model-head' },
            h('div', { className: 'dbg-usage-model-name' }, h('strong', null, row.model)),
            h('div', { className: 'dbg-usage-model-nums' },
              h('b', null, fmtInt(row.requests)),
              h('span', null, '次'))),
          h(Meter, {
            value: row.requests,
            max: modelPeak,
            title: '占窗口内最高模型（' + fmtInt(modelPeak) + ' 次）的 ' + (fmtPct(row.requests, modelPeak) || 0) + '%',
          }),
          h('div', { className: 'dbg-usage-model-meta' },
            h('span', null, row.tokens ? fmtInt(row.tokens) + ' tokens' : (row.unknownTokens ? fmtInt(row.unknownTokens) + ' 次未回报 token' : '未回报 token')),
            h('span', null, row.creditSamples && row.credits !== null ? fmtNum(row.credits) + ' 扣费' : '未回报扣费'),
            h('span', null, row.latency === null ? '— 延迟' : fmtInt(Math.round(row.latency)) + ' ms'),
            row.errors ? h('span', null, '失败 ' + fmtInt(row.errors) + ' 次') : null)))),
        modelRows.length > 8
          ? h('div', { className: 'dbg-usage-model-more' },
            h(Btn, {
              className: 'is-sm',
              onClick: () => setShowAllModels((value) => !value),
              title: showAllModels ? '只看前 8 个模型' : '显示全部模型的用量',
            }, showAllModels ? '收起，只看前 8 个' : '显示全部',
            h('span', { className: 'dbg-usage-model-more-count' }, String(modelRows.length))))
          : null)
      : h(Empty, { text: rangeLabel + '没有模型用量：上游 `by_model` 为空。' })

  /* ── 账号额度构成 ── */
  const packages = UsagePackages(accounts)
  const packagesBody = packages.items.length
    ? h(Fragment, null,
      h('div', { className: 'dbg-quota-head' },
        h('div', null,
          h('div', { className: 'dbg-quota-label' }, '额度包剩余（全部账号聚合）'),
          h('div', { className: 'dbg-quota-total' }, packages.left === null ? '—' : fmtNum(packages.left))),
        h('div', { className: 'dbg-usage-range-label' },
          '共 ' + fmtInt(packages.items.length) + ' 类 · ' + fmtInt(packages.items.reduce((sum, item) => sum + item.count, 0)) + ' 条包记录')),
      h('div', { className: 'dbg-quota-pkgs' }, packages.items.map((item) => {
        const expiry = UsageExpiryOf(item.expiresAt)
        const pct = fmtPct(item.used, item.total)
        return h('div', { className: 'dbg-quota-pkg', key: item.name },
          h('div', { className: 'dbg-quota-pkg-head' },
            h('span', { className: 'dbg-quota-pkg-name' }, item.name),
            h('span', { className: 'dbg-quota-pkg-num' },
              '剩余 ' + (item.left === null ? '—' : fmtNum(item.left)) + ' / 总量 ' + (item.total === null ? '—' : fmtNum(item.total)))),
          h('div', { className: 'dbg-bar', title: pct === null ? '上游没有回报总量' : '已用 ' + pct + '%' },
            h('i', { className: UsageBarTone(item.used, item.total), style: { width: (pct === null ? 0 : pct) + '%' } })),
          h('div', { className: 'dbg-quota-pkg-meta' },
            h('span', null, '已用 ' + (item.used === null ? '—' : fmtNum(item.used)) + ' · ' + fmtInt(item.count) + ' 条'),
            h('span', { className: cls2('dbg-quota-expiry', expiry.className) },
              h('span', { className: 'dbg-quota-expiry-dot' }),
              expiry.text)))
      })),
      h(Note, null,
        '最近到期：' + (packages.earliestExpiry ? fmtDate(packages.earliestExpiry) + '（' + fmtRelative(packages.earliestExpiry) + '）' : '上游没有给额度包到期时间'),
        ' · 剩余 = 总量 − 已用（两者都拿得到才算）；上游把 `hidden:true` 的包过滤掉了，这里只是宿主透出的那些。'))
    : h(Empty, { text: '网关没有回报额度包：账号的 `packages` 全为空（上游面板「账号」页的额度详情同样为空）。' })

  const ranked = accounts.map((account) => ({
    account: account,
    balance: UsageNum(account && account.balance),
    days: daysLeft(account && account.sessionExpiresAt),
  })).sort((a, b) => {
    const av = a.balance === null ? -1 : a.balance
    const bv = b.balance === null ? -1 : b.balance
    if (bv !== av) return bv - av
    return String((a.account && a.account.name) || '').localeCompare(String((b.account && b.account.name) || ''), 'zh-CN')
  })
  const maxBalance = ranked.reduce((max, item) => (item.balance !== null && item.balance > max ? item.balance : max), 0)
  const visibleAccounts = showAllAccounts ? ranked : ranked.slice(0, 6)

  const accountsBody = accounts.length
    ? h(Fragment, null,
      h(Table, {
        head: [
          { text: '账号', className: 'wrap' },
          { text: '剩余额度 / 占比', className: 'num' },
          { text: '额度快照', className: 'num' },
          { text: '登录态剩余', className: 'num' },
        ],
      }, visibleAccounts.map((item) => {
        const account = item.account || {}
        const unit = String(account.balanceUnit || '额度')
        const when = account.balanceAt
        return h('tr', { key: account.id || account.name },
          h('td', { className: 'wrap' },
            h('div', null, String(account.name || '未命名账号')),
            account.disabled ? h(Pill, { tone: 'bad', text: '已停用' }) : account.paused ? h(Pill, { tone: 'warn', text: '已暂停' }) : null),
          h('td', { className: 'num' },
            h('div', null, item.balance === null ? '—' : fmtNum(item.balance) + ' ' + unit),
            h('div', { style: { width: '96px', marginInlineStart: 'auto', marginTop: '5px' } },
              h(Meter, { value: item.balance, max: maxBalance, title: item.balance === null ? '没有额度快照' : '相对额度最高的账号' }))),
          h('td', { className: 'num', title: when ? fmtDate(when) + ' ' + fmtClock(when) + ' · ' + fmtRelative(when) : '没有额度快照' },
            when ? fmtTime(when) : '—'),
          h('td', { className: 'num' },
            item.days === null
              ? '—'
              : h(Pill, {
                tone: item.days <= 0 ? 'bad' : (item.days <= 7 ? 'warn' : ''),
                text: item.days <= 0 ? '已过期 ' + Math.abs(item.days) + ' 天' : item.days + ' 天',
                title: account.sessionExpiresAt ? fmtDate(account.sessionExpiresAt) + ' ' + fmtRelative(account.sessionExpiresAt) : '',
              })))
      })),
      ranked.length > 6
        ? h('div', { className: 'dbg-usage-model-more' },
          h(Btn, {
            className: 'is-sm',
            onClick: () => setShowAllAccounts((value) => !value),
            title: showAllAccounts ? '只看前 6 个' : '显示全部账号的额度排行',
          }, showAllAccounts ? '收起，只看前 6 个' : '另有 ' + fmtInt(ranked.length - 6) + ' 个，显示全部',
          h('span', { className: 'dbg-usage-model-more-count' }, String(ranked.length))))
        : null,
      h(Note, null,
        '排序按剩余额度从多到少；没有额度快照的账号排在最后并显示「—」（不是 0 额度）。登录态剩余 ≤ 7 天标黄、已过期标红。'))
    : h(Empty, { text: '网关没有返回任何平台账号：到「账号」页确认账号池是否为空。' })

  /* ── 最近请求 ── */
  const requestBody = requests.data || null
  const requestEntries = requestBody && Array.isArray(requestBody.entries) ? requestBody.entries : []
  const metrics = (requestBody && requestBody.metrics) || null
  const failedCount = requestEntries.filter((row) => row && row.ok === false).length
  const visibleRequests = showFailedOnly ? requestEntries.filter((row) => row && row.ok === false) : requestEntries

  const requestFacts = h('div', { className: 'dbg-usage-trend-facts' },
    h('div', null, h('span', null, '进行中'), h('strong', null, metrics && metrics.inFlight !== null ? fmtInt(metrics.inFlight) : '—')),
    h('div', null, h('span', null, '已失败'), h('strong', null, metrics && metrics.failed !== null ? fmtInt(metrics.failed) : (requestEntries.length ? fmtInt(failedCount) : '—'))),
    h('div', null, h('span', null, '粘性会话'), h('strong', null, sticky === null ? '—' : fmtInt(sticky))),
    h('div', null, h('span', null, '客户端密钥'), h('strong', null, keyCount === null ? '—' : fmtInt(keyCount) + (keyEnabled === null ? '' : ' / ' + fmtInt(keyEnabled) + ' 启用'))))

  const requestTable = !requests.data && requests.loading
    ? h(Loading, { text: '正在读取请求记录…' })
    : visibleRequests.length
      ? h(Table, {
        head: [
          { text: '时间' },
          { text: '模型', className: 'wrap' },
          { text: '账号', className: 'wrap' },
          { text: '耗时', className: 'num' },
          { text: '结果', className: 'num' },
        ],
      }, visibleRequests.map((row, index) => {
        const failed = row && row.ok === false
        return h('tr', { key: String((row && row.request_id) || '') + '|' + index, className: failed ? 'bad' : '' },
          h('td', { title: row && row.time ? fmtDate(row.time) + ' ' + fmtClock(row.time) : '' },
            row && row.time ? fmtClock(row.time) : '—'),
          h('td', { className: 'wrap' }, String((row && row.model) || '—')),
          h('td', { className: 'wrap' }, String((row && row.account) || (row && row.account_id) || '—')),
          h('td', {
            className: 'num',
            title: row && row.attempts > 1 ? '上游重试 ' + fmtInt(row.attempts - 1) + ' 次' : '',
          }, row && row.duration_ms !== null && row.duration_ms !== undefined ? fmtInt(row.duration_ms) + ' ms' : '—'),
          h('td', {
            className: 'num',
            title: failed ? String((row && row.error) || (row && row.outcome) || '失败').slice(0, 240) : '',
          }, h(Pill, {
            tone: failed ? 'bad' : 'ok',
            text: (row && row.status ? String(row.status) : '—') + (failed ? ' 失败' : ' 成功'),
          })))
      }))
      : h(Empty, {
        text: showFailedOnly
          ? '最近 ' + fmtInt(requestEntries.length) + ' 条请求里没有失败。'
          : '网关还没有请求记录（`request_logs` 为空）：从客户端调一次模型就会出条目。',
      })

  /* ── 积分流水 ── */
  const creditBody = credits.data || null
  const creditEntries = creditBody && Array.isArray(creditBody.entries) ? creditBody.entries : []
  const creditBySource = creditBody && Array.isArray(creditBody.bySource) ? creditBody.bySource : []
  const creditTotal = creditBody ? UsageNum(creditBody.total) : null
  const creditCount = creditBody ? UsageNum(creditBody.count) : null
  const creditLatest = creditEntries.slice().sort((a, b) => UsageWhen(b && b.t) - UsageWhen(a && a.t))[0] || null
  const creditPeak = creditEntries.reduce((max, entry) => {
    const value = UsageNum(entry && entry.credit)
    return value !== null && value > max ? value : max
  }, 0)

  const creditBodyNode = !credits.data && credits.loading
    ? h(Loading, { text: '正在读取积分流水…' })
    : h(Fragment, null,
      h('div', { className: 'dbg-usage-trend-facts' },
        h('div', null, h('span', null, '合计积分'), h('strong', null, creditTotal === null ? '—' : fmtInt(creditTotal))),
        h('div', null, h('span', null, '笔数'), h('strong', null, creditCount === null ? '—' : fmtInt(creditCount))),
        h('div', null, h('span', null, '最近一笔'), h('strong', null, creditLatest ? fmtRelative(creditLatest.t) : '—')),
        h('div', null, h('span', null, '单笔最大'), h('strong', null, creditEntries.length ? fmtInt(creditPeak) : '—'))),
      creditBySource.length
        ? h('div', { className: 'dbg-usage-bars-legend' },
          creditBySource.map((row) => h('span', { key: String(row && row.key) },
            UsageSourceLabel(row && row.key),
            ' ' + (UsageNum(row && row.credit) === null ? '—' : fmtInt(UsageNum(row && row.credit))) + '（' + fmtInt(UsageNum(row && row.count) || 0) + ' 笔）')))
        : null,
      creditEntries.length
        ? h(Table, {
          head: [
            { text: '时间' },
            { text: '账号', className: 'wrap' },
            { text: '来源' },
            { text: '积分', className: 'num' },
          ],
        }, creditEntries.map((entry, index) => h('tr', { key: String((entry && entry.t) || '') + '|' + index },
          h('td', { title: entry && entry.t ? fmtDate(entry.t) + ' ' + fmtClock(entry.t) : '' },
            entry && entry.t ? fmtTime(entry.t) : '—'),
          h('td', { className: 'wrap' }, String((entry && (entry.nickname || entry.uid)) || '—')),
          h('td', null, UsageSourceLabel(entry && entry.source)),
          h('td', { className: 'num' }, UsageNum(entry && entry.credit) === null ? '—' : fmtInt(UsageNum(entry && entry.credit))))))
        : h(Empty, { text: '网关还没产生流水：签到领到额度时逐笔记录，这里只列最近 ' + fmtInt(creditEntries.length || 50) + ' 笔。' }),
      h(Note, null, '来源「签到」是账号签到实际领到的额度；这一页不含 WorkBuddy 的成长任务/旅行积分，那是另一套账。'))

  /* ── 组装 ── */
  return h(Fragment, null,
    h('div', { className: 'dbg-usage-page' },
      h(Card, { title: '用量总览' },
        h('div', { className: 'dbg-usage-toolbar' },
          h('div', { className: 'dbg-usage-range-wrap' },
            h(Segmented, {
              value: String(hours),
              ariaLabel: '用量时间范围',
              onChange: (event) => setHours(Number(event.target.value)),
              options: [
                { value: '24', label: '24 小时' },
                { value: '168', label: '7 天' },
                { value: '720', label: '30 天' },
              ],
            }),
            h('span', {
              className: cls2('dbg-usage-range-label', usage.loading ? 'is-loading' : null),
              'aria-live': 'polite',
            }, usage.loading
              ? '刷新中…'
              : usageBody
                ? rangeLabel + ' · 账本自 ' + (usageBody.since ? String(usageBody.since).replace('T', ' ') + ' 时' : '—') + (usageBody.generated ? ' · 生成于 ' + fmtClock(usageBody.generated) : '')
                : '还没有读到用量账本')),
          h('div', { className: 'dbg-actions-group' },
            h(Btn, {
              className: 'is-sm',
              title: '重新读取用量、请求记录与积分流水',
              onClick: () => {
                void usage.reload()
                void requests.reload()
                void credits.reload()
                void insights.reload()
              },
            }, usage.loading || requests.loading || credits.loading ? '刷新中…' : '刷新'),
            props.onOpenPanel
              ? h(Btn, {
                className: 'is-sm',
                title: '打开网关自带的完整面板：按天聚合、按密钥/账号明细在它的「用量」页',
                onClick: () => { try { props.onOpenPanel() } catch (error) { /* 宿主没给窗口权限时由外壳提示 */ } },
              }, '完整面板 ↗')
              : null)),
        usage.error ? h(Alert, { bad: true }, '用量读取失败：' + usage.error) : null,
        h(SectionTitle, null, '关键读数'),
        kpiGrid,
        h(SectionTitle, null, '逐小时请求（' + rangeLabel + '）'),
        chartBody),

      h(Card, { title: '模型用量' },
        h(SectionTitle, null, '按模型（' + rangeLabel + '）'),
        modelBody,
        usage.error ? h(Alert, { bad: true }, '用量读取失败：' + usage.error) : null),

      h(Card, { title: '账号额度构成' },
        h(SectionTitle, null, '额度包（按名称聚合）'),
        packagesBody,
        h(SectionTitle, null, '账号剩余额度与登录态'),
        accountsBody),

      h(Card, { title: '最近请求' },
        h(SectionTitle, null, '网关侧指标'),
        requestFacts,
        requests.error
          ? h(Alert, { bad: true }, '请求记录读取失败：' + requests.error)
          : requestBody && requestBody.error
            ? h(Alert, { bad: true }, '上游请求日志不可用：' + requestBody.error)
            : null,
        h(SectionTitle, null, '最近 ' + fmtInt(requestEntries.length || 60) + ' 条（含失败）'),
        h('div', { className: 'dbg-usage-section-bar' },
          h('div', { className: 'dbg-usage-section-left' },
            h(Segmented, {
              value: showFailedOnly ? 'failed' : 'all',
              ariaLabel: '请求记录筛选',
              onChange: (event) => setShowFailedOnly(event.target.value === 'failed'),
              options: [
                { value: 'all', label: '全部（' + fmtInt(requestEntries.length) + '）' },
                { value: 'failed', label: '仅失败（' + fmtInt(failedCount) + '）' },
              ],
            })),
          h('span', { className: 'dbg-usage-range-label' },
            requests.loading ? '刷新中…' : '每 15 秒自动刷新 · 悬停结果可看错误原文')),
        requestTable),

      h(Card, { title: '积分流水' },
        h(SectionTitle, null, '签到发放（额度获取）'),
        creditBodyNode,
        credits.error ? h(Alert, { bad: true }, '积分流水读取失败：' + credits.error) : null)),

    h('p', { className: 'dbg-note dbg-usage-footnote' },
      '这一页只读：不写网关状态，也不触发额度刷新（额度刷新在「账号」页，走 POST /api/quota）。'))
}

  // ═══════════════════ src/54-models.js ═══════════════════

// ───────────────────────── 模型分区（54-models） ─────────────────────────
//
// 这一页按页面顺序做两件事：
//   1. **看目录**：`GET /api/models` 原样透出的模型表（id / 名称 / target / 上下文 /
//      工具调用 / 校验）。搜索、排序、"只看被屏蔽"都只作用在这一份快照上，不重新打网关
//      —— 目录要等网关重启或上游改表才变，每敲一个字发一次请求纯属浪费。
//   2. **改屏蔽**：每个号"不接哪些模型"是网关里的**写状态**（`blocked_models`），
//      只有 `POST /api/account {action:'block_models'|'unblock_models'}` 能改。
//      所以这里所有改动都走 `g.run`，成功后靠 adopt 回来的 `state` 重画，
//      不做"先乐观改 UI、失败再弹回去"那一套（参考件踩过，值会在两秒后自己跳回旧值）。
//
// 三处**故意**与参考件（workbuddy 面板 `client.js` 7408-8807 的 ModelsPanel）不同，
// 全部是数据面决定的，不是漏做：
//   · 参考件的勾选清单写的是"哪些模型进 dsh 的模型选择器"（`/workbuddy/model-visibility`）。
//     本插件宿主没有这条路由，也没有"模型显示偏好"这种东西 —— 所以没有勾选列。
//     第一列换成"这个模型被几个号屏蔽"：那是本插件唯一可写的模型维度状态。
//   · 参考件有逐模型体检（probe）与每模型 token 预算（输入/输出上限、参数、思考档位），
//     这两块同样没有宿主路由（上游 `/panel/api/models` 只给静态的 `validated`）。
//     所以这里只**如实显示** `validated`，不造一个假的"可用"结论。
//   · 表格是 8 列而不是参考件的 7 列：第一列状态 + id + 名称 + target + 上下文 +
//     工具调用 + 校验 + 操作。id 必须留在第 2 列 —— `panel.css` 的
//     `.dbg-model-table tbody td:nth-child(2)` 已经按等宽排好，把 id 挪到第 1 列就变成
//     正文等宽（而第 1 列是 `tr.bad` 左侧红条要落的格子）。

/** 上游数字口径：只认有限数字，其余一律 `null` —— `null`（不知道）和 `0`（就是零）是两件事。 */
function ModelsNum(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * 上下文长度的千/万级缩写：`256000` → `25.6 万`。
 *
 * 表格里同时给 `fmtInt` 原值和这个缩写：`300,000` 得数零，`30 万` 一眼就知道量级。
 * 参考件写的是 `128K` 那种 K 级写法，但本网关目录是 256000 / 300000 这种整万数，
 * 万级更贴中文读数习惯（且 `K` 与 `tokens` 的换算在这里没有额外信息量）。
 */
function ModelsShortTokens(value) {
  const n = ModelsNum(value)
  if (n === null || n <= 0) return ''
  const trim = (text) => text.replace(/\.0$/, '')
  if (n >= 100000000) return trim((n / 100000000).toFixed(1)) + ' 亿'
  if (n >= 10000) return trim((n / 10000).toFixed(1)) + ' 万'
  if (n >= 1000) return trim((n / 1000).toFixed(1)) + ' 千'
  return String(n)
}

/**
 * 按字段分组计数（`owned_by` / `target` 共用一条，口径才不会两个地方对不上）。
 * 缺字段的归到「（未标注）」而不是丢掉 —— 丢掉会让各组合计小于总数，看着像丢数据。
 */
function ModelsCountBy(list, field) {
  const map = new Map()
  for (const item of list || []) {
    const raw = item && item[field]
    const key = String(raw === null || raw === undefined || raw === '' ? '（未标注）' : raw)
    map.set(key, (map.get(key) || 0) + 1)
  }
  return Array.from(map.entries())
    .map((entry) => ({ key: entry[0], count: entry[1] }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}

/**
 * 屏蔽模式匹配。上游 `blocked_models` 只认 `*` 通配（面板原话："模型白名单按经模型路由
 * 改写后、实际发给上游的模型名匹配，只认 * 通配"），所以这里也只翻译 `*`：
 * 其余正则元字符一律转义 —— 模型 id 里有 `.`（`glm-5.4`、`qwen3.8-max`），
 * 当通配符用会让 `glm-5.4` 意外匹配到 `glm-5x4`。
 */
function ModelsPatternHit(pattern, id) {
  const raw = String(pattern === null || pattern === undefined ? '' : pattern).trim()
  const target = String(id === null || id === undefined ? '' : id)
  if (!raw || !target) return false
  if (raw === target) return true
  if (raw.indexOf('*') < 0) return false
  const rx = new RegExp('^' + raw.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
  return rx.test(target)
}

/** 某个模型被哪些号屏蔽（返回账号名；同名号会重复出现，所以调用方用长度判"全部号屏蔽"）。 */
function ModelsBlockedBy(accounts, id) {
  const out = []
  for (const account of accounts || []) {
    const list = Array.isArray(account && account.blockedModels) ? account.blockedModels : []
    for (const pattern of list) {
      if (!ModelsPatternHit(pattern, id)) continue
      out.push(String((account && account.name) || (account && account.id) || '未命名号'))
      break
    }
  }
  return out
}

/**
 * 「网关没跑 / 读不到状态」的统一空态。
 * 模型目录与屏蔽清单都在网关那边，本地没有任何缓存可看 —— 所以必须是
 * "一句为什么 + 一个能点的动作"，而不是一屏 0 个模型。
 */
function ModelsOffline(props) {
  const g = props.g
  const busy = !!(g && g.busy === 'power:start')
  return h(Card, { title: '模型目录' },
    h(Empty, {
      text: props.reason || '网关进程没有在跑：模型目录（GET /api/models）与每个号的屏蔽清单都来自网关，先把它拉起来。',
      action: h(Btn, {
        primary: true,
        disabled: busy,
        title: '启动 DoubaoWork2API 网关进程',
        onClick: () => {
          void g.run('power:start', () => apiPower('start'), {
            ok: '网关已启动',
            fail: '网关启动失败',
            after: () => { void g.refresh() },
          })
        },
      }, busy ? '启动中…' : '启动网关'),
    }),
    h(Note, null, '启动后这一页会自动出现：目录来自上游 `/panel/api/models`，屏蔽清单来自 `/api/state` 里每个号的 `blockedModels`。'))
}

function ModelsPane(props) {
  const g = props.g
  const data = props.data
  const running = !!props.running
  const accounts = Array.isArray(props.accounts) ? props.accounts : []
  const onOpenPanel = props.onOpenPanel
  const busy = (g && g.busy) || ''

  // 目录 120 秒一轮：它变的是"上游模型表"，不是用量。
  const modelsApi = useJson('/api/models', { intervalMs: 120000, enabled: running })
  const [search, setSearch] = useState('')
  const [sortBy, setSortBy] = useState('default')
  const [filter, setFilter] = useState('all')
  // 同一时刻只开一个号的屏蔽编辑器：两个号同时摊开，用户会分不清改的是哪个号。
  const [blockFor, setBlockFor] = useState('')
  const [blockPending, setBlockPending] = useState({})
  const [blockPattern, setBlockPattern] = useState('')

  const models = useMemo(() => {
    const raw = modelsApi.data && Array.isArray(modelsApi.data.models) ? modelsApi.data.models : []
    return raw.filter((model) => model && model.id)
  }, [modelsApi.data])

  /* 每个模型被哪些号屏蔽：表格的可用性列、tr.bad/tr.off、筛选计数共用这一份索引。 */
  const blockedMap = useMemo(() => {
    const map = {}
    for (const model of models) map[String(model.id)] = ModelsBlockedBy(accounts, model.id)
    return map
  }, [models, accounts])

  const toolCount = models.filter((model) => !!model.supports_tool_call).length
  const validatedCount = models.filter((model) => !!model.validated).length
  const blockedCount = models.filter((model) => (blockedMap[String(model.id)] || []).length > 0).length
  const byOwner = useMemo(() => ModelsCountBy(models, 'owned_by'), [models])
  const byTarget = useMemo(() => ModelsCountBy(models, 'target'), [models])

  /* 上游 `warnings` 实测是 `null`（不是空数组），两种形状都要认，否则会渲染成 "null"。 */
  const warnings = useMemo(() => {
    const raw = modelsApi.data ? modelsApi.data.warnings : null
    if (Array.isArray(raw)) return raw.filter(Boolean).map(String)
    return raw ? [String(raw)] : []
  }, [modelsApi.data])

  /* 过滤 + 排序：先筛后排，排序不改变"命中多少"的口径。 */
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = models.filter((model) => {
      const blocked = blockedMap[String(model.id)] || []
      if (filter === 'tools' && !model.supports_tool_call) return false
      if (filter === 'blocked' && !blocked.length) return false
      if (!q) return true
      return [model.id, model.name, model.target, model.owned_by]
        .some((field) => String(field === null || field === undefined ? '' : field).toLowerCase().indexOf(q) >= 0)
    })
    const sorted = list.slice()
    if (sortBy === 'context') sorted.sort((a, b) => (ModelsNum(b.context_length) || 0) - (ModelsNum(a.context_length) || 0))
    else if (sortBy === 'context-asc') sorted.sort((a, b) => (ModelsNum(a.context_length) || 0) - (ModelsNum(b.context_length) || 0))
    else if (sortBy === 'name') sorted.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN'))
    return sorted
  }, [models, blockedMap, filter, search, sortBy])

  const resetFilters = () => { setSearch(''); setFilter('all'); setSortBy('default') }
  const openEditor = (accountId) => {
    setBlockFor((prev) => (prev === accountId ? '' : accountId))
    setBlockPending({})
    setBlockPattern('')
  }
  const addPending = (id) => {
    const value = String(id || '')
    if (!value) return
    setBlockPending((prev) => ({ ...prev, [value]: true }))
  }
  const removePending = (id) => {
    setBlockPending((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  /* ── 三个写动作：全部走 g.run（忙碌位 + 内联提示 + adopt 回来的 state） ── */
  const doBlock = (account) => {
    const ids = Object.keys(blockPending).filter((key) => blockPending[key])
    if (!ids.length) return
    void g.run('models:block:' + account.id, () => apiAccount([account.id], 'block_models', { models: ids }), {
      ok: '已屏蔽 ' + ids.length + ' 个模型（' + String(account.name || account.id) + '）',
      fail: '屏蔽失败',
      after: () => { setBlockPending({}) },
    })
  }
  const doPattern = (account) => {
    const pattern = blockPattern.trim()
    if (!pattern) return
    void g.run('models:pattern:' + account.id, () => apiAccount([account.id], 'block_models', { models: [pattern] }), {
      ok: '已按模式屏蔽 ' + pattern,
      fail: '按模式屏蔽失败',
      after: () => { setBlockPattern('') },
    })
  }
  const doUnblock = (account, pattern) => {
    void g.run('models:unblock:' + account.id, () => apiAccount([account.id], 'unblock_models', { models: [pattern] }), {
      ok: '已取消屏蔽 ' + pattern,
      fail: '取消屏蔽失败',
    })
  }

  /* ── 硬性空态：先区分"还没读到"与"网关没跑"（两件事，文案不能一样） ── */
  const stateLoading = !data && !!(g && g.state && g.state.loading)
  const powerLoading = !!(g && g.power && g.power.loading && !g.power.data)
  if (!running) {
    if (powerLoading) return h(Card, { title: '模型目录' }, h(Loading, { text: '正在读取网关状态…' }))
    return h(ModelsOffline, { g: g })
  }
  if (!data) {
    if (stateLoading || powerLoading) return h(Card, { title: '模型目录' }, h(Loading, { text: '正在读取网关状态…' }))
    return h(ModelsOffline, {
      g: g,
      reason: '读不到网关状态（' + String((g && g.state && g.state.error) || '没有返回内容') + '）：每个号的屏蔽清单在那份快照里，先确认网关是否还活着。',
    })
  }

  /* ── 目录读数 ── */
  const toolPct = fmtPct(toolCount, models.length)
  const sortLabel = {
    'default': '目录顺序',
    'context': '上下文大→小',
    'context-asc': '上下文小→大',
    'name': '按名称',
  }[sortBy] || '目录顺序'

  const hero = h('div', { className: 'dbg-model-hero' },
    h('div', { className: 'dbg-model-hero-copy' },
      h('div', { className: 'dbg-model-title-row' },
        h('h3', null, '模型目录'),
        h('span', { className: 'dbg-model-count' }, String(models.length))),
      h('p', { className: 'dbg-note' },
        '来自网关 GET /api/models（上游 /panel/api/models 原样透出）。目录里有这个模型，',
        '不代表每个号都接得动它 —— 第一列就是"哪些号屏蔽了它"。')),
    h('div', { className: 'dbg-model-hero-side' },
      h('div', { className: 'dbg-model-stats', 'aria-label': '模型摘要' },
        h('span', null, h('b', null, fmtInt(models.length)), h('small', null, '模型总数')),
        h('span', null,
          h('b', null, fmtInt(toolCount)),
          h('small', null, '支持工具调用' + (toolPct === null ? '' : ' · ' + toolPct + '%'))),
        h('span', null, h('b', null, fmtInt(validatedCount)), h('small', null, '已校验')),
        h('span', null, h('b', null, fmtInt(byTarget.length)), h('small', null, 'target 分组'))),
      h(Btn, {
        disabled: modelsApi.loading,
        title: '重新读一次 /api/models（上游目录变了才需要点）',
        onClick: () => { void modelsApi.reload() },
      }, modelsApi.loading ? '刷新中…' : '刷新目录')))

  /* 分组计数：owned_by 与 target 各一行 Badge（表里已经有 target 列，这里回答"一共几组、各几个"） */
  const groupLine = h('div', { className: 'dbg-model-summary' },
    h('span', null,
      '按 owned_by：',
      byOwner.length
        ? byOwner.map((row) => h(Badge, { key: 'o:' + row.key, title: 'owned_by = ' + row.key }, row.key + ' × ' + row.count))
        : h('span', { className: 'dbg-note', style: { margin: 0 } }, '没有模型')),
    h('span', null,
      '按 target：',
      byTarget.length
        ? byTarget.map((row) => h(Badge, { key: 't:' + row.key, title: 'target = ' + row.key }, row.key + ' × ' + row.count))
        : h('span', { className: 'dbg-note', style: { margin: 0 } }, '没有模型')))

  /* ── 工具条：搜索 / 排序 / 筛选 ── */
  const toolbar = h('div', { className: 'dbg-model-toolbar' },
    h('div', { className: 'dbg-model-search' },
      h('span', { className: 'dbg-model-search-icon', 'aria-hidden': 'true' },
        h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', 'aria-hidden': 'true' },
          h('circle', { cx: 7, cy: 7, r: 4.5, stroke: 'currentColor', strokeWidth: 1.5 }),
          h('path', { d: 'M10.5 10.5 14 14', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))),
      h(Input, {
        className: 'dbg-model-search-input',
        value: search,
        placeholder: '搜索 id / 名称 / target / owned_by',
        'aria-label': '搜索模型',
        onChange: setSearch,
      }),
      search
        ? h('button', {
          type: 'button',
          className: 'dbg-model-search-clear',
          'aria-label': '清除搜索',
          title: '清除搜索',
          onClick: () => setSearch(''),
        }, '×')
        : null),
    h('div', { className: 'dbg-model-sort' },
      h(Dropdown, {
        value: sortBy,
        placeholder: '排序',
        onChange: setSortBy,
        options: [
          { value: 'default', label: '目录顺序' },
          { value: 'context', label: '上下文大→小' },
          { value: 'context-asc', label: '上下文小→大' },
          { value: 'name', label: '按名称' },
        ],
      })),
    h('div', { className: 'dbg-model-filter' },
      h(Segmented, {
        value: filter,
        ariaLabel: '模型筛选',
        onChange: (e) => setFilter(e.target.value),
        options: [
          { value: 'all', label: '全部（' + models.length + '）' },
          { value: 'tools', label: '只显示支持工具调用（' + toolCount + '）' },
          { value: 'blocked', label: '被屏蔽（' + blockedCount + '）' },
        ],
      })))

  const summary = h('div', { className: 'dbg-model-summary' },
    h('span', null,
      '命中 ' + visible.length + ' / ' + models.length + ' 个模型',
      ' · ' + sortLabel,
      search ? ' · 关键词「' + search + '」' : ''),
    h('div', { className: 'dbg-actions-group' },
      h(Btn, {
        disabled: !search && filter === 'all' && sortBy === 'default',
        onClick: resetFilters,
      }, '重置筛选')))

  /* ── 目录表 ── */
  const rows = visible.map((model) => {
    const id = String(model.id || '')
    const blockedBy = blockedMap[id] || []
    // 全部号都屏蔽 = 这个模型在这套池子里实际接不到（bad：左侧红条）
    const allBlocked = accounts.length > 0 && blockedBy.length >= accounts.length
    const ctx = ModelsNum(model.context_length)
    return h('tr', {
      key: id,
      className: cls2(allBlocked ? 'bad' : null, blockedBy.length > 0 && !allBlocked ? 'off' : null),
    },
      h('td', null,
        !accounts.length
          ? h(Pill, { tone: '', text: '没有号' })
          : allBlocked
            ? h(Pill, { tone: 'bad', text: '不可用', title: '屏蔽它的号：' + blockedBy.join('、') })
            : blockedBy.length
              ? h(Pill, { tone: 'warn', text: blockedBy.length + ' 屏蔽', title: '屏蔽它的号：' + blockedBy.join('、') })
              : h(Pill, { tone: 'ok', text: '可用' })),
      h('td', { className: 'wrap' }, id),
      h('td', { className: 'wrap' }, String(model.name || '—')),
      h('td', { className: 'num', title: ctx === null ? '上游没有给 context_length' : fmtInt(ctx) + ' tokens' },
        fmtInt(ctx),
        ctx === null ? null : h('div', { className: 'dbg-model-meta-label' }, '≈ ' + ModelsShortTokens(ctx))),
      h('td', null,
        model.supports_tool_call
          ? h(Badge, { title: 'supports_tool_call = true' }, '是')
          : h('span', { className: 'dbg-note', style: { margin: 0 }, title: 'supports_tool_call = false' }, '否')),
      h('td', null,
        model.validated
          ? h(Pill, { tone: 'ok', text: '已校验' })
          : h(Pill, { tone: 'warn', text: '未校验', title: '上游 models[].validated = false：网关没有实测过这个模型接不接得动' })),
      h('td', { className: 'dbg-actions-col' },
        h(CopyBtn, { text: id, label: '复制 id', title: '复制模型 id：' + id })))
  })

  const emptyRow = visible.length
    ? null
    : h('tr', { className: 'dbg-model-empty-row' },
      h('td', { colSpan: 7 },
        h('div', { className: 'dbg-model-empty' },
          h('strong', null, models.length ? '没有匹配的模型' : '模型目录为空'),
          h('p', null, models.length
            ? '换个关键词，或把筛选切回「全部」。'
            : '网关没有返回任何模型：上游 /panel/api/models 可能是空的，点「刷新目录」再看一次。'),
          models.length ? h(Btn, { onClick: resetFilters }, '清除筛选') : null)))

  const table = h('div', { className: 'dbg-scroll dbg-model-scroll' },
    h('table', { className: 'dbg-table dbg-model-table', 'aria-label': '模型目录' },
      h('thead', null, h('tr', null,
        h('th', { title: '被几个号屏蔽：全部号屏蔽 = 这个模型在这套池子里接不到' }, '可用性'),
        h('th', null, '模型 id'),
        h('th', null, '名称'),
        h('th', { className: 'num', title: '上游 context_length（tokens）' }, '上下文'),
        h('th', null, '工具调用'),
        h('th', null, '校验'),
        h('th', { className: 'dbg-actions-col' }, '操作'))),
      h('tbody', null, emptyRow, rows)))

  const footer = h('div', { className: 'dbg-model-footer' },
    h('span', null, '上下文 = 上游 `context_length`（tokens）；工具调用与校验是上游给的静态标记，不是本插件实测的结论。'),
    h('span', null, modelsApi.at ? '读数时间 ' + fmtTime(modelsApi.at) : ''))

  const catalogCard = h(Card, { className: 'dbg-models-card' },
    // 404 与"网关报错"要分开说：本机实测过宿主还是旧构建时 `/api/models` 直接 404，
    // 那时候说"网关没有返回模型"会让人去查上游，其实只是宿主没重启。
    modelsApi.error
      ? h(Alert, { bad: true }, modelsApi.status === 404
        ? '宿主没有 `/api/models` 路由（HTTP 404）：多半是 dsh 还跑着旧构建，重启一次 DeepSeek 让宿主加载这条路由。'
        : '模型目录读取失败：' + modelsApi.error)
      : null,
    // 首帧还没读到目录时**不画** hero：否则会先闪一个"0 个模型"再跳到 14 个
    // （"0 个"和"还没读到"是两件事，契约里明写不许拿 0 当加载态）。
    modelsApi.loading && !modelsApi.data
      ? h(Loading, { text: '正在读取模型目录…' })
      : h(Fragment, null,
        warnings.length
          ? h(Alert, { bad: true }, '部分目录获取失败，其余模型仍可用：' + warnings.join('；'))
          : null,
        hero,
        groupLine,
        models.length ? toolbar : null,
        models.length ? summary : null,
        table,
        footer))

  /* ── 按号屏蔽 ── */
  function blockGroup(account) {
    const accountId = String(account.id || '')
    const blocked = Array.isArray(account.blockedModels) ? account.blockedModels.map(String) : []
    const editing = blockFor === accountId
    const pendingList = Object.keys(blockPending).filter((key) => blockPending[key])
    // 下拉里只放"这个号还接得到、也没进待屏蔽"的模型：把已经屏蔽的再列一遍只会让人点错。
    const pickable = models.filter((model) => {
      const id = String(model.id || '')
      if (blockPending[id]) return false
      return !blocked.some((pattern) => ModelsPatternHit(pattern, id))
    })
    return h('details', { key: accountId || String(account.name || ''), className: 'dbg-model-tools', open: true },
      h('summary', null,
        String(account.name || accountId || '未命名号'),
        ' · ',
        blocked.length ? '已屏蔽 ' + blocked.length + ' 个' : '未屏蔽任何模型'),
      h('div', { className: 'dbg-model-tools-body' },
        blocked.length
          ? h('div', { className: 'dbg-actions' }, blocked.map((pattern) => h('span', { key: pattern, className: 'dbg-actions-group' },
            h(Badge, { title: '屏蔽模式：' + pattern }, pattern),
            h(Btn, {
              disabled: !!busy,
              title: '取消屏蔽 ' + pattern + '（unblock_models）',
              onClick: () => doUnblock(account, pattern),
            }, '取消屏蔽'))))
          : h(Note, null, '未屏蔽任何模型：这个号会接网关目录里的全部模型。'),
        h(Actions, { split: true },
          h(Btn, { primary: editing, disabled: !!busy, onClick: () => openEditor(accountId) },
            editing ? '收起屏蔽编辑器' : '屏蔽…'),
          h('span', { className: 'dbg-note', style: { margin: 0 } },
            account.livenessModel ? '测活模型 ' + account.livenessModel : '测活模型未设置（落 doubaowork:cn:auto）')),
        editing
          ? h('div', { className: 'dbg-detail', style: { marginTop: 10 } },
            h(SectionTitle, null, '选择要屏蔽的模型'),
            h('div', { className: 'dbg-actions' },
              h(Dropdown, {
                value: '',
                placeholder: pickable.length ? '选一个模型加入待屏蔽…' : '没有可屏蔽的模型',
                disabled: !!busy || !pickable.length,
                onChange: addPending,
                options: pickable.map((model) => ({
                  value: String(model.id),
                  label: String(model.name || model.id),
                  hint: String(model.id),
                })),
              }),
              pendingList.map((id) => h('span', { key: id, className: 'dbg-actions-group' },
                h(Badge, null, id),
                h(Btn, { title: '从待屏蔽里移除', onClick: () => removePending(id) }, '移除')))),
            h('div', { className: 'dbg-actions' },
              h(Input, {
                value: blockPattern,
                placeholder: '或输入通配模式，例如 doubaowork:cn:glm-*',
                'aria-label': '屏蔽通配模式',
                style: { width: 'min(360px, 100%)' },
                onChange: setBlockPattern,
                onKeyDown: (e) => { if (e.key === 'Enter') doPattern(account) },
              }),
              h(Btn, {
                disabled: !!busy || !blockPattern.trim(),
                title: '按通配模式屏蔽（block_models，只认 * 通配）',
                onClick: () => doPattern(account),
              }, busy === 'models:pattern:' + accountId ? '提交中…' : '按模式屏蔽')),
            h(Actions, null,
              h(Btn, {
                primary: true,
                disabled: !!busy || !pendingList.length,
                onClick: () => doBlock(account),
              }, busy === 'models:block:' + accountId ? '屏蔽中…' : '屏蔽选中的 ' + pendingList.length + ' 个'),
              h(Btn, { disabled: !!busy, onClick: () => openEditor('') }, '收起')),
            h(Note, null, '写操作走 `POST /api/account {action:"block_models"|"unblock_models", models:[…]}`：成功后按网关回来的 `state` 重画，不做乐观改 UI。'))
          : null))
  }

  const blockCard = h(Card, { title: '按号屏蔽（每号不接的模型）' },
    h(Note, null,
      '屏蔽是「每个号」的属性：网关派发时跳过这个号不接的模型。',
      '上游 `blocked_models` 只认 `*` 通配（例如 `doubaowork:cn:glm-*`），所以这里既能挑具体模型，也能直接填模式。'),
    accounts.length
      ? accounts.map(blockGroup)
      : h(Empty, {
        text: '网关里没有账号：屏蔽是"每个号不接哪些模型"，先有号才有得配。',
        action: onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '去加号 ↗') : null,
      }))

  /* ── 底部：路由与默认模型（写不了，只能指向完整面板） ── */
  const routeCard = h(Card, { title: '模型路由与默认模型' },
    h(Note, null,
      '这一页只读目录、只写"某个号不接哪些模型"。模型路由（`model_routes`）、隐藏模型（`models.hidden`）',
      '和默认模型是表单型操作，宿主没有对应的写路由 —— 要去完整面板的「模型与档位」页改。'),
    h(Actions, null,
      onOpenPanel
        ? h(Btn, { onClick: onOpenPanel, title: '打开网关自带的完整面板' }, '去「模型与档位」↗')
        : h(Note, null, '拿不到 panelUrl：确认网关在跑，外壳会给出完整面板入口。')))

  return h(Fragment, null, catalogCard, blockCard, routeCard)
}

  // ═══════════════════ src/55-keys.js ═══════════════════

// ───────────────────────── 密钥分区（55-keys） ─────────────────────────
//
// 这一页是**只读 + 一次性揭示**，不是密钥管理台：
//   列表来自 `GET /api/keys`，宿主已经把 `secret` 遮成 `sk-****…`；
//   要看全文只能对**单条**调 `POST /api/key {action:'reveal'}`（宿主会写一条审计
//   "查看密钥明文"）。所以这里没有"新建 / 删除 / 重置"三个按钮 —— 宿主没有那三条
//   路由（上游是 `POST /panel/api/keys`、`…/keys/{id}/delete`、`…/keys/{id}/regenerate`），
//   放一个点了没反应的按钮比不放更糟：用户会以为建好了。
//
// 三条必须守住的规矩：
//   1. **明文只活 5 秒**（`KeysRevealMs`）：到点组件自己重新遮起来。明文**只存在组件
//      state 里** —— 不写 localStorage、不写 sessionStorage、不写 URL、不挂 data-* 属性。
//      贴屏截图、录屏、同事路过瞄一眼，是这类面板最现实的泄露面，所以能少留一秒是一秒。
//   2. 揭示也走 `g.run`：它是 POST（有副作用：宿主写审计），走同一条忙碌位/提示通道，
//      避免"点了没反应"和"两条写操作同时飞"。
//   3. `required === false` 且没有密钥是**正常状态**（网关没开 admin key），不是读取失败：
//      照样把读数和表头画出来，只把空态说清楚，并留一个去完整面板的入口。

/** 上游数字口径：只认有限数字，其余一律 `null` —— `null`（没回报）和 `0`（就是零）是两件事。 */
function KeysNum(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** 明文停留时长（毫秒）。写成函数而不是顶层常量：片段文件里不放顶层变量。 */
function KeysRevealMs() {
  return 5000
}

/**
 * 状态药丸的口径与网关鉴权顺序一致：**先看停用，再看到期**
 * （`keyStatus()` 在上游面板里就是这么判的；反过来会把"停用且过期"说成"已过期"）。
 */
function KeysStatusOf(key) {
  if (!key || !key.enabled) {
    return { tone: '', label: '已停用', title: '停用的密钥不会通过 /v1/* 鉴权（上游 enabled = false）' }
  }
  if (key.expired) {
    return { tone: 'warn', label: '已过期', title: '上游标了 expired = true：这把密钥已经调不通了' }
  }
  return { tone: 'ok', label: '启用中', title: 'enabled = true 且未过期' }
}

/**
 * 列表里要显示的密钥值。
 * 宿主默认给的就是遮码值（`secretMasked = true`）；万一哪天宿主改成给明文，
 * 这里也必须再遮一次 —— 遮码是这一页的默认状态，不能靠上游守规矩。
 */
function KeysMaskedOf(key) {
  const secret = String((key && key.secret) || '')
  if (!secret) return '—'
  if (key && key.secretMasked === false) return maskSecret(secret)
  return secret
}

/**
 * 某个计数桶（`today` / `used`）里某个字段的合计。
 * 一把密钥都没回报这个字段时返回 `null`（= 不知道），不返回 0 ——
 * "今天没人用"和"网关没记"在运维上是两个完全不同的结论。
 */
function KeysSumOf(keys, bucket, field) {
  let sum = null
  for (const key of keys || []) {
    const group = key && key[bucket]
    const n = KeysNum(group && group[field])
    if (n === null) continue
    sum = (sum === null ? 0 : sum) + n
  }
  return sum
}

/**
 * 限额一句话。上游 `daily_limit` / `total_limit` 是 `{requests?, tokens?, credits?}`，
 * **缺字段或 0 都表示不限**（面板的 `limitRows()` 就是 `max <= 0 → 跳过`），
 * 所以这里也只把大于 0 的项列出来，全都不限就返回空串（表格里不占一行）。
 */
function KeysLimitLine(key) {
  const daily = (key && key.dailyLimit) || {}
  const total = (key && key.totalLimit) || {}
  const parts = []
  const dailyReq = KeysNum(daily.requests)
  const totalReq = KeysNum(total.requests)
  const dailyTok = KeysNum(daily.tokens)
  const totalTok = KeysNum(total.tokens)
  const dailyCredit = KeysNum(daily.credits)
  const totalCredit = KeysNum(total.credits)
  if (dailyReq) parts.push('每日 ' + fmtInt(dailyReq) + ' 次')
  if (totalReq) parts.push('累计 ' + fmtInt(totalReq) + ' 次')
  if (dailyTok) parts.push('每日 ' + fmtInt(dailyTok) + ' tokens')
  if (totalTok) parts.push('累计 ' + fmtInt(totalTok) + ' tokens')
  if (dailyCredit) parts.push('每日 ' + fmtNum(dailyCredit) + ' 积分')
  if (totalCredit) parts.push('累计 ' + fmtNum(totalCredit) + ' 积分')
  return parts.length ? '上限 ' + parts.join(' / ') : ''
}

/** 「网关没跑 / 读不到状态」的统一空态：一句为什么 + 一个能点的动作，不是一屏 0。 */
function KeysOffline(props) {
  const g = props.g
  const busy = !!(g && g.busy === 'power:start')
  return h(Card, { title: '客户端密钥' },
    h(Empty, {
      text: props.reason || '网关进程没有在跑：密钥清单（GET /api/keys）在网关那边，先把它拉起来。',
      action: h(Btn, {
        primary: true,
        disabled: busy,
        title: '启动 DoubaoWork2API 网关进程',
        onClick: () => {
          void g.run('power:start', () => apiPower('start'), {
            ok: '网关已启动',
            fail: '网关启动失败',
            after: () => { void g.refresh() },
          })
        },
      }, busy ? '启动中…' : '启动网关'),
    }),
    h(Note, null, '启动后这一页会自动出现：清单来自上游 `/panel/api/keys`，明文要单独点「显示」取一次。'))
}

function KeysPane(props) {
  const g = props.g
  const data = props.data
  const running = !!props.running
  const onOpenPanel = props.onOpenPanel
  const busy = (g && g.busy) || ''
  const revealSeconds = Math.round(KeysRevealMs() / 1000)

  // 15 秒一轮：密钥用量是"今天/累计"级别的读数，比状态页略慢就够了。
  const keysApi = useJson('/api/keys', { intervalMs: 15000, enabled: running })
  // 只留一条明文，且只留在内存里（见文件头第 1 条）。
  const [revealed, setRevealed] = useState(null)

  /* 到点自动重新遮起来；换一条、卸载组件、再点一次都会先清掉旧计时器。 */
  useEffect(() => {
    if (!revealed) return undefined
    const timer = setTimeout(() => setRevealed(null), KeysRevealMs())
    return () => clearTimeout(timer)
  }, [revealed])

  const keys = useMemo(() => {
    const raw = keysApi.data && Array.isArray(keysApi.data.keys) ? keysApi.data.keys : []
    return raw.filter((key) => key && key.id)
  }, [keysApi.data])
  const required = !!(keysApi.data && keysApi.data.required)
  const adminKeySet = !!(keysApi.data && keysApi.data.adminKeySet)
  /**
   * 宿主旧构建时 `/api/keys` 直接 404（本机实测过）：那时候任何"网关当前不要求密钥"
   * 的结论都是错的（其实是没读到），所以按状态码单独判一次，后面所有口径都先看它。
   */
  const hostMissing = keysApi.status === 404 && !keysApi.data

  const enabledCount = keys.filter((key) => key.enabled && !key.expired).length
  const expiredCount = keys.filter((key) => !!key.expired).length
  const todayRequests = KeysSumOf(keys, 'today', 'requests')
  const totalRequests = KeysSumOf(keys, 'used', 'requests')
  const todayTokens = KeysSumOf(keys, 'today', 'tokens')
  const totalTokens = KeysSumOf(keys, 'used', 'tokens')
  const lastUsed = keys.reduce((max, key) => {
    const when = toDate(key && key.lastUsedAt)
    if (!when) return max
    return !max || when.getTime() > max.getTime() ? when : max
  }, null)

  /**
   * 揭示一条明文。
   * `g.run` 的返回值就是 `POST /api/key` 的响应体（`{ok, id, name, secret}`），
   * 失败/被忙碌位挡掉时返回 `{ok:false,...}` —— 两种都按"没拿到"处理。
   */
  const doReveal = (key) => {
    const id = String(key.id || '')
    if (!id) return
    if (revealed && revealed.id === id) { setRevealed(null); return }
    void (async () => {
      const out = await g.run('keys:reveal:' + id, () => postJson('/api/key', { id: id, action: 'reveal' }), {
        ok: '已取到明文：' + revealSeconds + ' 秒后自动遮起来',
        fail: '取密钥明文失败',
      })
      if (out && out.ok !== false && out.secret) {
        setRevealed({ id: id, secret: String(out.secret) })
      }
    })()
  }

  /* ── 硬性空态：先区分"还没读到"与"网关没跑" ── */
  const stateLoading = !data && !!(g && g.state && g.state.loading)
  const powerLoading = !!(g && g.power && g.power.loading && !g.power.data)
  if (!running) {
    if (powerLoading) return h(Card, { title: '客户端密钥' }, h(Loading, { text: '正在读取网关状态…' }))
    return h(KeysOffline, { g: g })
  }
  if (!data) {
    if (stateLoading || powerLoading) return h(Card, { title: '客户端密钥' }, h(Loading, { text: '正在读取网关状态…' }))
    return h(KeysOffline, {
      g: g,
      reason: '读不到网关状态（' + String((g && g.state && g.state.error) || '没有返回内容') + '）：先确认网关是否还活着，再看密钥清单。',
    })
  }

  /* ── 顶部读数 ── */
  const statsItems = [
    { key: 'total', label: '密钥总数', value: fmtInt(keys.length) },
    {
      key: 'enabled',
      label: '启用（未停用未过期）',
      value: fmtInt(enabledCount),
      tone: keys.length && !enabledCount ? 'warn' : '',
    },
  ]
  if (expiredCount) statsItems.push({ key: 'expired', label: '已过期', value: fmtInt(expiredCount), tone: 'bad' })
  statsItems.push({ key: 'today', label: '今日请求合计', value: fmtInt(todayRequests) })
  statsItems.push({ key: 'used', label: '累计请求合计', value: fmtInt(totalRequests) })
  statsItems.push({ key: 'last', label: '最近使用', value: lastUsed ? fmtRelative(lastUsed) : '—' })

  const stats = h(Stats, { items: statsItems })

  /* ── 鉴权现状：required 为真才是"要求密钥"，为假要明说（不然用户以为页面读错了） ── */
  const authNotice = hostMissing
    ? null
    : required
      ? h(Alert, null, '网关要求密钥：/v1/* 必须带有效客户端密钥（`required = true`）。面板与管理面用的是 admin key，两者不通用。')
      : h(Alert, null, '网关当前不要求密钥（admin key 未启用）：/v1/* 不带密钥也能调。这是网关配置现状，不是这一页读错了。')

  /* ── 密钥表 ── */
  const rows = keys.map((key) => {
    const id = String(key.id || '')
    const showPlain = !!(revealed && revealed.id === id)
    const status = KeysStatusOf(key)
    const todayReq = KeysNum(key.today && key.today.requests)
    const usedReq = KeysNum(key.used && key.used.requests)
    const limitLine = KeysLimitLine(key)
    const allowed = Array.isArray(key.allowedTargets) ? key.allowedTargets.map(String) : []
    const defaultTarget = String(key.defaultTarget || '')
    return h('tr', { key: id },
      h('td', { className: 'wrap' },
        String(key.name || '未命名密钥'),
        key.expired ? h(Badge, { tone: 'bad', title: '上游标了 expired' }, '已过期') : null,
        key.enabled ? null : h(Badge, { title: 'enabled = false' }, '停用'),
        // 允许的目标原来单独一列，760px 里放不下；它是"这把钥匙能开哪扇门"，
        // 跟名称同格更像一条属性（默认 target 也一并收在这行）。
        h('div', { className: 'dbg-note', style: { margin: 0 } },
          (allowed.length ? '目标 ' + allowed.join('、') : '目标不限')
          + (defaultTarget ? ' · 默认 ' + defaultTarget : ''))),
      h('td', { className: 'wrap' }, id || '—'),
      h('td', { className: 'wrap' },
        showPlain
          ? h('span', null,
            h('span', null, revealed.secret),
            h(CopyBtn, { text: revealed.secret, label: '复制', title: '复制明文密钥（' + revealSeconds + ' 秒后自动遮起来）' }))
          : h('span', { title: '宿主只给遮码值：明文要单独点「显示」取一次' }, KeysMaskedOf(key))),
      h('td', null, h(Pill, { tone: status.tone, text: status.label, title: status.title })),
      h('td', { className: 'num', title: '今日 = ' + (key.day || '上游没给日期') },
        h('div', null, '今日 ' + fmtInt(todayReq)),
        h('div', { className: 'dbg-note', style: { margin: 0 } }, '累计 ' + fmtInt(usedReq)),
        // 「最近使用」原来单独一列，收窄后放不下了；它和请求数是同一件事（用过多少 / 最后啥时候用），
        // 并到这一格的下标行更自然。
        h('div', { className: 'dbg-note', style: { margin: 0 }, title: key.lastUsedAt ? fmtDate(key.lastUsedAt) + ' ' + fmtClock(key.lastUsedAt) : '还没用过' },
          key.lastUsedAt ? fmtRelative(key.lastUsedAt) : '还没用过'),
        limitLine ? h('div', { className: 'dbg-note', style: { margin: 0 } }, limitLine) : null),
      h('td', { className: 'dbg-actions-col' },
        h(Btn, {
          disabled: !!busy,
          title: showPlain
            ? '立刻重新遮起来'
            : '取一次明文：POST /api/key {action:"reveal"}，' + revealSeconds + ' 秒后自动遮起来',
          onClick: () => doReveal(key),
        }, busy === 'keys:reveal:' + id ? '取明文…' : showPlain ? '隐藏' : '显示')))
  })

  const table = keys.length
    ? h(Table, {
      head: [
        { text: '名称' },
        { text: 'ID' },
        { text: '密钥' },
        { text: '状态' },
        { text: '今日 / 累计请求', className: 'num' },
        { text: '操作', className: 'dbg-actions-col' },
      ],
    }, rows)
    : null

  /* ── 空态：required 为假且没有密钥是正常状态（照样允许查看） ── */
  const emptyBlock = keys.length
    ? null
    : h(Empty, {
      text: hostMissing
        ? '宿主没有 `/api/keys` 路由（HTTP 404）：多半是 dsh 还跑着旧构建，重启一次 DeepSeek 让宿主加载这条路由，密钥清单才会出现在这里。'
        : required
          ? '网关要求密钥，但还没有任何客户端密钥：现在 /v1/* 调不通。新建密钥在完整面板的「密钥」页（宿主没有新建路由）。'
          : '网关当前不要求密钥（admin key 未启用），所以一把客户端密钥都没有。这一页照样可以看：网关一旦要求密钥，清单会出现在这里。',
      action: onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '去完整面板 ↗') : null,
    })

  const keysCard = h(Card, {
    title: '客户端密钥',
    actions: h(Btn, {
      disabled: keysApi.loading,
      title: '重新读一次 /api/keys',
      onClick: () => { void keysApi.reload() },
    }, keysApi.loading ? '刷新中…' : '刷新'),
  },
    keysApi.error ? h(Alert, { bad: true }, '密钥清单读取失败：' + keysApi.error) : null,
    // 首帧不画读数：先闪一排 0 再跳到真实值，比多等一帧更糟（契约：别拿 0 当加载态）。
    keysApi.loading && !keysApi.data
      ? h(Loading, { text: '正在读取密钥清单…' })
      : h(Fragment, null,
        stats,
        authNotice,
        table,
        emptyBlock,
        h(Note, null,
          '合计口径：请求次数只算网关记过账的（`today.requests` / `used.requests`）；token 与积分同样有合计（今日 ',
          fmtInt(todayTokens), ' / 累计 ', fmtInt(totalTokens), ' tokens），表格里只铺请求数，避免一行塞三组数字。'),
        h(Note, null,
          '明文只活 ' + revealSeconds + ' 秒：到点自动重新遮起来，且只留在本组件的内存里（不写 localStorage、不写 URL）。',
          '要长期保存请在完整面板里复制到你的密码管理器。')))

  /* ── 做不到的三件事：说清楚，给入口，不放假按钮 ── */
  const limitsCard = h(Card, { title: '新建 / 删除 / 重置' },
    h(AlertRow, {
      text: '宿主的密钥接口只开了「列清单」（GET /api/keys）与「取一次明文」（POST /api/key {action:"reveal"}）。'
        + '新建、删除、重新生成都没有宿主路由（上游是 POST /panel/api/keys、…/keys/{id}/delete、…/keys/{id}/regenerate），'
        + '所以这里不放按钮假装能做。',
      action: onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '去完整面板 ↗') : null,
    }),
    h(Note, null,
      '完整面板的「密钥」页写的是同一份 `data/api_keys.json`；在那边改完回到这一页，15 秒内会自动刷新（也可以点右上角「刷新」）。'),
    h(Note, null,
      hostMissing
        ? 'admin key / required：读不到（宿主没有 `/api/keys` 路由，重启 DeepSeek 后再看）'
        : [
          'admin key：', adminKeySet ? '已设置（面板/管理面要它，/v1/* 不要它）' : '未设置（面板不需要登录，能看到这里的密钥遮码值）',
          ' · required：', required ? '是（/v1/* 必须带客户端密钥）' : '否（/v1/* 现在谁都能调）',
        ]))

  return h(Fragment, null, keysCard, limitsCard)
}

  // ═══════════════════ src/56-logs.js ═══════════════════

// ───────────────────────── 分区：日志（LogsPane） ─────────────────────────
//
// 这一页只回答三件事：网关最近写了什么、哪些行是坏的、怎么把现场带走（复制 / 下载）。
//
// 数据面 = 宿主的 `GET /api/logs?lines=&level=&channel=&q=`（index.js 的 `readLogFeed`，
// 1260 行起）。它把四路来源**聚合成同一种行**再筛选，所以前端不必关心来源差异：
//
//   网关 `/panel/api/logs`（系统 + 任务） / `request_logs`（模型调用） /
//   `credit_log`（积分） / 本插件审计 jsonl（自己做的每个动作）
//
// 出参（实际读代码确认，不是猜的）：
//
//   { ok, at, total, entries: [{ at, channel, level, text, meta }] }
//
//   at      ISO 时间串（上游有的来源不带时间 → 可能是 ''）
//   channel sys | task | model | credit | action（审计行，`row.channel || 'action'`）
//   level   info | warn | error
//   text    **上游已拼好的单行文本**（这一页直接展示，不再解析）
//   meta    恒为 ''（上游留给扩展，目前没有内容）
//   total   聚合到的**未筛选**总条数；entries 是筛选后截到 `lines` 的那一段
//
// 三个上游口径直接决定了这一页怎么写：
//
//   1. **接口没有 channels / counts 字段**。所以：通道清单按 readLogFeed 里真实会写出的
//      五个值固定，再并上 entries 里出现过的未知通道（上游以后加频道，前端不用改）；
//      级别计数只能在前端数 entries —— 因此药丸写「本次结果」，不冒充全库统计。
//   2. **级别只有两档服务端口径**：`level=warn` 含 error，`level=error` 只含 error；
//      `info` 上游没有这档过滤（传了也会被忽略 → 全量返回）。所以 info 在本地收窄，
//      这样「全部 / info / warn / error」四档都成立，也不会出现"点了 info 却在看错误"。
//   3. **`lines` 上限 1000，且 entries 一定被截到 lines**。返回条数正好等于 lines 时，
//      说明"更早的没取回来"，必须说一声 —— 否则用户以为日志就这么多。

/** 单行展示文本：`HH:mm:ss [channel] 文本`（时间一律走 fmtClock，不手拼 Date）。 */
function LogsLine(row) {
  const r = row || {}
  return fmtClock(r.at) + ' [' + String(r.channel || '—') + '] ' + String(r.text || '')
}

/**
 * 一行的稳定标识。
 *
 * 为什么不用下标：轮询是"整份替换"，新日志从顶部进来时所有行的下标都会移位 ——
 * 用下标做选中态，用户盯着的展开行会突然变成另一行。用 at+channel+text 拼，
 * 刷新后同一行还是同一行（内容完全相同的两行会一起高亮，那本来也分不出来）。
 */
function LogsKey(row) {
  const r = row || {}
  return String(r.at || '') + '|' + String(r.channel || '') + '|' + String(r.text || '')
}

/** 级别归一：上游可能给空值，展示与筛选都按 info 处理。 */
function LogsLevel(row) {
  const level = String((row && row.level) || 'info')
  return level === 'error' || level === 'warn' ? level : 'info'
}

/** 「没有匹配的行（筛选：…）」里那句话：把当前生效的三个条件原样说清楚。 */
function LogsFilterText(level, channel, q) {
  const parts = []
  if (level) parts.push('级别=' + level)
  if (channel) parts.push('通道=' + channel)
  if (q) parts.push('关键字="' + q + '"')
  return parts.length ? parts.join(' · ') : '无筛选'
}

/**
 * 文件名时间戳 `yyyyMMdd-HHmm`。
 *
 * 复用 fmtDate / fmtClock 再裁掉分隔符：面板里"显示的时间"必须走 fmt*，
 * 这个只是文件名里的一个记号，同样不手拼 toLocaleString（口径会跟卡片里不一致）。
 */
function LogsStamp(at) {
  const date = fmtDate(at)
  const clock = fmtClock(at)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(clock)) return 'now'
  return date.replace(/-/g, '') + '-' + clock.slice(0, 5).replace(':', '')
}

/** 下载 .log（Blob + createObjectURL）。返回空串表示成功，否则是给用户看的原因。 */
function LogsDownload(filename, text) {
  try {
    if (typeof document === 'undefined' || typeof Blob !== 'function') return '当前环境不支持下载'
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '当前环境不支持下载'
    const blob = new Blob([String(text == null ? '' : text)], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = String(filename || 'doubao-gateway.log')
    a.rel = 'noreferrer'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
    // 不能立刻 revoke：部分 Chromium / Safari 会因此取消下载。留几秒再释放。
    setTimeout(() => { try { URL.revokeObjectURL(url) } catch (e) { /* 已释放 */ } }, 4000)
    return ''
  } catch (error) {
    return (error && error.message) || String(error)
  }
}

function LogsPane(props) {
  const g = props.g
  const running = !!props.running

  // 筛选条件各占一个 state。关键字必须留两份（输入中 / 已生效）：每敲一个字母就改 path
  // 会把整页日志重取一遍，打字时画面一直在闪。
  const [level, setLevel] = useState('')
  const [channel, setChannel] = useState('')
  const [qInput, setQInput] = useState('')
  const [q, setQ] = useState('')
  const [lines, setLines] = useState(300)
  const [refresh, setRefresh] = useState('5000')
  const [selected, setSelected] = useState('')

  // 关键字防抖 300ms；回车那条路在 Input 的 onKeyDown 里立即生效（不等这 300ms）。
  useEffect(() => {
    const next = qInput.trim()
    if (next === q) return undefined
    const timer = setTimeout(() => setQ(next), 300)
    return () => clearTimeout(timer)
  }, [qInput, q])

  // `info` 不进 path（上游没有这档，传了也是全量）；warn / error 才是服务端口径。
  const levelParam = level === 'warn' || level === 'error' ? level : ''

  // 条件拼进 path：useJson 按 path 变化重新拉 —— 这就是"筛选变了要重取"的全部机制。
  const path = useMemo(() => {
    const qs = new URLSearchParams()
    qs.set('lines', String(lines))
    if (levelParam) qs.set('level', levelParam)
    if (channel) qs.set('channel', channel)
    if (q) qs.set('q', q)
    return '/api/logs?' + String(qs)
  }, [lines, levelParam, channel, q])

  // 网关没跑就一定不轮询：`enabled:false` 时 useJson 连首帧都不发请求，
  // 否则停机的每一秒都在往一个已经死掉的端口上打请求。
  const intervalMs = running && refresh !== '0' ? Number(refresh) : 0
  const feed = useJson(path, { intervalMs, enabled: running, initial: null })

  const data = feed.data
  const entries = useMemo(() => (data && Array.isArray(data.entries) ? data.entries : []), [data])

  // 服务端已按 level/channel/q 筛过；只有 info 这一档是本地收窄（见文件头口径 2）。
  const rows = useMemo(() => {
    if (level !== 'info') return entries
    return entries.filter((row) => LogsLevel(row) === 'info')
  }, [entries, level])

  const counts = useMemo(() => {
    const out = { info: 0, warn: 0, error: 0 }
    for (let i = 0; i < rows.length; i += 1) out[LogsLevel(rows[i])] += 1
    return out
  }, [rows])

  // 时间范围：不假设顺序，扫一遍取最早 / 最新（上游按 at 倒排，但空时间串会打乱假设）。
  const range = useMemo(() => {
    let first = 0
    let last = 0
    for (let i = 0; i < rows.length; i += 1) {
      const t = new Date(rows[i] && rows[i].at).getTime()
      if (!Number.isFinite(t)) continue
      if (!first || t < first) first = t
      if (!last || t > last) last = t
    }
    return { first, last }
  }, [rows])

  // 渲染上限：整份日志一次性铺进 DOM，下一次轮询的 diff 会明显变卡。
  // 上游最多给 1000 行，所以这个上限正常不会触发；触发时必须说清"只显示前 N 行"。
  const cap = 1000
  const shown = rows.length > cap ? rows.slice(0, cap) : rows
  const hitLimit = entries.length >= lines && lines > 0
  const truncNote = rows.length > cap
    ? '本次筛选共 ' + fmtInt(rows.length) + ' 行，只显示前 ' + fmtInt(cap) + ' 行。'
    : hitLimit
      ? '已取满 ' + fmtInt(lines) + ' 行（行数上限）：更早的日志没有取回来，收窄筛选或提高行数再看。'
      : ''

  const exportText = useMemo(() => rows.map(LogsLine).join('\n'), [rows])
  const activeFilter = !!(level || channel || q)

  const notice = useCallback((text, bad) => {
    if (g && typeof g.pushNotice === 'function') g.pushNotice(text, bad)
  }, [g])

  const clearFilters = useCallback(() => {
    setLevel('')
    setChannel('')
    setQInput('')
    setQ('')
  }, [])

  const startGateway = useCallback(() => {
    if (!g || typeof g.run !== 'function') return
    void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '启动失败' })
  }, [g])

  const download = useCallback(() => {
    if (!rows.length) return
    const name = 'doubao-gateway-' + LogsStamp(Date.now()) + '.log'
    const error = LogsDownload(name, exportText + '\n')
    if (error) notice('下载失败：' + error, true)
    else notice('已下载 ' + name + '（' + rows.length + ' 行）', false)
  }, [rows.length, exportText, notice])

  /**
   * 通道清单：接口**没有** channels 字段，所以按 readLogFeed 里真实写出的五个值固定，
   * 再并上 entries 里出现过的未知 channel（未知值也不会被这一页藏掉）。
   */
  const channelOptions = useMemo(() => {
    const known = [
      ['sys', '系统 (sys)'],
      ['task', '任务 (task)'],
      ['model', '模型调用 (model)'],
      ['credit', '积分 (credit)'],
      ['action', '插件动作 (action)'],
    ]
    const options = [{ value: '', label: '全部通道' }]
    for (let i = 0; i < known.length; i += 1) options.push({ value: known[i][0], label: known[i][1] })
    for (let i = 0; i < entries.length; i += 1) {
      const name = entries[i] && entries[i].channel ? String(entries[i].channel) : ''
      if (!name) continue
      if (options.some((opt) => opt.value === name)) continue
      options.push({ value: name, label: name })
    }
    return options
  }, [entries])

  const cardActions = running
    ? h(Fragment, null,
      rows.length ? h(CopyBtn, { text: exportText, label: '复制全部', title: '复制当前筛选结果（' + fmtInt(rows.length) + ' 行）' }) : null,
      h(Btn, { disabled: !rows.length, onClick: download, title: '把当前筛选结果存成 .log 文件' }, '下载 .log'),
      h(Btn, { onClick: () => { void feed.reload() }, title: '立刻重取一次日志' }, '刷新'))
    : null

  /* ① 电源还没读回来：先别判"网关没跑"（会闪一下错误的空态，用户刚打开页就看到"去启动网关"） */
  if (g && g.power && g.power.loading && !g.power.data) {
    return h(Card, { title: '运行日志' }, h(Loading, { text: '正在读取网关状态…' }))
  }

  /* ② 网关没跑：这一页所有数据都来自网关进程，没它就是空的 —— 空态必须带一个能点的动作 */
  if (!running) {
    return h(Card, { title: '运行日志' },
      h(Empty, {
        text: '网关进程没有在跑：日志是网关自己写的，先把它拉起来。',
        action: h(Btn, {
          primary: true,
          disabled: !g || g.busy === 'power:start',
          onClick: startGateway,
        }, g && g.busy === 'power:start' ? '启动中…' : '启动网关'),
      }))
  }

  /* ③ 首帧：还没拿到任何一份数据 */
  if (!feed.data && feed.loading) {
    return h(Card, { title: '运行日志' }, h(Loading, { text: '正在读取运行日志…' }))
  }

  /* ④ 空 body（宿主旧构建 / 反向代理把 JSON 吞了）：不是"没有日志"，是"接口没回东西" */
  if (!feed.data && !feed.error) {
    return h(Card, { title: '运行日志' },
      h(Alert, { bad: true }, '日志接口没有返回内容：宿主路由可能没挂上（确认 dsh 已加载本插件；宿主端改动要重启一次 DeepSeek）。'),
      h('div', { className: 'dbg-actions' },
        h(Btn, { primary: true, onClick: () => { void feed.reload() } }, '重试')))
  }

  /* ⑤ 一次都没读到，只有错误 */
  if (!feed.data && feed.error) {
    return h(Card, { title: '运行日志' },
      h(Alert, { bad: true }, '日志读取失败：' + feed.error),
      h('div', { className: 'dbg-actions' },
        h(Btn, { primary: true, onClick: () => { void feed.reload() } }, '重试')))
  }

  return h(Card, { title: '运行日志', actions: cardActions },
    /* 刷新失败但还有旧数据：留着旧数据（宁可看旧值 + 错误条，也不要突然空白） */
    feed.error ? h(Alert, { bad: true }, '这次刷新失败（下面显示的是上一次读到的）：' + feed.error) : null,

    /*
     * 工具条拆两行：级别 / 通道 / 关键字 一行，行数 / 自动刷新 一行。
     * 五件控件挤一行时窄栏里会折成三行、且每行对齐全乱（参考件的 split 工具条踩过）。
     */
    h('div', { className: 'dbg-actions', style: { marginBottom: '8px' } },
      h('span', { className: 'dbg-label' }, '级别'),
      h(Segmented, {
        value: level,
        ariaLabel: '日志级别',
        options: [
          { value: '', label: '全部' },
          { value: 'info', label: 'info' },
          { value: 'warn', label: 'warn' },
          { value: 'error', label: 'error' },
        ],
        onChange: (e) => setLevel(String(e && e.target ? e.target.value : '')),
      }),
      h('span', { className: 'dbg-label' }, '通道'),
      h(Select, {
        value: channel,
        options: channelOptions,
        'aria-label': '日志通道',
        onChange: (value) => setChannel(String(value || '')),
      }),
      h(Input, {
        value: qInput,
        placeholder: '搜索关键字（回车立即生效）',
        style: { width: '200px' },
        'aria-label': '日志关键字',
        onChange: (value) => setQInput(String(value || '')),
        onKeyDown: (event) => {
          // 中文输入法用 Enter 确认候选词时也会派发 keydown —— 不挡这一步，
          // 半截拼音会被当成关键字，整页日志瞬间变成"没有匹配的行"。
          if (event.nativeEvent && event.nativeEvent.isComposing) return
          if (event.isComposing || event.keyCode === 229) return
          if (event.key !== 'Enter') return
          event.preventDefault()
          setQ(qInput.trim())
        },
      }),
      activeFilter ? h(Btn, { onClick: clearFilters, title: '清空级别 / 通道 / 关键字' }, '清空筛选') : null,
      q !== qInput.trim() ? h(Badge, { title: '关键字还在防抖里，300ms 后生效' }, '输入中…') : null),

    h('div', { className: 'dbg-actions', style: { marginBottom: '10px' } },
      h('span', { className: 'dbg-label' }, '行数'),
      h(Segmented, {
        value: String(lines),
        ariaLabel: '读取行数',
        options: [{ value: '100', label: '100 行' }, { value: '300', label: '300 行' }, { value: '1000', label: '1000 行' }],
        onChange: (e) => setLines(Number(e && e.target ? e.target.value : 300) || 300),
      }),
      h('span', { className: 'dbg-label' }, '自动刷新'),
      h(Segmented, {
        value: refresh,
        ariaLabel: '自动刷新间隔',
        options: [{ value: '0', label: '关' }, { value: '5000', label: '5 秒' }, { value: '15000', label: '15 秒' }],
        onChange: (e) => setRefresh(String(e && e.target ? e.target.value : '0')),
      }),
      h('span', { className: 'dbg-note', style: { margin: 0 } },
        '更新于 ' + fmtClock(feed.at) + (feed.loading ? '（读取中…）' : '') + (refresh === '0' ? ' · 自动刷新已关' : ''))),

    /* 计数药丸：级别各一枚 + 本次结果 / 汇总 两个口径分开写，不混成一句话 */
    h('div', { className: 'dbg-actions', style: { marginBottom: '8px' } },
      h(Pill, { tone: '', text: 'info ' + fmtInt(counts.info), title: '本次结果里 info 级的条数' }),
      h(Pill, { tone: 'warn', text: 'warn ' + fmtInt(counts.warn), title: '本次结果里 warn 级的条数' }),
      h(Pill, { tone: counts.error > 0 ? 'bad' : '', text: 'error ' + fmtInt(counts.error), title: '本次结果里 error 级的条数' }),
      h(Pill, { dot: false, tone: '', text: '本次结果 ' + fmtInt(rows.length) + ' 条', title: '筛选后真正列出来的条数' }),
      h(Pill, {
        dot: false,
        tone: '',
        text: '汇总 ' + fmtInt(data && data.total) + ' 条',
        title: '接口这次聚合到的全部条数（未筛选）：网关系统/任务 + 模型调用 + 积分 + 插件审计',
      }),
      h('span', { className: 'dbg-note', style: { margin: 0 } },
        range.first ? '时间范围 ' + fmtTime(range.first) + ' ~ ' + fmtTime(range.last) : '时间范围 —')),

    truncNote ? h(Note, null, truncNote) : null,

    shown.length
      ? h('div', { className: 'dbg-log' }, shown.map((item, index) => {
        // 上游理论上不会给空行，但聚合是四路拼起来的 —— 一行 null 就能让整页白屏，
        // 这里统一兜一层，坏行照样显示成 `— [—] `。
        const row = item || {}
        const key = LogsKey(row)
        const isSelected = key === selected
        const rowLevel = LogsLevel(row)
        const text = LogsLine(row)
        const fullAt = fmtDate(row.at) + ' ' + fmtClock(row.at)
        // 错误行整行标红。面板 CSS 没给日志行准备语义类，而契约只允许在
        // light-dark() 里写这一处颜色 —— 写死红色在暗色主题下会糊成一片。
        const rowStyle = rowLevel === 'error'
          ? { cursor: 'pointer', color: 'light-dark(#a40e26,#ffb3ad)' }
          : { cursor: 'pointer' }
        return h(Fragment, { key: index },
          h('div', {
            role: 'button',
            tabIndex: 0,
            'aria-expanded': isSelected ? 'true' : 'false',
            title: fullAt + ' · ' + String(row.channel || '—') + ' · ' + rowLevel + '（点一下展开 / 收起）',
            style: rowStyle,
            onClick: () => setSelected(isSelected ? '' : key),
            onKeyDown: (event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              setSelected(isSelected ? '' : key)
            },
          },
            h('span', { 'aria-hidden': 'true' }, isSelected ? '▾ ' : '▸ '),
            h('span', null, text),
            rowLevel === 'warn' ? h(Badge, { tone: 'warn', title: '警告级' }, 'warn') : null),
          /* 展开区：完整时间 + 通道 + 级别 + 单行复制。选中态不靠底色（没有现成类），
             靠这条可见的展开块 + 行首 ▾ 记号，刷新后也不会指错行。 */
          isSelected ? h('div', { style: { paddingInlineStart: '16px', paddingBottom: '6px' } },
            h('div', { className: 'dbg-note', style: { margin: 0 } },
              fullAt + ' · 通道 ' + String(row.channel || '—') + ' · 级别 ' + rowLevel
              + (row.meta ? ' · meta ' + String(row.meta) : '')),
            h('div', { className: 'dbg-actions', style: { marginTop: '6px' } },
              h(CopyBtn, { text: text, label: '复制这一行' }),
              h(Btn, { onClick: () => setSelected('') }, '收起'))) : null)
      }))
      : h(Empty, {
        text: activeFilter
          ? '没有匹配的行（筛选：' + LogsFilterText(level, channel, q) + '）'
          : '网关这次没有写出日志：把行数调大、或点「刷新」再读一次。',
        action: activeFilter
          ? h(Btn, { onClick: clearFilters }, '清空筛选')
          : h(Btn, { onClick: () => { void feed.reload() } }, '刷新'),
      }),

    shown.length ? h(Note, null, '点一行展开：可以复制单行、看完整时间与通道；「复制全部」与「下载 .log」带的是当前筛选结果。') : null)
}

  // ═══════════════════ src/57-diag.js ═══════════════════

// ───────────────────────── 诊断 ─────────────────────────
//
// 信息架构照参考件（workbuddy 面板的「环境诊断」）：**结论先行 → 逐项体检 → 建议**。
//
// 为什么必须"逐项"而不是一句"网关正常"：这条链路上有六个互相独立的失败点 ——
// 进程没起 / readyz 不通 / 密钥缺失 / 路由被关 / 池子空 / 登录态过期。任何一个坏掉，
// 用户看到的现象都只有同一句"客户端 503"。逐项体检是把"同一句现象"拆回"到底哪一层
// 坏了"的唯一办法，所以每一项都要给出**能动手**的下一步（哪个文件、哪个页签、点哪颗
// 按钮），"失败"两个字等于没说。
//
// 三条硬约束（踩过）：
//   1. **拿不到数据 = 未知，不是失败。** 首帧、宿主路由没加载、网关没起时读不到的项，
//      tone 用 '' 显示"未知"。把"没读到"画成红点，会让人去修一个根本没坏的东西。
//   2. **一个 check 都不许抛。** data / gateway / accounts 都可能是 null，账号可能根本
//      没有 session_expires_at，所以每个字段先判存在再读；数字一律走 fmt*（它们是 null 安全的）。
//   3. **进程侧字段以 index.js 的 powerStatus 为准**。它返回的是
//      `{ok, running, at, baseUrl, basePort, exe, root, stopMarker, ready}` ——
//      没有 pid / phase / readyMs / pending 这些字段（那是启动动作的 result 里才有的），
//      这里不能凭印象写。

/** 一条体检项：状态点 + 名称 + 结论 pill，详情单独一行。
 *
 * 为什么详情不跟标题挤在一行：像「config C:\Users\…\.dsh\doubao-gateway.json」这种值
 * 右对齐后每行只剩十几个字，折成六七行还首尾不齐 —— 参考件就是这么踩的，改成两段式。
 */
function DiagItem(props) {
  const item = props.item
  return h('div', { className: 'dbg-diag-item' },
    h('div', { className: 'dbg-diag-head' },
      h('span', { className: cls2('dbg-dot', item.tone || null) }),
      h('b', null, item.name),
      // 结论 pill 里不再放第二颗状态点：头部已经有一颗，两颗点并排会被读成"两个状态"。
      h(Pill, { tone: item.tone, text: item.verdict, dot: false })),
    h('div', { className: 'dbg-diag-detail' },
      h('div', null, item.detail || '—'),
      item.hint ? h('div', { className: 'dbg-diag-note' }, '建议：' + item.hint) : null))
}

function DiagPane(props) {
  const { g, data, running, gw, accounts, notReady } = props
  const power = (g.power && g.power.data) || null
  const powerError = (g.power && g.power.error) || ''
  const busy = g.busy || ''
  const onOpenPanel = props.onOpenPanel || null
  const list = Array.isArray(accounts) ? accounts : []

  /*
   * 启动签到与排程各有一条独立接口。
   *
   * /api/state 里本来也带 `startupCheckin` 与 `schedule`，但网关没起时 state 是空快照
   * （offlineState 里 schedule 直接不写），而这恰恰是最需要看排程诊断的时刻 —— 所以
   * 这两项单独取。/api/schedule 只在 state 里没有 schedule 时才开，别每次多打一发。
   */
  const startup = useJson('/api/startup', { intervalMs: 30000 })
  const scheduleApi = useJson('/api/schedule', { intervalMs: 60000, enabled: !(data && data.schedule) })

  const startupState = startup.data && startup.data.state ? startup.data.state : null
  const debug = startupState && startupState.debug ? startupState.debug : null
  const schedule = (data && data.schedule) || (scheduleApi.data && scheduleApi.data.schedule) || null

  /*
   * 「排程可能没在跑」的判据：监视器每 15 秒会给 debug.ticks +1，并写 lastTickAt。
   * 直接在渲染里比较"上次看到的 ticks"不可行（渲染次数不确定），所以用 ref 记住
   * "这个 ticks 值第一次出现的时刻"，5 分钟没变才判停滞。
   * 有服务端的 lastTickAt 就优先用它 —— 页面可能在监视器早就停了之后才打开，
   * 那时本地 ref 的 5 分钟窗口还没到，只有服务端时间戳能立刻看出问题。
   */
  const tickRef = useRef({ ticks: null, at: 0 })
  useEffect(() => {
    const next = debug && Number.isFinite(Number(debug.ticks)) ? Number(debug.ticks) : null
    if (next == null) return
    if (tickRef.current.ticks !== next) tickRef.current = { ticks: next, at: Date.now() }
  }, [startup.data])

  const stallMs = 5 * 60 * 1000
  const ticks = debug && Number.isFinite(Number(debug.ticks)) ? Number(debug.ticks) : null
  const lastTickAt = debug && debug.lastTickAt ? toDate(debug.lastTickAt) : null
  const tickAnchor = lastTickAt ? lastTickAt.getTime() : (tickRef.current.at || 0)
  const tickStalled = ticks != null && tickAnchor > 0 && (Date.now() - tickAnchor) > stallMs
  const stallMinutes = tickStalled ? Math.max(1, Math.round((Date.now() - tickAnchor) / 60000)) : 0

  const version = gw && gw.version ? String(gw.version) : ''
  const keySource = data && data.keySource ? String(data.keySource) : ''
  const routingOff = !!(gw && gw.routingOff)
  const readyBody = power && power.ready ? power.ready : null

  const checks = []

  /* ① 网关进程：一切数据的前提。power 读不到（宿主路由没加载 / 还没回来）就是未知。 */
  if (power) {
    const bits = []
    if (power.baseUrl) bits.push('接口 ' + power.baseUrl)
    if (power.basePort) bits.push('端口 ' + power.basePort)
    bits.push(power.stopMarker ? '停止标记 power.off 存在（看门狗不会自动拉起）' : '无停止标记')
    if (power.at) bits.push('探测于 ' + fmtClock(power.at))
    checks.push({
      id: 'power',
      name: '网关进程',
      tone: power.running ? 'ok' : 'bad',
      verdict: power.running ? '运行中' : '未运行',
      detail: bits.join(' · '),
      hint: power.running ? '' : '网关进程没在跑：账号池、签到、路由全部不可用 —— 点「启动网关」（概览页同一颗按钮）。',
      action: 'power',
    })
  } else {
    checks.push({
      id: 'power',
      name: '网关进程',
      tone: '',
      verdict: '未知',
      detail: g.power && g.power.loading
        ? '正在读取 /api/power…'
        : '读不到 /api/power：' + (powerError || '宿主路由没有返回进程状态'),
      hint: '',
      action: 'power',
    })
  }

  /* ② 网关接口（readyz）：data.running 是宿主对 /readyz 的实测结论，gw.version 是它回的内容。 */
  const readyOk = !!(data && data.running && version)
  const stateRunning = !!(data && data.running)
  const powerRunning = !!(power && power.running)
  checks.push({
    id: 'readyz',
    name: '网关接口（readyz）',
    tone: !data ? '' : readyOk ? 'ok' : stateRunning ? 'bad' : 'warn',
    // 进程探测说在跑、state 却说没起来：不是"进程没起"，是"读不到网关状态"（多半 401 或刚起）。
    verdict: !data ? '未知' : readyOk ? '可达' : stateRunning ? '不可达' : powerRunning ? '状态未就绪' : '进程没起',
    detail: !data
      ? '还没有 /api/state 快照，无法确认 readyz'
      : 'baseUrl ' + (data.baseUrl || (power && power.baseUrl) || '—')
        + ' · 网关版本 ' + (version ? 'v' + version : '未上报')
        + (readyBody ? ' · /readyz 有响应' : '')
        + (data.at ? ' · 读数于 ' + fmtTime(data.at) : ''),
    hint: readyOk ? '' : !data
      ? ''
      : stateRunning
        ? '确认 ' + (data.baseUrl || '网关 baseUrl') + '/readyz 能返回 200：端口被占、凭据 401、上游连不上都会让这里不可达。'
        : powerRunning
          ? '进程在跑但 /api/state 读不到网关状态：多半是密钥 401 或网关刚起来还没就绪 —— 看第 3 项「密钥来源」，再点「重新体检」。'
          : '先启动网关，再回来看这一项（进程没起时 readyz 必然不通，这不代表接口坏了）。',
    action: stateRunning ? 'panel' : 'power',
  })

  /* ③ 密钥来源：missing 时网关一律 401，是最常见的"什么都读不到"的原因。 */
  const keyOk = !!keySource && keySource !== 'missing'
  checks.push({
    id: 'key',
    name: '密钥来源',
    tone: !data ? '' : keyOk ? 'ok' : 'bad',
    verdict: !data ? '未知' : !keySource ? '未上报' : keyOk ? keySource : '缺失',
    detail: !data
      ? '还没有 /api/state 快照'
      : !keySource
        ? '上游没有给出 keySource 字段'
        : 'keySource = ' + keySource + (keySource === 'gateway-config'
          ? '（自动读网关 config.json 的 api_key）'
          : keySource === 'env-or-settings'
            ? '（DOUBAO_GATEWAY_KEY / WB2API_API_KEY / 插件设置）'
            : ''),
    hint: !data || keyOk ? '' : '在 $DSH_HOME/doubao-gateway.json 写 {"apiKey":"<网关 config.json 里的 api_key>"}，'
      + '或把 configPath 指向网关自己的 config.json（里面要有 api_key）。缺密钥时所有面板接口都会 401。',
    action: 'panel',
  })

  /* ④ 路由状态：网关在跑但 routing_off=true 时 /v1 与 /mcp 不对外，客户端全 503。 */
  checks.push(gw
    ? {
      id: 'routing',
      name: '路由状态',
      tone: routingOff ? 'bad' : 'ok',
      verdict: routingOff ? '已关闭' : '在服务',
      detail: 'routing_off=' + (routingOff ? 'true' : 'false')
        + ' · 粘性会话 ' + fmtInt(gw.stickySessions)
        + ' · 冷却 ' + fmtInt(gw.cooling)
        + ' · 停派发 ' + fmtInt(gw.disabled),
      hint: routingOff ? '路由关闭时 /v1 与 /mcp 不对外，客户端会全部 503 —— 点「开启路由」。' : '',
      action: 'routing',
    }
    : {
      id: 'routing',
      name: '路由状态',
      tone: '',
      verdict: '未知',
      detail: data ? '网关没有返回 overview（gateway 为空）' : '还没有 /api/state 快照',
      hint: '',
      action: 'panel',
    })

  /* ⑤ 账号池：号数 / 可用 / 冷却 / 停派发。可用 = 未停用且未暂停。 */
  const usable = list.filter((a) => !a.disabled && !a.paused).length
  const pausedCount = list.filter((a) => !a.disabled && a.paused).length
  const coolingCount = gw && Number.isFinite(Number(gw.cooling)) ? Number(gw.cooling) : null
  const dispatchOff = gw && Number.isFinite(Number(gw.disabled)) ? Number(gw.disabled) : null
  const poolReduced = (coolingCount || 0) > 0 || (dispatchOff || 0) > 0
  checks.push(data
    ? {
      id: 'pool',
      name: '账号池',
      tone: !list.length ? 'bad' : !usable ? 'bad' : poolReduced ? 'warn' : 'ok',
      verdict: !list.length ? '空池' : !usable ? '没有可选号' : poolReduced ? '可用但有减员' : '正常',
      detail: '共 ' + fmtInt(list.length) + ' 个 · 可用 ' + fmtInt(usable)
        + ' · 冷却 ' + fmtInt(coolingCount)
        + ' · 停派发 ' + fmtInt(dispatchOff)
        + ' · 暂停选号 ' + fmtInt(pausedCount),
      hint: !list.length
        ? '账号池是空的：到「账号」页签加号，或打开完整面板加一个 doubaowork:cn 号。'
        : !usable
          ? '所有号都被停用 / 暂停 / 停派发：到「账号」页解除，否则请求会全部 503。'
          : poolReduced
            ? '有号在冷却或被停派发：等冷却过去，别连续重试（连续失败会把冷却时间越拉越长）。'
            : '',
      action: 'accounts',
    }
    : {
      id: 'pool',
      name: '账号池',
      tone: '',
      verdict: '未知',
      detail: '还没有 /api/state 快照',
      hint: '',
      action: 'accounts',
    })

  /* ⑥ 登录态：只看最临近到期的那个号（一次修一个，列表里最紧的就是下一步）。 */
  const expiryRows = list
    .map((a) => ({ account: a, days: daysLeft(a.sessionExpiresAt) }))
    .filter((row) => row.days != null)
    .sort((a, b) => a.days - b.days)
  const nearest = expiryRows.length ? expiryRows[0] : null
  if (!data) {
    checks.push({ id: 'session', name: '登录态', tone: '', verdict: '未知', detail: '还没有 /api/state 快照', hint: '', action: 'accounts' })
  } else if (!list.length) {
    checks.push({ id: 'session', name: '登录态', tone: '', verdict: '未知', detail: '账号池里没有号，无从判断登录态', hint: '', action: 'accounts' })
  } else if (!nearest) {
    checks.push({
      id: 'session',
      name: '登录态',
      tone: '',
      verdict: '未知',
      detail: '账号里没有 session_expires_at：上游没有给这个字段，这一项无法体检',
      hint: '',
      action: 'accounts',
    })
  } else {
    checks.push({
      id: 'session',
      name: '登录态',
      tone: nearest.days <= 0 ? 'bad' : nearest.days <= 3 ? 'warn' : 'ok',
      verdict: nearest.days <= 0 ? '已过期' : nearest.days <= 3 ? '≤3 天到期' : '有效期充裕',
      detail: (nearest.account.name || nearest.account.id || '未命名') + ' · '
        + fmtDate(nearest.account.sessionExpiresAt) + ' 到期（'
        + (nearest.days <= 0 ? '已过期 ' + Math.abs(nearest.days) + ' 天' : '还剩 ' + nearest.days + ' 天') + '）· '
        + expiryRows.length + '/' + list.length + ' 个号有到期时间',
      hint: nearest.days <= 3
        ? '到「账号」页重新登录 ' + (nearest.account.name || nearest.account.id || '该号')
          + '：登录态过期的号仍会被选中派发，表现为一直 401。'
        : '',
      action: 'accounts',
    })
  }

  /* ⑦ 签到排程：三个开关（自动签到 / 保活 / 额度刷新）全关 = 全靠手动。 */
  const hours = schedule && Array.isArray(schedule.providerCheckinHours) ? schedule.providerCheckinHours : []
  const autoCheckin = !!(schedule && schedule.providerCheckinEnabled)
  const keepalive = !!(schedule && schedule.keepaliveEnabled)
  const balanceRefresh = !!(schedule && schedule.balanceRefreshEnabled)
  const anyScheduleOn = autoCheckin || keepalive || balanceRefresh
  checks.push(schedule
    ? {
      id: 'schedule',
      name: '签到排程',
      tone: !anyScheduleOn || (autoCheckin && !hours.length) ? 'warn' : 'ok',
      verdict: !anyScheduleOn ? '全关' : autoCheckin && !hours.length ? '缺时间点' : '已开',
      detail: '自动签到 ' + (autoCheckin
        ? '开（' + (hours.length ? '每天 ' + hours.map((n) => String(n).padStart(2, '0') + ':00').join(' / ') : '未设时间点，不会真的签') + '）'
        : '关')
        + ' · 保活 ' + (keepalive ? '开' : '关')
        + ' · 额度刷新 ' + (balanceRefresh ? '开' : '关')
        + (scheduleApi.data && scheduleApi.data.path ? ' · config ' + scheduleApi.data.path : ''),
      hint: !anyScheduleOn
        ? '自动签到、保活、额度刷新全关：只能手动签，漏一天就断连续天数 —— 到「签到」页把自动签到打开并选整点。'
        : autoCheckin && !hours.length
          ? '签到开关开着但时间点为空，网关不会真的签 —— 到「签到」页补一个 0–23 的整点。'
          : '',
      action: 'checkin',
    }
    : {
      id: 'schedule',
      name: '签到排程',
      tone: '',
      verdict: '未知',
      detail: data
        ? '网关 config 里没有 schedule（或 /api/schedule 读不到' + (scheduleApi.error ? '：' + scheduleApi.error : '') + '）'
        : '还没有 /api/state 快照',
      hint: '',
      action: 'checkin',
    })

  /* ⑧ 启动签到：验证"这一轮网关起来之后到底签没签成"，外加排程是否还活着。 */
  const startupSummary = startupState && startupState.summary ? startupState.summary : null
  if (!startup.data) {
    checks.push({
      id: 'startup',
      name: '启动签到',
      tone: '',
      verdict: '未知',
      detail: startup.loading ? '正在读取 /api/startup…' : '读不到 /api/startup：' + (startup.error || '宿主路由没有返回'),
      hint: '',
      action: 'checkin',
    })
  } else if (!startupState || (!startupState.at && !startupState.running)) {
    checks.push({
      id: 'startup',
      name: '启动签到',
      tone: '',
      verdict: '无记录',
      detail: '还没有启动签到记录：网关这一轮起来之后没跑过（或状态文件还没写）'
        + (debug && debug.statePath ? ' · 状态文件 ' + debug.statePath : ''),
      hint: '网关起来一次就会自动签；也可以到「签到」页手动全部签到。',
      action: 'checkin',
    })
  } else {
    const bits = []
    if (startupState.at) bits.push(fmtTime(startupState.at) + ' 起')
    if (startupState.ms != null) bits.push('耗时 ' + fmtDuration(startupState.ms))
    if (startupState.attempts != null) bits.push('第 ' + fmtInt(startupState.attempts) + ' 轮')
    if (startupSummary) {
      bits.push('已签 ' + fmtInt(startupSummary.confirmed)
        + ' · 待确认 ' + fmtInt(startupSummary.pending)
        + ' · 到上限 ' + fmtInt(startupSummary.completed)
        + ' · 失败 ' + fmtInt(startupSummary.failed)
        + '（共 ' + fmtInt(startupSummary.total) + '）')
    }
    if (ticks != null) {
      bits.push('排程 ticks ' + fmtInt(ticks) + (lastTickAt ? '（最近 ' + fmtRelative(debug.lastTickAt) + '）' : ''))
    }
    if (tickStalled) bits.push('⚠ ticks 已 ' + stallMinutes + ' 分钟没变')
    if (debug && debug.lastError) bits.push('排程报错：' + debug.lastError)

    checks.push({
      id: 'startup',
      name: '启动签到',
      tone: debug && debug.lastError
        ? 'bad'
        : startupState.running
          ? 'warn'
          : startupState.verified
            ? (tickStalled ? 'warn' : 'ok')
            : 'warn',
      verdict: startupState.running ? '进行中' : startupState.verified ? '已核对' : '未通过',
      detail: bits.join(' · '),
      hint: debug && debug.lastError
        ? '排程侧报错（不是账号签到失败）：' + debug.lastError + ' —— 先看日志页，再点「重新体检」。'
        : tickStalled
          ? '启动签到排程已 ' + stallMinutes + ' 分钟没打点：多半是 dsh 重启过、或监视器没装上。点「重新体检」再看，持续不动就重启一次 dsh。'
          : startupState.verified
            ? ''
            : '有号签到失败：到「签到」页看今日结果，把失败的号单独重签（多半是登录态或上游风控）。',
      action: 'checkin',
    })
  }

  const passCount = checks.filter((c) => c.tone === 'ok').length
  const warnCount = checks.filter((c) => c.tone === 'warn').length
  const badCount = checks.filter((c) => c.tone === 'bad').length
  const unknownCount = checks.filter((c) => !c.tone).length

  /* ── 建议区：只留 bad / warn，bad 优先，最多 3 条（一次修一件事才修得完） ── */
  const actionable = checks
    .filter((c) => (c.tone === 'bad' || c.tone === 'warn') && c.hint)
    .sort((a, b) => (a.tone === 'bad' ? 0 : 1) - (b.tone === 'bad' ? 0 : 1))
  const topHints = actionable.slice(0, 3)

  /* 每条建议配一颗按钮：只做"这一页能做完"的动作，跨页签只提示不跳转。 */
  const actionBtn = (kind) => {
    if (kind === 'power') {
      return h(Btn, {
        primary: true,
        disabled: busy === 'power:start',
        onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
      }, busy === 'power:start' ? '启动中…' : '启动网关')
    }
    if (kind === 'routing') {
      return h(Btn, {
        disabled: !!busy,
        onClick: () => void g.run('routing', () => apiRouting(false), { ok: '已开启路由', fail: '开启路由失败' }),
      }, '开启路由')
    }
    if (kind === 'panel') {
      if (onOpenPanel) return h(Btn, { onClick: onOpenPanel }, '打开完整面板')
      if (data && data.panelUrl) {
        return h('a', {
          className: 'dbg-btn',
          href: data.panelUrl,
          target: '_blank',
          rel: 'noreferrer',
          style: { display: 'inline-flex', alignItems: 'center', textDecoration: 'none' },
        }, '完整面板 ↗')
      }
      return null
    }
    if (kind === 'accounts') {
      // 跨分区跳转没有公开 API（面板内部的 tab 状态不在 props 里），所以只提示在哪一页，
      // 别为了一个按钮去改外壳的 tab 契约。
      return h(Btn, {
        onClick: () => g.pushNotice('账号相关的都在「账号」页签：重新登录、暂停 / 恢复、停派发；加号在完整面板里。'),
      }, '去账号页')
    }
    if (kind === 'checkin') {
      return h(Btn, {
        onClick: () => g.pushNotice('自动签到排程与今日结果都在「签到」页签里。'),
      }, '去签到页')
    }
    return null
  }

  /* ── 复制诊断报告：纯文本（发给别人排查时，不用截图也不用解释上下文） ── */
  const reportText = [
    '豆包网关诊断报告',
    '时间：' + fmtTime(data && data.at ? data.at : (power && power.at ? power.at : Date.now())),
    '客户端 build：' + BUILD,
    '网关版本：' + (version ? 'v' + version : '(未读到)'),
    'baseUrl：' + ((data && data.baseUrl) || (power && power.baseUrl) || '—'),
    'panelUrl：' + ((data && data.panelUrl) || '—'),
    'keySource：' + (keySource || '(未上报)'),
    '汇总：共 ' + checks.length + ' 项 · 通过 ' + passCount + ' · 警告 ' + warnCount + ' · 失败 ' + badCount
      + (unknownCount ? ' · 未知 ' + unknownCount : ''),
    '',
    ...checks.map((c) => '- [' + c.verdict + '] ' + c.name + '：' + (c.detail || '—') + (c.hint ? '\n    建议：' + c.hint : '')),
  ].join('\n')

  const recheck = async () => {
    await g.refresh()
    await startup.reload()
    await scheduleApi.reload()
    g.pushNotice('已重新读取：进程、状态、启动签到、排程（' + checks.length + ' 项重新判定）', false)
  }

  /* ── 首帧：进程与状态都还没回来时不要先渲染"0 项通过"（那是读数，不是结论） ── */
  if (!power && !data && ((g.power && g.power.loading) || (g.state && g.state.loading))) {
    return h(Fragment, null,
      h(Card, { title: '诊断' },
        h(Loading, { text: '正在读取网关进程、状态、启动签到与排程…' })))
  }

  /* ── 未就绪空态：一句为什么 + 一个动作（不能是白底） ── */
  if (notReady && !data) {
    return h(Fragment, null,
      h(Card, { title: '诊断' },
        h(Alert, { bad: !running }, notReady),
        h(Note, null, '诊断要把「网关进程」「/api/state」「启动签到」三样都读到才能逐项下结论；现在一样也没读到，所以这里不给结论。'),
        h(Actions, null,
          !running
            ? h(Btn, {
              primary: true,
              disabled: busy === 'power:start',
              onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
            }, busy === 'power:start' ? '启动中…' : '启动网关')
            : h(Btn, { disabled: g.state.loading, onClick: () => { void g.refresh() } }, g.state.loading ? '重试中…' : '重试读取'),
          onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '打开完整面板 ↗') : null)))
  }

  /* ── 卡片一：体检汇总（版本块 + 结论数字 + 建议） ── */
  const summaryCard = h(Card, {
    title: '体检汇总',
    actions: [
      !running
        ? h(Btn, {
          primary: true,
          key: 'start',
          disabled: busy === 'power:start',
          onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
        }, busy === 'power:start' ? '启动中…' : '启动网关')
        : null,
      h(Btn, {
        key: 'recheck',
        disabled: g.state.loading,
        title: '重新读取进程、状态、启动签到与排程，重算这 8 项',
        onClick: () => { void recheck() },
      }, g.state.loading ? '体检中…' : '重新体检'),
      h(CopyBtn, {
        key: 'copy',
        text: reportText,
        label: '复制诊断报告',
        title: '把版本、地址、密钥来源与 8 项结论复制成纯文本（贴给别人排查用）',
      }),
    ],
  },
    h('div', { className: 'dbg-version-row' },
      h('div', { className: 'dbg-version-main' },
        h('span', { className: 'dbg-version-label' }, '网关版本'),
        h('span', { className: 'dbg-version-value' }, version ? 'v' + version : '—')),
      h('div', { className: 'dbg-version-main' },
        h('span', { className: 'dbg-version-label' }, '客户端 build'),
        h('span', { className: 'dbg-version-value' }, BUILD)),
      h('div', { className: 'dbg-version-main' },
        h('span', { className: 'dbg-version-label' }, '宿主 baseUrl'),
        h('span', { className: 'dbg-version-value' }, (data && data.baseUrl) || (power && power.baseUrl) || '—')),
      data && data.panelUrl
        ? h('a', {
          className: 'dbg-version-link',
          href: data.panelUrl,
          target: '_blank',
          rel: 'noreferrer',
          title: '打开网关自带的完整面板（表单型操作都在那边）',
        }, '完整面板 ↗')
        : null),

    !running
      ? h(Alert, { bad: true }, '网关进程没在跑：下面大部分项只能是"未知"或"失败"。先点「启动网关」，再点「重新体检」——那才是真正的一份体检结果。')
      : null,

    h('div', { className: 'dbg-diag-stats' },
      h(Stats, {
        items: [
          { key: 'total', label: '体检项', value: fmtInt(checks.length) },
          { key: 'ok', label: '通过', value: fmtInt(passCount) },
          { key: 'warn', label: '警告', value: fmtInt(warnCount), tone: warnCount ? 'warn' : '' },
          { key: 'bad', label: '失败', value: fmtInt(badCount), tone: badCount ? 'bad' : '' },
        ],
      }),
      h('p', { className: 'dbg-diag-note' },
        '读数 ' + fmtTime(data && data.at ? data.at : (power && power.at ? power.at : Date.now()))
        + ' · 进程探测 ' + fmtClock(power && power.at ? power.at : Date.now())
        + (unknownCount ? ' · 另有 ' + fmtInt(unknownCount) + ' 项未知（数据还没到，不等于失败）' : '')
        + ' · 客户端 build ' + BUILD)),

    h('div', { className: 'dbg-diag-hints' },
      h('div', { className: 'dbg-diag-hints-head' },
        topHints.length ? '先做这几件（' + topHints.length + '）' : '建议'),
      h('div', { className: 'dbg-diag-hints-body' },
        topHints.length
          ? topHints.map((item) => h(AlertRow, {
            key: item.id,
            text: h(Fragment, null,
              h('b', null, item.name + '：'),
              item.hint),
            action: actionBtn(item.action),
          }))
          : h(Note, null, unknownCount
            ? '没有要动手的事：已知项全部通过，剩下 ' + fmtInt(unknownCount) + ' 项等数据到齐（点「重新体检」）。'
            : '没有要动手的事：8 项全部通过。'))));

  /* ── 卡片二：逐项明细（每项一段，不塞进表格：详情里有长路径，表格会挤成竖排） ── */
  const detailCard = h(Card, { title: '逐项体检（' + checks.length + ' 项）' },
    checks.map((item) => h(DiagItem, { key: item.id, item })))

  return h(Fragment, null, summaryCard, detailCard)
}

  // ═══════════════════ src/58-chat.js ═══════════════════

// ───────────────────────── 对话测试 ─────────────────────────
//
// 这一页存在的理由很具体：**"网关在跑、账号也有额度"不等于"请求真的能通"**。
// 签到/测活验的是凭证，对话验的是整条链路（密钥 → 路由 → 账号池 → 上游 → 计费）。
//
// 两个口径：
//   1. `/v1/chat/completions` 只认**客户端密钥**（宿主端解析，见 `resolveClientKey`）——
//      管理密钥打 /v1 是 401，所以这一页报 401 时要说清"去建客户端密钥"，别让人去查管理密钥。
//   2. 消息与参数由**外壳**持有（`props.chat` / `props.setChat`）：去别的页签看一眼再回来，
//      输入框和对话框还在。放在本组件里的话切页就全没了（参考件踩过这个）。

function ChatPane(props) {
  const { g, running, chat, setChat } = props
  const models = useJson('/api/models', { intervalMs: 120000, enabled: running })
  const list = (models.data && Array.isArray(models.data.models)) ? models.data.models : []

  // 默认模型：优先 auto 通道（最省事），否则取目录第一个。
  useEffect(() => {
    if (chat.model) return
    if (!list.length) return
    const auto = list.find((m) => /:auto$/.test(String(m.id)))
    setChat((prev) => ({ ...prev, model: (auto || list[0]).id }))
  }, [list, chat.model, setChat])

  const busy = !!chat.streaming
  const send = async () => {
    const content = String(chat.input || '').trim()
    if (!content || busy) return
    const messages = chat.messages.concat([{ role: 'user', content }])
    setChat((prev) => ({ ...prev, messages, input: '', streaming: true, error: '' }))
    try {
      const body = await postJson('/api/chat', {
        model: chat.model || undefined,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        maxTokens: chat.maxTokens,
        temperature: chat.temperature,
      })
      const reply = {
        role: 'assistant',
        content: body.text || '（上游返回了空内容）',
        meta: {
          ms: body.ms,
          usage: body.usage,
          finishReason: body.finishReason,
          keyName: body.keyName,
          model: body.model,
        },
      }
      setChat((prev) => ({ ...prev, messages: prev.messages.concat([reply]), streaming: false }))
      g.pushNotice(`对话成功（${fmtDuration(body.ms)}）`, false)
    } catch (error) {
      const message = (error && error.message) || String(error)
      setChat((prev) => ({
        ...prev,
        streaming: false,
        error: /401/.test(message)
          ? message + ' —— 401 通常是"没有可用的客户端密钥"或密钥被停用：到「密钥」页看一眼，或在完整面板里新建一把。'
          : message,
      }))
    }
  }

  const modelOptions = list.map((m) => ({
    value: m.id,
    label: m.name && m.name !== m.id ? `${m.name}（${m.id}）` : m.id,
    hint: m.context_length ? 'ctx ' + fmtInt(m.context_length) : '',
  }))

  if (!running) {
    return h(Card, { title: '对话测试' },
      h(Alert, null, '网关没在跑：对话要经过网关的 /v1 路由，先把它拉起来。'),
      h(Actions, null,
        h(Btn, {
          primary: true,
          disabled: g.busy === 'power:start',
          onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
        }, g.busy === 'power:start' ? '启动中…' : '启动网关')))
  }

  return h(Fragment, null,
    h(Card, { title: '对话测试' },
      h(Note, null, '发一条真实请求走完整链路（客户端密钥 → 路由 → 账号池 → 上游）。这条请求会计入网关用量。'),
      h(Row, { label: '模型' },
        modelOptions.length
          ? h(Dropdown, {
            value: chat.model,
            options: modelOptions,
            placeholder: models.loading ? '正在读取模型目录…' : '选择模型',
            onChange: (value) => setChat((prev) => ({ ...prev, model: value })),
          })
          : h('span', { className: 'dbg-note', style: { margin: 0 } },
            models.data ? '网关没有返回模型目录' : '正在读取模型目录…')),
      h(Row, { label: 'max_tokens / temperature' },
        h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center' } },
          h(Input, {
            value: chat.maxTokens,
            type: 'number',
            style: { width: 90 },
            placeholder: '512',
            onChange: (v) => setChat((prev) => ({ ...prev, maxTokens: v })),
            'aria-label': 'max_tokens',
          }),
          h(Input, {
            value: chat.temperature,
            placeholder: '默认',
            style: { width: 90 },
            onChange: (v) => setChat((prev) => ({ ...prev, temperature: v })),
            'aria-label': 'temperature',
          }))),
      chat.error ? h(Alert, { bad: true }, chat.error) : null),

    h(Card, { title: `对话${chat.messages.length ? `（${chat.messages.length} 条）` : ''}` },
      chat.messages.length
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 420, overflow: 'auto', padding: '2px 2px 6px' } },
          chat.messages.map((message, index) => h('div', {
            key: index,
            className: cls2('dbg-msg', message.role === 'user' ? 'user' : 'assistant'),
          },
            message.content,
            message.meta
              ? h('span', { className: 'dbg-msg-meta' },
                [
                  message.meta.model ? String(message.meta.model) : '',
                  message.meta.ms ? fmtDuration(message.meta.ms) : '',
                  message.meta.usage && message.meta.usage.total_tokens != null ? `${fmtInt(message.meta.usage.total_tokens)} tokens` : '',
                  message.meta.finishReason ? 'finish=' + message.meta.finishReason : '',
                  message.meta.keyName ? 'key=' + message.meta.keyName : '',
                ].filter(Boolean).join(' · '))
              : null)))
        : h(Empty, { text: '还没有消息：下面输入一句话发给网关' }),
      h('div', { style: { marginTop: 10 } },
        h(Textarea, {
          value: chat.input,
          rows: 3,
          placeholder: '输入一句话，Ctrl+Enter 发送（这条请求会真的走到豆包上游）',
          onChange: (v) => setChat((prev) => ({ ...prev, input: v })),
          onKeyDown: (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void send()
            }
          },
        }),
        h(Actions, null,
          h(Btn, { primary: true, disabled: busy || !String(chat.input || '').trim(), onClick: () => void send() },
            busy ? '等待回复…' : '发送'),
          chat.messages.length ? h(Btn, { disabled: busy, onClick: () => setChat((prev) => ({ ...prev, messages: [], error: '' })) }, '清空对话') : null,
          h('span', { className: 'dbg-spacer' }),
          h(Note, null, '非流式：一次拿完整回复（流式要宿主端加 SSE 转发，见 docs/replica-spec.md 的"未做"一节）。')))))
}

  // ═══════════════════ src/70-rail.js ═══════════════════

// ───────────────────────── 右栏（sidebar.right）与对话页增强 ─────────────────────────
//
// 这是一套独立于设置分区的"随身版"面板：
//   - 右栏三页（运行 / 签到 / 账号）：宽度和高度都会变，所以排版分档；
//   - 对话页页头一颗额度药丸：正在对话时直接看"还剩多少额度、几个号可用"。
//
// 右栏的注册有三件事必须做对（照参考件，缺一个这一页就静默消失）：
//   1. 向 `sidebarRightTabs` 注册**tab 类型** —— 右栏靠它认"这一页存在"，同时给出
//      chip 标题与空栏里的入口卡片；
//   2. 注册 `sidebar.right.pane.tab` 与 `sidebar.right.pane.tab.title` 两个 keyed 槽，
//      key 用同一个 tab id；
//   3. `sidebarRightTabs` **不能用 `ctx.inject(['sidebarRightTabs'], …)` 拿** ——
//      它是 ui-sidebar-right 用 `ctx.reflect.provide()` 挂上去的，不参与 cordis 的
//      依赖追踪，inject 的回调永远不会触发（而且一个错都不报）。只能 `ctx.get()` +
//      有界重试。

/** 右栏这一格（`sidebar.right.pane.tab`）的 tab 类型标识。 */
const RAIL_TAB_ID = 'dsh-doubao-gateway/rail'
const RAIL_KIND = 'doubaoGatewayRail'

/**
 * 宽度档位。四档阈值**必须**与 CSS 里的 `@container dbg-rail` 一致（改一处就改两处）：
 * 排版交给 CSS，**内容**（少渲染几条、换短文案）交给 JS —— 极窄档里标题会被挤成省略号，
 * 这种事 CSS 解决不了。
 */
const RAIL_TIERS = [
  { id: 'wide', min: 620 },
  { id: 'medium', min: 460 },
  { id: 'regular', min: 300 },
  { id: 'narrow', min: 0 },
]
const railTierOf = (width) => RAIL_TIERS.find((tier) => width >= tier.min) || { id: 'narrow', min: 0 }

/**
 * 高度档位。
 *
 * ⚠️ 与参考件一致的**已知限制**：CSS 里的 `@container dbg-rail (max-height:419px)` 那一组
 * 规则是**不生效**的 —— `.dbg-rail` 用的是 `container-type: inline-size`，这种容器不能被
 * 查询高度。所以高度适配实际上只有这里（JS）这一路：短档少渲染说明、清单变矮。
 * 想让它真的生效得把容器改成 `container-type: size`，那会连带改变高度计算方式，
 * 属于"改设计"而不是"复刻"，留作后续。
 */
const RAIL_HEIGHT_TIERS = [
  { id: 'tall', min: 720 },
  { id: 'normal', min: 420 },
  { id: 'short', min: 0 },
]
const railHeightTierOf = (height) => RAIL_HEIGHT_TIERS.find((tier) => height >= tier.min) || { id: 'short', min: 0 }

/** 同时观察宽高（一个 observer 报两件事，避免同一个回调里两次 setState 读到一新一旧）。 */
function useRailFit(ref) {
  const [fit, setFit] = useState({ tier: 'regular', heightTier: 'normal' })
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const apply = (width, height) => {
      const nextTier = width > 0 ? railTierOf(width).id : 'regular'
      const nextHeight = height > 0 ? railHeightTierOf(height).id : 'normal'
      setFit((current) => (current.tier === nextTier && current.heightTier === nextHeight ? current : { tier: nextTier, heightTier: nextHeight }))
    }
    const rect = el.getBoundingClientRect()
    apply(rect.width, rect.height)
    if (typeof ResizeObserver !== 'function') {
      const onResize = () => {
        const r = el.getBoundingClientRect()
        apply(r.width, r.height)
      }
      window.addEventListener('resize', onResize)
      return () => window.removeEventListener('resize', onResize)
    }
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) apply(entry.contentRect.width, entry.contentRect.height)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return fit
}

/** 每秒推进一次的本机时刻：只给"还剩多久"这类倒计时用（页面不可见时停表）。 */
function useNowTick(intervalMs) {
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    if (typeof setInterval !== 'function') return undefined
    let timer = null
    const start = () => {
      if (timer !== null) return
      timer = setInterval(() => {
        const next = Date.now()
        setTick((prev) => (Math.abs(next - prev) < 250 ? prev : next))
      }, intervalMs || 1000)
      if (timer && typeof timer.unref === 'function') timer.unref()
    }
    const stop = () => {
      if (timer === null) return
      if (typeof clearInterval === 'function') clearInterval(timer)
      timer = null
    }
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) stop()
      else { setTick(Date.now()); start() }
    }
    start()
    if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [intervalMs])
  return tick
}

/** chip 标题：短，窄栏里才不会被挤成省略号。 */
function DoubaoRailTitle() {
  return h('span', null, '豆包网关')
}

/** 右栏入口卡片里那个小图标（不给 icon 时右栏画默认方块，夹在一排真图标里像加载失败）。 */
function DoubaoRailGlyph() {
  return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
    h('rect', { x: 2, y: 3, width: 12, height: 10, rx: 2 }),
    h('path', { d: 'M2 6.5h12' }),
    h('path', { d: 'M5.5 3v10' }))
}

function DoubaoRail() {
  const g = useGatewayStore()
  const [tab, setTab] = useState('run')
  const rootRef = useRef(null)
  const fit = useRailFit(rootRef)
  const now = useNowTick(1000)
  const [notice, setNotice] = useState({ text: '', bad: false })

  const data = g.state.data
  const power = g.power.data
  const running = !!(power && power.running)
  const gw = data && data.gateway ? data.gateway : null
  const accounts = (data && data.accounts) || []
  const routingOff = !!(gw && gw.routingOff)
  const short = fit.heightTier === 'short'
  const narrow = fit.tier === 'narrow'
  const wide = fit.tier === 'wide'

  useEffect(() => { if (notice.text && !notice.bad) { const timer = setTimeout(() => setNotice({ text: '', bad: false }), 4000); return () => clearTimeout(timer) } return undefined }, [notice])

  const run = async (label, fn) => {
    try {
      const out = await fn()
      if (!out || out.ok === false) {
        setNotice({ text: (label || '操作失败') + (out && out.error ? '：' + out.error : ''), bad: true })
        return out || { ok: false }
      }
      if (out.state && out.state.accounts) g.adopt(out.state)
      else void g.refresh()
      setNotice({ text: (label || '已完成'), bad: false })
      return out
    } catch (error) {
      setNotice({ text: (label || '操作失败') + '：' + ((error && error.message) || String(error)), bad: true })
      return { ok: false, error: (error && error.message) || String(error) }
    }
  }

  const todayKey = (() => {
    const d = new Date(now)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const checkedToday = accounts.filter((a) => a.checkin && a.checkin.date === todayKey && (a.checkin.status === 'confirmed' || a.checkin.status === 'completed')).length
  const availCount = accounts.filter((a) => !a.disabled && !a.paused).length
  const nextExpiry = accounts
    .map((a) => ({ a, days: daysLeft(a.sessionExpiresAt) }))
    .filter((row) => row.days != null)
    .sort((x, y) => x.days - y.days)[0]

  /* ── 运行页 ── */
  const runPage = () => h(Fragment, null,
    h(Card, { title: '网关' },
      h(Row, { label: '进程' }, running ? h(Pill, { tone: 'ok', text: '运行中' }) : h(Pill, { tone: 'bad', text: '已关闭' })),
      gw && gw.version ? h(Row, { label: '版本 / 运行' }, `${gw.version} · ${fmtUptime(gw.uptimeSec)}`) : null,
      h(Row, { label: '路由' }, routingOff ? h(Pill, { tone: 'warn', text: '已关闭' }) : h(Pill, { tone: 'ok', text: '在服务' })),
      short ? null : h(Row, { label: '账号 / 可用' }, `${fmtInt(accounts.length)} / ${fmtInt(availCount)}`),
      short ? null : (data && data.baseUrl ? h('div', { className: 'dbg-rail-mono', title: data.baseUrl }, data.baseUrl) : null)),
    h(Card, { title: '读数' },
      h(Stats, { items: [
        { key: 'req', label: '累计请求', value: data && data.usage && data.usage.requests != null ? fmtInt(data.usage.requests) : '—' },
        { key: 'today', label: '今日已签', value: `${checkedToday}/${accounts.length}` },
        { key: 'cool', label: '冷却', value: fmtInt(gw && gw.cooling), tone: gw && gw.cooling ? 'warn' : '' },
      ] }),
      nextExpiry && !short
        ? h(Note, null, `最先到期：${truncate(nextExpiry.a.name, 12)} ${nextExpiry.days <= 0 ? '已过期' : '剩 ' + nextExpiry.days + ' 天'}`)
        : null))

  /* ── 签到页 ── */
  const pendingCount = accounts.filter((a) => a.checkin && a.checkin.status === 'pending').length
  const missingCount = accounts.filter((a) => !(a.checkin && a.checkin.date === todayKey && (a.checkin.status === 'confirmed' || a.checkin.status === 'completed'))).length
  const checkinPage = () => h(Fragment, null,
    h(Card, { title: '今日签到' },
      h(Stats, { items: [
        { key: 'done', label: '已签', value: fmtInt(checkedToday), tone: accounts.length && checkedToday === accounts.length ? '' : 'warn' },
        { key: 'miss', label: '未签', value: fmtInt(missingCount), tone: missingCount ? 'warn' : '' },
        { key: 'pend', label: '待确认', value: fmtInt(pendingCount), tone: pendingCount ? 'warn' : '' },
      ] }),
      data && data.schedule
        ? h(Note, null, data.schedule.providerCheckinEnabled
          ? `自动签到：每天 ${(data.schedule.providerCheckinHours || []).map((h2) => h2 + ':00').join(' / ') || '（未设时点）'}`
          : '自动签到：已关闭')
        : null,
      h(Actions, null,
        h(Btn, {
          primary: true,
          disabled: !!g.busy || !running || !accounts.length,
          onClick: () => void run('全部签到已发起', () => apiCheckin([], { claim: true })),
        }, g.busy === 'checkin:all' ? '签到中…' : '全部签到')),
      narrow ? null : h('div', { className: 'dbg-rail-foot' }, h(Note, null, '逐号结果在设置 → 豆包网关 → 签到。'))))

  /* ── 账号页 ── */
  const maxRows = fit.heightTier === 'tall' ? 14 : fit.heightTier === 'normal' ? 6 : 3
  const accountPage = () => h(Fragment, null,
    h(Card, { title: `账号（${accounts.length}）` },
      accounts.length
        ? h('div', { className: 'dbg-rail-list' },
          accounts.slice(0, maxRows).map((account) => {
            const days = daysLeft(account.sessionExpiresAt)
            const checked = !!(account.checkin && account.checkin.date === todayKey && (account.checkin.status === 'confirmed' || account.checkin.status === 'completed'))
            return h('div', { key: account.id, className: 'dbg-rail-item' },
              h('div', { className: 'dbg-rail-item-main' },
                h('div', { className: 'dbg-rail-item-name', title: account.name }, account.name),
                h('div', { className: 'dbg-rail-item-sub' },
                  wide
                    ? `${account.balance == null ? '额度 —' : fmtNum(account.balance) + ' ' + (account.balanceUnit || '')} · ${days == null ? '登录态未知' : '剩 ' + days + ' 天'}`
                    : `${account.balance == null ? '—' : fmtNum(account.balance)} · ${days == null ? '—' : days + ' 天'}`)),
              h('div', { className: 'dbg-rail-item-side' },
                checked ? h(Pill, { tone: 'ok', text: '已签' }) : h(Pill, { tone: '', text: '未签' }),
                h(Btn, {
                  disabled: !!g.busy,
                  title: '单号签到',
                  onClick: () => void run(account.name + ' 已签到', () => apiCheckin([account.id], { claim: true })),
                }, g.busy === 'checkin:' + account.id ? '…' : '签')))
          }),
          accounts.length > maxRows
            ? h('div', { className: 'dbg-rail-empty' }, `另有 ${accounts.length - maxRows} 个号（拖高或到设置页看全）`)
            : null)
        : h('div', { className: 'dbg-rail-empty' }, '网关里还没有账号'),
      narrow || short ? null : h('div', { className: 'dbg-rail-foot' }, h(Note, null, '暂停 / 停派发 / 改名 → 设置 → 账号。'))))

  const pages = { run: runPage, checkin: checkinPage, account: accountPage }
  const segOptions = [
    { value: 'run', label: '运行' },
    { value: 'checkin', label: '签到' },
    { value: 'account', label: '账号' },
  ]

  return h('div', { className: 'dbg-root dbg-rail', ref: rootRef, 'data-build': BUILD },
    h('div', { className: 'dbg-rail-body' },
      h('div', { className: 'dbg-rail-inner' },
        short ? null : h('div', { className: 'dbg-rail-head' },
          h('div', { className: 'dbg-rail-title', title: '豆包网关：运行、签到、账号' }, narrow ? '豆包' : '豆包网关')),
        h(Segmented, {
          value: tab,
          ariaLabel: '豆包网关右栏',
          options: segOptions,
          onChange: (e) => { setTab(e.target.value); setNotice({ text: '', bad: false }) },
        }),
        notice.text ? h(Alert, { bad: notice.bad }, notice.text) : null,
        h('div', { className: 'dbg-rail-page', key: tab },
          h('div', { className: 'dbg-rail-scroll' }, (pages[tab] || runPage)())),
        (() => {
          // 常驻操作条：只放"这一页此刻真的有待办"的动作；没有待办就整条不渲染
          // （渲染一个空的 dock 会留下一条只有上边框的空白带，看着像漂在内容下面的方框）。
          const actions = []
          if (!running) {
            actions.push(h(Btn, {
              key: 'power',
              primary: true,
              disabled: g.busy === 'power:start',
              onClick: () => void run('网关已启动', () => apiPower('start')),
            }, g.busy === 'power:start' ? '启动中…' : '启动网关'))
          } else if (tab === 'checkin' && missingCount) {
            actions.push(h(Btn, {
              key: 'checkin',
              primary: true,
              disabled: !!g.busy,
              onClick: () => void run('全部签到已发起', () => apiCheckin([], { claim: true })),
            }, g.busy === 'checkin:all' ? '签到中…' : `补签 ${missingCount} 个`))
          } else if (tab === 'run' && routingOff) {
            actions.push(h(Btn, {
              key: 'routing',
              primary: true,
              disabled: !!g.busy,
              onClick: () => void run('已开启路由', () => apiRouting(false)),
            }, '开启路由'))
          }
          if (!actions.length) return null
          return h('div', { className: 'dbg-rail-dock' }, actions)
        })())))
}

/**
 * 对话页页头那颗药丸：正在对话时一眼看到"几个号可用 / 今日签了几个"。
 *
 * 与参考件（workbuddy 的额度药丸）同样的取舍：
 *   - 点一下强制刷新（读的是同一个 `/api/state`，不会额外打上游）；
 *   - 刷新中只让状态点呼吸，**不改文案** —— 药丸在页头工具区，改字宽会顶着旁边的按钮抖。
 */
function ChatQuotaPill() {
  const state = useJson('/api/state', { intervalMs: 20000 })
  const [busy, setBusy] = useState(false)
  if (!state.data) {
    return h('button', { type: 'button', className: 'dbg-chat-quota busy', disabled: true, title: '正在读取网关状态' },
      h('span', { className: 'dbg-chat-quota-dot' }),
      '网关状态读取中')
  }
  const accounts = state.data.accounts || []
  const avail = accounts.filter((a) => !a.disabled && !a.paused).length
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const checked = accounts.filter((a) => a.checkin && a.checkin.date === todayKey && (a.checkin.status === 'confirmed' || a.checkin.status === 'completed')).length
  const tone = !state.data.running ? 'bad' : avail === 0 ? 'bad' : checked < accounts.length ? 'warn' : ''
  const total = accounts.reduce((acc, a) => acc + (Number.isFinite(Number(a.balance)) ? Number(a.balance) : 0), 0)
  return h('button', {
    type: 'button',
    className: cls2('dbg-chat-quota', tone, busy || state.loading ? 'busy' : null),
    title: `可用 ${avail}/${accounts.length} · 今日已签 ${checked} · 剩余额度合计 ${fmtNum(total)}\n点一下强制刷新`,
    'aria-label': '豆包网关状态',
    onClick: async () => {
      setBusy(true)
      try { await state.reload() } finally { setBusy(false) }
    },
  },
    h('span', { className: 'dbg-chat-quota-dot' }),
    state.data.running ? `${avail}/${accounts.length} 可用 · ${fmtNum(total)}` : '网关未运行')
}

  // ═══════════════════ src/90-apply.js ═══════════════════

// ───────────────────────── 注册 ─────────────────────────
//
// 这一个客户端插件往宿主里挂四样东西（与参考件 dsh-plugin-workbuddy 完全同构）：
//
//   1. `settings.section`        设置里的「豆包网关」分区（九页签的那张面板）
//   2. `sidebarRightTabs`        右栏的 tab 类型（右栏靠它认"这一页存在"）
//   3. `sidebar.right.pane.tab`  右栏正文（keyed 槽，key = tab id）
//      `sidebar.right.pane.tab.title` 右栏 chip 标题（同一个 key）
//   4. `conversation.session.header.utilities`  对话页头那颗状态药丸
//
// 三条与核心插件逐字对齐的硬约束（别凭感觉改）：
//   - `exports.inject = ['slots']` 是**模块级**的 cordis 依赖声明：少了它，纤维会在
//     slots 就绪之前跑起来，注册直接抛错；
//   - 注册项的槽位键是 `name`（不是 `key`：`key` 是 keyed 槽的派发键）；
//   - 注册必须包在 `ctx.slots.inject('<槽位>', …)` 里 —— 等这个槽被声明之后再注册，
//     否则"注册一个还没声明的槽"会抛错并让整个纤维失败（面板就静默消失了）。

function apply(ctx) {
  const slots = ctx.slots || (typeof ctx.get === 'function' ? ctx.get('slots') : undefined)
  if (!slots || typeof slots.register !== 'function') {
    try { console.error('dsh-doubao-gateway: slots 服务不可用，面板没有注册') } catch (e) { /* ignore */ }
    return
  }

  ctx.effect(() => {
    const disposeStyles = insertStyles()
    const disposers = []

    /* ── 1. 设置分区 ── */
    // 排在最末尾：内置插件(15) → Agent 预设(20) → 插件市场(dshmarket 的 market，40) → 豆包网关(50)
    const disposeSection = slots.inject('settings.section', () => slots.register({
      name: 'settings.section',
      id: 'doubao-gateway',
      order: 50,
      label: () => '豆包网关',
    }, PanelCardSection))

    /* ── 2. 右栏的 tab 类型（带 `ctx.get` + 有界重试） ── */
    const RAIL_TAB_RETRY_MS = 250
    const RAIL_TAB_RETRIES = 60 // ≈15s：够跨过 ui-sidebar-right 的 apply
    let railTabDispose = null
    let railTabTries = 0
    let railTabTimer = null
    const registerRailTab = () => {
      if (railTabDispose) return true
      /*
       * 只走 `ctx.get()`，**不读 `ctx.sidebarRightTabs` 属性**：客户端这半边是受限上下文，
       * 读未注入的属性会直接抛 `cannot get property "…" without inject`（cordis 的代理陷阱），
       * 而这条抛错会连带打断整个 apply —— 设置页也会一起没。
       */
      let tabs
      try {
        tabs = typeof ctx.get === 'function' ? ctx.get('sidebarRightTabs') : undefined
      } catch (e) {
        tabs = undefined
      }
      if (!tabs || typeof tabs.register !== 'function') return false
      try {
        const dispose = tabs.register({
          id: RAIL_TAB_ID,
          kind: RAIL_KIND,
          priority: 'extension',
          title: () => '豆包网关',
          // 空右栏会把这些列成入口卡片；`order` 必须给：guide 排序是 left.order - right.order，
          // 缺省会算成 NaN，位置就不确定了。
          guide: [{
            id: 'doubao-gateway',
            kind: RAIL_KIND,
            order: 50,
            title: () => '豆包网关',
            description: () => '运行、签到与账号',
            icon: DoubaoRailGlyph,
          }],
        })
        railTabDispose = typeof dispose === 'function' ? dispose : () => {}
        return true
      } catch (error) {
        try { console.warn('dsh-doubao-gateway: 右栏 tab 类型注册失败', error) } catch (e) { /* ignore */ }
        return false
      }
    }
    const pollRailTab = () => {
      railTabTimer = null
      if (registerRailTab()) return
      railTabTries += 1
      if (railTabTries >= RAIL_TAB_RETRIES) {
        try { console.warn('dsh-doubao-gateway: sidebarRightTabs 一直没出现，右栏那一页保持隐藏') } catch (e) { /* ignore */ }
        return
      }
      // 纯 Node 装配测试里没有 setTimeout：右栏是可选能力，不能因为它打断 apply。
      if (typeof setTimeout !== 'function') return
      railTabTimer = setTimeout(pollRailTab, RAIL_TAB_RETRY_MS)
      if (railTabTimer && typeof railTabTimer.unref === 'function') railTabTimer.unref()
    }
    if (!registerRailTab()) pollRailTab()
    if (railTabTimer) disposers.push(() => { if (railTabTimer) { clearTimeout(railTabTimer); railTabTimer = null } })
    disposers.push(() => { if (railTabDispose) { try { railTabDispose() } catch (e) { /* ignore */ } railTabDispose = null } })

    /* ── 3. 右栏正文与 chip 标题（keyed 槽，key 用同一个 id） ── */
    const railRegistrations = [
      ['sidebar.right.pane.tab', DoubaoRail],
      ['sidebar.right.pane.tab.title', DoubaoRailTitle],
    ]
    for (const [name, component] of railRegistrations) {
      try {
        const dispose = slots.inject(name, () => {
          try {
            return slots.register({ name, key: RAIL_TAB_ID }, component)
          } catch (error) {
            try { console.warn('dsh-doubao-gateway: 右栏槽注册失败', name, error) } catch (e) { /* ignore */ }
            return () => {}
          }
        })
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch (error) {
        try { console.warn('dsh-doubao-gateway: 右栏槽不可用', name, error) } catch (e) { /* ignore */ }
      }
    }

    /* ── 4. 对话页头药丸 ── */
    try {
      const dispose = slots.inject('conversation.session.header.utilities', () => {
        try {
          return slots.register({ name: 'conversation.session.header.utilities', id: 'doubao-gateway-quota', order: 10 }, ChatQuotaPill)
        } catch (error) {
          try { console.warn('dsh-doubao-gateway: 对话页药丸注册失败', error) } catch (e) { /* ignore */ }
          return () => {}
        }
      })
      if (typeof dispose === 'function') disposers.push(dispose)
    } catch (error) {
      try { console.warn('dsh-doubao-gateway: 对话页槽不可用', error) } catch (e) { /* ignore */ }
    }

    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch (e) { /* ignore */ }
      }
      try { disposeSection() } catch (e) { /* ignore */ }
      disposeStyles()
    }
  }, 'doubao-gateway.panel')
}

exports.name = 'dsh-doubao-gateway'
exports.apply = apply
/*
 * 只有 `slots` 是硬依赖。**右栏不能写进这个数组**：
 *   - 旧版 dsh / 未启用右栏时它永远不出现，写进来会让整根纤维等到永远（连设置页一起消失）；
 *   - 而且它由 ui-sidebar-right 用 `ctx.reflect.provide()` 挂上去，不参与 cordis 的 inject
 *     追踪，写进来也不会按预期触发。所以右栏走 `ctx.get()` + 有界重试（见 apply 里）。
 */
exports.inject = ['slots']

/* 供回归用例直接引用，不参与注册。 */
exports.DoubaoGatewayPanel = DoubaoGatewayPanel
exports.PanelCardSection = PanelCardSection
exports.DoubaoRail = DoubaoRail
exports.DoubaoRailTitle = DoubaoRailTitle
exports.DoubaoRailGlyph = DoubaoRailGlyph
exports.ChatQuotaPill = ChatQuotaPill
/* 单个分区也导出：SSR 回归要能逐页渲染（外壳一次只渲染当前页签）。 */
exports.OverviewPane = OverviewPane
exports.AccountsPane = AccountsPane
exports.CheckinPane = CheckinPane
exports.UsagePane = UsagePane
exports.ModelsPane = ModelsPane
exports.KeysPane = KeysPane
exports.LogsPane = LogsPane
exports.DiagPane = DiagPane
exports.ChatPane = ChatPane
exports.PANES = PANES
exports.RAIL_TAB_ID = RAIL_TAB_ID
exports.RAIL_KIND = RAIL_KIND
exports.RAIL_TIERS = RAIL_TIERS
exports.RAIL_HEIGHT_TIERS = RAIL_HEIGHT_TIERS
exports.railTierOf = railTierOf
exports.railHeightTierOf = railHeightTierOf
exports.fmtInt = fmtInt
exports.fmtDuration = fmtDuration
exports.daysLeft = daysLeft
exports.BUILD = BUILD

    return module.exports
  }

  /*
   * dsh 用 **Loader 条目的包名** 作为客户端模块 id。这个插件单包名分发，绑死一个即可；
   * 但从 <script src> 里读真实 id 仍值得留着 —— 换包名安装（例如 github 直装）时不用改代码。
   */
  const ids = new Set(['dsh-doubao-gateway'])
  try {
    const src = document.currentScript && document.currentScript.src
    if (src) {
      const match = /\/plugins\/(?:\?\?)?([^/]+)\/client\.js(?:[?&#]|$)/.exec(String(src))
      if (match) ids.add(decodeURIComponent(match[1]))
    }
  } catch (e) { /* 非浏览器 / 内联加载：用上面的固定包名 */ }

  for (const id of ids) {
    try {
      window.__ModuleLoader__.load({ id, factory })
    } catch (error) {
      if (!/duplicate factory registration/.test(String((error && error.message) || error))) throw error
    }
  }
})();
