// ───────────────────────── 动作层（写操作都在这儿） ─────────────────────────
//
// 面板上每一个按钮最终都落到这里的一个函数：路径、入参、成功口径全部集中，
// 分区组件只管"点了调谁、成功后怎么显示"。
//
// 一条约定贯穿全文件：**写操作只在网关实测通过后才算成功**。宿主路由大多会把
// 最新的 `/api/state` 一起回（`body.state`），拿到就立刻 adopt 进页面 —— 这样
// "按钮点了 → 卡片立刻变" 与 "值真的来自网关" 两件事同时成立，不会有中间那种
// 「先乐观改成已签到、两秒后又弹回去」的假成功。

/** 给动作结果统一成 `{ ok, error, body }`：调用方只需要看这两个字段。 */
function actionOutcome(body, fallbackError) {
  if (!body) return { ok: false, error: fallbackError || '上游没有返回内容', body: null }
  if (body.ok === false) return { ok: false, error: body.error || body.message || fallbackError || '操作失败', body }
  return { ok: true, error: '', body }
}

/* ── 电源 ── */
async function apiPower(action) {
  const body = await postJson('/api/power', { action })
  const out = actionOutcome(body, '网关没有响应')
  // start/stop 的 result 里就带 ok；再叠一层"实测 readyz 才算成功"的语义由宿主保证。
  return Object.assign(out, { power: body && body.power, state: body && body.state })
}
/* ── 路由开关 ── */
async function apiRouting(off) {
  const body = await postJson('/api/routing', { off: !!off })
  return Object.assign(actionOutcome(body, '路由切换失败'), { state: body })
}
/* ── 签到 ── */
async function apiCheckin(ids, opts) {
  const options = opts || {}
  const body = await postJson('/api/checkin', { ids: ids || [], claim: options.claim !== false })
  const out = actionOutcome(body, '签到失败')
  return Object.assign(out, { summary: body && body.summary, rows: body && body.rows, state: body && body.state })
}
/* ── 测活 ── */
async function apiLiveness(id, model) {
  const body = await postJson('/api/liveness', { id, model })
  return Object.assign(actionOutcome(body, '测活失败'), { result: body && body.result, state: body && body.state })
}
/* ── 额度 ── */
async function apiQuota(id) {
  const body = await postJson('/api/quota', { id })
  return Object.assign(actionOutcome(body, '额度刷新失败'), { quota: body, state: body && body.state })
}
/* ── 任务 ── */
async function apiTasks(id) {
  const body = await postJson('/api/tasks', { id })
  return Object.assign(actionOutcome(body, '任务读取失败'), { tasks: body })
}
/* ── 账号详情 ── */
async function apiDetail(id) {
  const body = await postJson('/api/detail', { id })
  return Object.assign(actionOutcome(body, '详情读取失败'), { detail: body })
}
/* ── 改名 ── */
async function apiRename(id, name) {
  const body = await postJson('/api/rename', { id, name })
  return Object.assign(actionOutcome(body, '改名失败'), { state: body && body.state })
}
/* ── 账号动作（暂停 / 恢复 / 停派发 / 恢复派发 / 优先级 / 分组 / 屏蔽模型）── */
async function apiAccount(ids, action, extra) {
  const body = await postJson('/api/account', Object.assign({ ids: ids || [], action }, extra || {}))
  const out = actionOutcome(body, '账号动作失败')
  return Object.assign(out, { result: body && body.result, state: body && body.state })
}
/* ── 巡检（保活 / 活动 / 旅行巡检 / 全部测活）── */
async function apiOps(action) {
  const body = await postJson('/api/ops', { action })
  return Object.assign(actionOutcome(body, '巡检失败'), { rows: body && body.rows, summary: body && body.summary, state: body && body.state })
}
/* ── 排程（自动签到 / 保活 / 额度刷新）── */
async function apiSchedule(patch) {
  const body = await postJson('/api/schedule', patch || {})
  const out = actionOutcome(body, '排程保存失败')
  return Object.assign(out, { schedule: body && body.schedule, restartRequired: body && body.restartRequired, state: body && body.state })
}
/* ── 启动签到校验 ── */
async function apiStartup(force) {
  const body = await postJson('/api/startup', { force: force !== false, reason: 'manual' })
  return Object.assign(actionOutcome(body, '启动签到失败'), { record: body, state: body && body.state })
}
/* ── 日志 ── */
async function apiLogs(filter) {
  const f = filter || {}
  const qs = new URLSearchParams()
  if (f.lines) qs.set('lines', String(f.lines))
  if (f.level) qs.set('level', String(f.level))
  if (f.channel) qs.set('channel', String(f.channel))
  if (f.q) qs.set('q', String(f.q))
  const path = '/api/logs' + (String(qs).length ? '?' + String(qs) : '')
  const body = await getJson(path)
  return actionOutcome(body, '日志读取失败')
}
/* ── 观测（密钥 / 签到流水 / 最近日志）── */
async function apiInsights() {
  const body = await getJson('/api/insights')
  return actionOutcome(body, '观测读取失败')
}

/**
 * 面板的状态容器。
 *
 * 三件事集中在这一个钩子里，分区组件不各自维护：
 *   1. **状态与电源**：`/api/state` 15 秒、`/api/power` 12 秒轮询；写操作回来的
 *      `body.state` 立刻 adopt（`adopt`），不必等下一轮。
 *   2. **忙碌位**：`busy` 是"当前正在跑哪个动作"的字符串（`checkin:<id>`、
 *      `ops:liveness`…），按钮据此显示"签到中…"并禁用 —— 用布尔量的话，
 *      两个号同时点签到会互相把对方的按钮锁上。
 *   3. **提示条**：`notice` 一条内联 Alert（成功/失败），带 4 秒自动消退；
 *      失败不自动消退（用户的习惯是"再读一遍错误"）。
 */
function useGatewayStore() {
  const state = useJson('/api/state', { intervalMs: 15000 })
  const power = useJson('/api/power', { intervalMs: 12000 })
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState({ text: '', bad: false })

  const pushNotice = useCallback((text, bad) => {
    setNotice({ text: String(text || ''), bad: !!bad })
    if (bad) return
    if (typeof setTimeout !== 'function') return
    const timer = setTimeout(() => setNotice({ text: '', bad: false }), 4000)
    if (timer && typeof timer.unref === 'function') timer.unref()
  }, [])

  const adopt = useCallback((next) => {
    if (next && typeof state.setData === 'function' && next.accounts) state.setData(next)
  }, [state])

  const refresh = useCallback(async () => {
    await Promise.all([state.reload(), power.reload()])
  }, [state, power])

  /**
   * 跑一个写动作。`key` 是忙碌位标签，`fn` 拿到的是动作函数本身。
   * 统一的收尾：adopt 状态、提示结果、清忙碌位 —— 分区里只写"成功后的文案"。
   */
  const run = useCallback(async (key, fn, texts) => {
    if (busy) return { ok: false, error: '另一个动作还在跑', skipped: true }
    setBusy(key)
    try {
      const out = await fn()
      const label = texts && typeof texts === 'object' ? texts : {}
      if (out && out.state && out.state.accounts) adopt(out.state)
      if (!out || out.ok === false) {
        pushNotice((label.fail || '操作失败') + (out && out.error ? '：' + out.error : ''), true)
        return out || { ok: false }
      }
      const okText = typeof label.ok === 'function' ? label.ok(out) : (label.ok || '已完成')
      if (okText) pushNotice(okText, false)
      if (label.after) label.after(out)
      return out
    } catch (error) {
      pushNotice((texts && texts.fail ? texts.fail : '操作失败') + '：' + ((error && error.message) || String(error)), true)
      return { ok: false, error: (error && error.message) || String(error) }
    } finally {
      setBusy('')
    }
  }, [busy, adopt, pushNotice])

  return {
    state, power, busy, notice, pushNotice, adopt, run, refresh,
    get running() {
      // 以 /api/power 为准：网关进程在不在，是这张面板所有数据的前提。
      return !!(power.data && power.data.running)
    },
  }
}
