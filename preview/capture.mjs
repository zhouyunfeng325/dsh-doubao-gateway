// 采集预览用的真实数据快照。
//
// 两条来源：
//   - 已在跑的宿主兜底端口 7866（旧构建）→ state / power / logs / insights / startup / schedule；
//   - 网关上游 7865（带管理密钥）→ usage / models / keys / requests / credits / config。
//     这些是**新加的宿主路由**要透传的东西，形状按 index.js 里的路由实现来拼。
//
// 产物落 preview/fixtures/*.json，供 serve.mjs 与 ssr.mjs 用。只读，不改任何状态。

import { writeFileSync, mkdirSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = join(here, 'fixtures')
mkdirSync(outDir, { recursive: true })

const HOST = process.env.DSH_GATEWAY_HOST || 'http://127.0.0.1:7866'
const BASE = process.env.DOUBAO_GATEWAY_BASE || 'http://127.0.0.1:7865'

function gatewayKey() {
  if (process.env.DOUBAO_GATEWAY_API_KEY) return process.env.DOUBAO_GATEWAY_API_KEY
  const cfgPath = process.env.DOUBAO_GATEWAY_CONFIG
  if (!cfgPath) throw new Error('缺少网关密钥：设 DOUBAO_GATEWAY_API_KEY，或 DOUBAO_GATEWAY_CONFIG 指向网关 config.json')
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
  return cfg.api_key
}

async function getJson(url, headers) {
  const response = await fetch(url, { headers: headers || {}, signal: AbortSignal.timeout(30000) })
  const text = await response.text()
  if (!response.ok) throw new Error(url + ' → HTTP ' + response.status + '：' + text.slice(0, 200))
  return text ? JSON.parse(text) : null
}

function save(name, value) {
  writeFileSync(join(outDir, name + '.json'), JSON.stringify(value, null, 2))
  console.log('fixtures/' + name + '.json', JSON.stringify(value).length, '字节')
}

const key = gatewayKey()
const auth = { authorization: 'Bearer ' + key, accept: 'application/json' }

/* ── 宿主兜底端口（旧构建，形状与新构建一致的部分） ── */
for (const name of ['state', 'power', 'logs', 'insights', 'startup', 'schedule']) {
  try {
    save(name, await getJson(HOST + '/api/' + name))
  } catch (error) {
    console.warn('跳过 ' + name + '：' + error.message)
  }
}

/* ── 上游 7865：新路由的原料 ── */
const [usage, models, keys, requests, metrics, credits, config] = await Promise.all([
  getJson(BASE + '/panel/api/usage', auth),
  getJson(BASE + '/panel/api/models', auth),
  getJson(BASE + '/panel/api/keys', auth),
  getJson(BASE + '/panel/api/request_logs?limit=60', auth),
  getJson(BASE + '/panel/api/request_metrics', auth).catch(() => null),
  getJson(BASE + '/panel/api/credit_log?limit=50', auth).catch(() => null),
  getJson(BASE + '/panel/api/config', auth),
])

save('usage', { ok: true, ...usage })
save('models', { ok: true, count: (models.models || []).length, warnings: models.warnings || [], models: models.models || [] })
save('keys', {
  ok: true,
  required: !!keys.required,
  adminKeySet: !!keys.admin_key_set,
  keys: (keys.keys || []).map((row) => {
    const secret = String(row.secret || '')
    return {
      id: String(row.id || ''),
      name: String(row.name || ''),
      secret: secret.length > 10 ? secret.slice(0, 6) + '…' + secret.slice(-4) : secret,
      secretMasked: true,
      enabled: !!row.enabled,
      expired: !!row.expired,
      createdAt: String(row.created_at || ''),
      lastUsedAt: String(row.last_used_at || ''),
      day: String(row.day || ''),
      used: row.used || {},
      today: row.today || {},
      dailyLimit: row.daily_limit || {},
      totalLimit: row.total_limit || {},
      allowedTargets: row.allowed_targets || [],
      defaultTarget: String(row.default_target || ''),
    }
  }),
})
save('requests', {
  ok: true,
  limit: 60,
  entries: (requests.entries || []),
  metrics: metrics ? {
    startedAt: metrics.started_at || '',
    completed: metrics.completed,
    inFlight: metrics.in_flight,
    succeeded: metrics.succeeded,
    failed: metrics.failed,
    successRate: metrics.success_rate,
    avgDurationMs: metrics.avg_duration_ms,
    recent: (metrics.recent || []).slice(-60),
  } : null,
})
save('credits', {
  ok: true,
  total: credits && credits.total,
  count: credits && credits.count,
  entries: (credits && credits.entries) || [],
  bySource: (credits && credits.by_source) || [],
  byAccount: (credits && credits.by_account) || [],
})
/* config 脱敏口径与宿主一致：只留结构 */
function redact(input, depth) {
  if ((depth || 0) > 8) return '…'
  if (Array.isArray(input)) return input.slice(0, 50).map((item) => redact(item, (depth || 0) + 1))
  if (!input || typeof input !== 'object') return input
  const out = {}
  for (const [k, v] of Object.entries(input)) {
    if (/api_?key|apikey|secret|token|password|passwd|authorization|cookie|credential/i.test(k)) {
      const text = typeof v === 'string' ? v : JSON.stringify(v)
      out[k] = text ? '<已脱敏 ' + text.length + ' 字符>' : ''
      continue
    }
    out[k] = redact(v, (depth || 0) + 1)
  }
  return out
}
save('config', { ok: true, config: redact(config.config || {}), schedule: (config.config || {}).schedule || null })
console.log('完成：fixtures 已更新')
