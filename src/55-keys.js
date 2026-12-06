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
