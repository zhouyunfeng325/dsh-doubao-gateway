// ───────────────────────── 签到 ─────────────────────────
//
// 这一页把"签到"这件事拆成三块，顺序照参考件（workbuddy 的签到页）：
//   1. **排程**：什么时候自动签（网关内排程与 Windows 计划任务共用同一份 config）；
//   2. **今日结果**：每个号今天到底签没签、拿没拿到奖励、连续第几天；
//   3. **手动补齐**：立刻签到 / 重跑启动签到校验。
//
// 两个容易做错的地方：
//   - 排程是**写到网关 config.json** 的（`/api/schedule`），不是浏览器的开关。所以编辑必须
//     是"草稿 → 保存"，不能在 onChange 里直接写；否则点一下就改一次配置文件。
//   - 签到结果要区分 `confirmed`（已签且核对过）、`pending`（上游说"处理中"）、
//     `completed`（已达活动上限，也算签过）三种。把 pending 显示成"没签"会让人反复点。

function CheckinPane(props) {
  const { g, data, running, accounts, onOpenPanel } = props
  const busy = g.busy
  const schedule = data && data.schedule ? data.schedule : null

  /* ── 排程草稿 ── */
  const [draft, setDraft] = useState(null)
  useEffect(() => {
    if (!schedule) return
    setDraft({
      providerCheckinEnabled: !!schedule.providerCheckinEnabled,
      providerCheckinHours: (schedule.providerCheckinHours || []).slice(),
      includeDisabledInTasks: !!schedule.includeDisabledInTasks,
      balanceRefreshEnabled: !!schedule.balanceRefreshEnabled,
      balanceRefreshMinutes: schedule.balanceRefreshMinutes == null ? '' : String(schedule.balanceRefreshMinutes),
      keepaliveEnabled: !!schedule.keepaliveEnabled,
      keepaliveHours: (schedule.keepaliveHours || []).slice(),
    })
    // 只在网关返回的排程变化时重置草稿（同一份值不要反复覆盖用户正在改的内容）
  }, [schedule && JSON.stringify(schedule)])

  const dirty = !!(draft && schedule && JSON.stringify(draft) !== JSON.stringify({
    providerCheckinEnabled: !!schedule.providerCheckinEnabled,
    providerCheckinHours: (schedule.providerCheckinHours || []).slice(),
    includeDisabledInTasks: !!schedule.includeDisabledInTasks,
    balanceRefreshEnabled: !!schedule.balanceRefreshEnabled,
    balanceRefreshMinutes: schedule.balanceRefreshMinutes == null ? '' : String(schedule.balanceRefreshMinutes),
    keepaliveEnabled: !!schedule.keepaliveEnabled,
    keepaliveHours: (schedule.keepaliveHours || []).slice(),
  }))

  const toggleHour = (key, hour) => {
    setDraft((prev) => {
      if (!prev) return prev
      const list = (prev[key] || []).slice()
      const index = list.indexOf(hour)
      if (index >= 0) list.splice(index, 1)
      else list.push(hour)
      list.sort((a, b) => a - b)
      return { ...prev, [key]: list }
    })
  }

  const saveSchedule = () => {
    if (!draft) return
    void g.run('schedule', () => apiSchedule({
      providerCheckinEnabled: draft.providerCheckinEnabled,
      providerCheckinHours: draft.providerCheckinHours,
      includeDisabledInTasks: draft.includeDisabledInTasks,
      balanceRefreshEnabled: draft.balanceRefreshEnabled,
      balanceRefreshMinutes: draft.balanceRefreshMinutes === '' ? undefined : Number(draft.balanceRefreshMinutes),
      keepaliveEnabled: draft.keepaliveEnabled,
      keepaliveHours: draft.keepaliveHours,
    }), {
      ok: (out) => out && out.restartRequired && out.restartRequired.length
        ? `排程已保存；网关需要重启才生效（${out.restartRequired.join(', ')}）`
        : '排程已保存',
      fail: '排程保存失败',
      after: () => { void g.refresh() },
    })
  }

  /* ── 今日分布 ── */
  const todayKey = (() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const rows = accounts.map((account) => {
    const checkin = account.checkin
    const isToday = !!(checkin && checkin.date === todayKey)
    const status = !isToday ? 'missing' : (checkin.status || 'unknown')
    return { account, status, checkin, isToday }
  })
  const count = (statuses) => rows.filter((row) => statuses.includes(row.status)).length
  const confirmed = count(['confirmed'])
  const completed = count(['completed'])
  const pending = count(['pending'])
  const failed = count(['failed', 'error'])
  const missing = count(['missing', 'unknown'])
  const checkedToday = confirmed + completed

  const startup = data && data.startupCheckin ? data.startupCheckin : null

  /* ── 排程卡 ── */
  const hourRow = (label, key, hint) => h('div', { className: 'dbg-row', style: { alignItems: 'flex-start' } },
    h('span', { className: 'dbg-label', style: { paddingTop: 4 } }, label),
    h('span', { className: 'dbg-value', style: { textAlign: 'left' } },
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: 'flex-end' } },
        Array.from({ length: 24 }, (unused, hour) => {
          const on = draft && (draft[key] || []).indexOf(hour) >= 0
          return h('button', {
            key: hour,
            type: 'button',
            className: cls2('dbg-segmented-item', on ? 'on' : null),
            style: on ? { background: 'var(--dsw-alias-brand-primary, light-dark(#0f1115, #f9fafb))', color: 'var(--dsw-alias-label-primary-foreground, light-dark(#fff, #0f1115))' } : { border: '.5px solid var(--dsw-alias-border-l2)' },
            'aria-pressed': on ? 'true' : 'false',
            onClick: () => toggleHour(key, hour),
          }, String(hour))
        })),
      hint ? h('div', { className: 'dbg-note', style: { textAlign: 'right', marginTop: 4 } }, hint) : null))

  const scheduleCard = schedule && draft
    ? h(Card, { title: '自动签到排程' },
      h(AlertRow, {
        text: h(Fragment, null,
          h('div', null, '09:00 / 21:00 各一轮，每轮每号最多提交一次，签完按 credit_log 核验到账；网关内置排程已关，真正触发的是 Windows 计划任务。'),
          h('div', { className: 'dbg-note', style: { margin: 0 } },
            draft.providerCheckinEnabled
              ? `当前：每天 ${draft.providerCheckinHours.length ? draft.providerCheckinHours.map((h) => h + ':00').join(' / ') : '（未设时点）'}`
              : '当前：自动签到已关闭，只能手动点')),
        action: h('span', { className: 'dbg-pill' },
          h('span', { className: cls2('dbg-dot', draft.providerCheckinEnabled ? 'ok' : 'bad') }),
          draft.providerCheckinEnabled ? '已开' : '已关'),
      }),
      h(Row, { label: '自动签到' },
        h(Segmented, {
          value: draft.providerCheckinEnabled ? 'on' : 'off',
          ariaLabel: '自动签到开关',
          options: [{ value: 'on', label: '开' }, { value: 'off', label: '关' }],
          onChange: (e) => setDraft((prev) => ({ ...prev, providerCheckinEnabled: e.target.value === 'on' })),
        })),
      hourRow('签到时点', 'providerCheckinHours', '按本机时区整点；保存时同步改计划任务 doubaowork2api-checkin 的触发器'),
      h(Row, { label: '额度自动刷新' },
        h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center' } },
          h(Segmented, {
            value: draft.balanceRefreshEnabled ? 'on' : 'off',
            ariaLabel: '额度自动刷新开关',
            options: [{ value: 'on', label: '开' }, { value: 'off', label: '关' }],
            onChange: (e) => setDraft((prev) => ({ ...prev, balanceRefreshEnabled: e.target.value === 'on' })),
          }),
          h(Input, {
            value: draft.balanceRefreshMinutes,
            placeholder: '分钟',
            type: 'number',
            style: { width: 84 },
            onChange: (v) => setDraft((prev) => ({ ...prev, balanceRefreshMinutes: v })),
          }))),
      h(Row, { label: '保活' },
        h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center' } },
          h(Segmented, {
            value: draft.keepaliveEnabled ? 'on' : 'off',
            ariaLabel: '保活开关',
            options: [{ value: 'on', label: '开' }, { value: 'off', label: '关' }],
            onChange: (e) => setDraft((prev) => ({ ...prev, keepaliveEnabled: e.target.value === 'on' })),
          }))),
      hourRow('保活时点', 'keepaliveHours', '强制查额度并续期凭证'),
      h(Row, { label: '已停用的号也参与任务' },
        h(Segmented, {
          value: draft.includeDisabledInTasks ? 'on' : 'off',
          ariaLabel: '停用号是否参与任务',
          options: [{ value: 'on', label: '参与' }, { value: 'off', label: '跳过' }],
          onChange: (e) => setDraft((prev) => ({ ...prev, includeDisabledInTasks: e.target.value === 'on' })),
        })),
      h(Actions, null,
        h(Btn, { primary: true, disabled: !dirty || !!busy, onClick: saveSchedule }, busy === 'schedule' ? '保存中…' : dirty ? '保存排程' : '没有改动'),
        dirty ? h(Btn, { disabled: !!busy, onClick: () => { setDraft(null) }, title: '放弃改动' }, '还原') : null,
        onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '配置页 ↗') : null),
      h(Note, null, '开关与时点写进网关 config.json 的 schedule.checkin_task_enabled / provider_checkin_hours，并同步写 Windows 计划任务；改完如果提示"需要重启"，到「概览」重启一次网关。'))
    : null

  /* ── 今日结果 ── */
  const statusPill = (status) => {
    if (status === 'confirmed') return h(Pill, { tone: 'ok', text: '已签' })
    // 2026-12-06 起：活动累计上限不再等于「停签」，09:00 / 21:00 两轮照常提交。
    if (status === 'completed') return h(Pill, { tone: '', text: '到上限·动作照做' })
    if (status === 'pending') return h(Pill, { tone: 'warn', text: '待确认（未到账）' })
    if (status === 'failed' || status === 'error') return h(Pill, { tone: 'bad', text: '失败' })
    return h(Pill, { tone: '', text: '今日未签' })
  }

  const resultCard = data
    ? h(Card, { title: '今日签到' },
      h(Stats, {
        items: [
          { key: 'checked', label: '已签 / 到上限', value: fmtInt(checkedToday), tone: accounts.length && checkedToday === accounts.length ? '' : 'warn' },
          { key: 'pending', label: '待确认（未到账）', value: fmtInt(pending), tone: pending ? 'warn' : '' },
          { key: 'missing', label: '未签', value: fmtInt(missing), tone: missing ? 'warn' : '' },
          { key: 'failed', label: '失败', value: fmtInt(failed), tone: failed ? 'bad' : '' },
        ],
      }),
      rows.length
        ? h(Table, { head: ['账号', '状态', { text: '奖励', className: 'num' }, { text: '连续 / 累计', className: 'num' }, '上次签到', '上游消息', { text: '', className: 'dbg-actions-col' }] },
          rows.map((row) => h('tr', { key: row.account.id, className: row.status === 'failed' || row.status === 'error' ? 'bad' : undefined },
            h('td', { className: 'wrap' }, row.account.name),
            h('td', null, statusPill(row.status)),
            h('td', { className: 'num' }, row.checkin && row.checkin.reward != null ? '+' + fmtNum(row.checkin.reward) : '—'),
            h('td', { className: 'num' }, row.checkin && (row.checkin.continuousDays != null || row.checkin.totalDays != null)
              ? `${row.checkin.continuousDays == null ? '—' : row.checkin.continuousDays} / ${row.checkin.totalDays == null ? '—' : row.checkin.totalDays}`
              : (row.checkin && row.checkin.lastCheckinDate ? row.checkin.lastCheckinDate : '—')),
            h('td', null, row.checkin && row.checkin.lastCheckinDate ? fmtDate(row.checkin.lastCheckinDate) : '—'),
            h('td', { className: 'wrap' }, (row.checkin && row.checkin.message) || (row.checkin && row.checkin.lastQueryAt ? `查询于 ${fmtTime(row.checkin.lastQueryAt)}` : '—')),
            h('td', { className: 'dbg-actions-col' },
              h(Btn, {
                disabled: !!busy,
                onClick: () => void g.run('checkin:' + row.account.id, () => apiCheckin([row.account.id], { claim: true }), {
                  ok: '已重新签到',
                  fail: '签到失败',
                }),
              }, busy === 'checkin:' + row.account.id ? '签到中…' : row.status === 'confirmed' ? '重新签到' : '签到')))))
        : h(Empty, { text: '还没有账号可以签到', action: onOpenPanel ? h(Btn, { onClick: onOpenPanel }, '去加号 ↗') : null }),
      h(Actions, null,
        h(Btn, {
          primary: true,
          disabled: !!busy || !accounts.length,
          onClick: () => void g.run('checkin:all', () => apiCheckin([], { claim: true }), {
            ok: (out) => `签到完成：到账 ${out.summary.settled ?? 0}/${out.summary.total} · 回执已签 ${out.summary.confirmed} · 到上限 ${out.summary.completed} · 待确认 ${out.summary.pending} · 失败 ${out.summary.failed}`,
            fail: '全部签到失败',
          }),
        }, busy === 'checkin:all' ? '签到中…' : '全部签到'),
        h(Btn, {
          disabled: !!busy || !accounts.length,
          title: '逐号发一条最短对话，确认凭证还能用（签到之外的第二道校验）',
          onClick: () => void g.run('ops:liveness', () => apiOps('liveness'), { ok: '全部测活完成', fail: '全部测活失败' }),
        }, busy === 'ops:liveness' ? '测活中…' : '全部测活')))
    : null

  /* ── 启动签到（网关启动/重启时自己跑一遍全量签到并核对结果） ── */
  const startupCard = startup && startup.at
    ? h(Card, { title: '启动签到校验' },
      h(Row, { label: '触发 / 时刻' }, `${startup.reason || '—'} · ${fmtTime(startup.at)}`),
      h(Row, { label: '结果' },
        startup.running
          ? h(Pill, { tone: 'warn', text: '正在跑' })
          : startup.verified ? h(Pill, { tone: 'ok', text: '已核对（无失败）' }) : h(Pill, { tone: 'bad', text: '有失败项' })),
      startup.summary
        ? h(Row, { label: '构成' }, `到账 ${startup.settled ?? '—'}/${startup.summary.total} · 回执已签 ${startup.summary.confirmed} · 待确认 ${startup.summary.pending} · 到上限 ${startup.summary.completed} · 失败 ${startup.summary.failed}`)
        : null,
      startup.summary
        ? h(Row, { label: '到账核验' }, startup.unsettled
          ? h(Pill, { tone: 'warn', text: `未到账 ${startup.unsettled} 个（见下表）` })
          : h(Pill, { tone: 'ok', text: 'credit_log 全部到账' }))
        : null,
      startup.ms != null ? h(Row, { label: '耗时 / 轮次' }, `${fmtDuration(startup.ms)} · ${startup.attempts || 1} 轮`) : null,
      startup.note ? h(Note, null, startup.note) : null,
      startup.debug && startup.debug.lastError ? h(Alert, { bad: true }, '排程侧报错：' + startup.debug.lastError) : null,
      startup.rows && startup.rows.length
        ? h(Table, { head: ['账号', '今日已签', { text: '奖励', className: 'num' }, { text: '连续 / 累计', className: 'num' }, '消息'] },
          startup.rows.map((row) => h('tr', { key: row.id || row.name, className: row.ok === false ? 'bad' : undefined },
            h('td', { className: 'wrap' }, row.name || row.id),
            h('td', null, row.checkedInToday ? h(Pill, { tone: 'ok', text: '是' }) : row.pending ? h(Pill, { tone: 'warn', text: '待确认' }) : h(Pill, { tone: 'bad', text: '否' })),
            h('td', { className: 'num' }, row.reward != null ? '+' + fmtNum(row.reward) : '—'),
            h('td', { className: 'num' }, `${row.continuousDays == null ? '—' : row.continuousDays} / ${row.totalDays == null ? '—' : row.totalDays}`),
            h('td', { className: 'wrap' }, row.error || row.message || '—'))))
        : null,
      h(Actions, null,
        h(Btn, {
          disabled: !!busy || (startup && startup.running),
          title: '立刻再跑一遍全量签到并核对（上游幂等，重复跑不会多发奖励）',
          onClick: () => void g.run('startup:rerun', () => apiStartup(true), {
            ok: '已重跑启动签到', fail: '启动签到失败', after: () => { void g.refresh() },
          }),
        }, busy === 'startup:rerun' ? '检测中…' : '重跑校验')))
    : null

  if (notReadyToShow(data, running)) {
    return h(Fragment, null,
      h(Card, { title: '签到' },
        h(Alert, { bad: true }, props.notReady || '网关没有在跑：签到状态来自网关，先把它拉起来。'),
        h(Actions, null,
          h(Btn, {
            primary: true,
            disabled: busy === 'power:start',
            onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
          }, busy === 'power:start' ? '启动中…' : '启动网关'))))
  }

  return h(Fragment, null, scheduleCard, resultCard, startupCard)
}

/** 页面级的"还没有数据"判据：网关没跑，或状态还没回来。 */
function notReadyToShow(data, running) {
  return !data || !running
}
