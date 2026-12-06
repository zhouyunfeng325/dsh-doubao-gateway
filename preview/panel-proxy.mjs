// 面板反代的自检 / 常驻服务（不重启 DSH 也能验证 iframe 能不能打开）。
//
//   node preview/panel-proxy.mjs --probe   # 起反代 → 跑 4 项检查 → 关掉 → 退出
//   node preview/panel-proxy.mjs           # 常驻（预览页/截图期间保持监听）
//
// 检查项就是 iframe 能正常显示的必要条件：
//   1. /panel/ 能 200（面板本体）；
//   2. 响应里没有 X-Frame-Options、CSP 里没有 frame-ancestors（否则浏览器拒绝嵌入）；
//   3. 不带 Authorization 也能读到 /panel/api/overview（反代替你补了 api_key，所以嵌进来就是已登录）；
//   4. /__gateway/status 返回控制卡要的那份快照。
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const plugin = await import('file://' + join(root, 'index.js').replace(/\\/g, '/'))

const PORT = Number(process.env.DOUBAO_PANEL_PROXY_PORT || 7867)
const BASE = `http://127.0.0.1:${PORT}`
const probe = process.argv.includes('--probe')

plugin.startPanelProxy()
await new Promise((resolve) => setTimeout(resolve, 600))

if (!probe) {
  console.log(`面板反代常驻：${BASE}/panel/   （Ctrl+C 退出）`)
  console.log(`控制接口：${BASE}/__gateway/status`)
} else {
  let bad = 0
  const check = (ok, label, extra) => {
    if (!ok) bad += 1
    console.log(`${ok ? '✓' : '✗'} ${label}${extra ? ' — ' + extra : ''}`)
  }

  const panel = await fetch(BASE + '/panel/', { redirect: 'follow' })
  const html = await panel.text()
  const xfo = panel.headers.get('x-frame-options')
  const csp = panel.headers.get('content-security-policy') || ''
  check(panel.status === 200 && /<html/i.test(html), '/panel/ 返回 200 且是 HTML', 'HTTP ' + panel.status + ' / ' + html.length + ' 字节')
  check(!xfo, 'X-Frame-Options 已剥掉', xfo ? '还有：' + xfo : '无')
  check(!/frame-ancestors/i.test(csp), 'CSP 里没有 frame-ancestors', csp ? csp.slice(0, 80) : '无 CSP')

  const overview = await fetch(BASE + '/panel/api/overview')
  let body = null
  try { body = await overview.json() } catch { body = null }
  check(overview.status === 200 && body && typeof body === 'object', '/panel/api/overview 免密钥可读（反代注入了 api_key）',
    'HTTP ' + overview.status + (body && body.version ? ' · v' + body.version : ''))

  const status = await fetch(BASE + '/__gateway/status').then((r) => r.json()).catch(() => null)
  check(!!(status && status.ok && status.state), '/__gateway/status 返回快照',
    status && status.state ? `running=${status.state.running} pids=${(status.state.pids || []).join('/') || '-'} accounts=${status.state.accounts} proxyPort=${status.state.proxyPort}` : '无')

  console.log(bad ? `\n${bad} 项失败` : '\n反代自检全部通过')
  plugin.closePanelProxy()
  process.exit(bad ? 1 : 0)
}
