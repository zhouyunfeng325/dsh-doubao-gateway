// 截图：起预览服务 → 用本机 Chrome 无头截若干张 → 关服务。
//
// 用法：
//   node preview/shoot.mjs                      # 整套（九个分区 + 右栏 + 设置页整体）
//   PREVIEW_SHOTS='[{"name":"x","url":"/?view=panel","width":900,"height":1200}]' node preview/shoot.mjs
//   node preview/shoot.mjs --state=offline      # 参数会透传给 serve.mjs（离线态）
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = join(here, 'shots')
mkdirSync(outDir, { recursive: true })

const CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean).find((p) => existsSync(p))
if (!CHROME) {
  console.error('找不到 Chrome/Edge：设 CHROME_PATH')
  process.exit(1)
}

const portArg = process.argv.find((a) => a.startsWith('--port=')) || ''
const PORT = Number(portArg.split('=')[1] || 7871)
const BASE = `http://127.0.0.1:${PORT}`
const passthrough = process.argv.slice(2).filter((a) => a.startsWith('--state='))

const panes = [
  ['panel-overview', '/?view=panel', 900, 1500],
  ['pane-overview', '/?view=pane&name=OverviewPane', 820, 1400],
  ['pane-accounts', '/?view=pane&name=AccountsPane', 820, 1600],
  ['pane-checkin', '/?view=pane&name=CheckinPane', 820, 1500],
  ['pane-usage', '/?view=pane&name=UsagePane', 820, 1800],
  ['pane-models', '/?view=pane&name=ModelsPane', 820, 1400],
  ['pane-keys', '/?view=pane&name=KeysPane', 820, 900],
  ['pane-logs', '/?view=pane&name=LogsPane', 820, 1200],
  ['pane-diag', '/?view=pane&name=DiagPane', 820, 1500],
  ['pane-chat', '/?view=pane&name=ChatPane', 820, 900],
  ['rail', '/?view=rail', 400, 900],
]
const shots = JSON.parse(process.env.PREVIEW_SHOTS || 'null') || panes.map(([name, url, width, height]) => ({ name, url, width, height }))

async function waitUp(url, tries) {
  for (let i = 0; i < (tries || 40); i += 1) {
    try {
      const res = await fetch(url)
      if (res.ok) return true
    } catch (e) { /* 还没起 */ }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

const server = spawn(process.execPath, [join(here, 'serve.mjs'), ...passthrough], {
  cwd: join(here, '..'),
  env: { ...process.env, PREVIEW_PORT: String(PORT) },
  stdio: 'inherit',
})

try {
  if (!await waitUp(BASE + '/')) {
    console.error('预览服务没起来')
    process.exitCode = 1
  } else {
    for (const shot of shots) {
      const file = join(outDir, shot.name + '.png')
      execFileSync(CHROME, [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        '--window-size=' + shot.width + ',' + shot.height,
        '--virtual-time-budget=8000',
        '--screenshot=' + file,
        BASE + shot.url,
      ], { stdio: 'pipe' })
      console.log('截图：' + shot.name + '.png')
    }
  }
} finally {
  try { server.kill() } catch (e) { /* ignore */ }
}
