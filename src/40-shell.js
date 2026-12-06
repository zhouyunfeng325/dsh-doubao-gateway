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
