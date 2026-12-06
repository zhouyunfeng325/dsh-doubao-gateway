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
