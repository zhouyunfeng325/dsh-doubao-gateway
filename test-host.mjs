// 宿主半边自测：不开 DSH，直接跑 apply() + 打真实网关，验证数据链路、路由开关与**进程启停**。
//
//   node test-host.mjs           只读检查（数据 + 路由开关 + 来源限制）
//   node test-host.mjs --power   额外做一遍 停 → 启 → 重启（真的会短暂停掉网关，跑完必须回到运行中）
//
// 自测用 DOUBAO_GATEWAY_PORT（默认 7867）另起一份监听，避免和宿主进程已占的 7866 撞车。
process.env.DOUBAO_GATEWAY_PORT = process.env.DOUBAO_GATEWAY_PORT || '7867'
const PORT = Number(process.env.DOUBAO_GATEWAY_PORT)
const doPower = process.argv.includes('--power')

const { apply, resolveGatewayConfig, fetchState, startGateway } = await import('./index.js')

const cfg = resolveGatewayConfig()
console.log('[cfg]', JSON.stringify({
  baseUrl: cfg.baseUrl,
  root: cfg.root,
  exe: cfg.exe,
  exeExists: (await import('node:fs')).existsSync(cfg.exe),
  keySource: cfg.keySource,
}))

const state = await fetchState(cfg)
console.log('[fetchState] running =', state.running, '| version =', state.gateway && state.gateway.version, '| accounts =', state.accounts.length)

const ctx = { effect: (fn) => { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } } }
apply(ctx)
await new Promise((resolve) => setTimeout(resolve, 600))

async function hit(path, init) {
  const res = await fetch(`http://127.0.0.1:${PORT}` + path, init)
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

const power = await hit('/api/power')
console.log('[GET /api/power]', power.status, '| running =', power.body.running, '| exe =', power.body.exe)
const viaHttp = await hit('/api/state')
console.log('[GET /api/state]', viaHttp.status, '| running =', viaHttp.body.running, '| accounts =', viaHttp.body.accounts.length)

const off = await post('/api/routing', { off: true })
console.log('[routing off]', off.body.gateway && off.body.gateway.routingOff)
const on = await post('/api/routing', { off: false })
console.log('[routing on ]', on.body.gateway && on.body.gateway.routingOff)
if (on.body.gateway && on.body.gateway.routingOff) {
  console.error('!! 路由没有恢复开启，需要手动 POST /panel/api/routing/on')
  process.exitCode = 1
}

const evil = await hit('/api/state', { headers: { origin: 'https://evil.example' } })
console.log('[evil origin]', evil.status, String(evil.body).slice(0, 40))

if (doPower) {
  console.log('\n=== 进程启停实测 ===')
  const stopped = await post('/api/power', { action: 'stop' })
  console.log('[stop   ] ok =', stopped.body.ok, '| running =', stopped.body.power.running, '|', stopped.body.message || stopped.body.error)
  const started = await post('/api/power', { action: 'start' })
  console.log('[start  ] ok =', started.body.ok, '| running =', started.body.power.running, '|', started.body.message || started.body.error)
  const restarted = await post('/api/power', { action: 'restart' })
  console.log('[restart] ok =', restarted.body.ok, '| running =', restarted.body.power.running, '|', restarted.body.message || restarted.body.error)

  const final = await hit('/api/power')
  console.log('[final  ] running =', final.body.running)
  if (!final.body.running) {
    console.log('收尾：直接把网关拉回来')
    console.log(await startGateway(cfg))
  }
  if (!stopped.body.ok || !started.body.ok || !restarted.body.ok || !final.body.running) process.exitCode = 1
}

process.exit(process.exitCode || 0)
