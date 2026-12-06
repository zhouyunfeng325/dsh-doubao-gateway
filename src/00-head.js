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
