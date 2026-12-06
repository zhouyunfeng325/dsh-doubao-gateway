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
