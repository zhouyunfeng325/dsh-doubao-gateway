// ───────────────────────── 账号 ─────────────────────────
//
// 参考件（workbuddy 的账号页）的信息层次，这里照抄：
//
//   工具条（全量动作 + 选择模式）
//   ├─ 每个号一张卡：名称/状态 → 身份与凭证 → 额度与签到 → 动作排
//   └─ 展开的详情：状态/分组/额度包/用量/最近测活/签到/任务（一次只展开一个）
//
// 几条必须守住的口径：
//   1. **"暂停"不等于"停派发"**。暂停（pause）只是暂时不选它，恢复点一下就好；
//      停派发（disable）会让号彻底退出池子。两者在界面上文案必须区分开，
//      而且 disable 要二次确认 —— 参考件就是把它藏进"设置"里避免误点。
//   2. 签到/测活/额度都是**打上游**的动作：结果只有网关实测通过才算成功
//      （`g.run` 里 adopt 回来的 state 才是最终显示的值）。
//   3. 表单型操作（绑代理、分组、屏蔽模型、导出入）不在这里做 —— 一跳完整面板。

function AccountsPane(props) {
  const { g, data, running, accounts, notReady, onOpenPanel } = props
  const busy = g.busy
  const [filter, setFilter] = useState('all')
  const [sortBy, setSortBy] = useState('risk')
  const [selectMode, setSelectMode] = useState(false)
  const [picked, setPicked] = useState({})
  const [openId, setOpenId] = useState('')
  const [detail, setDetail] = useState(null)
  const [detailError, setDetailError] = useState('')
  const [detailBusy, setDetailBusy] = useState(false)
  const [tasksFor, setTasksFor] = useState('')
  const [tasks, setTasks] = useState(null)
  const [renameId, setRenameId] = useState('')
  const [renameValue, setRenameValue] = useState('')

  const todayKey = (() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()

  /* ── 过滤与排序 ── */
  const visible = useMemo(() => {
    const list = accounts.filter((a) => {
      if (filter === 'avail') return !a.disabled && !a.paused
      if (filter === 'paused') return !a.disabled && a.paused
      if (filter === 'disabled') return !!a.disabled
      if (filter === 'risk') {
        const days = daysLeft(a.sessionExpiresAt)
        return (days != null && days <= 7) || (a.checkin && (a.checkin.status === 'failed' || a.checkin.status === 'pending'))
      }
      return true
    })
    const sorted = list.slice()
    if (sortBy === 'balance') sorted.sort((a, b) => (b.balance || 0) - (a.balance || 0))
    else if (sortBy === 'name') sorted.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'))
    else if (sortBy === 'expiry') sorted.sort((a, b) => (daysLeft(a.sessionExpiresAt) ?? 9e9) - (daysLeft(b.sessionExpiresAt) ?? 9e9))
    else if (sortBy === 'risk') {
      // 风险优先：先按"登录态多快过期"，再按"今天签到状态"，最后按余额低
      sorted.sort((a, b) => {
        const da = daysLeft(a.sessionExpiresAt) ?? 9e9
        const db = daysLeft(b.sessionExpiresAt) ?? 9e9
        if (da !== db) return da - db
        const ra = a.checkin && a.checkin.status === 'confirmed' ? 1 : 0
        const rb = b.checkin && b.checkin.status === 'confirmed' ? 1 : 0
        if (ra !== rb) return ra - rb
        return (a.balance || 0) - (b.balance || 0)
      })
    }
    return sorted
  }, [accounts, filter, sortBy])

  const pickedIds = Object.keys(picked).filter((id) => picked[id])
  const clearPicked = () => setPicked({})

  /* ── 单号动作 ── */
  const doCheckin = (account) => g.run('checkin:' + account.id, () => apiCheckin([account.id], { claim: true }), {
    ok: (out) => {
      const first = out.rows && out.rows[0]
      if (!first) return '签到完成'
      if (first.pending) return '签到已提交（待确认）'
      return first.checkedInToday ? `已签到${first.reward ? ' +' + first.reward : ''}` : '签到完成'
    },
    fail: '签到失败',
  })

  const doQuota = (account) => g.run('quota:' + account.id, () => apiQuota(account.id), {
    ok: (out) => {
      const after = out.quota && out.quota.after
      if (!after) return '额度刷新完成'
      const text = `${fmtNum(after.balance)} ${after.unit || ''}`.trim()
      return out.quota.changed ? `额度已更新：${text}` : `额度未变化：${text}`
    },
    fail: '额度刷新失败',
  })

  const doLiveness = (account) => g.run('liveness:' + account.id, () => apiLiveness(account.id), {
    ok: (out) => {
      const r = out.result
      if (!r) return '测活通过'
      return `测活通过：${r.model || ''} HTTP ${r.status || ''} ${r.ttfbMs ? fmtDuration(r.ttfbMs) : ''}`.trim()
    },
    fail: '测活失败',
  })

  const doAccount = (account, action, confirmText) => {
    if (confirmText && typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(confirmText)) return
    const labels = { pause: '已暂停选号', resume: '已恢复选号', disable: '已停派发', revive: '已恢复派发' }
    return g.run(action + ':' + account.id, () => apiAccount([account.id], action), {
      ok: labels[action] || '已完成',
      fail: '账号动作失败',
    })
  }

  const openDetailFor = async (account) => {
    if (openId === account.id) {
      setOpenId('')
      setDetail(null)
      setDetailError('')
      return
    }
    setOpenId(account.id)
    setDetail(null)
    setDetailError('')
    setDetailBusy(true)
    try {
      const out = await apiDetail(account.id)
      if (out.ok && out.detail) setDetail(out.detail)
      else setDetailError(out.error || '详情读取失败')
    } catch (error) {
      setDetailError((error && error.message) || String(error))
    } finally {
      setDetailBusy(false)
    }
  }

  const openTasksFor = async (account) => {
    if (tasksFor === account.id) { setTasksFor(''); setTasks(null); return }
    setTasksFor(account.id)
    setTasks(null)
    try {
      const out = await apiTasks(account.id)
      if (out.ok) setTasks(out.tasks)
      else g.pushNotice('任务读取失败：' + (out.error || ''), true)
    } catch (error) {
      g.pushNotice('任务读取失败：' + ((error && error.message) || String(error)), true)
    }
  }

  /* ── 批量动作 ── */
  const batchCheckin = () => {
    if (!pickedIds.length) return
    void g.run('checkin:batch', () => apiCheckin(pickedIds, { claim: true }), {
      ok: (out) => `签到完成：到账 ${out.summary.settled ?? 0}/${out.summary.total} · 待确认 ${out.summary.pending} · 失败 ${out.summary.failed}`,
      fail: '批量签到失败',
      after: () => clearPicked(),
    })
  }
  const batchAccount = (action) => {
    if (!pickedIds.length) return
    if (action === 'disable' && typeof window !== 'undefined' && typeof window.confirm === 'function'
      && !window.confirm(`确定让这 ${pickedIds.length} 个号停止派发？它们会立刻退出池子。`)) return
    void g.run(action + ':batch', () => apiAccount(pickedIds, action), {
      ok: `已对 ${pickedIds.length} 个号执行「${{ pause: '暂停选号', resume: '恢复选号', disable: '停派发', revive: '恢复派发' }[action]}」`,
      fail: '批量动作失败',
      after: () => clearPicked(),
    })
  }
  const batchOps = (kind) => {
    if (!pickedIds.length) return
    void g.run('ops:' + kind, () => apiOps(kind), {
      ok: (out) => `巡检完成：${(out.rows || []).filter((r) => r.ok !== false).length}/${(out.rows || []).length} 成功`,
      fail: '巡检失败',
    })
  }

  /* ── 顶部工具条 ── */
  const filterOptions = [
    { value: 'all', label: `全部 ${accounts.length}` },
    { value: 'avail', label: `可用 ${accounts.filter((a) => !a.disabled && !a.paused).length}` },
    { value: 'risk', label: `有风险 ${accounts.filter((a) => {
      const days = daysLeft(a.sessionExpiresAt)
      return (days != null && days <= 7) || (a.checkin && (a.checkin.status === 'failed' || a.checkin.status === 'pending'))
    }).length}` },
    { value: 'paused', label: `暂停 ${accounts.filter((a) => !a.disabled && a.paused).length}` },
    { value: 'disabled', label: `停派发 ${accounts.filter((a) => a.disabled).length}` },
  ]
  const sortOptions = [
    { value: 'risk', label: '风险优先' },
    { value: 'balance', label: '额度高在前' },
    { value: 'expiry', label: '先到期在前' },
    { value: 'name', label: '按名称' },
  ]

  const toolbar = h(Card, { title: '账号池' },
    h(Actions, { split: true },
      h(Segmented, { value: filter, options: filterOptions, onChange: (e) => setFilter(e.target.value), ariaLabel: '筛选' }),
      h('div', { className: 'dbg-actions-group' },
        h(Select, { value: sortBy, options: sortOptions, onChange: setSortBy, 'aria-label': '排序' }),
        h(Btn, {
          'aria-pressed': selectMode ? 'true' : 'false',
          onClick: () => { setSelectMode(!selectMode); clearPicked() },
        }, selectMode ? '退出选择' : '选择模式'))),
    h(Actions, null,
      h(Btn, {
        disabled: !!busy || !accounts.length,
        onClick: () => void g.run('checkin:all', () => apiCheckin([], { claim: true }), {
          ok: (out) => `签到完成：到账 ${out.summary.settled ?? 0}/${out.summary.total} · 待确认 ${out.summary.pending} · 失败 ${out.summary.failed}`,
          fail: '全部签到失败',
        }),
      }, busy === 'checkin:all' ? '签到中…' : '全部签到'),
      h(Btn, { disabled: !!busy || !accounts.length, onClick: () => void g.run('ops:liveness', () => apiOps('liveness'), { ok: '全部测活完成', fail: '全部测活失败' }) }, busy === 'ops:liveness' ? '测活中…' : '全部测活'),
      h(Btn, { disabled: !!busy || !accounts.length, title: '强制每个号查一次额度（顺带续期凭证）', onClick: () => void g.run('ops:keepalive', () => apiOps('keepalive'), { ok: '全部保活完成', fail: '全部保活失败' }) }, busy === 'ops:keepalive' ? '保活中…' : '全部保活'),
      h(Btn, { disabled: !!busy || !accounts.length, title: '额度 + 签到状态一起巡检', onClick: () => void g.run('ops:travel', () => apiOps('travel'), { ok: '巡检完成', fail: '巡检失败' }) }, busy === 'ops:travel' ? '巡检中…' : '巡检'),
      h(Btn, { disabled: g.state.loading, onClick: () => { void g.refresh() } }, '刷新'),
      onOpenPanel ? h(Btn, { onClick: onOpenPanel, title: '加号 / 绑代理 / 分组 / 屏蔽模型 / 导入导出 都在完整面板' }, '完整面板 ↗') : null),
    h(Note, null, '「暂停」只是暂时不选它，点一下恢复；「停派发」会让号彻底退出池子，需要二次确认。改派发细节（分组、优先级、绑代理、屏蔽模型）在完整面板。'))

  /* ── 批量浮条 ── */
  const batchBar = selectMode && pickedIds.length
    ? h('div', { className: 'dbg-actions', style: { position: 'sticky', bottom: 8, zIndex: 4, background: 'var(--dsw-alias-bg-module-platform, light-dark(#fff, #202226))', padding: '8px 10px', borderRadius: 12, boxShadow: 'inset 0 0 0 .5px var(--dsw-alias-border-l2), 0 6px 18px light-dark(rgba(0,0,0,.08), rgba(0,0,0,.4))' } },
      h('span', { className: 'dbg-note', style: { margin: 0 } }, `已选 ${pickedIds.length} 个`),
      h(Btn, { disabled: !!busy, onClick: batchCheckin }, '签到'),
      h(Btn, { disabled: !!busy, onClick: () => batchOps('liveness') }, '测活'),
      h(Btn, { disabled: !!busy, onClick: () => batchOps('keepalive') }, '保活'),
      h(Btn, { disabled: !!busy, onClick: () => batchAccount('pause') }, '暂停'),
      h(Btn, { disabled: !!busy, onClick: () => batchAccount('resume') }, '恢复'),
      h(Btn, { disabled: !!busy, onClick: () => batchAccount('disable') }, '停派发'),
      h(Btn, { disabled: !!busy, onClick: () => batchAccount('revive') }, '恢复派发'),
      h('span', { className: 'dbg-spacer' }),
      h(Btn, { onClick: clearPicked }, '清空'))
    : null

  /* ── 单卡 ── */
  function accountCard(account) {
    const days = daysLeft(account.sessionExpiresAt)
    const expired = days != null && days <= 0
    const soon = days != null && days > 0 && days <= 7
    const checked = account.checkin && account.checkin.status
    const checkinToday = account.checkin && account.checkin.date === todayKey
    const keyBusy = (name) => busy === name + ':' + account.id
    const isPicked = !!picked[account.id]
    return h('div', { key: account.id, className: 'dbg-acct', style: { flexDirection: 'column', alignItems: 'stretch', gap: 8 } },
      /* 主行：选择框 / 名称 / 状态 / 主操作 */
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 } },
        selectMode
          ? h('input', {
            type: 'checkbox',
            checked: isPicked,
            'aria-label': '选择 ' + account.name,
            onChange: () => setPicked((prev) => { const next = { ...prev }; if (next[account.id]) delete next[account.id]; else next[account.id] = true; return next }),
          })
          : null,
        h('div', { className: 'dbg-acct-main' },
          h('div', { className: 'dbg-acct-name' },
            renameId === account.id
              ? h(Input, {
                value: renameValue,
                style: { width: 200 },
                onChange: setRenameValue,
                onKeyDown: (e) => {
                  if (e.key === 'Enter') {
                    void g.run('rename:' + account.id, () => apiRename(account.id, renameValue), {
                      ok: '已改名', fail: '改名失败', after: () => setRenameId(''),
                    })
                  } else if (e.key === 'Escape') setRenameId('')
                },
              })
              : h('span', { title: account.name }, account.name),
            account.disabled ? h(Badge, { tone: 'bad' }, '停派发') : null,
            account.paused ? h(Badge, { tone: 'warn' }, '暂停') : null,
            account.inFlight ? h(Badge, null, `在用 ${account.inFlight}`) : null,
            account.priority ? h(Badge, null, `优先级 ${account.priority}`) : null),
          h('div', { className: 'dbg-acct-sub' },
            [
              account.target || '未知产品',
              account.identity && account.identity.uidShort ? 'uid ' + account.identity.uidShort : '',
              account.identity && account.identity.sessionPrefix ? 'session ' + account.identity.sessionPrefix : '',
              account.groups && account.groups.length ? '分组 ' + account.groups.join('/') : '',
            ].filter(Boolean).join(' · '))),
        h('div', { className: 'dbg-acct-side' },
          expired ? h(Pill, { tone: 'bad', text: '登录态已过期' })
            : soon ? h(Pill, { tone: 'warn', text: `登录态剩 ${days} 天` })
              : days != null ? h(Pill, { tone: 'ok', text: `登录态剩 ${days} 天` })
                : h(Pill, { tone: '', text: '登录态未知' }),
          checkinToday && checked === 'confirmed' ? h(Pill, { tone: 'ok', text: '今日已签' })
            : checkinToday && checked === 'completed' ? h(Pill, { tone: '', text: '今日到上限·动作照做' })
              : checkinToday && checked === 'pending' ? h(Pill, { tone: 'warn', text: '待确认（未到账）' })
                : checkinToday && (checked === 'failed' || checked === 'error') ? h(Pill, { tone: 'bad', text: '今日签到失败' })
                  : h(Pill, { tone: '', text: '今日未签' }))),

      /* 读数行：额度 / 额度包到期 / 最近测活 */
      h('div', { className: 'dbg-acct-sub', style: { display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' } },
        h('span', null, `额度 ${account.balance == null ? '—' : fmtNum(account.balance)} ${account.balanceUnit || ''}`),
        account.balanceAt ? h('span', null, `刷新 ${fmtRelative(account.balanceAt)}`) : null,
        account.packages && account.packages.length
          ? h('span', null, `额度包 ${account.packages.length} 个 · 最近到期 ${fmtDate(
            account.packages.map((p) => p.expiresAt).filter(Boolean).sort()[0])}`)
          : null,
        account.liveness
          ? h('span', null, `测活 ${account.liveness.ok ? '通过' : '失败'} ${account.liveness.ttfbMs ? fmtDuration(account.liveness.ttfbMs) : ''} · ${fmtRelative(account.liveness.at)}`)
          : h('span', null, '还没测过活'),
        account.livenessModel ? h('span', null, '测活模型 ' + account.livenessModel) : null,
        account.blockedModels && account.blockedModels.length ? h('span', null, `屏蔽模型 ${account.blockedModels.length}`) : null),

      /* 动作排 */
      h(Actions, null,
        h(Btn, {
          primary: !checkinToday || checked === 'pending',
          disabled: !!busy,
          title: checkinToday && checked === 'confirmed' ? '已经签过：再点会重新签到并刷新额度' : '签到（刷新额度）',
          onClick: () => void doCheckin(account),
        }, keyBusy('checkin') ? '签到中…' : checkinToday && checked === 'confirmed' ? '重新签到' : '签到'),
        h(Btn, { disabled: !!busy, onClick: () => void doQuota(account) }, keyBusy('quota') ? '查询中…' : '额度'),
        h(Btn, { disabled: !!busy, title: account.livenessModel ? '用配置的测活模型发一条最短对话' : '没配测活模型：用网关默认 auto 模型发一条最短对话', onClick: () => void doLiveness(account) }, keyBusy('liveness') ? '测活中…' : '测活'),
        account.paused
          ? h(Btn, { disabled: !!busy, onClick: () => void doAccount(account, 'resume') }, '恢复选号')
          : h(Btn, { disabled: !!busy, onClick: () => void doAccount(account, 'pause') }, '暂停选号'),
        account.disabled
          ? h(Btn, { disabled: !!busy, onClick: () => void doAccount(account, 'revive') }, '恢复派发')
          : h(Btn, { disabled: !!busy, onClick: () => void doAccount(account, 'disable', `确定让「${account.name}」停止派发？它会把手上正在跑的请求做完后退出池子。`) }, '停派发'),
        h(Btn, { disabled: !!busy, onClick: () => void openTasksFor(account) }, tasksFor === account.id ? '收起任务' : '任务'),
        h(Btn, { onClick: () => void openDetailFor(account) }, openId === account.id ? '收起详情' : '详情'),
        h(Btn, {
          onClick: () => {
            setRenameId(account.id)
            setRenameValue(account.name)
          },
        }, '改名')),

      /* 任务（行内展开：任务只有一个短列表，弹窗是多余的） */
      tasksFor === account.id
        ? h('div', { className: 'dbg-detail' },
          tasks && Array.isArray(tasks.tasks) && tasks.tasks.length
            ? h(Table, {
              head: ['任务', { text: '状态', className: 'num' }, { text: '奖励', className: 'num' }],
            }, tasks.tasks.slice(0, 20).map((task, index) =>
              h('tr', { key: index },
                h('td', { className: 'wrap' }, String(task.name || task.title || task.id || '任务')),
                h('td', { className: 'num' }, String(task.status || task.state || '—')),
                h('td', { className: 'num' }, task.reward != null ? String(task.reward) : '—'))))
            : h(Note, null, tasks ? '网关没有返回任务列表（这个号今天可能没有可做的任务）。' : '正在读取任务…'),
          tasks && tasks.note ? h(Note, null, tasks.note) : null)
        : null,

      /* 详情（行内展开，一次只开一个号 —— 展开两个会让人以为那是同一个号的字段） */
      openId === account.id
        ? h('div', { className: 'dbg-detail' }, detailBusy
          ? h(Loading, { text: '正在读取账号详情…' })
          : detailError
            ? h(Alert, { bad: true }, detailError)
            : detail
              ? h(Fragment, null,
                h('div', { className: 'dbg-detail-section-head' },
                  h('div', null,
                    h('strong', null, '账号详情'),
                    h('p', { className: 'dbg-note' }, `${detail.name || account.name} · ${detail.target || account.target || ''} · ${detail.id}`)),
                  h(Btn, { onClick: () => { setOpenId(''); setDetail(null) } }, '关闭')),
                h('div', { className: 'dbg-detail-grid' },
                  detailRow('状态', [
                    detail.disabled ? '停派发' : '派发中',
                    detail.paused ? '暂停选号' : '',
                    detail.validated ? '已校验' : '未校验',
                    detail.coolUntil ? '冷却到 ' + fmtTime(detail.coolUntil) : '',
                    detail.inFlight ? `在用 ${detail.inFlight}` : '',
                  ].filter(Boolean).join(' · ')),
                  detailRow('优先级 / 分组', `${detail.priority} · ${detail.groups && detail.groups.length ? detail.groups.join(' / ') : '无'}`),
                  detailRow('产品 / 代理', `${detail.target || '—'} · ${detail.proxyId || '未绑代理'}`),
                  detailRow('额度', `${detail.quota && detail.quota.balance != null ? fmtNum(detail.quota.balance) : '—'} ${detail.quota && detail.quota.unit || ''}（已用 ${detail.quota && detail.quota.used != null ? fmtNum(detail.quota.used) : '—'} / 总 ${detail.quota && detail.quota.total != null ? fmtNum(detail.quota.total) : '—'}）`),
                  detailRow('额度包到期', detail.quota && detail.quota.earliestExpiry ? `${fmtDate(detail.quota.earliestExpiry)} ~ ${fmtDate(detail.quota.latestExpiry)}` : '无额度包'),
                  detailRow('登录态', detail.sessionExpiresAt ? `${fmtTime(detail.sessionExpiresAt)}（${daysLeft(detail.sessionExpiresAt)} 天）` : '未知'),
                  detailRow('最近成功', detail.lastSuccess ? `${fmtTime(detail.lastSuccess)} · ${fmtDuration(detail.lastLatencyMs)} · ${fmtNum(detail.lastTokensPerSecond)} tok/s` : '还没有成功请求'),
                  detail.usage
                    ? detailRow('用量', `${fmtInt(detail.usage.requests)} 次请求 · 成功率 ${detail.usage.successRate == null ? '—' : detail.usage.successRate + '%'} · ${fmtInt(detail.usage.totalTokens)} tokens · 积分 ${fmtNum(detail.usage.credits)}`)
                    : detailRow('用量', '网关没有返回这个号的用量'),
                  detail.checkin
                    ? detailRow('今日签到', `${detail.checkin.date || ''} ${detail.checkin.status || ''} ${detail.checkin.reward_amount != null ? '+' + detail.checkin.reward_amount : ''}`)
                    : detailRow('今日签到', '没有签到记录'),
                  detailRow('模型', `${detail.modelCount} 个可用${detail.blockedModels && detail.blockedModels.length ? ' · 屏蔽 ' + detail.blockedModels.length + ' 个' : ''}`)),
                detail.error ? h(Alert, { bad: true }, '网关侧报错：' + detail.error) : null,
                h(Note, null, '分组 / 优先级 / 屏蔽模型 / 绑代理 要写表单，去完整面板改；这里只读。'))
              : null)
        : null)
  }

  function detailRow(label, value) {
    return h('div', { className: 'dbg-detail-item', key: label },
      h('span', null, label),
      h('span', null, value))
  }

  /* ── 渲染 ── */
  if (notReady && !data) {
    return h(Card, { title: '账号池' }, h(Alert, { bad: !running }, notReady))
  }

  return h(Fragment, null,
    toolbar,
    visible.length
      ? h(Card, {
        title: `账号（${visible.length}${visible.length !== accounts.length ? ' / ' + accounts.length : ''}）`,
        actions: selectMode && visible.length
          ? h(Btn, {
            onClick: () => {
              const all = visible.every((a) => picked[a.id])
              const next = {}
              if (!all) for (const a of visible) next[a.id] = true
              setPicked(next)
            },
          }, visible.every((a) => picked[a.id]) ? '取消全选' : '全选可见')
          : null,
      }, visible.map(accountCard))
      : h(Card, { title: '账号池' },
        h(Empty, {
          text: accounts.length ? '当前筛选下没有账号（换个筛选看看）' : '网关里还没有账号：需要在完整面板里加一个豆包工作账号',
          action: onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '去加号 ↗') : null,
        })),
    batchBar)
}
