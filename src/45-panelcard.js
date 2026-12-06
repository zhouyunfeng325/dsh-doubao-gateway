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
