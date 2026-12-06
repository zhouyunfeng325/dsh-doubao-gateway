// 端到端自测：把「豆包网关」分区用到的每个宿主接口都真打一遍（真网关，动作可幂等恢复）。
//   node test-e2e.mjs            只读 + 幂等写（签到查状态、排程回写原值、暂停后立刻恢复）
//   node test-e2e.mjs --liveness 额外做一次真测活（会真发一条对话给上游，几秒）
process.env.DOUBAO_GATEWAY_PORT = process.env.DOUBAO_GATEWAY_PORT || '7867'
const PORT = Number(process.env.DOUBAO_GATEWAY_PORT)
const withLiveness = process.argv.includes('--liveness')

const { apply } = await import('./index.js')
apply({ effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d() } } })
await new Promise((resolve) => setTimeout(resolve, 600))

const base = `http://127.0.0.1:${PORT}`
async function hit(path, init) {
  const res = await fetch(base + path, init)
  const text = await res.text()
  let body
  try { body = JSON.parse(text) } catch { body = text }
  return { status: res.status, body }
}
const post = (path, payload) => hit(path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload || {}),
})

const fail = []
const expect = (label, condition, detail) => {
  console.log(`  ${condition ? '✓' : '✗'} ${label}${detail ? ' — ' + detail : ''}`)
  if (!condition) fail.push(label)
}

console.log('\n=== 1. 排程（自动签到的开关与时点）===')
const schedule = await hit('/api/schedule')
expect('GET /api/schedule', schedule.status === 200 && schedule.body.ok, JSON.stringify(schedule.body.schedule))
const before = schedule.body.schedule
const saveOn = await post('/api/schedule', { providerCheckinEnabled: before.providerCheckinEnabled, providerCheckinHours: before.providerCheckinHours })
expect('POST /api/schedule（原值回写）', saveOn.status === 200 && saveOn.body.ok, 'restart_required=' + JSON.stringify(saveOn.body.restartRequired))
expect('回写后排程不变', JSON.stringify((saveOn.body.schedule || {}).providerCheckinHours) === JSON.stringify(before.providerCheckinHours))
const badHours = await post('/api/schedule', { providerCheckinHours: '' })
expect('空时点被拒', badHours.body.ok === false || badHours.body.ok === undefined, String(badHours.body.error || '').slice(0, 60))

console.log('\n=== 2. 状态（账号 + 今日签到）===')
const state = await hit('/api/state')
expect('GET /api/state', state.status === 200 && state.body.running === true, `accounts=${state.body.accounts.length} schedule=${!!state.body.schedule}`)
for (const a of state.body.accounts) {
  console.log(`   · ${a.name} | 额度 ${a.balance} | 今日签到 ${a.checkin ? a.checkin.status + '@' + a.checkin.date : '无记录'}`)
}

console.log('\n=== 3. 签到（claim=true，上游幂等）===')
const one = state.body.accounts[0]
const checkin = await post('/api/checkin', { ids: [one.id] })
const row = (checkin.body.rows || [])[0] || {}
expect('POST /api/checkin（单号）', checkin.status === 200 && row.ok !== false, `${row.name}: ${row.message || row.error}`)
expect('回传汇总', !!checkin.body.summary, JSON.stringify(checkin.body.summary))

console.log('\n=== 3b. 核对余额（force 查上游 + 时间戳验证）===')
const quota = await post('/api/quota', { id: one.id })
const qb = quota.body || {}
expect('POST /api/quota', quota.status === 200 && qb.ok === true,
  `verified=${qb.verified} changed=${qb.changed} before=${JSON.stringify(qb.before)} after=${JSON.stringify(qb.after && { balance: qb.after.balance, total: qb.after.total, at: qb.after.balanceAt })}`)
expect('这次查询确实生效（时间戳前进或数值变化）', qb.verified === true, qb.warning || '')

console.log('\n=== 4. 暂停 / 恢复选号 ===')
const pause = await post('/api/account', { id: one.id, action: 'pause' })
expect('POST /api/account pause', pause.body.ok === true, JSON.stringify(pause.body.result && pause.body.result.ok))
const afterPause = (pause.body.state.accounts || []).find((a) => a.id === one.id)
expect('暂停后 paused=true', !!afterPause && afterPause.paused === true)
const resume = await post('/api/account', { id: one.id, action: 'resume' })
const afterResume = (resume.body.state.accounts || []).find((a) => a.id === one.id)
expect('POST /api/account resume（已恢复）', !!afterResume && afterResume.paused === false)

console.log('\n=== 4b. 单号详情 + 优先级 / 不接的模型 往返 ===')
const detail = await post('/api/detail', { id: one.id })
const det = detail.body || {}
expect('POST /api/detail', detail.status === 200 && det.ok === true,
  `name=${det.name} priority=${det.priority} models=${det.modelCount} quota=${det.quota && det.quota.balance} usage=${det.usage && det.usage.requests} checkin=${det.checkin && det.checkin.status}`)
expect('详情含分组/优先级/额度/请求统计', !!det.quota && !!det.usage && Array.isArray(det.groups))
const prio = await post('/api/account', { id: one.id, action: 'priority', priority: det.priority ?? 0 })
expect('POST /api/account priority', prio.body.ok === true && (prio.body.result && prio.body.result.ok) !== false)
const blockedProbe = '__e2e_probe__'
const block = await post('/api/account', { id: one.id, action: 'block_models', models: [blockedProbe] })
const afterBlock = await post('/api/detail', { id: one.id })
expect('block_models 生效', (afterBlock.body.blockedModels || []).includes(blockedProbe))
const unblock = await post('/api/account', { id: one.id, action: 'unblock_models', models: [blockedProbe] })
const afterUnblock = await post('/api/detail', { id: one.id })
expect('unblock_models 生效（已还原）', !(afterUnblock.body.blockedModels || []).includes(blockedProbe),
  `block=${!!block.body.ok} unblock=${!!unblock.body.ok}`)

console.log('\n=== 4c. 登录身份 + 改名（导出→导入，改名回原名）===')
const withIdentity = (state.body.accounts || []).every((a) => a.identity && a.identity.uidShort)
expect('每个号都能取到登录身份 uid', withIdentity,
  (state.body.accounts || []).map((a) => `${a.name}→${a.identity && a.identity.uidShort}`).join(' , '))
const sameName = one.name
const renamed = await post('/api/rename', { id: one.id, name: sameName })
expect('POST /api/rename（回写同名，验证通道）', renamed.body.ok === true && renamed.body.name === sameName,
  `backup=${renamed.body.backup}`)
const afterRename = (renamed.body.state && renamed.body.state.accounts || []).find((a) => a.id === one.id)
expect('改名后状态没丢（签到/余额/身份还在）', !!afterRename && !!afterRename.checkin && afterRename.balance != null && !!afterRename.identity)

console.log('\n=== 4d. 账号任务（签到 / 额度到期 / 测活 / 保活 / 登录态）===')
const tasks = await post('/api/tasks', { id: one.id })
const tk = tasks.body || {}
expect('POST /api/tasks', tasks.status === 200 && tk.ok === true,
  (tk.rows || []).map((r) => `${r.task}=${r.status}`).join(' , '))
expect('任务中心指向豆包 agent-explore', String(tk.taskCenterUrl || '').includes('agent-explore'), String(tk.taskCenterUrl))
expect('额度到期能算出最近批次', (tk.rows || []).some((r) => r.key === 'quota' && r.status !== '无到期批次'),
  JSON.stringify((tk.rows || []).find((r) => r.key === 'quota') || {}))

console.log('\n=== 4e. 运行日志（系统 / 任务 / 动作 / 模型 / 积分 + 出错记录）===')
const logs = await hit('/api/logs?lines=80')
const lf = logs.body || {}
const channels = new Set((lf.entries || []).map((e) => e.channel))
expect('GET /api/logs', logs.status === 200 && lf.ok === true, `total=${lf.total} entries=${(lf.entries || []).length} channels=${[...channels].join(',')}`)
expect('日志里有本插件动作记录', channels.has('action'), [...channels].join(','))
// 造一条失败记录，确认错误会被记下来并可被「仅错误」过滤
await post('/api/account', { id: '__not_exist__', action: 'pause' })
const errLogs = await hit('/api/logs?level=error&lines=50')
const hasError = (errLogs.body.entries || []).some((e) => e.level === 'error')
expect('出错会被记录（level=error 过滤能捞到）', hasError, `errors=${(errLogs.body.entries || []).length}`)

if (withLiveness) {
  console.log('\n=== 5. 测活（真发一条最短对话）===')
  const live = await post('/api/liveness', { id: one.id })
  expect('POST /api/liveness', live.status === 200 && live.body.ok === true, JSON.stringify(live.body.result || {}).slice(0, 160))

  console.log('\n=== 5b. 批量巡检：全部测活 / 全部保活 / 旅行巡检 ===')
  for (const action of ['liveness', 'keepalive', 'travel']) {
    const ops = await post('/api/ops', { action })
    const s = ops.body.summary || {}
    expect(`POST /api/ops ${action}`, ops.status === 200 && ops.body.ok === true && (s.failed || 0) === 0,
      `成功 ${s.ok} / 失败 ${s.failed}` + ((ops.body.rows || []).filter((r) => !r.ok).map((r) => ' ' + r.name + ':' + r.message).join('') || ''))
  }
}

console.log('\n=== 6. 观测（用量 · 密钥 · 签到流水 · 日志）===')
const insights = await hit('/api/insights')
expect('GET /api/insights', insights.status === 200 && insights.body.ok === true,
  `keys=${insights.body.keys && insights.body.keys.count} credits=${insights.body.credits && insights.body.credits.total} logs=${insights.body.logs && insights.body.logs.length}`)

console.log('\n=== 7. 电源与路由（只读探针）===')
const power = await hit('/api/power')
expect('GET /api/power', power.body.running === true, 'stopMarker=' + power.body.stopMarker)

console.log('\n' + (fail.length ? '失败：' + fail.join(' / ') : '全部通过'))
process.exit(fail.length ? 1 : 0)
