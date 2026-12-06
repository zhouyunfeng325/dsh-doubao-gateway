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
