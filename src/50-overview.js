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
