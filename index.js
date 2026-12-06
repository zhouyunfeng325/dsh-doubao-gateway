// dsh-doubao-gateway — 宿主半边（DSH host 进程内跑）
//
// 职责两件事：
//   1) 把本机豆包工作网关（DoubaoWork2API，默认 127.0.0.1:7865）的面板接口转成浏览器能读的 JSON，
//      并提供刷新额度 / 路由开关 / 全量签到；
//   2) 网关进程本身的启停：start（拉起 exe 并等 readyz 通过）、stop（优雅停机 + 兜底强杀）、
//      restart（面板原地重启）—— 每个动作都实测到"真的起来了/真的停了"才回成功。
//
// 为什么不让网页直连 7865：面板接口要 Bearer api_key（网页里没有）、7865 不发 CORS 头、
// Electron 里页面是 file:// 连相对路径都打不到。所以密钥与进程操作只在宿主侧做，
// 网页只跟本插件的 127.0.0.1:7866 说话。
//
// 密钥来源（先命中先用）：DOUBAO_GATEWAY_KEY / WB2API_API_KEY → $DSH_HOME/doubao-gateway.json 的 apiKey
//                        → 网关 config.json 的 api_key（路径由 DOUBAO_GATEWAY_CONFIG 或同一份 JSON 的 configPath 给）
import http from 'node:http'
import net from 'node:net'
import { spawn, execFile } from 'node:child_process'
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'dsh-doubao-gateway'

/**
 * 注册进宿主 Web 服务的路由前缀。
 *
 * 为什么主路径走宿主 webServer 而不是自己开端口：DSH 页面用相对路径取数据时，
 * 浏览器里是同源请求、Electron 里由宿主 IPC 桥接，两条路都能通；
 * 而"页面直接 fetch 另一个端口"在桌面端会被 fetch 桥挡掉（浏览器里报 Failed to fetch）。
 * 7866 那份监听保留着当兜底，方便命令行与宿主的非浏览器环境直接用。
 */
export const ROUTE_PREFIX = '/doubao-gateway'

/** 插件自己的 HTTP 监听（只绑本机）。自测时用 DOUBAO_GATEWAY_PORT 换一个端口避开宿主已占的 7866。 */
const LISTEN_PORT = Number(process.env.DOUBAO_GATEWAY_PORT || 7866)
/** 缺省网关地址：1.16.x 本地源码构建跑在 7865。 */
const DEFAULT_BASE = 'http://127.0.0.1:7865'
/**
 * 缺省网关 config.json（里面就是 api_key 的真相，也是网关根目录的定位锚点）。
 * 仓库里不留任何机器路径：用 DOUBAO_GATEWAY_HOME 指向网关目录，或在
 * $DSH_HOME/doubao-gateway.json 里写 configPath / exe。两者都没给就是空串，
 * 读不到密钥时接口回 500 并说明缺哪个变量。
 */
const DEFAULT_GATEWAY_HOME = String(process.env.DOUBAO_GATEWAY_HOME || '')
const DEFAULT_CONFIG_PATH = DEFAULT_GATEWAY_HOME ? join(DEFAULT_GATEWAY_HOME, 'config.json') : ''
/** 启动后等 /readyz 通过的上限、关停后等端口消失的上限（毫秒）。 */
const START_TIMEOUT_MS = 60000
const STOP_TIMEOUT_MS = 25000
const RESTART_TIMEOUT_MS = 90000

let server = null
/** 启动签到监视器只装一次（插件被重复 apply 时不重复轮询）。 */
let watcherStarted = false

/* ────────────────────────── 配置解析 ────────────────────────── */

/** DSH_HOME（插件设置、启动签到记录、审计日志都放这儿）。 */
function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function readJson(path) {
  try {
    // 账本与配置可能被 PowerShell 写（UTF-8 BOM），JSON.parse 遇 BOM 会直接抛。
    const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * 解析网关地址与管理员密钥。
 * @returns {baseUrl, apiKey, configPath, keySource, panelUrl, root}
 */
export function resolveGatewayConfig(env = process.env) {
  const file = readJson(join(env.DSH_HOME || join(homedir(), '.dsh'), 'doubao-gateway.json')) || {}
  const baseUrl = String(env.DOUBAO_GATEWAY_BASE || file.baseUrl || DEFAULT_BASE).replace(/\/+$/, '')
  const configPath = String(env.DOUBAO_GATEWAY_CONFIG || file.configPath || DEFAULT_CONFIG_PATH)

  let apiKey = String(env.DOUBAO_GATEWAY_KEY || env.WB2API_API_KEY || file.apiKey || '')
  let keySource = apiKey ? 'env-or-settings' : ''
  if (!apiKey) {
    const upstream = readJson(configPath)
    if (upstream && typeof upstream.api_key === 'string' && upstream.api_key) {
      apiKey = upstream.api_key
      keySource = 'gateway-config'
    }
  }
  return {
    baseUrl,
    apiKey,
    configPath,
    keySource,
    root: dirname(configPath),
    panelUrl: String(file.panelUrl || baseUrl + '/panel/#/accounts'),
    exe: String(file.exe || join(dirname(configPath), 'bin', 'wb2api-panel.exe')),
  }
}

/* ────────────────────────── 网关接口 ────────────────────────── */

async function gatewayFetch(cfg, path, init = {}, timeoutMs = 20000) {
  const headers = Object.assign({ accept: 'application/json' }, init.headers || {})
  if (cfg.apiKey) headers.authorization = 'Bearer ' + cfg.apiKey
  const res = await fetch(cfg.baseUrl + path, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) })
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!res.ok) {
    const hint = res.status === 401
      ? '网关拒绝了密钥（401）：检查 $DSH_HOME/doubao-gateway.json 或网关 config.json 的 api_key'
      : `网关返回 HTTP ${res.status}`
    throw new Error(hint + (text ? '：' + text.slice(0, 200) : ''))
  }
  return body
}

/* ────────────────────────── 进程启停 ────────────────────────── */

/** /readyz 是网关唯一不需要密钥的存活探针：通了就是真的能接流量。 */
async function probeReady(cfg, timeoutMs = 1500) {
  try {
    const res = await fetch(cfg.baseUrl + '/readyz', { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
    if (!res.ok) return null
    return await res.json().catch(() => ({}))
  } catch {
    return null
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 轮询直到 /readyz 通过；返回 {ok, ms, ready}。 */
async function waitReady(cfg, timeoutMs) {
  const startedAt = Date.now()
  for (;;) {
    const ready = await probeReady(cfg)
    if (ready) return { ok: true, ms: Date.now() - startedAt, ready }
    if (Date.now() - startedAt > timeoutMs) return { ok: false, ms: Date.now() - startedAt, ready: null }
    await sleep(400)
  }
}

/** 轮询直到 /readyz 不再响应（端口真的空了）；返回 {ok, ms}。 */
async function waitDown(cfg, timeoutMs) {
  const startedAt = Date.now()
  for (;;) {
    const ready = await probeReady(cfg, 900)
    if (!ready) return { ok: true, ms: Date.now() - startedAt }
    if (Date.now() - startedAt > timeoutMs) return { ok: false, ms: Date.now() - startedAt }
    await sleep(400)
  }
}

function stopMarkerPath(cfg) {
  return join(cfg.root, 'data', 'power.off')
}

/** 面板上「关闭网关」会留 power.off，看门狗见到就不拉起；显式启动时要清掉。 */
function clearStopMarker(cfg) {
  try {
    rmSync(stopMarkerPath(cfg), { force: true })
    return true
  } catch {
    return false
  }
}

function writeStopMarker(cfg) {
  try {
    mkdirSync(join(cfg.root, 'data'), { recursive: true })
    writeFileSync(stopMarkerPath(cfg), `dsh-doubao-gateway 于 ${new Date().toISOString()} 关闭\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

/** 兜底强杀：只在优雅停机超时后用。 */
function forceKill(cfg) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/F', '/IM', 'wb2api-panel.exe'], { windowsHide: true }, (error) => {
      resolve(!error)
    })
  })
}

/** 启动网关：已在跑就直说，否则拉起 exe 并等到 readyz 通过。 */
export async function startGateway(cfg) {
  const already = await probeReady(cfg)
  if (already) return { ok: true, action: 'start', already: true, message: '网关本来就在运行' }

  if (!existsSync(cfg.exe)) {
    return { ok: false, action: 'start', error: `找不到网关程序：${cfg.exe}` }
  }
  clearStopMarker(cfg)
  try {
    // 和 scripts/start-gateway.ps1 一样把输出接到 logs/ 下，别让进程变成"日志黑洞"：
    // 补签、签到复查、请求错误的证据都在这两个文件里。
    const logDir = join(cfg.root, 'logs')
    let stdio = 'ignore'
    try {
      mkdirSync(logDir, { recursive: true })
      const outFd = openSync(join(logDir, 'gateway-out.log'), 'a')
      const errFd = openSync(join(logDir, 'gateway-err.log'), 'a')
      stdio = ['ignore', outFd, errFd]
    } catch {
      stdio = 'ignore'
    }
    const child = spawn(cfg.exe, ['-config', 'config.json'], {
      cwd: cfg.root,
      detached: true,
      windowsHide: true,
      stdio,
    })
    child.unref()
  } catch (error) {
    return { ok: false, action: 'start', error: '拉起进程失败：' + (error && error.message ? error.message : String(error)) }
  }

  const ready = await waitReady(cfg, START_TIMEOUT_MS)
  if (!ready.ok) {
    return {
      ok: false,
      action: 'start',
      error: `进程起来了但 ${Math.round(ready.ms / 1000)}s 内没通过 /readyz，去看 ${join(cfg.root, 'logs')} 里的日志`,
    }
  }
  // 启动完毕即签到：不等监视器那一轮（15s），这里立刻起一次；去重键保证监视器不会重复跑。
  void runStartupCheckin(cfg, 'start').catch((error) => {
    console.error('[dsh-doubao-gateway] 启动签到异常:', error && error.message)
  })
  return { ok: true, action: 'start', message: `网关已启动（${ready.ms}ms 内通过 /readyz，随即开始签到）`, readyMs: ready.ms, startupCheckin: 'running' }
}

/** 关闭网关：先走面板优雅停机，超时兜底强杀，最后落 power.off 防看门狗复活。 */
export async function stopGateway(cfg) {
  const alive = await probeReady(cfg)
  if (!alive) {
    writeStopMarker(cfg)
    return { ok: true, action: 'stop', already: true, message: '网关本来就没在运行' }
  }

  try {
    await gatewayFetch(cfg, '/panel/api/gateway/exit', { method: 'POST' })
  } catch {
    /* 面板没接住就交给下面的强杀 */
  }

  let down = await waitDown(cfg, STOP_TIMEOUT_MS)
  let forced = false
  if (!down.ok) {
    forced = await forceKill(cfg)
    down = await waitDown(cfg, 10000)
  }
  writeStopMarker(cfg)
  if (!down.ok) {
    return { ok: false, action: 'stop', error: '关闭失败：端口仍有响应（可能被别的进程占用或需要管理员权限）' }
  }
  return {
    ok: true,
    action: 'stop',
    forced,
    message: forced ? '网关已关闭（优雅停机超时，已强制结束进程）' : '网关已关闭',
  }
}

/** 重启网关：在跑就走面板原地重启，没在跑就当成启动。 */
export async function restartGateway(cfg) {
  const alive = await probeReady(cfg)
  if (!alive) return startGateway(cfg)

  // 重启是"换一个进程"，所以判据不是"端口有没有回来"（面板在停机时可能一直占着端口），
  // 而是 uptime 有没有归零：拿重启前的 uptime 当基准，轮询到变小才算真重启。
  let before = null
  try {
    before = await gatewayFetch(cfg, '/panel/api/overview')
  } catch {
    before = null
  }
  const beforeUptime = before ? Number(before.uptime_sec) : null

  let viaPanel = true
  try {
    await gatewayFetch(cfg, '/panel/api/gateway/restart', { method: 'POST' })
  } catch {
    viaPanel = false
  }

  if (!viaPanel) {
    const stopped = await stopGateway(cfg)
    if (!stopped.ok) return { ok: false, action: 'restart', error: stopped.error }
    return startGateway(cfg)
  }

  const startedAt = Date.now()
  for (;;) {
    await sleep(500)
    if (Date.now() - startedAt > RESTART_TIMEOUT_MS) break
    const ready = await probeReady(cfg, 1200)
    if (!ready) continue
    let now = null
    try {
      now = await gatewayFetch(cfg, '/panel/api/overview')
    } catch {
      continue
    }
    const uptime = now ? Number(now.uptime_sec) : null
    const recycled = uptime !== null && (
      Number.isFinite(uptime) && uptime < 30
        ? (beforeUptime === null || !Number.isFinite(beforeUptime) || uptime <= beforeUptime)
        : beforeUptime !== null && Number.isFinite(beforeUptime) && uptime < beforeUptime
    )
    if (recycled) {
      clearStopMarker(cfg)
      return {
        ok: true,
        action: 'restart',
        message: `网关已重启（新进程 uptime ${Math.round(uptime)} 秒，${Date.now() - startedAt}ms 内就绪）`,
        readyMs: Date.now() - startedAt,
      }
    }
  }
  return {
    ok: false,
    action: 'restart',
    error: `发出重启后 ${Math.round(RESTART_TIMEOUT_MS / 1000)}s 内没观察到进程真的换掉（uptime 未重置）；先在面板上确认状态`,
  }
}

/* ────────────────────────── 自动签到排程（读写网关 config） ────────────────────────── */

/** 把 ["9","21"] / "9,21" / [9,21] 收敛成 [9,21]（去重、排序、只留 0–23；空串不算 0 点）。 */
export function normaliseHours(input) {
  const list = Array.isArray(input) ? input : String(input == null ? '' : input).split(/[,，\s]+/)
  const out = []
  for (const raw of list) {
    const text = String(raw == null ? '' : raw).trim()
    if (!text) continue
    const n = Math.floor(Number(text))
    if (Number.isFinite(n) && n >= 0 && n <= 23 && !out.includes(n)) out.push(n)
  }
  return out.sort((a, b) => a - b)
}

/** 从网关 config 里抽出豆包关心的排程项。 */
export function pickSchedule(config) {
  const s = (config && config.schedule) || {}
  const arr = (v) => (Array.isArray(v) ? v.map((n) => Number(n)).filter((n) => Number.isFinite(n)) : [])
  return {
    // 2026-12-06 起：真正的签到开关是计划任务自己的 checkin_task_enabled；
    // 网关内置排程 provider_checkin_enabled 已关掉（两套同时开会在同一分钟各交一次）。
    providerCheckinEnabled: s.checkin_task_enabled !== undefined ? !!s.checkin_task_enabled : !!s.provider_checkin_enabled,
    providerCheckinHours: arr(s.provider_checkin_hours),
    includeDisabledInTasks: !!s.include_disabled_in_tasks,
    balanceRefreshEnabled: !!s.balance_refresh_enabled,
    balanceRefreshMinutes: Number.isFinite(Number(s.balance_refresh_minutes)) ? Number(s.balance_refresh_minutes) : null,
    keepaliveEnabled: !!s.keepalive_enabled,
    keepaliveHours: arr(s.keepalive_hours),
  }
}

/** 计划任务名：09:00 / 21:00 两轮签到的真实触发器。 */
const CHECKIN_TASK = 'doubaowork2api-checkin'

/**
 * 计划任务开关的载体：网关 config 里自定义键会被 Go 丢掉（GET 不回显），
 * 所以用一个标记文件 —— 存在 = 关闭，不存在 = 启用。网关目录下 logs/。
 */
function checkinTaskMarker(cfg) {
  const root = dirname(cfg && cfg.configPath ? cfg.configPath : DEFAULT_CONFIG_PATH)
  return join(root, 'logs', 'checkin-task.disabled')
}

function checkinTaskEnabled(cfg) {
  try {
    return !existsSync(checkinTaskMarker(cfg))
  } catch {
    return true
  }
}

/** 把 Windows 计划任务的触发器同步成给定整点（插件改时点后计划任务跟着走）。 */
function syncCheckinTaskHours(hours) {
  return new Promise((resolve) => {
    const triggers = hours.map((h) => `(New-ScheduledTaskTrigger -Daily -At '${String(h).padStart(2, '0')}:00')`).join(',')
    const ps = [
      "$ErrorActionPreference='Stop'",
      `$task = Get-ScheduledTask -TaskName '${CHECKIN_TASK}' -ErrorAction Stop`,
      `$trig = @(${triggers})`,
      `Set-ScheduledTask -TaskName '${CHECKIN_TASK}' -Trigger $trig -Settings $task.Settings | Out-Null`,
      `$out = (Get-ScheduledTask -TaskName '${CHECKIN_TASK}').Triggers | ForEach-Object { ([datetime]$_.StartBoundary).ToString('HH:mm') }`,
      `$out -join '|'`,
    ].join('; ')
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 30000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) resolve({ ok: false, error: String(stderr || error.message || '').trim().slice(0, 300) })
      else resolve({ ok: true, triggers: String(stdout || '').split('|').map((s) => s.trim()).filter(Boolean) })
    })
  })
}

async function readConfig(cfg) {
  const out = await gatewayFetch(cfg, '/panel/api/config')
  if (!out || !out.config) throw new Error('网关没有返回 config（面板配置接口不可用？）')
  return { path: out.path || cfg.configPath, config: out.config }
}

export async function readSchedule(cfg) {
  const { path, config } = await readConfig(cfg)
  return { path, schedule: { ...pickSchedule(config), providerCheckinEnabled: checkinTaskEnabled(cfg) } }
}

/**
 * 写排程：读整份 config → 只改 patch 里**出现**的那些键 → 原样写回。
 *
 * 只改出现的键是有意的：面板上一次只动一个开关，不能把用户没碰的排程项顺手重置成默认值
 * （例如只关掉自动签到时，保活时点必须原样保留）。
 */
async function saveSchedule(cfg, patch) {
  const { config } = await readConfig(cfg)
  const next = JSON.parse(JSON.stringify(config))
  next.schedule = next.schedule || {}
  const p = patch || {}
  let taskSync = null
  if (p.providerCheckinEnabled !== undefined) {
    // 开关真正控制的是 Windows 计划任务（标记文件）；网关内置排程永久关，
    // 否则它自带 20 分钟复查写会和计划任务撞车。
    const marker = checkinTaskMarker(cfg)
    try {
      if (p.providerCheckinEnabled) {
        if (existsSync(marker)) rmSync(marker, { force: true })
      } else {
        mkdirSync(dirname(marker), { recursive: true })
        writeFileSync(marker, new Date().toISOString() + '\n', 'utf8')
      }
    } catch (error) {
      throw new Error('写计划任务开关失败：' + (error && error.message ? error.message : String(error)))
    }
    next.schedule.provider_checkin_enabled = false
  }
  if (p.providerCheckinHours !== undefined) {
    const hours = normaliseHours(p.providerCheckinHours)
    if (!hours.length) throw new Error('签到时间点至少要有一个 0–23 的整点')
    next.schedule.provider_checkin_hours = hours
    // 时点写进 config 只是记账，真正触发的是 Windows 计划任务：一起改，别让两处对不上。
    taskSync = await syncCheckinTaskHours(hours)
    audit('同步计划任务时点', {
      ok: taskSync.ok !== false,
      level: taskSync.ok === false ? 'error' : 'info',
      target: CHECKIN_TASK,
      message: taskSync.ok ? `触发器 ${(taskSync.triggers || []).join(' / ')}` : '',
      error: taskSync.ok ? '' : taskSync.error,
    })
  }
  if (p.includeDisabledInTasks !== undefined) {
    next.schedule.include_disabled_in_tasks = !!p.includeDisabledInTasks
  }
  if (p.balanceRefreshEnabled !== undefined) {
    next.schedule.balance_refresh_enabled = !!p.balanceRefreshEnabled
  }
  if (p.balanceRefreshMinutes !== undefined && p.balanceRefreshMinutes !== null && p.balanceRefreshMinutes !== '') {
    const minutes = Number(p.balanceRefreshMinutes)
    if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('额度刷新间隔必须是正数（分钟）')
    next.schedule.balance_refresh_minutes = Math.round(minutes)
  }
  if (p.keepaliveEnabled !== undefined) {
    next.schedule.keepalive_enabled = !!p.keepaliveEnabled
  }
  if (p.keepaliveHours !== undefined) {
    next.schedule.keepalive_hours = normaliseHours(p.keepaliveHours)
  }
  const res = await gatewayFetch(cfg, '/panel/api/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(next),
  }, 30000)
  return { ...res, restartRequired: (res && res.restart_required) || [], schedule: { ...pickSchedule(next), providerCheckinEnabled: checkinTaskEnabled(cfg) }, taskSync }
}

/* ────────────────────────── 账号动作（签到 / 测活 / 启停） ────────────────────────── */

/** 默认测活模型：豆包侧最快的 auto 通道。 */
const DEFAULT_LIVENESS_MODEL = 'doubaowork:cn:auto'

/**
 * 今日签到到账对照：以 credit_log 为「真到账」的唯一证据，回执只作参考。
 * 返回 { date: 'YYYY-MM-DD'(北京), byAccount: Map(account_id -> {credit,count,sources}) }
 */
async function readCreditToday(cfg) {
  const out = await gatewayFetch(cfg, '/panel/api/credit_log?limit=300')
  const entries = Array.isArray(out && out.entries) ? out.entries : []
  const today = bjDay(Date.now())
  const byAccount = new Map()
  for (const e of entries) {
    const day = String((e && e.t) || '').slice(0, 10)
    if (!day || day !== today) continue
    const uid = String((e && e.uid) || '')
    if (!uid) continue
    const cur = byAccount.get(uid) || { credit: 0, count: 0, sources: [] }
    cur.credit += Number(e.credit) || 0
    cur.count += 1
    if (e.source) cur.sources.push(String(e.source))
    byAccount.set(uid, cur)
  }
  return { date: today, byAccount }
}

/* ────────────────────────── 签到账本：每号每天一次写请求 ────────────────────────── */

/**
 * 2026-12-06 二版。一版（同日上午）的四个实测缺陷：
 *
 *   1. 09:00 与 21:00 两轮都发 claim=true → 一个号一天 2 次写请求，N 个号就是 2N 次；
 *      上游对「确认中」的号本就不该重投，这样做等于每天多打一轮无效写。
 *   2. 「到账」只认 credit_log，而 credit_log 只记网关自己发起的领取结果，不记上游真实入账。
 *      号「示例账号」的额度包每天在新增，credit_log 却两天没有条目 → 被判「到账 0/2」，误报。
 *   3. quota 快照是缓存的（fetched_at 停在 12-04 17:51），核验拿的是两天的旧数据。
 *   4. verifyCheckin 读 snake_case，而 fetchState 产出 camelCase → checkedInToday 恒 false。
 *
 * 二版规则：
 *   · 每号每天最多 1 次 claim=true；仅网络类失败允许补试，累计不超过 2 次。
 *   · 当天已提交过的号，第二轮只做只读复查（强刷额度 + 读回执），绝不重复 claim。
 *   · 到账判据（或关系）：credit_log 今日流水 / 额度包新增（total+到期时间指纹） / 余额上涨。
 *   · 跨进程互斥：logs/checkin.lock，Node 与 PowerShell 共用同一把锁、同一份账本。
 */
const LEDGER_VERSION = 1
const LEDGER_KEEP_DAYS = 14
const LOCK_STALE_MS = 120000
const SUBMIT_LIMIT = 1
const SUBMIT_LIMIT_RETRY = 2

/** 终态：当天不再提交，只复查。 */
const TERMINAL_VERDICTS = new Set(['SETTLED', 'SIGNED_NO_CREDIT', 'CAP_REACHED', 'CONFIRMING', 'REJECTED', 'SESSION_DEAD', 'RISK_CAPTCHA'])

function checkinLogDir(cfg) {
  return join(dirname(cfg && cfg.configPath ? cfg.configPath : DEFAULT_CONFIG_PATH), 'logs')
}

function ledgerPaths(cfg) {
  const dir = checkinLogDir(cfg)
  return { dir, ledger: join(dir, 'checkin-ledger.json'), lock: join(dir, 'checkin.lock') }
}

function emptyLedger() {
  return { version: LEDGER_VERSION, baseline: {}, days: {} }
}

export function readCheckinLedger(cfg) {
  const { ledger } = ledgerPaths(cfg)
  const raw = readJson(ledger)
  if (!raw || typeof raw !== 'object' || raw.version !== LEDGER_VERSION) return emptyLedger()
  return {
    version: LEDGER_VERSION,
    baseline: raw.baseline && typeof raw.baseline === 'object' ? raw.baseline : {},
    days: raw.days && typeof raw.days === 'object' ? raw.days : {},
  }
}

function pruneLedger(ledger, today) {
  const keep = new Set([today])
  for (let i = 1; i <= LEDGER_KEEP_DAYS; i += 1) keep.add(bjDay(Date.now() - i * 86400000))
  for (const day of Object.keys(ledger.days)) if (!keep.has(day)) delete ledger.days[day]
  return ledger
}

function writeCheckinLedger(cfg, ledger) {
  const { dir, ledger: path } = ledgerPaths(cfg)
  mkdirSync(dir, { recursive: true })
  const tmp = path + '.tmp'
  writeFileSync(tmp, JSON.stringify(pruneLedger(ledger, bjDay(Date.now())), null, 2), 'utf8')
  renameSync(tmp, path)
  return path
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 跨进程签到锁。拿到返回 release()，拿不到返回 null（调用方降级为只读）。
 * PowerShell 侧用同一路径 + FileShare.None，谁先开谁跑；持锁进程崩溃留下的文件
 * 超过 LOCK_STALE_MS 会被回收。
 */
async function acquireCheckinLock(cfg, waitMs = 20000) {
  const { dir, lock } = ledgerPaths(cfg)
  mkdirSync(dir, { recursive: true })
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      const fd = openSync(lock, 'wx')
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), by: 'dsh-doubao-gateway' }))
      return () => {
        try { closeSync(fd) } catch { /* 已关 */ }
        try { unlinkSync(lock) } catch { /* 已被清 */ }
      }
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err
      try {
        const st = statSync(lock)
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lock)
          continue
        }
      } catch { /* 刚被别人删掉，下一轮再抢 */ }
      if (Date.now() >= deadline) return null
      await sleepMs(300)
    }
  }
}

/** 到期时间统一成 yyyy-MM-dd HH:mm:ss（必须与 checkin-all.ps1 的 Stamp 同格式，否则基线对不上）。 */
function stampOf(value) {
  if (value == null || value === '') return ''
  const ms = Date.parse(String(value))
  if (!Number.isFinite(ms)) return String(value)
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/**
 * 额度包指纹：total + 到期时间，**只取活动赠送包（hidden:true）**。
 * 主包（hidden:false，名字里带「剩 XXXX」的那条汇总包）的到期时间会随使用变化，
 * 拿它做指纹会出现「同一个包每天都算新增」的假到账（实测 2026-12-06）。
 */
function packageFingerprint(packages) {
  const list = Array.isArray(packages) ? packages : []
  const out = []
  for (const p of list) {
    if (!p) continue
    const total = Number(p.total)
    if (!Number.isFinite(total) || total <= 0) continue
    if (p.hidden !== true) continue
    const ends = stampOf(p.ends_at || p.endsAt || p.expires_at || p.expiresAt)
    out.push(`${total}|${ends}`)
  }
  return out.sort()
}

/**
 * 强刷单号额度。必须用原始接口（带 hidden 包），不能用 summarize 后的 accounts[].packages
 * —— 那一层过滤了 hidden 且只留 6 条，正好把活动赠送包滤掉。
 */
async function fetchQuotaSnapshot(cfg, id) {
  const raw = await gatewayFetch(cfg, '/panel/api/providers/accounts/' + encodeURIComponent(id) + '/quota', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ force: true }),
  }, 120000)
  const snap = (raw && raw.snapshot) || null
  return {
    ok: !!snap,
    error: String((raw && raw.error) || ''),
    checkedAt: String((raw && raw.checked_at) || ''),
    balance: snap && Number.isFinite(Number(snap.balance)) ? Number(snap.balance) : null,
    unit: String((snap && snap.unit) || ''),
    fingerprint: packageFingerprint(snap && snap.packages),
  }
}

function newPackageFingerprints(snapshot, baseline) {
  const prev = new Set(baseline && Array.isArray(baseline.fingerprint) ? baseline.fingerprint : [])
  const cur = snapshot && Array.isArray(snapshot.fingerprint) ? snapshot.fingerprint : []
  return cur.filter((f) => !prev.has(f))
}

/**
 * 到账三判据：流水 / 新包 / 余额涨。
 * 包与余额两条必须有基线才有意义 —— 没有基线时集合差是「全部」，会把每个号都判成已到账。
 */
function settleEvidence({ credit, snapshot, baseline }) {
  const credited = Number(credit) || 0
  if (credited > 0) return { settled: true, basis: 'credit_log', detail: `credit_log 今日 +${credited}` }
  const known = !!(baseline && Array.isArray(baseline.fingerprint) && baseline.fingerprint.length)
  if (known) {
    const fresh = newPackageFingerprints(snapshot, baseline)
    if (fresh.length) return { settled: true, basis: 'quota_package', detail: `额度包新增 ${fresh.length} 个：${fresh.join(' / ')}` }
    const b0 = Number.isFinite(Number(baseline.balance)) ? Number(baseline.balance) : null
    const b1 = snapshot && Number.isFinite(Number(snapshot.balance)) ? Number(snapshot.balance) : null
    if (b0 != null && b1 != null && b1 > b0) return { settled: true, basis: 'balance_delta', detail: `余额 ${b0} → ${b1}` }
  }
  return {
    settled: false,
    basis: '',
    detail: known ? '' : '首次核验：已建立额度基线，下轮起按额度包增量判定',
  }
}

/** 双读：面板原始接口是 snake_case，插件 summarize 之后是 camelCase。 */
function pickFirst(obj, ...names) {
  if (!obj || typeof obj !== 'object') return undefined
  for (const key of names) {
    const value = obj[key]
    if (value !== undefined && value !== null) return value
  }
  return undefined
}

function classifyCheckin({ settled, status, message, checkedInToday }) {
  if (settled) return 'SETTLED'
  const text = String(message || '')
  if (/710012001/.test(text)) return 'SESSION_DEAD'
  if (/710022004|710022001/.test(text)) return 'RISK_CAPTCHA'
  if (/710010702|710010202/.test(text)) return 'REJECTED'
  if (checkedInToday || status === 'confirmed' || /今日已签/.test(text)) return 'SIGNED_NO_CREDIT'
  if (status === 'completed') return 'CAP_REACHED'
  if (status === 'pending' || /确认中|biz_error|待确认|受理/.test(text)) return 'CONFIRMING'
  if (status === 'failed') return 'FAILED'
  return 'UNKNOWN'
}

/**
 * 当天这一号还该不该发 claim=true。
 * signedToday：上游回执已经说「今天签过了」—— 账本还没记（首日/手工签过）也要认，
 * 否则会对着一个已签的号再打一次写请求。
 */
function decideSubmit(entry, signedToday = false) {
  if (signedToday) return { submit: false, reason: '上游回执显示今天已签（动作成立），不再提交' }
  if (!entry) return { submit: true, reason: '今天还没提交过' }
  const attempts = Number(entry.attempts) || 0
  const verdict = String(entry.verdict || '')
  if (verdict === 'SETTLED') return { submit: false, reason: '今天已到账，不再提交' }
  if (attempts === 0) {
    // 只读复查留下的观察值：CONFIRMING 说明上游已受理一单，重复 claim 只白打一次写。
    if (verdict === 'CONFIRMING') return { submit: false, reason: '上游今天已受理一单在确认中，不重复 claim' }
    if (verdict === 'REJECTED') return { submit: false, reason: '只读判定账号级拒绝，当天停手' }
    if (verdict === 'SESSION_DEAD' || verdict === 'RISK_CAPTCHA') return { submit: false, reason: `只读判定 ${verdict}，需先人工处理` }
    return { submit: true, reason: '今天还没真正提交过（仅有只读观察）' }
  }
  if (verdict === 'SIGNED_NO_CREDIT' || verdict === 'CAP_REACHED') return { submit: false, reason: '今天签到动作已成立（只是不发票），不再提交' }
  if (verdict === 'CONFIRMING') return { submit: false, reason: '今天这单还在上游确认中，重复 claim 只会白打一次写' }
  if (verdict === 'REJECTED') return { submit: false, reason: '账号级拒绝（710010702/710010202），当天停手' }
  if (verdict === 'SESSION_DEAD' || verdict === 'RISK_CAPTCHA') return { submit: false, reason: '需要人工处理（重新登录 / 过验证码），当天停手' }
  if (attempts >= SUBMIT_LIMIT_RETRY) return { submit: false, reason: `今天已提交 ${attempts} 次，到上限` }
  return { submit: true, reason: attempts ? `上次结果 ${verdict || '未归类'}，允许补试一次` : '今天还没提交过' }
}

function ledgerEntry(ledger, today, id) {
  const day = ledger.days[today]
  if (!day) return null
  return day[id] || null
}

function ledgerBaseline(ledger, day, id) {
  const entry = ledgerEntry(ledger, day, id)
  if (entry && entry.quotaBefore) return entry.quotaBefore
  const base = ledger.baseline && ledger.baseline[id]
  return base || null
}

function rememberBaseline(ledger, id, snapshot) {
  if (!ledger.baseline) ledger.baseline = {}
  ledger.baseline[id] = {
    balance: snapshot.balance,
    fingerprint: snapshot.fingerprint,
    at: snapshot.checkedAt || new Date().toISOString(),
  }
}

function stashEntry(ledger, day, id, patch) {
  if (!ledger.days[day]) ledger.days[day] = {}
  const prev = ledger.days[day][id] || {}
  ledger.days[day][id] = { ...prev, ...patch, updatedAt: new Date().toISOString() }
  return ledger.days[day][id]
}

function numOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** 每种终态的解释与下一步动作（插件面板与 PowerShell 脚本共用同一套口径）。 */
export const CHECKIN_ADVICE = {
  SETTLED: '今天已到账（流水 / 额度包 / 余额任一有新增），不用再提交。',
  SIGNED_NO_CREDIT: '签到动作成立但没发额度：活动累计上限或额度已满，动作每天照做，不要额外补提交。',
  CAP_REACHED: '上游报活动累计上限：动作照做即可，不发额度属正常，不要重复 claim。',
  CONFIRMING: '上游受理但未结算（biz_error 3 领取结果确认中）：当天不再 claim，等次日或下一轮只读复查。',
  REJECTED: '710010702 / 710010202：账号级拒绝或没有该活动。先只读查 detail，别反复投。',
  SESSION_DEAD: '登录态失效（710012001）：重新导入 Cookie，当天停手。',
  RISK_CAPTCHA: '命中人机验证：去 doubao.com 手动过一次，冷却后再说。',
  FAILED: '失败：看 message 原文，别反复重投。',
  UNKNOWN: '未归类：保留原始回执再判断。',
}

/**
 * 跑签到。ids 为空 = 全部可签到账号。
 *
 * 2026-12-06 二版：按 logs/checkin-ledger.json 判定，不再「每轮都投一次」。
 *   · 每号每天 1 次 claim=true；只有网络类失败允许补试，累计 ≤ 2 次。
 *   · 当天已提交过的号，第二次调用只做只读复查（强刷额度 + 读回执），绝不重复写。
 *   · 到账证据三条或关系：credit_log 今日流水 / 额度包新增 / 余额上涨。
 *   · 串行（并发 1）：每号要强刷一次额度，串行能把账本与基线一次写准。
 *     面板的 checkin_all 仍然不用 —— 它一次请求跑完全部号，单号超时会把整批拖死。
 */
export async function runCheckin(cfg, ids, options = {}) {
  const wantClaim = options.claim !== false
  const force = options.force === true
  const today = bjDay(Date.now())
  const release = await acquireCheckinLock(cfg)
  if (!release) {
    return {
      rows: [],
      locked: true,
      summary: { total: 0, confirmed: 0, completed: 0, pending: 0, failed: 0, settled: 0, signed: 0, unsettled: 0, skippedSettled: 0, submitted: 0, verifyOnly: true, locked: true },
      error: '另一个签到进程正在跑（logs/checkin.lock 未释放），本次不提交',
    }
  }
  try {
    const state = await fetchState(cfg)
    const all = Array.isArray(state.accounts) ? state.accounts : []
    const wanted = Array.isArray(ids) && ids.length ? all.filter((a) => ids.includes(a.id)) : all
    const targets = wanted.filter((a) => !a.disabled)
    const skipped = wanted.filter((a) => a.disabled).map((a) => ({ id: a.id, name: a.name, ok: false, skipped: true, error: '账号已停用，跳过' }))

    let credit = await readCreditToday(cfg).catch(() => null)
    const ledger = readCheckinLedger(cfg)
    const rows = []

    for (const account of targets) {
      const id = String(account.id)
      const prior = ledgerEntry(ledger, today, id)
      const baseline = ledgerBaseline(ledger, today, id)
      let attempts = Number(prior && prior.attempts) || 0
      const ckPrior = account.checkin || null
      const ckDate = String(pickFirst(ckPrior, 'date') || '')
      // 上游回执已经说今天签过（含手工在面板/客户端签的）——账本没记录也要认。
      const signedToday = ckDate === today && (
        !!pickFirst(ckPrior, 'checked_in_today', 'checkedInToday')
        || String(pickFirst(ckPrior, 'status') || '') === 'confirmed'
        || /今日已签/.test(String(pickFirst(ckPrior, 'message') || ''))
      )
      const decision = !wantClaim
        ? { submit: false, reason: '只读模式（claim=false）' }
        : force
          ? { submit: true, reason: '-Force：无视账本强投一次' }
          : decideSubmit(prior, signedToday)

      const row = {
        id,
        name: account.name,
        ok: true,
        submitted: false,
        checkedInToday: false,
        claimed: false,
        pending: false,
        completed: false,
        continuousDays: null,
        totalDays: null,
        reward: null,
        lastCheckinDate: '',
        message: '',
        error: '',
        creditedToday: 0,
        settled: false,
        signed: false,
        verdict: String((prior && prior.verdict) || ''),
        verdictBefore: String((prior && prior.verdict) || ''),
        basis: '',
        evidence: '',
        advice: '',
        attempt: attempts,
        decision: decision.reason,
        quota: null,
      }

      let receipt = null
      if (decision.submit) {
        try {
          receipt = await gatewayFetch(
            cfg,
            '/panel/api/providers/accounts/' + encodeURIComponent(id) + '/checkin',
            { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ claim: true }) },
            120000,
          )
          attempts += 1
          row.submitted = true
          credit = await readCreditToday(cfg).catch(() => credit)
        } catch (error) {
          attempts += 1
          row.ok = false
          row.error = error && error.message ? error.message : String(error)
        }
      }

      const raw = receipt || null
      // 原始接口是 snake_case，summarize 之后是 camelCase，两种都认。
      row.checkedInToday = !!(pickFirst(raw, 'checked_in_today', 'checkedInToday') ?? pickFirst(ckPrior, 'checked_in_today', 'checkedInToday'))
      row.claimed = !!pickFirst(raw, 'claimed')
      row.pending = !!pickFirst(raw, 'pending')
      row.completed = !!pickFirst(raw, 'completed')
      row.continuousDays = numOrNull(pickFirst(raw, 'continuous_days', 'continuousDays')) ?? numOrNull(pickFirst(ckPrior, 'continuous_days', 'continuousDays'))
      row.totalDays = numOrNull(pickFirst(raw, 'total_days', 'totalDays')) ?? numOrNull(pickFirst(ckPrior, 'total_days', 'totalDays'))
      row.reward = numOrNull(pickFirst(raw, 'reward_amount', 'reward')) ?? numOrNull(pickFirst(ckPrior, 'reward_amount', 'reward'))
      row.lastCheckinDate = String(pickFirst(raw, 'last_checkin_date', 'lastCheckinDate') || pickFirst(ckPrior, 'last_checkin_date', 'lastCheckinDate') || '')
      row.message = String(pickFirst(raw, 'message') || (ckPrior && ckPrior.message) || row.error || '')

      const snapshot = await fetchQuotaSnapshot(cfg, id).catch(() => null)
      const got = credit ? credit.byAccount.get(id) : null
      row.creditedToday = got ? got.credit : 0
      const evidence = settleEvidence({ credit: row.creditedToday, snapshot, baseline })
      row.settled = evidence.settled
      row.basis = evidence.basis
      row.evidence = evidence.detail
      row.quota = snapshot
        ? { balance: snapshot.balance, packageCount: snapshot.fingerprint.length, checkedAt: snapshot.checkedAt }
        : null

      const status = String(pickFirst(raw, 'status') || (ckPrior && ckPrior.status) || '')
      row.verdict = classifyCheckin({ settled: evidence.settled, status, message: row.message, checkedInToday: row.checkedInToday })
      row.signed = ['SETTLED', 'SIGNED_NO_CREDIT', 'CAP_REACHED'].includes(row.verdict)
      row.advice = CHECKIN_ADVICE[row.verdict] || CHECKIN_ADVICE.UNKNOWN
      row.attempt = attempts

      const existing = ledgerEntry(ledger, today, id)
      stashEntry(ledger, today, id, {
        attempts,
        verdict: row.verdict,
        basis: row.basis || undefined,
        evidence: row.evidence || undefined,
        receipt: row.message,
        submittedAt: row.submitted ? new Date().toISOString() : (existing && existing.submittedAt) || undefined,
        lastRunAt: new Date().toISOString(),
        checks: (Number(existing && existing.checks) || 0) + 1,
        quotaBefore: (existing && existing.quotaBefore) || baseline || undefined,
        quotaAfter: snapshot ? { balance: snapshot.balance, fingerprint: snapshot.fingerprint, at: snapshot.checkedAt } : undefined,
      })
      if (snapshot) rememberBaseline(ledger, id, snapshot)
      rows.push(row)
    }

    writeCheckinLedger(cfg, ledger)

    const ordered = [
      ...targets.map((a) => rows.find((r) => r.id === a.id)).filter(Boolean),
      ...skipped,
    ]
    return {
      rows: ordered,
      summary: {
        total: ordered.length,
        confirmed: ordered.filter((r) => r.ok && r.checkedInToday && !r.pending).length,
        completed: ordered.filter((r) => r.verdict === 'CAP_REACHED').length,
        pending: ordered.filter((r) => r.verdict === 'CONFIRMING' || r.pending).length,
        failed: ordered.filter((r) => !r.ok || ['FAILED', 'REJECTED', 'SESSION_DEAD', 'RISK_CAPTCHA'].includes(r.verdict)).length,
        settled: ordered.filter((r) => r.settled).length,
        signed: ordered.filter((r) => r.signed).length,
        unsettled: ordered.filter((r) => r.ok && !r.settled && !r.signed).length,
        skippedSettled: 0,
        submitted: rows.filter((r) => r.submitted).length,
        verifyOnly: rows.every((r) => !r.submitted),
      },
    }
  } finally {
    release()
  }
}


/**
 * 今日签到对账（只读，不提交）：回答「今天到账了没有、为什么没到、今天还该不该再提交」。
 *
 * 与一版差别：
 *   · 每号强刷一次额度（POST .../quota {force:true}），不再信缓存快照；
 *   · 到账判据三条或关系：credit_log 流水 / 额度包新增（对账本基线） / 余额上涨；
 *   · 回执字段 snake_case 与 camelCase 都认（state 是 summarize 之后的 camelCase）；
 *   · 附带账本里的当天提交次数与「还能不能提交」，避免面板和脚本各判各的。
 */
export async function verifyCheckin(cfg, options = {}) {
  const refresh = options.refresh !== false
  const today = bjDay(Date.now())
  const [state, credit] = await Promise.all([
    fetchState(cfg),
    readCreditToday(cfg).catch(() => null),
  ])
  const ledger = readCheckinLedger(cfg)
  const accounts = []
  for (const a of (Array.isArray(state.accounts) ? state.accounts : [])) {
    const id = String(a.id)
    const ck = a.checkin || {}
    const entry = ledgerEntry(ledger, today, id)
    const baseline = ledgerBaseline(ledger, today, id)
    const got = credit ? credit.byAccount.get(id) : null
    const creditedToday = got ? got.credit : 0
    const snapshot = refresh ? await fetchQuotaSnapshot(cfg, id).catch(() => null) : null
    const evidence = settleEvidence({ credit: creditedToday, snapshot, baseline })
    const receipt = String(pickFirst(ck, 'message') || '')
    const checkedInToday = !!pickFirst(ck, 'checked_in_today', 'checkedInToday')
    const status = String(pickFirst(ck, 'status') || 'none')
    const kind = classifyCheckin({ settled: evidence.settled, status, message: receipt, checkedInToday })
    const signedToday = String(pickFirst(ck, 'date') || '') === today
      && (checkedInToday || status === 'confirmed' || /今日已签/.test(receipt))
    const decision = decideSubmit(entry, signedToday)
    accounts.push({
      id,
      name: a.name,
      date: String(pickFirst(ck, 'date') || ''),
      status,
      checkedInToday,
      signed: ['SETTLED', 'SIGNED_NO_CREDIT', 'CAP_REACHED'].includes(kind),
      settled: evidence.settled,
      creditedToday,
      kind,
      basis: evidence.basis,
      evidence: evidence.detail,
      message: receipt,
      lastCheckinDate: String(pickFirst(ck, 'last_checkin_date', 'lastCheckinDate') || ''),
      reward: numOrNull(pickFirst(ck, 'reward_amount', 'reward')),
      continuousDays: numOrNull(pickFirst(ck, 'continuous_days', 'continuousDays')),
      balance: snapshot ? snapshot.balance : null,
      packages: snapshot ? snapshot.fingerprint.length : null,
      quotaCheckedAt: snapshot ? snapshot.checkedAt : '',
      attempts: Number(entry && entry.attempts) || 0,
      canSubmit: decision.submit,
      decision: decision.reason,
      advice: CHECKIN_ADVICE[kind] || CHECKIN_ADVICE.UNKNOWN,
    })
  }
  return {
    ok: true,
    date: today,
    schedule: state.schedule
      ? { checkinEnabled: !!state.schedule.providerCheckinEnabled, hours: state.schedule.providerCheckinHours || [] }
      : null,
    ledger: { path: ledgerPaths(cfg).ledger, baseline: Object.keys(ledger.baseline || {}).length },
    accounts,
    summary: {
      total: accounts.length,
      settled: accounts.filter((a) => a.settled).length,
      signed: accounts.filter((a) => a.signed).length,
      capReached: accounts.filter((a) => a.kind === 'CAP_REACHED').length,
      confirming: accounts.filter((a) => a.kind === 'CONFIRMING').length,
      failed: accounts.filter((a) => ['FAILED', 'REJECTED', 'SESSION_DEAD', 'RISK_CAPTCHA'].includes(a.kind)).length,
      pendingSubmit: accounts.filter((a) => a.canSubmit).length,
    },
  }
}

/** 单号测活：用账号自己保存的测活模型，没配就落到 auto。 */
export async function runLiveness(cfg, id, model) {
  const state = await fetchState(cfg)
  const account = (state.accounts || []).find((a) => a.id === id)
  const useModel = String(model || (account && account.livenessModel) || DEFAULT_LIVENESS_MODEL)
  const out = await gatewayFetch(
    cfg,
    '/panel/api/providers/accounts/' + encodeURIComponent(id) + '/liveness',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: useModel }) },
    120000,
  )
  const result = (out && out.result) || out || {}
  return {
    ok: !!result.ok,
    model: useModel,
    status: Number.isFinite(Number(result.status)) ? Number(result.status) : null,
    ttfbMs: Number.isFinite(Number(result.ttfb_ms)) ? Number(result.ttfb_ms) : null,
    durationMs: Number.isFinite(Number(result.duration_ms)) ? Number(result.duration_ms) : null,
    error: result.error || (result.ok ? '' : '测活失败'),
    raw: out,
  }
}

/** 启用/停用/暂停/恢复/分组/优先级：走面板批量接口（单号也走它，省得拼 credential）。 */
export async function changeAccount(cfg, ids, action, extra = {}) {
  const body = { ids, action, ...extra }
  delete body.id
  const out = await gatewayFetch(cfg, '/panel/api/providers/batch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, 60000)
  return out
}

/**
 * 批量巡检动作（对应面板顶栏那四颗按钮）：
 *   liveness  —— 全部测活：自己扇出，用 auto 模型（面板那个走账号里存的测活模型，没配就报错）
 *   keepalive —— 全部保活：面板侧"强制查一次额度"，顺带刷新临近过期的凭证
 *   travel    —— 旅行巡检：额度 + 签到状态一起看（豆包没有猫猫旅行玩法，这入口用于巡检）
 *   activity  —— 活跃上报：只读复查签到状态，不领奖
 */
export async function runOps(cfg, action) {
  const state = await fetchState(cfg)
  const accounts = (state.accounts || []).filter((a) => !a.disabled)

  if (action === 'liveness') {
    const rows = []
    const queue = accounts.slice()
    const worker = async () => {
      for (;;) {
        const account = queue.shift()
        if (!account) return
        try {
          const out = await runLiveness(cfg, account.id, account.livenessModel || DEFAULT_LIVENESS_MODEL)
          rows.push({ id: account.id, name: account.name, ok: out.ok, message: out.ok ? `HTTP ${out.status} · ${(out.ttfbMs / 1000).toFixed(1)}s` : out.error })
        } catch (error) {
          rows.push({ id: account.id, name: account.name, ok: false, message: error && error.message ? error.message : String(error) })
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(2, accounts.length)) }, worker))
    return { action, rows, summary: { total: rows.length, ok: rows.filter((r) => r.ok).length, failed: rows.filter((r) => !r.ok).length } }
  }

  if (!['keepalive', 'travel', 'activity'].includes(action)) throw new Error('未知巡检动作：' + action)
  const out = await gatewayFetch(cfg, '/panel/api/providers/batch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: accounts.map((a) => a.id), action }),
  }, 300000)
  const results = Array.isArray(out && out.results) ? out.results : []
  const byId = new Map(accounts.map((a) => [a.id, a.name]))
  const rows = results.map((r) => ({
    id: String(r.id || ''),
    name: byId.get(String(r.id || '')) || String(r.id || ''),
    ok: !!r.ok,
    message: r.message || r.error || '',
  }))
  return { action, rows, summary: { total: rows.length, ok: rows.filter((r) => r.ok).length, failed: rows.filter((r) => !r.ok).length } }
}

/* ────────────────────────── 启动即签到 + 结果校验 ────────────────────────── */

/** 运行期诊断：监视器有没有在跑、每轮看到什么、状态写没写进去。 */
const startupDebug = {
  started: false,
  ticks: 0,
  lastTickAt: '',
  lastKey: '',
  lastError: '',
  statePath: '',
}

/** 状态文件候选路径：DSH_HOME 写不进去就退到 home、cwd、临时目录，总有一处能落盘。 */
function startupStateCandidates() {
  const list = []
  const env = process.env.DSH_HOME
  if (env) list.push(join(env, 'doubao-gateway-startup-checkin.json'))
  list.push(join(homedir(), '.dsh', 'doubao-gateway-startup-checkin.json'))
  list.push(join(process.cwd(), 'doubao-gateway-startup-checkin.json'))
  list.push(join(tmpdir(), 'doubao-gateway-startup-checkin.json'))
  return [...new Set(list)]
}

export function readStartupState() {
  for (const path of startupStateCandidates()) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        startupDebug.statePath = path
        return parsed
      }
    } catch {
      /* 换下一个候选 */
    }
  }
  return null
}

function writeStartupState(record) {
  const body = JSON.stringify(record, null, 2) + '\n'
  const errors = []
  for (const path of startupStateCandidates()) {
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, body, 'utf8')
      startupDebug.statePath = path
      return true
    } catch (error) {
      errors.push(`${path}: ${error && error.message ? error.message : String(error)}`)
    }
  }
  startupDebug.lastError = '状态文件写不进去：' + errors.join(' | ')
  console.error('[dsh-doubao-gateway]', startupDebug.lastError)
  return false
}

/** 用 overview 的 uptime 反推这次进程的启动时刻，作为"同一个 boot"的去重键。 */
async function bootInfo(cfg) {
  const overview = await gatewayFetch(cfg, '/panel/api/overview')
  const uptime = Number(overview && overview.uptime_sec)
  if (!Number.isFinite(uptime)) return null
  const bootAt = new Date(Date.now() - uptime * 1000)
  return {
    bootAt: bootAt.toISOString(),
    key: `${(overview && overview.version) || ''}@${bootAt.toISOString().slice(0, 16)}`,
  }
}

/** 正在跑的那一轮（前端据此显示"启动签到中…"）。 */
let startupRunning = null

/**
 * 启动签到：网关一就绪就跑一遍全量签到，并以"没有任何账号 failed"作为通过判据。
 * 有失败的号会间隔 20 秒重试，最多 3 轮；pending（上游确认中）不算失败，但要说明后续怎么复查。
 */
export async function runStartupCheckin(cfg, reason = 'boot', options = {}) {
  const force = options.force === true
  if (startupRunning) return { skipped: true, running: true, ...startupRunning }

  let boot = null
  try {
    boot = await bootInfo(cfg)
  } catch {
    boot = null
  }
  const key = boot ? boot.key : 'unknown'

  if (!force) {
    const prev = readStartupState()
    if (prev && prev.key === key && prev.finishedAt) return { skipped: true, key, previous: prev }
  }

  const startedAt = Date.now()
  startupRunning = { key, reason, at: new Date(startedAt).toISOString() }
  console.log(`[dsh-doubao-gateway] 网关已就绪（${reason}，boot=${key}），开始签到…`)
  try {
    let result = null
    let attempt = 0
    while (attempt < 3) {
      attempt += 1
      result = await runCheckin(cfg, [], { claim: true })
      if (result.summary.failed === 0) break
      if (attempt < 3) {
        console.log(`[dsh-doubao-gateway] 启动签到第 ${attempt} 轮有 ${result.summary.failed} 个失败，20s 后重试`)
        await sleep(20000)
      }
    }
    const verified = !!(result && result.summary.failed === 0)
    const settled = result ? result.summary.settled || 0 : 0
    const signed = result ? result.summary.signed || 0 : 0
    const total = result ? result.summary.total : 0
    const unsettled = result ? result.summary.unsettled || 0 : 0
    const record = {
      key,
      reason,
      at: startupRunning.at,
      finishedAt: new Date().toISOString(),
      ms: Date.now() - startedAt,
      attempts: attempt,
      verified,
      settled,
      signed,
      unsettled,
      summary: result ? result.summary : { total: 0, confirmed: 0, pending: 0, completed: 0, failed: 0, settled: 0, signed: 0, unsettled: 0 },
      rows: result ? result.rows : [],
      note: verified
        ? (unsettled
          ? `已签 ${signed}/${total}：未签的号见 rows（上游「确认中」或需人工处理）；到账 ${settled} 个，按 09:00 / 21:00 两轮提交，不在轮次外反复重投`
          : `已签 ${signed}/${total}（到账 ${settled} 个；未到账 = 活动累计上限，动作成立但不发额度）`)
        : '有账号签到失败，详见 rows；可点「重跑启动签到」或去面板看任务中心',
    }
    writeStartupState(record)
    for (const row of record.rows || []) {
      audit('签到（启动）', {
        ok: row.ok !== false,
        target: row.name || row.id || '网关',
        message: row.ok ? (row.message || '') : '',
        error: row.ok === false ? (row.error || '') : '',
        level: row.ok === false ? 'error' : row.pending ? 'warn' : 'info',
        detail: { trigger: reason, boot: key, reward: row.reward, continuousDays: row.continuousDays },
      })
    }
    console.log(`[dsh-doubao-gateway] 启动签到${verified ? '通过' : '未通过'}（${record.ms}ms，${attempt} 轮）：${JSON.stringify(record.summary)}`)
    return record
  } catch (error) {
    const record = {
      key,
      reason,
      at: startupRunning.at,
      finishedAt: new Date().toISOString(),
      ms: Date.now() - startedAt,
      attempts: 0,
      verified: false,
      summary: { total: 0, confirmed: 0, pending: 0, completed: 0, failed: 1 },
      rows: [{ id: '', name: '网关', ok: false, error: error && error.message ? error.message : String(error) }],
      note: '启动签到这个动作本身报错了（网关/密钥/网络），不是账号签到失败',
    }
    writeStartupState(record)
    console.error('[dsh-doubao-gateway] 启动签到报错:', error && error.message)
    return record
  } finally {
    startupRunning = null
  }
}

/** 供 /api/state 透出：进行中优先，否则读上次结果；始终带监视器诊断。 */
export function startupCheckinSnapshot() {
  const debug = { ...startupDebug }
  if (startupRunning) return { running: true, ...startupRunning, debug }
  const record = readStartupState()
  return record ? { ...record, debug } : { debug }
}

/**
 * 盯住"网关从不就绪变就绪"。不管网关是谁拉起的（我们的开关、开机自启计划任务、
 * 看门狗、手动双击），只要进程换了一轮，就认为"启动完毕"，跑一次签到。
 */
function startStartupWatcher(ctx) {
  let lastKey = null
  let stopped = false
  startupDebug.started = true
  const tick = async () => {
    if (stopped) return
    startupDebug.ticks += 1
    startupDebug.lastTickAt = new Date().toISOString()
    try {
      const cfg = resolveGatewayConfig()
      const ready = await probeReady(cfg, 3000)
      if (!ready) {
        lastKey = null
        return
      }
      const boot = await bootInfo(cfg)
      startupDebug.lastKey = boot ? boot.key : ''
      if (!boot || boot.key === lastKey) return
      lastKey = boot.key
      await runStartupCheckin(cfg, 'boot')
    } catch (error) {
      startupDebug.lastError = error && error.message ? error.message : String(error)
      console.error('[dsh-doubao-gateway] 启动签到轮询异常:', startupDebug.lastError)
    }
  }
  const timer = setInterval(() => void tick(), 15000)
  if (typeof timer.unref === 'function') timer.unref()
  void tick()
  return () => {
    stopped = true
    startupDebug.started = false
    clearInterval(timer)
  }
}

/**
 * 核对余额：去上游真查一次（force 绕过网关缓存），然后**用快照时间戳验证这次查询确实生效**，
 * 并把"查询前 / 查询后"一起返回，前端据此显示「余额已核对：旧 → 新」。
 *
 * 判据（verified）：
 *   · 接口没报错（面板把"上游查询失败"也当 200 返回，结论在 snapshot/error 里，要单独看）
 *   · 拿到了 checked_at 时间戳
 *   · 时间戳比查询前新（或余额数字变了）——否则说明还走的是缓存，不算核对成功
 */
export async function refreshQuota(cfg, id) {
  let beforeState = null
  try {
    beforeState = await fetchState(cfg)
  } catch {
    beforeState = null
  }
  const before = beforeState && Array.isArray(beforeState.accounts)
    ? beforeState.accounts.find((a) => a.id === id) || null
    : null

  let raw = null
  let error = ''
  try {
    // 面板这个接口要解 JSON body（`{"force":true}` 才绕过缓存去上游重新查），
    // 不带 body 会直接 400「额度查询请求格式错误」。
    raw = await gatewayFetch(cfg, '/panel/api/providers/accounts/' + encodeURIComponent(id) + '/quota', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ force: true }),
    }, 120000)
  } catch (err) {
    error = err && err.message ? err.message : String(err)
  }
  if (!error && raw && raw.error) error = String(raw.error)

  let afterState = null
  try {
    afterState = await fetchState(cfg)
  } catch {
    afterState = null
  }
  const after = afterState && Array.isArray(afterState.accounts)
    ? afterState.accounts.find((a) => a.id === id) || null
    : null

  const snapshot = (raw && raw.snapshot) || null
  const checkedAt = String((raw && raw.checked_at) || (after && after.balanceAt) || '')
  const total = snapshot && Number.isFinite(Number(snapshot.total)) ? Number(snapshot.total) : null
  const used = snapshot && Number.isFinite(Number(snapshot.used)) ? Number(snapshot.used) : null
  const changed = !!(before && after && before.balance !== after.balance)
  const fresh = !!checkedAt && (!before || !before.balanceAt || checkedAt !== before.balanceAt)
  const verified = !error && !!after && !!checkedAt && (fresh || changed)

  return {
    ok: !error,
    verified,
    error,
    id,
    name: (after && after.name) || (before && before.name) || id,
    changed,
    checkedAt,
    before: before ? { balance: before.balance, balanceAt: before.balanceAt } : null,
    after: after
      ? { balance: after.balance, unit: after.balanceUnit || '', balanceAt: after.balanceAt, total, used, packages: after.packages }
      : null,
    warning: !error && !verified ? '网关返回了旧时间戳（可能仍在用缓存），没确认到新数据' : '',
  }
}

/**
 * 单号详情：把面板「账号详情抽屉」里的东西一次聚齐（状态 / 分组与优先级 / 额度与到期 /
 * 请求统计与成本 / 最近测活 / 签到 / 模型与不接的模型）。
 * 数据来源：providers 列表（单号全字段）+ usage（按账号聚合）+ config.schedule。
 */
export async function readAccountDetail(cfg, id) {
  const [providers, usage, config] = await Promise.all([
    gatewayFetch(cfg, '/panel/api/providers'),
    gatewayFetch(cfg, '/panel/api/usage').catch(() => null),
    gatewayFetch(cfg, '/panel/api/config').then((out) => (out && out.config) || null).catch(() => null),
  ])
  const raw = (providers && Array.isArray(providers.accounts) ? providers.accounts : []).find((a) => a && a.account_id === id)
  if (!raw) throw new Error('平台账号不存在：' + id)

  const snapshot = (raw.quota && raw.quota.snapshot) || null
  const packagesRaw = snapshot && Array.isArray(snapshot.packages) ? snapshot.packages : []
  const packages = packagesRaw.filter((p) => p && !p.hidden).map((p) => ({
    name: String(p.name || '额度包'),
    total: num(p.total),
    used: num(p.used),
    expiresAt: String(p.expires_at || p.ends_at || ''),
  }))
  const expiries = packages.map((p) => p.expiresAt).filter(Boolean).sort()
  const models = Array.isArray(raw.models) ? raw.models : []
  const usageRow = (usage && Array.isArray(usage.by_account) ? usage.by_account : []).find((row) => row && row.key === id) || null
  const requests = usageRow ? num(usageRow.requests) : null
  const errors = usageRow ? num(usageRow.errors) : null

  return {
    ok: true,
    id,
    name: String(raw.name || ''),
    /*
     * 登录身份（uid 指纹 / session 前缀）上游 HTTP 不返回，只能读盘拿。
     * 详情页要显示"这个号对应哪个豆包登录态"，所以在这里补一份 ——
     * 早期漏了这个键，面板上永远是"读不到身份"。
     */
    identity: (() => {
      try {
        const hit = readIdentities(cfg)[id]
        if (!hit) return null
        return {
          uidShort: String(hit.uidShort || ''),
          sessionPrefix: String(hit.sessionPrefix || ''),
          nameMatchesIdentity: !!hit.uidShort && String(raw.name || '').includes(hit.uidShort),
        }
      } catch {
        return null
      }
    })(),
    targets: Array.isArray(raw.targets) ? raw.targets.map(String) : [],
    target: Array.isArray(raw.targets) && raw.targets.length ? String(raw.targets[0]) : '',
    disabled: !!raw.disabled,
    manualDisabled: !!raw.manual_disabled,
    paused: !!raw.paused,
    inFlight: num(raw.in_flight) ?? 0,
    validated: !!raw.validated,
    coolUntil: raw.cool_until || '',
    error: raw.error || '',
    priority: num(raw.priority) ?? 0,
    groups: Array.isArray(raw.groups) ? raw.groups.map(String) : [],
    blockedModels: Array.isArray(raw.blocked_models) ? raw.blocked_models.map(String) : [],
    livenessModel: String(raw.liveness_model || ''),
    proxyId: String(raw.proxy_id || ''),
    modelCount: models.length,
    models: models.slice(0, 40).map((m) => ({
      id: String(m.id || ''),
      name: String(m.name || ''),
      tools: !!m.tools,
      contextWindow: num(m.context_window),
    })),
    quota: {
      unit: snapshot && snapshot.unit ? String(snapshot.unit) : '',
      balance: snapshot ? num(snapshot.balance) : null,
      total: snapshot ? num(snapshot.total) : null,
      used: snapshot ? num(snapshot.used) : null,
      fetchedAt: snapshot && snapshot.fetched_at ? String(snapshot.fetched_at) : '',
      packages,
      earliestExpiry: expiries.length ? expiries[0] : '',
      latestExpiry: expiries.length ? expiries[expiries.length - 1] : '',
    },
    sessionExpiresAt: raw.session_expires_at || '',
    lastSuccess: raw.last_success || '',
    lastLatencyMs: num(raw.last_latency_ms) ?? 0,
    lastTokensPerSecond: num(raw.last_tokens_per_second) ?? 0,
    lastLiveness: raw.last_liveness || null,
    checkin: raw.checkin || null,
    usage: usageRow
      ? {
        requests,
        errors,
        successes: requests !== null && errors !== null ? requests - errors : null,
        successRate: requests ? Math.round(((requests - (errors || 0)) / requests) * 1000) / 10 : null,
        promptTokens: num(usageRow.prompt_tokens),
        completionTokens: num(usageRow.completion_tokens),
        totalTokens: num(usageRow.total_tokens),
        unknownTokens: num(usageRow.unknown_tokens),
        credits: num(usageRow.credits),
        creditsPer1mTokens: num(usageRow.credits_per_1m_tokens),
        avgLatencyMs: num(usageRow.avg_latency_ms),
        avgTokensPerSecond: num(usageRow.avg_tokens_per_second),
        realm: String(usageRow.realm || ''),
      }
      : null,
    schedule: config ? { ...pickSchedule(config), providerCheckinEnabled: checkinTaskEnabled(cfg) } : null,
  }
}

/* ────────────────────────── 登录身份（uid_tt / session）与改名 ────────────────────────── */

/** providers.json 里每个号的登录身份缓存：{mtimeMs, map}。 */
let identityCache = { mtimeMs: 0, map: {} }

/**
 * 从网关数据文件里读出"这个号是哪个豆包登录态"：
 * credential.access_token 是一串 cookies JSON，里面的 uid_tt 是豆包按用户的指纹，
 * sessionid 前缀用来和 data/doubao-sessions/index.jsonl 的记录对上。
 * 这些字段网关的 /panel/api/providers 不返回，只能读盘。
 */
export function readIdentities(cfg) {
  const path = join(cfg.root, 'data', 'providers.json')
  let stat = null
  try {
    stat = statSync(path)
  } catch {
    return identityCache.map
  }
  if (stat.mtimeMs === identityCache.mtimeMs) return identityCache.map

  const map = {}
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    for (const account of (data && data.accounts) || []) {
      const id = String(account.account_id || '')
      if (!id) continue
      let cookies = []
      try {
        const raw = account && account.credential && account.credential.access_token
        cookies = raw ? JSON.parse(raw) : []
      } catch {
        cookies = []
      }
      const pick = (name) => {
        const hit = (Array.isArray(cookies) ? cookies : []).find((c) => c && c.name === name)
        return hit && hit.value ? String(hit.value) : ''
      }
      const uidTt = pick('uid_tt')
      const sessionId = pick('sessionid')
      map[id] = {
        name: String(account.name || ''),
        uidTt,
        uidShort: uidTt ? uidTt.slice(-6) : '',
        sessionPrefix: sessionId ? sessionId.slice(0, 8) : '',
        deviceId: String((account && account.credential && account.credential.device_id) || ''),
        bindingEpoch: String(account.binding_epoch || ''),
      }
    }
  } catch {
    /* 读不到就当没有身份信息 */
  }
  identityCache = { mtimeMs: stat.mtimeMs, map }
  return map
}

/** 读目录名列表：拿不到就返回空数组（改名的备份清理用，失败不影响主流程）。 */
function readdirSyncSafe(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** 把身份信息挂到账号快照上。 */
function attachIdentities(cfg, accounts) {
  let map = {}
  try {
    map = readIdentities(cfg)
  } catch {
    map = {}
  }
  return accounts.map((account) => {
    const identity = map[account.id]
    if (!identity) return account
    return {
      ...account,
      identity: {
        uidShort: identity.uidShort,
        sessionPrefix: identity.sessionPrefix,
        // 名称里是否已经带上登录身份（不带就等于"名字跟登录账号对不上"）
        nameMatchesIdentity: !!identity.uidShort && String(account.name || '').includes(identity.uidShort),
      },
    }
  })
}

/** 建议名：`豆包-<uid 后 6 位>`；拿不到身份就退化成原名。 */
export function suggestName(account, identity) {
  const uid = identity && identity.uidShort ? identity.uidShort : ''
  if (!uid) return String((account && account.name) || '豆包账号')
  const base = String((account && account.name) || '豆包账号').replace(/[-–—_ ]*[0-9a-f]{6}$/i, '').trim()
  return `${base || '豆包'}-${uid}`
}

/**
 * 改名：走网关自己的导出/导入通道（providers/accounts/{id} 的 Update 要求整份 credential，
 * 列表接口不返回凭证，所以只能这样拿）。改名前把 providers.json 备份一份，出问题能立刻还原。
 */
export async function renameAccount(cfg, id, name) {
  const wanted = String(name || '').trim()
  if (!wanted) throw new Error('名称不能为空')
  if (wanted.length > 40) throw new Error('名称太长（>40）')

  const backup = join(cfg.root, 'data', `providers.json.bak-rename-${Date.now()}`)
  try {
    copyFileSync(join(cfg.root, 'data', 'providers.json'), backup)
    // 只留最近 5 份改名备份，别越攒越多
    const dir = join(cfg.root, 'data')
    const olds = readdirSyncSafe(dir).filter((n) => n.startsWith('providers.json.bak-rename-')).sort()
    for (const name of olds.slice(0, Math.max(0, olds.length - 5))) {
      try {
        rmSync(join(dir, name), { force: true })
      } catch {
        /* 删不掉就留着 */
      }
    }
  } catch (error) {
    throw new Error('备份 providers.json 失败，已中止改名：' + (error && error.message ? error.message : String(error)))
  }

  const exported = await gatewayFetch(cfg, '/panel/api/providers/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: [id] }),
  }, 60000)
  const list = (exported && Array.isArray(exported.accounts)) ? exported.accounts : []
  if (!list.length) throw new Error('导出账号失败：网关没返回该账号的凭证（可能正在使用或被冻结）')

  const results = []
  for (const item of list) {
    const payload = { ...item, name: wanted }
    const out = await gatewayFetch(cfg, '/panel/api/providers/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }, 90000)
    results.push({ target: payload.target, accountId: out && out.account_id })
  }
  identityCache = { mtimeMs: 0, map: {} }
  return { ok: true, name: wanted, targets: results, backup: backup.replace(/\\/g, '/') }
}

/* ────────────────────────── 账号任务（对齐面板「账号任务」弹窗） ────────────────────────── */

/** 豆包 PC 的任务/智能体中心（面板那个「打开任务中心」按钮指向这里）。 */
export const DEFAULT_TASK_CENTER_URL = 'https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry'

function tasksCenterUrl(cfg) {
  try {
    const file = readJson(join(dshHome(), 'doubao-gateway.json')) || {}
    if (file.taskCenterUrl) return String(file.taskCenterUrl)
  } catch {
    /* 用默认值 */
  }
  return DEFAULT_TASK_CENTER_URL
}

const DAY_MS = 86400000
/** 北京时间自然日（和面板的 bjDay 一致）。 */
function bjDay(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10)
}

/** 汇总包判定：名字里带「（剩 N）」。同一到期日优先用它，避免明细+汇总重复相加。 */
function isAggregatePackage(name) {
  return /（剩\s*|\(剩\s*/.test(String(name || ''))
}

/** 额度到期：每个号只取最近到期的一批（对齐 web/src/lib/providerExpiry.ts）。 */
export function expiryOf(raw, now = Date.now()) {
  const snapshot = (raw && raw.quota && raw.quota.snapshot) || null
  const unit = (snapshot && snapshot.unit) || '额度'
  const byDay = new Map()
  for (const p of (snapshot && snapshot.packages) || []) {
    if (!p || p.unlimited) continue
    if (p.total == null || p.used == null) continue
    const total = Number(p.total)
    const used = Number(p.used)
    if (!Number.isFinite(total) || !Number.isFinite(used)) continue
    const remain = total - used
    if (!(remain > 0)) continue
    const atRaw = p.expires_at || p.ends_at
    const at = atRaw ? Date.parse(atRaw) : NaN
    if (!Number.isFinite(at) || at <= now) continue
    const date = bjDay(at)
    const bucket = byDay.get(date) || { normal: 0, aggregate: null, unit: p.unit || unit }
    if (isAggregatePackage(p.name)) bucket.aggregate = Math.max(bucket.aggregate || 0, remain)
    else bucket.normal += remain
    byDay.set(date, bucket)
  }
  let batches = [...byDay.entries()]
    .map(([date, bucket]) => ({ date, remain: bucket.aggregate != null ? bucket.aggregate : bucket.normal, unit: bucket.unit }))
    .filter((b) => b.remain > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (!batches.length && snapshot && snapshot.expires_at && Number(snapshot.balance) > 0) {
    const at = Date.parse(snapshot.expires_at)
    if (Number.isFinite(at) && at > now) batches = [{ date: bjDay(at), remain: Number(snapshot.balance), unit }]
  }
  if (!batches.length) return { date: null, days: null, remain: null, daily: null, unit }
  const batch = batches[0]
  const today = bjDay(now)
  const days = Math.max(0, Math.round((Date.parse(batch.date) - Date.parse(today)) / DAY_MS))
  return {
    date: batch.date,
    days,
    remain: batch.remain,
    daily: Math.ceil(batch.remain / Math.max(1, days)),
    unit: batch.unit || unit,
  }
}

/** 每日签到这一行：tone/label/note（对齐 ProviderTasksModal 的 checkinRow）。 */
export function checkinRowOf(raw) {
  const c = (raw && raw.checkin) || null
  if (!c) return { label: '未签', tone: 'default', note: '今天还没有签到', done: false }
  if (c.status === 'completed') {
    // 2026-12-06 起：上游的「活动累计上限」不再是停签理由，客户端每天照样能签，
    // 所以这里只做说明，done=false —— 09:00 / 21:00 两轮照常提交。
    return {
      label: '到上限·照排程提交',
      tone: 'default',
      note: (c.message || '上游报活动累计签到已达上限') + '；仍按 09:00 / 21:00 各提交一次，不再以「已满」跳过',
      done: false,
    }
  }
  if (c.status === 'confirmed' || c.checked_in_today) {
    return {
      label: '已签',
      tone: 'success',
      note: `连续 ${c.continuous_days != null ? c.continuous_days : 0} 天` + (c.last_checkin_date ? ` · ${c.last_checkin_date}` : ''),
      done: true,
    }
  }
  if (c.status === 'pending') return { label: '待确认', tone: 'warning', note: '回执已受理但未到账：当天不再重复提交，等下一轮整点', done: false }
  if (c.status === 'failed') return { label: '失败', tone: 'danger', note: c.message || '未知错误', done: false }
  return { label: '未签', tone: 'default', note: c.last_checkin_date ? `上次 ${c.last_checkin_date}` : '今天还没有签到', done: false }
}

/** 单号「账号任务」聚合：签到 / 额度到期 / 测活 / 保活 / 登录态。 */
export async function readTasks(cfg, id) {
  const providers = await gatewayFetch(cfg, '/panel/api/providers')
  const raw = (providers && Array.isArray(providers.accounts) ? providers.accounts : []).find((a) => a && a.account_id === id)
  if (!raw) throw new Error('平台账号不存在：' + id)

  const now = Date.now()
  const checkin = checkinRowOf(raw)
  const expiry = expiryOf(raw, now)
  const live = raw.last_liveness || null
  const sessionAt = raw.session_expires_at || ''
  const sessionMs = sessionAt ? Date.parse(sessionAt) : NaN
  const canCheckin = Array.isArray(raw.targets) && raw.targets.some((t) => String(t).startsWith('doubaowork:'))
  const targets = Array.isArray(raw.targets) ? raw.targets.map(String) : []

  return {
    ok: true,
    id,
    name: String(raw.name || ''),
    targets,
    canCheckin,
    rows: [
      canCheckin ? { key: 'checkin', task: '每日签到', status: checkin.label, tone: checkin.tone, note: checkin.note, done: checkin.done } : null,
      {
        key: 'quota',
        task: '额度到期',
        status: expiry.days != null ? (expiry.days === 0 ? '今天到期' : `${expiry.days} 天后到期`) : '无到期批次',
        tone: expiry.days != null && expiry.days < 3 ? 'warning' : 'default',
        note: expiry.days != null
          ? `${expiry.remain} ${expiry.unit} · 到期前日均需消耗 ${expiry.daily}`
          : '额度接口暂未返回到期批次',
        done: false,
      },
      {
        key: 'liveness',
        task: '测活',
        status: live ? (live.ok ? '正常' : '失败') : '未测活',
        tone: live ? (live.ok ? 'success' : 'danger') : 'default',
        note: live
          ? `${live.at || ''}` + (live.model ? ` · ${live.model}` : '') + (!live.ok && live.error ? ` · ${live.error}` : '')
          : '还没有测活记录',
        done: false,
      },
      {
        key: 'keepalive',
        task: '保活',
        status: '按需',
        tone: 'default',
        note: '刷新余额会顺带保持登录态；旅行巡检与活跃上报在任务中心批量执行。',
        done: false,
      },
      sessionAt
        ? {
          key: 'session',
          task: '登录态',
          status: Number.isFinite(sessionMs) && sessionMs <= now ? '已过期' : '有效',
          tone: Number.isFinite(sessionMs) && sessionMs <= now ? 'danger' : 'default',
          note: sessionAt,
          done: false,
        }
        : null,
    ].filter(Boolean),
    taskCenterUrl: tasksCenterUrl(cfg),
    panelTaskCenterUrl: cfg.baseUrl + '/panel/#/taskscenter',
    at: new Date().toISOString(),
  }
}

/* ────────────────────────── 审计日志（本插件做过的每个动作 + 出错原因） ────────────────────────── */

/** 审计日志落盘位置（jsonl，一行一条）。 */
function auditPath() {
  return join(dshHome(), 'doubao-gateway-audit.jsonl')
}

/** 记一条审计：动作、结果、错误都进同一个流水，方便"有错的地方"事后回看。 */
export function audit(action, info = {}) {
  const entry = {
    ts: new Date().toISOString(),
    channel: info.channel || 'action',
    level: info.level || (info.ok === false ? 'error' : 'info'),
    action: String(action || ''),
    target: info.target ? String(info.target) : '',
    message: info.message ? String(info.message) : '',
    error: info.error ? String(info.error) : '',
    detail: info.detail !== undefined ? info.detail : null,
  }
  try {
    const path = auditPath()
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, JSON.stringify(entry) + '\n', 'utf8')
    // 超过 5000 行就裁到最近 3000 行，别让文件无限长
    try {
      const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
      if (lines.length > 5000) writeFileSync(path, lines.slice(-3000).join('\n') + '\n', 'utf8')
    } catch {
      /* 裁剪失败不影响写入 */
    }
  } catch {
    /* 审计写不进去不能影响主流程 */
  }
  const label = `[dsh-doubao-gateway] ${action}${entry.target ? ' ' + entry.target : ''}`
  if (entry.level === 'error') console.error(label + '：' + (entry.error || entry.message))
  else if (entry.level === 'warn') console.warn(label + '：' + (entry.message || entry.error))
  else console.log(label + (entry.message ? '：' + entry.message : ''))
  return entry
}

export function readAudit(limit = 300) {
  try {
    const lines = readFileSync(auditPath(), 'utf8').split('\n').filter(Boolean)
    return lines.slice(-limit).map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    }).filter(Boolean)
  } catch {
    return []
  }
}

/**
 * 运行日志聚合：网关的 系统/任务 频道 + 模型调用（request_logs）+ 积分（credit_log）+ 本插件动作（audit）。
 * 统一成 {at, channel, level, text, meta}，前端只做展示与过滤。
 */
export async function readLogFeed(cfg, options = {}) {
  const lines = Math.min(Math.max(Number(options.lines) || 200, 20), 1000)
  const [gateway, requests, credits] = await Promise.all([
    gatewayFetch(cfg, `/panel/api/logs?lines=${lines}`).catch(() => null),
    gatewayFetch(cfg, `/panel/api/request_logs?limit=${Math.min(lines, 200)}`).catch(() => null),
    gatewayFetch(cfg, '/panel/api/credit_log?limit=50').catch(() => null),
  ])

  const out = []
  for (const row of (gateway && Array.isArray(gateway.entries) ? gateway.entries : [])) {
    const text = String(row.text || '')
    const isError = /失败|错误|error|Error|panic|fatal|拒绝|超时/.test(text)
    out.push({
      at: String(row.ts || ''),
      channel: row.ch === 'task' ? 'task' : 'sys',
      level: isError ? 'error' : 'info',
      text,
      meta: '',
    })
  }
  for (const row of (requests && Array.isArray(requests.entries) ? requests.entries : [])) {
    const ok = row.ok !== false && Number(row.status) < 400
    const parts = [
      row.account || row.account_id || '',
      row.model || '',
      Number.isFinite(Number(row.status)) ? `HTTP ${row.status}` : '',
      Number.isFinite(Number(row.duration_ms)) ? `${(Number(row.duration_ms) / 1000).toFixed(1)}s` : '',
      Number.isFinite(Number(row.ttfb_ms)) ? `首字 ${(Number(row.ttfb_ms) / 1000).toFixed(1)}s` : '',
      row.api_key ? `密钥 ${row.api_key}` : '',
      row.request_id || '',
      ok ? '' : (row.error || row.outcome || '失败'),
    ].filter(Boolean)
    out.push({
      at: String(row.time || ''),
      channel: 'model',
      level: ok ? 'info' : 'error',
      text: `${(row.path || '/v1/chat/completions')} → ${parts.join(' · ')}`,
      meta: '',
    })
  }
  for (const row of (credits && Array.isArray(credits.entries) ? credits.entries : [])) {
    out.push({
      at: String(row.t || ''),
      channel: 'credit',
      level: 'info',
      text: `${row.nickname || row.uid || ''} · ${row.source || 'earn'} +${row.credit != null ? row.credit : '?'}`,
      meta: '',
    })
  }
  for (const row of readAudit(lines)) {
    out.push({
      at: String(row.ts || ''),
      channel: row.channel || 'action',
      level: row.level || 'info',
      text: `${row.action}${row.target ? ' · ' + row.target : ''}${row.message ? ' · ' + row.message : ''}${row.error ? ' · 错误：' + row.error : ''}`,
      meta: '',
    })
  }

  const level = String(options.level || '')
  const channel = String(options.channel || '')
  const q = String(options.q || '').trim().toLowerCase()
  let rows = out
  if (channel) rows = rows.filter((r) => r.channel === channel)
  if (level === 'warn') rows = rows.filter((r) => r.level === 'warn' || r.level === 'error')
  else if (level === 'error') rows = rows.filter((r) => r.level === 'error')
  if (q) rows = rows.filter((r) => r.text.toLowerCase().includes(q))
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return { ok: true, at: new Date().toISOString(), total: out.length, entries: rows.slice(0, lines) }
}

/* ────────────────────────── 观测面 ────────────────────────── */

/** 观测面：用量、密钥条数、签到流水、最近日志。 */export async function readInsights(cfg) {
  const [providers, keys, credits, logs] = await Promise.all([
    gatewayFetch(cfg, '/panel/api/providers'),
    gatewayFetch(cfg, '/panel/api/keys').catch(() => null),
    gatewayFetch(cfg, '/panel/api/credit_log?limit=10').catch(() => null),
    gatewayFetch(cfg, '/panel/api/logs?lines=12').catch(() => null),
  ])
  const keyRows = (keys && Array.isArray(keys.keys)) ? keys.keys : []
  return {
    usage: (providers && providers.usage) || {},
    stickySessions: (providers && providers.sticky_sessions) || 0,
    keys: {
      count: keyRows.length,
      enabled: keyRows.filter((k) => k && k.enabled).length,
      lastUsedAt: keyRows.map((k) => k && k.last_used_at).filter(Boolean).sort().pop() || '',
      items: keyRows.slice(0, 5).map((k) => ({
        id: String(k.id || ''),
        name: String(k.name || ''),
        enabled: !!k.enabled,
        requests: k && k.used && Number.isFinite(Number(k.used.requests)) ? Number(k.used.requests) : null,
        expired: !!k.expired,
      })),
    },
    credits: {
      total: credits && Number.isFinite(Number(credits.total)) ? Number(credits.total) : null,
      entries: credits && Array.isArray(credits.entries) ? credits.entries.slice(0, 10).map((e) => ({
        at: String(e.t || ''),
        name: String(e.nickname || e.uid || ''),
        source: String(e.source || ''),
        credit: Number.isFinite(Number(e.credit)) ? Number(e.credit) : null,
      })) : [],
    },
    logs: logs && Array.isArray(logs.entries) ? logs.entries.slice(-12).map((e) => ({
      at: String(e.ts || ''),
      channel: String(e.ch || ''),
      text: String(e.text || ''),
    })) : [],
  }
}



function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 单个平台账号（豆包工作）→ 面板要用的扁平行。 */
export function shapeAccount(raw) {
  const quota = raw && raw.quota && raw.quota.snapshot ? raw.quota.snapshot : null
  const liveness = raw && raw.last_liveness ? raw.last_liveness : null
  const checkin = raw && raw.checkin ? raw.checkin : null
  const targets = Array.isArray(raw && raw.targets) ? raw.targets : []
  return {
    id: String((raw && raw.account_id) || ''),
    name: String((raw && raw.name) || '未命名账号'),
    target: targets.length ? String(targets[0]) : '',
    disabled: !!(raw && raw.disabled),
    paused: !!(raw && raw.paused),
    inFlight: num(raw && raw.in_flight) ?? 0,
    priority: num(raw && raw.priority) ?? 0,
    livenessModel: String((raw && raw.liveness_model) || ''),
    blockedModels: Array.isArray(raw && raw.blocked_models) ? raw.blocked_models.map(String) : [],
    groups: Array.isArray(raw && raw.groups) ? raw.groups.map(String) : [],
    balance: quota ? num(quota.balance) : null,
    balanceTotal: quota && num(quota.total) !== null && num(quota.total) > 0 ? num(quota.total) : null,
    balanceUnit: quota && quota.unit ? String(quota.unit) : '',
    balanceAt: quota && quota.fetched_at ? String(quota.fetched_at) : '',
    packages: quota && Array.isArray(quota.packages)
      ? quota.packages.filter((p) => p && !p.hidden).slice(0, 6).map((p) => ({
        name: String(p.name || ''),
        total: num(p.total),
        used: num(p.used),
        expiresAt: String(p.expires_at || p.ends_at || ''),
      }))
      : [],
    sessionExpiresAt: raw && raw.session_expires_at ? String(raw.session_expires_at) : '',
    liveness: liveness
      ? { ok: !!liveness.ok, at: String(liveness.at || ''), status: num(liveness.status), ttfbMs: num(liveness.ttfb_ms) }
      : null,
    checkin: checkin
      ? {
        date: String(checkin.date || ''),
        status: String(checkin.status || ''),
        reward: num(checkin.reward_amount),
        message: String(checkin.message || ''),
        /*
         * 上游给了三个"判断今天到底签没签"的键，早期只前面四个字段就丢掉了：
         *   - checked_in_today：今天是否已签（status=pending 时它是唯一可信的）；
         *   - last_checkin_date：上一次签到日期（看"断签几天了"要用）；
         *   - last_query_at：这份状态的查询时刻（判断新不新鲜）。
         */
        checkedInToday: !!checkin.checked_in_today,
        lastCheckinDate: String(checkin.last_checkin_date || ''),
        continuousDays: num(checkin.continuous_days),
        totalDays: num(checkin.total_days),
        lastQueryAt: String(checkin.last_query_at || ''),
        rewardType: String(checkin.reward_type || ''),
      }
      : null,
  }
}

/**
 * `providers.usage` 是**「账号 × 模型 × 密钥」的明细数组**，不是汇总对象 ——
 * 早期这里直接 `num(usage.requests)`，于是三个值恒为 null（数组上没有这些属性），
 * 面板的"累计请求"永远显示不出来。汇总必须自己加起来。
 *
 * 口径：
 *   - requests：明细行 requests 之和；
 *   - tokens：prompt + completion + unknown（未知也算——只是不知道谁花的）；
 *   - credits：只累加 `charge_known` 的行，否则会把"不知道扣了多少"算成 0 扣费。
 */
export function summarizeUsage(rows) {
  const list = Array.isArray(rows) ? rows : []
  if (!list.length) return { requests: null, tokens: null, credits: null }
  let requests = 0
  let tokens = 0
  let tokensKnown = false
  let credits = 0
  for (const row of list) {
    if (!row || typeof row !== 'object') continue
    const req = Number(row.requests)
    if (Number.isFinite(req)) requests += req
    const prompt = Number(row.prompt_tokens)
    const completion = Number(row.completion_tokens)
    const unknown = Number(row.unknown_tokens)
    const rowTokens = (Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0) + (Number.isFinite(unknown) ? unknown : 0)
    if (rowTokens > 0) { tokens += rowTokens; tokensKnown = true }
    const charge = Number(row.charge)
    if (row.charge_known && Number.isFinite(charge)) credits += charge
  }
  return { requests, tokens: tokensKnown ? tokens : null, credits }
}

/** overview + providers（+ config 里的排程）→ 客户端需要的一份快照。 */
export function summarize(cfg, overview, providers, config) {
  const accounts = Array.isArray(providers && providers.accounts) ? providers.accounts.map(shapeAccount) : []
  const usage = (providers && providers.usage) || {}
  return {
    ok: true,
    running: true,
    at: new Date().toISOString(),
    baseUrl: cfg.baseUrl,
    panelUrl: cfg.panelUrl,
    keySource: cfg.keySource || 'missing',
    schedule: config ? { ...pickSchedule(config), providerCheckinEnabled: checkinTaskEnabled(cfg) } : null,
    /** 豆包 PC 任务/智能体中心（面板「打开任务中心」指向这里）。 */
    taskCenterUrl: tasksCenterUrl(cfg),
    gateway: {
      version: String((overview && overview.version) || ''),
      routingOff: !!(overview && overview.routing_off),
      uptimeSec: num(overview && overview.uptime_sec),
      redisMode: String((overview && overview.redis_mode) || ''),
      healthy: num(overview && overview.healthy) ?? 0,
      total: num(overview && overview.total) ?? 0,
      cooling: num(overview && overview.cooling) ?? 0,
      disabled: num(overview && overview.disabled) ?? 0,
      stickySessions: num(overview && overview.sticky_sessions) ?? 0,
      proxyWarnings: (overview && overview.proxies && overview.proxies.warnings) || null,
    },
    usage: summarizeUsage(usage),
    accounts,
    startupCheckin: startupCheckinSnapshot(),
  }
}

/** 网关没在跑时给客户端的一份空快照（不是错误，别画成红框）。 */
function offlineState(cfg, reason) {
  return {
    ok: true,
    running: false,
    at: new Date().toISOString(),
    baseUrl: cfg.baseUrl,
    panelUrl: cfg.panelUrl,
    keySource: cfg.keySource || 'missing',
    message: reason || '网关未运行',
    gateway: null,
    taskCenterUrl: tasksCenterUrl(cfg),
    usage: { requests: null, tokens: null, credits: null },
    accounts: [],
    startupCheckin: startupCheckinSnapshot(),
  }
}

/** 拉一次完整状态（供路由与测试脚本共用）。 */
export async function fetchState(cfg) {
  const ready = await probeReady(cfg)
  if (!ready) return offlineState(cfg)
  const [overview, providers, configOut] = await Promise.all([
    gatewayFetch(cfg, '/panel/api/overview'),
    gatewayFetch(cfg, '/panel/api/providers'),
    gatewayFetch(cfg, '/panel/api/config').then((out) => (out && out.config) || null).catch(() => null),
  ])
  const state = summarize(cfg, overview, providers, configOut)
  state.accounts = attachIdentities(cfg, state.accounts)
  return state
}
/* ────────────────────────── HTTP 面 ────────────────────────── */

function corsHeaders(origin) {
  const headers = {
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '600',
  }
  if (origin) headers['access-control-allow-origin'] = origin
  return headers
}

/**
 * 只给自己人用：本机回环来源、Electron 的 file://（origin 为 null / file://），或没有 Origin 的本机调用。
 * 外部网页一律不回 CORS 头，读不到数据，也动不了网关进程。
 */
function originAllowed(origin) {
  if (!origin) return true
  if (origin === 'null' || origin === 'file://') return true
  try {
    const url = new URL(origin)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]' || url.hostname === '::1'
  } catch {
    return false
  }
}

function sendJson(res, status, payload, origin) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...corsHeaders(origin),
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 64 * 1024) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new Error('请求体不是 JSON'))
      }
    })
    req.on('error', reject)
  })
}

async function powerStatus(cfg) {
  const ready = await probeReady(cfg, 2500)
  const running = !!ready
  return {
    ok: true,
    running,
    at: new Date().toISOString(),
    baseUrl: cfg.baseUrl,
    basePort: new URL(cfg.baseUrl).port,
    exe: cfg.exe,
    root: cfg.root,
    stopMarker: existsSync(stopMarkerPath(cfg)),
    ready: ready || null,
  }
}

/** 客户端密钥行：需要明文时由 `/api/key {action:'reveal'}` 单独取，列表里一律遮起来。 */
function shapeKey(row, mask) {
  const used = (row && row.used) || {}
  const today = (row && row.today) || {}
  const secret = String((row && row.secret) || '')
  return {
    id: String((row && row.id) || ''),
    name: String((row && row.name) || ''),
    secret: mask ? (secret.length > 10 ? secret.slice(0, 6) + '…' + secret.slice(-4) : secret) : secret,
    secretMasked: !!mask,
    enabled: !!(row && row.enabled),
    expired: !!(row && row.expired),
    createdAt: String((row && row.created_at) || ''),
    lastUsedAt: String((row && row.last_used_at) || ''),
    day: String((row && row.day) || ''),
    used: { requests: num(used.requests), tokens: num(used.tokens), credits: num(used.credits) },
    today: { requests: num(today.requests), tokens: num(today.tokens), credits: num(today.credits) },
    dailyLimit: (row && row.daily_limit) || {},
    totalLimit: (row && row.total_limit) || {},
    allowedTargets: Array.isArray(row && row.allowed_targets) ? row.allowed_targets.map(String) : [],
    defaultTarget: String((row && row.default_target) || ''),
  }
}

/**
 * config 脱敏：这一份配置里有 `api_key`、上游凭据、代理账号密码。
 * 面板只想显示"配了什么"，所以只保留结构，任何名字像密钥的键一律打码。
 * 判定按**键名**而不是按值形状：`******` 这种值本身也能被误判成普通字符串。
 */
function redactConfig(input, depth) {
  const level = depth || 0
  if (level > 8) return '…'
  if (Array.isArray(input)) return input.slice(0, 50).map((item) => redactConfig(item, level + 1))
  if (!input || typeof input !== 'object') return input
  const out = {}
  for (const [key, value] of Object.entries(input)) {
    if (/api_?key|apikey|secret|token|password|passwd|authorization|cookie|credential/i.test(key)) {
      const text = typeof value === 'string' ? value : JSON.stringify(value)
      out[key] = text ? '<已脱敏 ' + Math.max(0, text.length) + ' 字符>' : ''
      continue
    }
    out[key] = redactConfig(value, level + 1)
  }
  return out
}

/**
 * 对话测试用哪把密钥。
 *
 * `/panel/api/*`（面板、管理面）认的是管理密钥 `api_key`；但 `/v1/chat/completions`
 * 只认**客户端密钥**（`sk-…`）—— 实测同一台网关，admin key 打 /v1 直接 401，
 * 客户端密钥 200。所以这里必须去 keys 列表里挑一把可用的，不能图省事复用 cfg.apiKey。
 */
async function resolveClientKey(cfg) {
  const out = await gatewayFetch(cfg, '/panel/api/keys')
  const rows = Array.isArray(out && out.keys) ? out.keys : []
  const usable = rows.find((row) => row && row.enabled && !row.expired && String(row.secret || ''))
  if (!usable) {
    throw new Error('网关里没有可用的客户端密钥：到完整面板的「密钥」页新建一把（对话测试用的是客户端密钥，不是管理密钥）')
  }
  return { id: String(usable.id || ''), name: String(usable.name || ''), secret: String(usable.secret) }
}

/**
 * 真正干活的分发：pathname 是相对本插件的路径（如 `/api/power`）。
 * 宿主 webServer 路由与 7866 兜底端口共用这一份。
 */
export async function dispatch(req, res, pathname, origin) {
  const cfg = resolveGatewayConfig()

  try {
    if (pathname === '/api/power' && req.method === 'GET') {
      sendJson(res, 200, await powerStatus(cfg), origin)
      return
    }

    if (pathname === '/api/power' && req.method === 'POST') {
      const body = await readBody(req)
      const action = String(body.action || '')
      let result
      if (action === 'start') result = await startGateway(cfg)
      else if (action === 'stop') result = await stopGateway(cfg)
      else if (action === 'restart') result = await restartGateway(cfg)
      else throw new Error('未知动作：' + (action || '(空)'))
      audit(`网关${action === 'start' ? '启动' : action === 'stop' ? '关闭' : '重启'}`, {
        ok: result.ok !== false,
        target: cfg.baseUrl,
        message: result.message || '',
        error: result.error || '',
        detail: { readyMs: result.readyMs, forced: result.forced },
      })
      let state = null
      try {
        state = await fetchState(cfg)
      } catch (error) {
        state = { ok: true, running: false, accounts: [], gateway: null, baseUrl: cfg.baseUrl, panelUrl: cfg.panelUrl, message: error.message }
      }
      sendJson(res, 200, { ...result, action, power: await powerStatus(cfg), state }, origin)
      return
    }

    if (pathname === '/api/state' && req.method === 'GET') {
      if (!cfg.apiKey) throw new Error('没找到网关密钥：在 $DSH_HOME/doubao-gateway.json 里写 apiKey，或指向网关 config.json')
      sendJson(res, 200, await fetchState(cfg), origin)
      return
    }

    if (pathname === '/api/routing' && req.method === 'POST') {
      const body = await readBody(req)
      const off = !!body.off
      await gatewayFetch(cfg, off ? '/panel/api/routing/off' : '/panel/api/routing/on', { method: 'POST' })
      audit(off ? '关闭路由' : '开启路由', { ok: true, target: cfg.baseUrl, message: off ? '/v1 与 /mcp 不再对外' : '恢复对外服务' })
      sendJson(res, 200, await fetchState(cfg), origin)
      return
    }

    if (pathname === '/api/logs' && req.method === 'GET') {
      const url2 = new URL(String(req.url || '/'), 'http://127.0.0.1')
      sendJson(res, 200, await readLogFeed(cfg, {
        lines: url2.searchParams.get('lines'),
        level: url2.searchParams.get('level'),
        channel: url2.searchParams.get('channel'),
        q: url2.searchParams.get('q'),
      }), origin)
      return
    }

    if (pathname === '/api/quota' && req.method === 'POST') {
      const body = await readBody(req)
      const id = String(body.id || '')
      if (!id) throw new Error('缺 id')
      const quota = await refreshQuota(cfg, id)
      audit('核对余额', {
        ok: quota.ok !== false && quota.verified !== false,
        target: quota.name || id,
        message: quota.ok
          ? `${quota.changed ? `${quota.before && quota.before.balance} → ${quota.after && quota.after.balance}` : `${quota.after && quota.after.balance}（未变化）`} ${quota.after && quota.after.unit || ''}`.trim()
          : '',
        error: quota.error || '',
        level: quota.ok === false ? 'error' : quota.verified ? 'info' : 'warn',
        detail: { changed: quota.changed, verified: quota.verified, warning: quota.warning },
      })
      sendJson(res, 200, quota, origin)
      return
    }

    if (pathname === '/api/checkin-ledger' && req.method === 'GET') {
      const ledger = readCheckinLedger(cfg)
      sendJson(res, 200, { ok: true, date: bjDay(Date.now()), paths: ledgerPaths(cfg), ledger }, origin)
      return
    }

    if (pathname === '/api/checkin-verify' && (req.method === 'GET' || req.method === 'POST')) {
      // refresh=0 时用账本基线做判断、不逐号强刷额度（面板轮询用，省上游查询）。
      const url = new URL(req.url, 'http://127.0.0.1')
      const body = req.method === 'POST' ? await readBody(req).catch(() => null) : null
      const refresh = String((body && body.refresh) ?? url.searchParams.get('refresh') ?? '1') !== '0'
      const report = await verifyCheckin(cfg, { refresh })
      audit('签到核验', {
        ok: report.summary.failed === 0,
        level: report.summary.failed ? 'error' : report.summary.confirming ? 'warn' : 'info',
        message: `${report.date} 到账 ${report.summary.settled}/${report.summary.total} · 回执成立 ${report.summary.signed} · 到上限 ${report.summary.capReached} · 确认中 ${report.summary.confirming} · 待提交 ${report.summary.pendingSubmit} · 失败 ${report.summary.failed}`,
        detail: { summary: report.summary, refresh },
      })
      sendJson(res, 200, report, origin)
      return
    }

    if (pathname === '/api/checkin' && req.method === 'POST') {
      const body = await readBody(req)
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
      const result = await runCheckin(cfg, ids, { claim: body.claim !== false, force: body.force === true })
      for (const row of result.rows || []) {
        audit('签到', {
          ok: row.ok !== false,
          target: row.name || row.id,
          message: row.ok ? (row.evidence || row.message || '') : '',
          error: row.error || '',
          level: row.ok === false ? 'error' : row.verdict === 'CONFIRMING' ? 'warn' : 'info',
          detail: { submitted: row.submitted, verdict: row.verdict, basis: row.basis, attempts: row.attempt, continuousDays: row.continuousDays, reward: row.reward },
        })
      }
      let state = null
      try {
        state = await fetchState(cfg)
      } catch {
        state = null
      }
      audit(`签到汇总（${(ids.length ? '单号' : '全部') + result.summary.total} 个）`, {
        ok: result.summary.failed === 0,
        channel: 'action',
        level: result.summary.failed ? 'error' : result.summary.unsettled ? 'warn' : 'info',
        message: `本轮提交 ${result.summary.submitted} 次 · 到账 ${result.summary.settled}/${result.summary.total} · 回执成立 ${result.summary.signed} · 到上限 ${result.summary.completed} · 确认中 ${result.summary.pending} · 失败 ${result.summary.failed}`,
      })
      sendJson(res, 200, { ok: true, ...result, state }, origin)
      return
    }

    if (pathname === '/api/liveness' && req.method === 'POST') {
      const body = await readBody(req)
      const id = String(body.id || '')
      if (!id) throw new Error('缺 id')
      const result = await runLiveness(cfg, id, body.model)
      audit('测活', {
        ok: result.ok === true,
        target: id,
        message: result.ok ? `${result.model} · HTTP ${result.status} · ${result.ttfbMs ? (result.ttfbMs / 1000).toFixed(1) + 's' : ''}`.trim() : '',
        error: result.ok ? '' : (result.error || '测活失败'),
      })
      let state = null
      try {
        state = await fetchState(cfg)
      } catch {
        state = null
      }
      sendJson(res, 200, { ok: result.ok, result, state, error: result.ok ? undefined : result.error }, origin)
      return
    }

    if (pathname === '/api/tasks' && req.method === 'POST') {
      const body = await readBody(req)
      const id = String(body.id || '')
      if (!id) throw new Error('缺 id')
      sendJson(res, 200, await readTasks(cfg, id), origin)
      return
    }

    if (pathname === '/api/rename' && req.method === 'POST') {
      const body = await readBody(req)
      const id = String(body.id || '')
      if (!id) throw new Error('缺 id')
      const result = await renameAccount(cfg, id, body.name)
      audit('改名', {
        ok: result.ok !== false,
        target: result.name || id,
        message: result.ok ? `已改为「${result.name}」（备份 ${result.backup}）` : '',
        error: result.error || '',
        detail: { id, targets: result.targets },
      })
      let state = null
      try {
        state = await fetchState(cfg)
      } catch {
        state = null
      }
      sendJson(res, 200, { ...result, state }, origin)
      return
    }

    if (pathname === '/api/detail' && req.method === 'POST') {
      const body = await readBody(req)
      const id = String(body.id || '')
      if (!id) throw new Error('缺 id')
      sendJson(res, 200, await readAccountDetail(cfg, id), origin)
      return
    }

    if (pathname === '/api/account' && req.method === 'POST') {
      const body = await readBody(req)
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : (body.id ? [String(body.id)] : [])
      const action = String(body.action || '')
      if (!ids.length) throw new Error('缺 id')
      if (!['disable', 'revive', 'pause', 'resume', 'priority', 'join_group', 'leave_group', 'block_models', 'unblock_models'].includes(action)) {
        throw new Error('不支持的账号动作：' + action)
      }
      const payload = { ids, action }
      if (body.group) payload.group = String(body.group)
      if (body.priority != null) payload.priority = Number(body.priority)
      if (Array.isArray(body.models)) payload.models = body.models.map(String)
      const out = await changeAccount(cfg, ids, action, payload)
      audit(`账号动作 ${action}`, {
        ok: !!(out && out.ok) || (out && Array.isArray(out.failed) && out.failed.length === 0),
        target: ids.join(','),
        message: (out && Array.isArray(out.results) ? out.results.map((r) => `${r.id}:${r.ok ? 'ok' : r.error}`).join(' , ') : '') || '',
        error: (out && Array.isArray(out.failed) ? out.failed.map((f) => `${f.uid}:${f.error}`).join(' , ') : ''),
        detail: { action, ids, group: payload.group, priority: payload.priority, models: payload.models },
      })
      let state = null
      try {
        state = await fetchState(cfg)
      } catch {
        state = null
      }
      sendJson(res, 200, { ok: !!(out && out.ok) || (out && out.failed && out.failed.length === 0), result: out, state }, origin)
      return
    }

    if (pathname === '/api/startup' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, state: startupCheckinSnapshot() }, origin)
      return
    }

    if (pathname === '/api/startup' && req.method === 'POST') {
      const body = await readBody(req)
      const record = await runStartupCheckin(cfg, body.reason ? String(body.reason) : 'manual', { force: body.force !== false })
      let state = null
      try {
        state = await fetchState(cfg)
      } catch {
        state = null
      }
      sendJson(res, 200, { ok: true, ...record, state }, origin)
      return
    }

    if (pathname === '/api/schedule' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, ...(await readSchedule(cfg)) }, origin)
      return
    }

    if (pathname === '/api/schedule' && req.method === 'POST') {
      const body = await readBody(req)
      const out = await saveSchedule(cfg, body)
      audit('保存签到排程', {
        ok: !!(out && out.ok),
        target: 'schedule',
        message: JSON.stringify(out && out.schedule ? out.schedule : {}),
        error: out && out.error ? String(out.error) : '',
        detail: { patch: body, restartRequired: out && out.restartRequired },
      })
      let state = null
      try {
        state = await fetchState(cfg)
      } catch {
        state = null
      }
      sendJson(res, 200, { ok: !!(out && out.ok), restartRequired: out.restartRequired, schedule: out.schedule, state }, origin)
      return
    }

    if (pathname === '/api/ops' && req.method === 'POST') {
      const body = await readBody(req)
      const action = String(body.action || '')
      const result = await runOps(cfg, action)
      for (const row of result.rows || []) {
        audit(`巡检 ${action}`, {
          ok: row.ok !== false,
          target: row.name || row.id,
          message: row.ok ? (row.message || '') : '',
          error: row.ok === false ? (row.message || '') : '',
          level: row.ok === false ? 'error' : 'info',
        })
      }
      let state = null
      try {
        state = await fetchState(cfg)
      } catch {
        state = null
      }
      sendJson(res, 200, { ok: true, ...result, state }, origin)
      return
    }

    if (pathname === '/api/insights' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, ...(await readInsights(cfg)) }, origin)
      return
    }

    /* ── 只读透传（面板重写新增：上游都是 200 可直接读，宿主只做一层整形） ── */

    if (pathname === '/api/usage' && req.method === 'GET') {
      const url2 = new URL(String(req.url || '/'), 'http://127.0.0.1')
      const qs = new URLSearchParams()
      // from/to 是 RFC3339 或日期，hours 是"最近 N 小时"；三个都由上游自己校验。
      for (const key of ['from', 'to', 'hours']) {
        const value = url2.searchParams.get(key)
        if (value) qs.set(key, value)
      }
      const target = '/panel/api/usage' + (String(qs).length ? '?' + String(qs) : '')
      sendJson(res, 200, { ok: true, ...(await gatewayFetch(cfg, target, {}, 30000)) }, origin)
      return
    }

    if (pathname === '/api/models' && req.method === 'GET') {
      const body = await gatewayFetch(cfg, '/panel/api/models')
      const models = Array.isArray(body && body.models) ? body.models : []
      sendJson(res, 200, {
        ok: true,
        count: models.length,
        warnings: (body && body.warnings) || [],
        models,
      }, origin)
      return
    }

    if (pathname === '/api/keys' && req.method === 'GET') {
      const body = await gatewayFetch(cfg, '/panel/api/keys')
      const rows = Array.isArray(body && body.keys) ? body.keys : []
      sendJson(res, 200, {
        ok: true,
        required: !!(body && body.required),
        adminKeySet: !!(body && body.admin_key_set),
        // 密钥明文不进页面：要全文得单独调 /api/key {action:'reveal'}（见下）。
        keys: rows.map((row) => shapeKey(row, true)),
      }, origin)
      return
    }

    if (pathname === '/api/key' && req.method === 'POST') {
      const body = await readBody(req)
      const id = String(body.id || '')
      const action = String(body.action || 'reveal')
      if (!id) throw new Error('缺 id')
      const out = await gatewayFetch(cfg, '/panel/api/keys')
      const rows = Array.isArray(out && out.keys) ? out.keys : []
      const hit = rows.find((row) => row && String(row.id || '') === id)
      if (!hit) throw new Error('找不到这条密钥：' + id)
      if (action === 'reveal') {
        audit('查看密钥明文', { ok: true, target: id, message: String(hit.name || '') })
        sendJson(res, 200, { ok: true, id, name: String(hit.name || ''), secret: String(hit.secret || '') }, origin)
        return
      }
      throw new Error('不支持的密钥动作：' + action)
    }

    if (pathname === '/api/requests' && req.method === 'GET') {
      const url2 = new URL(String(req.url || '/'), 'http://127.0.0.1')
      const limit = Math.max(1, Math.min(500, Number(url2.searchParams.get('limit')) || 60))
      const [logs, metrics] = await Promise.all([
        gatewayFetch(cfg, '/panel/api/request_logs?limit=' + limit).catch((error) => ({ error: error.message })),
        gatewayFetch(cfg, '/panel/api/request_metrics').catch(() => null),
      ])
      sendJson(res, 200, {
        ok: true,
        limit,
        entries: Array.isArray(logs && logs.entries) ? logs.entries : [],
        metrics: (metrics && {
          startedAt: metrics.started_at || '',
          completed: num(metrics.completed),
          inFlight: num(metrics.in_flight),
          succeeded: num(metrics.succeeded),
          failed: num(metrics.failed),
          successRate: num(metrics.success_rate),
          avgDurationMs: num(metrics.avg_duration_ms),
          recent: Array.isArray(metrics.recent) ? metrics.recent.slice(-60) : [],
        }) || null,
        error: logs && logs.error ? String(logs.error) : '',
      }, origin)
      return
    }

    if (pathname === '/api/credits' && req.method === 'GET') {
      const url2 = new URL(String(req.url || '/'), 'http://127.0.0.1')
      const limit = Math.max(1, Math.min(500, Number(url2.searchParams.get('limit')) || 50))
      const body = await gatewayFetch(cfg, '/panel/api/credit_log?limit=' + limit)
      sendJson(res, 200, {
        ok: true,
        total: num(body && body.total),
        count: num(body && body.count),
        entries: Array.isArray(body && body.entries) ? body.entries : [],
        bySource: Array.isArray(body && body.by_source) ? body.by_source : [],
        byAccount: Array.isArray(body && body.by_account) ? body.by_account : [],
      }, origin)
      return
    }

    if (pathname === '/api/config' && req.method === 'GET') {
      const body = await gatewayFetch(cfg, '/panel/api/config')
      sendJson(res, 200, {
        ok: true,
        // 整份 config 里带 api_key / 上游 cookies，页面只能看"结构"，不能拿到密钥。
        config: redactConfig((body && body.config) || {}),
        schedule: { ...pickSchedule((body && body.config) || {}), providerCheckinEnabled: checkinTaskEnabled(cfg) },
      }, origin)
      return
    }

    if (pathname === '/api/chat' && req.method === 'POST') {
      const body = await readBody(req)
      const messages = Array.isArray(body.messages)
        ? body.messages
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'system'))
          .slice(-20)
          .map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 8000) }))
        : []
      if (!messages.length) throw new Error('缺 messages')
      const model = String(body.model || 'doubaowork:cn:auto')
      const payload = { model, messages, stream: false, max_tokens: Math.max(1, Math.min(8192, Number(body.maxTokens) || 512)) }
      if (Number.isFinite(Number(body.temperature)) && body.temperature !== '') {
        payload.temperature = Math.max(0, Math.min(2, Number(body.temperature)))
      }
      const key = await resolveClientKey(cfg)
      const started = Date.now()
      const response = await fetch(cfg.baseUrl + '/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + key.secret, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(120000),
      })
      const text = await response.text()
      let parsed = null
      try {
        parsed = text ? JSON.parse(text) : null
      } catch {
        parsed = null
      }
      const ms = Date.now() - started
      if (!response.ok) {
        audit('对话测试', { ok: false, target: model, error: `HTTP ${response.status}`, detail: { body: text.slice(0, 300) } })
        throw new Error(`上游 HTTP ${response.status}` + (text ? '：' + text.slice(0, 300) : ''))
      }
      const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null
      const reply = choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content : ''
      audit('对话测试', {
        ok: !!reply,
        target: model,
        message: `${ms} ms · ${reply.length} 字符 · key ${key.name || key.id || '?'}`,
        level: reply ? 'info' : 'warn',
        detail: { usage: parsed && parsed.usage, finishReason: choice && choice.finish_reason },
      })
      sendJson(res, 200, {
        ok: true,
        model: (parsed && parsed.model) || model,
        text: reply,
        finishReason: (choice && choice.finish_reason) || '',
        usage: (parsed && parsed.usage) || null,
        ms,
        keyName: key.name,
        keyId: key.id,
      }, origin)
      return
    }

    sendJson(res, 404, { ok: false, error: 'unknown endpoint: ' + pathname }, origin)
  } catch (error) {
    // 任何没被上面接住的错误都留痕：这就是"有出错的地方要记录下来"的兜底。
    audit(`接口出错 ${req.method} ${pathname}`, {
      ok: false,
      level: 'error',
      target: pathname,
      error: error && error.message ? error.message : String(error),
      detail: { method: req.method },
    })
    sendJson(res, 200, { ok: false, error: error && error.message ? error.message : String(error), baseUrl: cfg.baseUrl }, origin)
  }
}

/** 7866 兜底端口的入口：自己带来源围栏与 CORS。 */
async function handleStandalone(req, res) {
  const origin = String(req.headers.origin || '')
  if (!originAllowed(origin)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('forbidden origin')
    return
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(origin))
    res.end()
    return
  }
  const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
  await dispatch(req, res, url.pathname, origin)
}

/** 宿主 webServer 路由的入口：同源（或 Electron 桥接），只放行回环来源。 */
async function handleWebRoute(req, res) {
  const remote = String((req.socket && (req.socket.remoteAddress || req.socket.address && req.socket.address().address)) || '')
  const loopback = !remote || remote === '::1' || remote === '127.0.0.1' || remote.endsWith('::ffff:127.0.0.1')
  if (!loopback) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('loopback only')
    return
  }
  const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
  const pathname = url.pathname.startsWith(ROUTE_PREFIX) ? url.pathname.slice(ROUTE_PREFIX.length) || '/' : url.pathname
  await dispatch(req, res, pathname, '')
}

/* ══════════════════════ 面板反代（DSH 里 iframe 用的那套） ══════════════════════
 *
 * 为什么必须反代：网关自己的面板发 `X-Frame-Options: DENY` + CSP `frame-ancestors 'none'`，
 * 直接 iframe 会被浏览器拒绝。反代做四件事：
 *   1. 剥掉这两个头（连同 Location 里的端口一起改写，别把 iframe 顶去被 DENY 的源）；
 *   2. 浏览器没带 Authorization 时补 `Bearer <api_key>`（密钥只在本机进程里，不进页面）；
 *   3. 去掉 accept-encoding（要动响应体时不用先解压）；
 *   4. 升级请求（WebSocket）原样穿过去。
 *
 * 为什么单独一个端口而不是挂在 DSH 的路径前缀下：面板前端用绝对路径（`/panel/*`、
 * `/panel/api/*`），挂在 `/doubao-gateway/panel` 前缀下会 404；独立端口让"根就是面板的根"。
 * 7866 已经给插件自己的 JSON API 用了，所以反代用 7867。
 */
const PANEL_PROXY_HOST = '127.0.0.1'
const PANEL_PROXY_PORT = Number(process.env.DOUBAO_PANEL_PROXY_PORT || 7867)
/** 控制接口：反代端口上是 `/__gateway/*`，DSH 同源上是 `/__doubaogw/*`。 */
const PANEL_CONTROL_PREFIX = '/__gateway'
const PANEL_SAME_ORIGIN_PREFIX = '/__doubaogw'

let panelProxyServer = null
let panelProxyError = ''
let panelProxyRetryTimer = null
let panelProxyRetryDelay = 3000
let panelProxyStopped = false
let controlBusy = null

function upstreamPanelPort(cfg) {
  try {
    return Number(new URL(cfg.baseUrl).port) || 7865
  } catch {
    return 7865
  }
}

function upstreamPanelHeaders(cfg, req) {
  const port = upstreamPanelPort(cfg)
  const headers = Object.assign({}, req.headers)
  headers.host = `${PANEL_PROXY_HOST}:${port}`
  headers.origin = `http://${PANEL_PROXY_HOST}:${port}`
  headers.referer = `http://${PANEL_PROXY_HOST}:${port}/`
  delete headers['accept-encoding']
  if (!headers.authorization && cfg.apiKey) headers.authorization = 'Bearer ' + cfg.apiKey
  return headers
}

/** 剥框禁 + 改写 Location 端口：只改"会让我们打不开"的那几个头。 */
function scrubPanelHeaders(headers, cfg) {
  const upPort = upstreamPanelPort(cfg)
  const out = {}
  for (const [key, value] of Object.entries(headers)) {
    if (key === 'x-frame-options') continue
    if (key === 'content-security-policy') {
      const csp = String(value)
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part && !/^frame-ancestors\b/i.test(part))
        .join('; ')
      if (csp) out[key] = csp
      continue
    }
    if (key === 'location') {
      out[key] = String(value).replace(new RegExp(`:${upPort}\\b`, 'g'), `:${PANEL_PROXY_PORT}`)
      continue
    }
    out[key] = value
  }
  return out
}

/**
 * 嵌进 DSH 设置页时补的一点样式。
 *
 * 面板自己的断点是 `lg:`（视口 ≥1024px 才显示左侧栏），而设置页的内容区一般只有 900 上下，
 * 于是嵌进来会变成"汉堡菜单 + 无侧栏"的手机版 —— 面板还是那个面板，但一眼不像工作台。
 * 这里在 ≥860px 时把侧栏固定显示、隐藏汉堡按钮：桌面版观感回来了，真窄（<860）仍走抽屉。
 */
const PANEL_EMBED_CSS = `
@media (min-width: 860px) {
  .wb-sidebar { display: flex !important; }
  header button[aria-label="打开菜单"] { display: none !important; }
}
`

/** 把补丁样式塞进面板 HTML 的 </head> 前（只对 text/html 做）。 */
function injectEmbedCss(html) {
  const tag = '<style data-dsh-embed>' + PANEL_EMBED_CSS + '</style>'
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, tag + '</head>')
  return tag + html
}

function panelProxyHandler(req, res) {
  const cfg = resolveGatewayConfig()
  const upPort = upstreamPanelPort(cfg)
  const up = http.request(
    { host: PANEL_PROXY_HOST, port: upPort, method: req.method, path: req.url, headers: upstreamPanelHeaders(cfg, req) },
    (upstreamRes) => {
      const headers = scrubPanelHeaders(upstreamRes.headers, cfg)
      const type = String(upstreamRes.headers['content-type'] || '')
      if (type.includes('text/html')) {
        // HTML 很小（1~2 KB），整段读完注入再发；其余（JS/CSS/SSE/下载）继续走 pipe。
        const chunks = []
        upstreamRes.on('data', (chunk) => chunks.push(chunk))
        upstreamRes.on('end', () => {
          const body = Buffer.from(injectEmbedCss(Buffer.concat(chunks).toString('utf8')), 'utf8')
          delete headers['content-length']
          headers['content-length'] = String(body.length)
          res.writeHead(upstreamRes.statusCode || 200, headers)
          res.end(body)
        })
        upstreamRes.on('error', () => { try { res.destroy() } catch { /* ignore */ } })
        return
      }
      res.writeHead(upstreamRes.statusCode || 502, headers)
      upstreamRes.pipe(res) // SSE / 下载都是流，直接 pipe，不缓冲
    },
  )
  up.on('error', (error) => {
    if (res.headersSent) {
      res.destroy()
      return
    }
    res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({
      error: `豆包网关面板 ${PANEL_PROXY_HOST}:${upPort} 不可达：${(error && error.message) || error}`,
      gatewayDown: true,
    }))
  })
  req.on('error', () => up.destroy())
  req.pipe(up)
}

/** WebSocket 升级：把请求行与头手工写上去，之后双向 pipe。 */
function panelProxyUpgrade(req, clientSocket, head) {
  const cfg = resolveGatewayConfig()
  const headers = upstreamPanelHeaders(cfg, req)
  const lines = [`${req.method} ${req.url} HTTP/1.1`]
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    lines.push(`${key}: ${Array.isArray(value) ? value.join(', ') : value}`)
  }
  const upstream = net.connect(upstreamPanelPort(cfg), PANEL_PROXY_HOST, () => {
    upstream.write(Buffer.from(lines.join('\r\n') + '\r\n\r\n', 'utf8'))
    if (head && head.length) upstream.write(head)
    upstream.pipe(clientSocket)
    clientSocket.pipe(upstream)
  })
  const fail = () => {
    try { upstream.destroy() } catch { /* ignore */ }
    try { clientSocket.destroy() } catch { /* ignore */ }
  }
  upstream.on('error', fail)
  clientSocket.on('error', fail)
}

/** 网关进程列表：控制卡要显示 pid，restart 也靠它判断"是不是真的换了进程"。 */
async function listGatewayPids(cfg) {
  const base = String(cfg.exe || 'wb2api-panel.exe').split(/[\\/]/).pop().replace(/\.exe$/i, '')
  const out = await new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `Get-Process -Name '${base}' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }`],
    { windowsHide: true, timeout: 8000 }, (error, stdout) => resolve(error ? '' : String(stdout || '')))
  })
  return out.split(/\r?\n/).map((line) => Number(line.trim())).filter((n) => Number.isFinite(n) && n > 0)
}

/** 控制接口的快照：服务状态 + 进程 + 反代端口状态。 */
export async function panelStatus() {
  const cfg = resolveGatewayConfig()
  const [power, pids] = await Promise.all([
    powerStatus(cfg).catch((error) => ({ ok: false, running: false, error: error.message })),
    listGatewayPids(cfg).catch(() => []),
  ])
  let overview = null
  let providers = null
  if (power.running) {
    /*
     * overview.total 在豆包网关恒为 0（它统计的是 WorkBuddy 那条 pool，provider 账号不算），
     * 控制卡上显示"0 个账号"会让人以为号丢了 —— 所以账号数取 providers 的真实条数。
     */
    try {
      overview = await gatewayFetch(cfg, '/panel/api/overview', {}, 4000)
    } catch {
      overview = null
    }
    try {
      providers = await gatewayFetch(cfg, '/panel/api/providers', {}, 6000)
    } catch {
      providers = null
    }
  }
  const providerAccounts = providers && Array.isArray(providers.accounts) ? providers.accounts.length : null
  return {
    ok: true,
    running: !!power.running,
    ready: !!power.running,
    port: upstreamPanelPort(cfg),
    proxyPort: PANEL_PROXY_PORT,
    version: (overview && overview.version) ? String(overview.version) : '',
    uptimeSec: num(overview && overview.uptime_sec),
    accounts: providerAccounts != null ? providerAccounts : num(overview && overview.total),
    processRunning: pids.length > 0,
    pids,
    exe: cfg.exe || '',
    exeExists: cfg.exe ? existsSync(cfg.exe) : false,
    configPath: cfg.configPath || '',
    proxyError: panelProxyError,
    busyRoute: controlBusy ? controlBusy.route : '',
    busySecs: controlBusy ? Math.round((Date.now() - controlBusy.since) / 1000) : 0,
    keyFound: !!cfg.apiKey,
  }
}

async function runControl(route, fn) {
  if (controlBusy) {
    const secs = Math.round((Date.now() - controlBusy.since) / 1000)
    return {
      ok: false,
      busy: true,
      error: `${controlBusy.route} 还在执行（已 ${secs} 秒），等它结束再操作`,
      busyRoute: controlBusy.route,
      busySecs: secs,
      state: await panelStatus().catch(() => null),
    }
  }
  controlBusy = { route, since: Date.now() }
  const cfg = resolveGatewayConfig()
  try {
    const result = await fn(cfg)
    const state = await panelStatus().catch(() => null)
    return { ok: result.ok !== false, error: result.error || '', result, state }
  } catch (error) {
    const state = await panelStatus().catch(() => null)
    return { ok: false, error: (error && error.message) || String(error), state }
  } finally {
    controlBusy = null
  }
}

/**
 * 控制接口本体。`origin === null` 表示走 DSH 同源路径（不发 CORS 头、也不做来源闸门，
 * 因为它本来就在 DSH 的鉴权后面）。
 */
async function handlePanelControl(req, res, prefix, origin) {
  if (origin !== null && !originAllowed(origin)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('forbidden origin')
    return
  }
  if (origin !== null && req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(origin))
    res.end()
    return
  }
  const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
  const route = url.pathname.slice(prefix.length) || '/'
  const withCors = origin === null ? {} : corsHeaders(origin)
  const reply = (payload) => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...withCors })
    res.end(JSON.stringify(payload))
  }

  if (route === '/status') {
    reply({ ok: true, state: await panelStatus() })
    return
  }
  if (route === '/start' && req.method === 'POST') {
    reply(await runControl('/start', (cfg) => startGateway(cfg)))
    return
  }
  if (route === '/stop' && req.method === 'POST') {
    reply(await runControl('/stop', (cfg) => stopGateway(cfg)))
    return
  }
  if (route === '/restart' && req.method === 'POST') {
    reply(await runControl('/restart', (cfg) => restartGateway(cfg)))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', ...withCors })
  res.end(JSON.stringify({ ok: false, error: '未知接口 ' + route }))
}

/** 反代端口的入口：控制接口 + 其余全部转给面板。 */
function panelProxyEntry(req, res) {
  const pathname = String(req.url || '/').split('?')[0]
  if (pathname === PANEL_CONTROL_PREFIX || pathname.startsWith(PANEL_CONTROL_PREFIX + '/')) {
    handlePanelControl(req, res, PANEL_CONTROL_PREFIX, String(req.headers.origin || '')).catch((error) => {
      try {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: (error && error.message) || String(error) }))
      } catch { /* 头已经发出去了 */ }
    })
    return
  }
  panelProxyHandler(req, res)
}

/** 起反代端口。EADDRINUSE 时先复用已有服务，退避后重试接管（多开 DSH 的正常情况）。 */
export function startPanelProxy() {
  if (panelProxyStopped) panelProxyStopped = false
  if (panelProxyServer) return panelProxyServer
  const s = http.createServer(panelProxyEntry)
  s.on('upgrade', panelProxyUpgrade)
  s.on('error', (error) => {
    if (error && error.code === 'EADDRINUSE') {
      panelProxyError = `反代端口 ${PANEL_PROXY_PORT} 已被占用（先复用该端口上的服务，${Math.round(panelProxyRetryDelay / 1000)} 秒后重试接管）`
      console.log(`[dsh-doubao-gateway] ${PANEL_PROXY_PORT} 已被占用，复用已有反代；稍后重试接管`)
    } else {
      panelProxyError = `反代启动失败：${(error && error.message) || String(error)}`
      console.error('[dsh-doubao-gateway] 反代启动失败:', error && error.message)
    }
    try { s.close() } catch { /* ignore */ }
    if (panelProxyServer === s) panelProxyServer = null
    schedulePanelProxyRetry()
  })
  s.listen(PANEL_PROXY_PORT, PANEL_PROXY_HOST, () => {
    if (panelProxyStopped) {
      try { s.close() } catch { /* ignore */ }
      return
    }
    panelProxyError = ''
    panelProxyRetryDelay = 3000
    panelProxyServer = s
    const cfg = resolveGatewayConfig()
    console.log(`[dsh-doubao-gateway] 面板反代就绪 http://${PANEL_PROXY_HOST}:${PANEL_PROXY_PORT} -> ${cfg.baseUrl}/panel/`
      + `（自动带密钥：${cfg.apiKey ? '是' : '否'}；控制接口 ${PANEL_CONTROL_PREFIX}/*）`)
  })
  return s
}

function schedulePanelProxyRetry() {
  if (panelProxyStopped || panelProxyRetryTimer) return
  panelProxyRetryTimer = setTimeout(() => {
    panelProxyRetryTimer = null
    startPanelProxy()
  }, panelProxyRetryDelay)
  if (panelProxyRetryTimer.unref) panelProxyRetryTimer.unref()
  panelProxyRetryDelay = Math.min(panelProxyRetryDelay * 2, 30000)
}

export function closePanelProxy() {
  panelProxyStopped = true
  if (panelProxyRetryTimer) {
    clearTimeout(panelProxyRetryTimer)
    panelProxyRetryTimer = null
  }
  if (panelProxyServer) {
    try { panelProxyServer.close() } catch { /* ignore */ }
    panelProxyServer = null
  }
}

/** 宿主 web 服务提供路由表（web/desktop 两个组合都有）。 */
export const inject = ['webServer']

export function apply(ctx) {
  // ── 面板反代：iframe 要能打开网关自带的面板（剥框禁 + 自动带密钥）──────────────
  startPanelProxy()

  /**
   * ── 同源控制接口 `/__doubaogw/*` ──
   * 页面里的控制卡优先走这条：同源、不需要 CORS、不需要预检，反代端口还没起来也能用。
   * 反代端口上的 `/__gateway/*` 留着当兜底（命令行 / 非 DSH 页面）。
   */
  let disposeControl = null
  try {
    if (ctx.webServer && typeof ctx.webServer.register === 'function') {
      disposeControl = ctx.webServer.register({
        kind: 'prefix',
        path: PANEL_SAME_ORIGIN_PREFIX,
        handler: (req, res) => {
          handlePanelControl(req, res, PANEL_SAME_ORIGIN_PREFIX, null).catch((error) => {
            console.error('[dsh-doubao-gateway] 同源控制接口失败:', error && error.message)
            try {
              sendJson(res, 500, { ok: false, error: (error && error.message) || String(error) }, null)
            } catch { /* 头已经发出去了 */ }
          })
        },
      })
      console.log(`[dsh-doubao-gateway] 同源控制接口 ${PANEL_SAME_ORIGIN_PREFIX}/*`)
    }
  } catch (error) {
    console.error('[dsh-doubao-gateway] 注册同源控制路由失败:', error && error.message)
  }

  // ── 主路径：挂到宿主 webServer 的同源路由上（/doubao-gateway/api/*）────────────────
  let disposeRoute = null
  try {
    if (ctx.webServer && typeof ctx.webServer.register === 'function') {
      disposeRoute = ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: (req, res) => {
          handleWebRoute(req, res).catch((error) => {
            try {
              sendJson(res, 500, { ok: false, error: error && error.message ? error.message : String(error) })
            } catch {
              /* 头已经发出去了 */
            }
          })
        },
      })
      console.log(`[dsh-doubao-gateway] 已挂载同源路由 ${ROUTE_PREFIX}/api/*`)
    }
  } catch (error) {
    console.error('[dsh-doubao-gateway] 挂载同源路由失败:', error && error.message)
  }

  // ── 兜底：7866 独立端口（命令行/非浏览器环境用；已被占用就跳过）───────────────
  if (!server) {
    server = http.createServer((req, res) => {
      handleStandalone(req, res).catch((error) => {
        try {
          sendJson(res, 500, { ok: false, error: error && error.message ? error.message : String(error) })
        } catch {
          /* 头已经发出去了 */
        }
      })
    })
    server.on('error', (error) => {
      if (error && error.code === 'EADDRINUSE') {
        console.log(`[dsh-doubao-gateway] ${LISTEN_PORT} 已被占用（可能已有实例），本次不重复监听`)
        server = null
      } else {
        console.error('[dsh-doubao-gateway] 监听失败:', error && error.message)
      }
    })
    try {
      server.listen(LISTEN_PORT, '127.0.0.1', () => {
        const cfg = resolveGatewayConfig()
        console.log(`[dsh-doubao-gateway] http://127.0.0.1:${LISTEN_PORT} -> ${cfg.baseUrl}（密钥来源：${cfg.keySource || '未找到'}；程序：${cfg.exe}）`)
      })
    } catch (error) {
      console.error('[dsh-doubao-gateway] listen 异常:', error && error.message)
      server = null
    }
  }

  // ── 启动签到监视器：不管网关是谁拉起的，只要换了一轮进程就签一次 ──────────────
  let stopWatcher = null
  if (!watcherStarted) {
    watcherStarted = true
    try {
      stopWatcher = startStartupWatcher(ctx)
      console.log('[dsh-doubao-gateway] 启动签到监视器已开启（网关就绪即签到，15s 一轮探测）')
    } catch (error) {
      console.error('[dsh-doubao-gateway] 启动签到监视器启动失败:', error && error.message)
    }
  }

  ctx.effect(() => () => {
    try {
      if (typeof disposeRoute === 'function') disposeRoute()
    } catch {
      /* ignore */
    }
    try {
      if (typeof disposeControl === 'function') disposeControl()
    } catch {
      /* ignore */
    }
    try {
      closePanelProxy()
    } catch {
      /* ignore */
    }
    try {
      if (server) {
        server.close()
        server = null
      }
    } catch {
      /* ignore */
    }
    try {
      if (typeof stopWatcher === 'function') stopWatcher()
      watcherStarted = false
    } catch {
      /* ignore */
    }
  })
}
