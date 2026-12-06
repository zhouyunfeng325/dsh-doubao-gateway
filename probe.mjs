// 小工具：单独验一个接口，避免 PowerShell 引号打架。用法：node probe.mjs <path> [json]
process.env.DOUBAO_GATEWAY_PORT = process.env.DOUBAO_GATEWAY_PORT || '7867'
const PORT = Number(process.env.DOUBAO_GATEWAY_PORT)
const path = process.argv[2] || '/api/schedule'
const payload = process.argv[3]

const { apply } = await import('./index.js')
apply({ effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d() } } })
await new Promise((resolve) => setTimeout(resolve, 600))

const res = await fetch(`http://127.0.0.1:${PORT}` + path, payload === undefined
  ? {}
  : { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload })
console.log(res.status, await res.text())
process.exit(0)
