// 宿主端自测：不重启 DSH，直接把 `dispatch()` 拉出来跑一遍真路由。
//
// 为什么能这么测：index.js 的 `dispatch(req, res, pathname, origin)` 是纯函数式入口
// （宿主 webServer 与 7866 兜底端口共用它）。给它一对假的 req/res，就能验证
// "路由存在 / 401 口径 / 整形对不对 / 脱敏有没有漏"，而且**不发任何写操作**
// （只跑 GET，外加一条 reveal 读明文，那条是只读的）。
//
// 用法：node preview/host-selftest.mjs        （网关 7865 要在跑）
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const plugin = await import('file://' + join(root, 'index.js').replace(/\\/g, '/'))

function fakeReq(method, url, body) {
  const req = method === 'POST' && body !== undefined
    ? Object.assign(Readable.from([Buffer.from(JSON.stringify(body), 'utf8')]), { method, url })
    : Object.assign(Readable.from([]), { method, url })
  req.headers = { origin: 'http://127.0.0.1:53022' }
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}

function fakeRes() {
  const chunks = []
  const res = {
    statusCode: 0,
    headers: {},
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers || {}
    },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk))
      this.body = Buffer.concat(chunks).toString('utf8')
      this.done = true
    },
  }
  return res
}

async function call(method, path, body) {
  const res = fakeRes()
  // 真实链路里 pathname 是 url.pathname（不带 query）；query 由 dispatch 自己从 req.url 解出来。
  // 早期这里把带 query 的整串当 pathname 传，于是 /api/usage?hours=24 一律 404 —— 是测试写错，不是路由错。
  const pathname = path.split('?')[0]
  await plugin.dispatch(fakeReq(method, path, body), res, pathname, '')
  let json = null
  try { json = JSON.parse(res.body) } catch { /* 非 JSON */ }
  return { status: res.statusCode, json, text: res.body }
}

function shape(value) {
  if (Array.isArray(value)) return 'array[' + value.length + ']' + (value.length ? ' ⟨' + Object.keys(value[0] || {}).slice(0, 8).join(',') + '⟩' : '')
  if (value && typeof value === 'object') return '{' + Object.keys(value).join(',') + '}'
  return typeof value
}

const cases = [
  ['GET', '/api/power'],
  ['GET', '/api/state'],
  ['GET', '/api/usage?hours=24'],
  ['GET', '/api/models'],
  ['GET', '/api/keys'],
  ['GET', '/api/requests?limit=5'],
  ['GET', '/api/credits?limit=5'],
  ['GET', '/api/config'],
  ['GET', '/api/logs?lines=20&level=error'],
  ['GET', '/api/insights'],
  ['GET', '/api/schedule'],
  ['GET', '/api/startup'],
  ['GET', '/api/nope'],
]

let bad = 0
for (const [method, path, body] of cases) {
  try {
    const out = await call(method, path, body)
    const ok = path.endsWith('/nope') ? out.status === 404 : out.status === 200 && (!out.json || out.json.ok !== false)
    if (!ok) bad += 1
    console.log(`${ok ? '✓' : '✗'} ${method} ${path} → HTTP ${out.status}` + (out.json ? ' · ok=' + out.json.ok : ''))
    if (out.json && out.status === 200) {
      const keys = Object.keys(out.json).slice(0, 8)
      const detail = keys.map((key) => key + ':' + shape(out.json[key])).join('  ')
      console.log('    ' + detail)
    } else if (!out.json) {
      console.log('    ' + out.text.slice(0, 120))
    }
  } catch (error) {
    bad += 1
    console.log(`✗ ${method} ${path} 抛错：${error && error.message}`)
  }
}

/* 单条口径检查：usage 的三个值不再是 null、key 列表的 secret 是遮码的、config 里没有明文密钥 */
const state = await call('GET', '/api/state')
const usage = state.json && state.json.usage
console.log('\n口径检查：')
console.log('  state.usage = ' + JSON.stringify(usage) + (usage && usage.requests !== null ? '  ✓ 已聚合' : '  ✗ 还是 null'))
const keys = await call('GET', '/api/keys')
const firstKey = keys.json && keys.json.keys && keys.json.keys[0]
console.log('  keys[0].secret = ' + (firstKey ? firstKey.secret : '(无)') + (firstKey && firstKey.secretMasked ? '  ✓ 已遮码' : '  ✗ 明文外泄'))
const checkin = state.json && state.json.accounts && state.json.accounts[0] && state.json.accounts[0].checkin
console.log('  accounts[0].checkin = ' + JSON.stringify(checkin))
const cfg = await call('GET', '/api/config')
const raw = JSON.stringify(cfg.json || {})
console.log('  config 里出现明文 api_key？' + (/api_key"\s*:\s*"[0-9a-f]{20,}/.test(raw) ? '✗ 有' : '✓ 没有'))
console.log(bad ? `\n${bad} 条失败` : '\n全部通过')
process.exit(bad ? 1 : 0)
