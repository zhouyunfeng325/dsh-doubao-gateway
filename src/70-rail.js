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
