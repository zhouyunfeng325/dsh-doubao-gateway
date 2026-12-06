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
