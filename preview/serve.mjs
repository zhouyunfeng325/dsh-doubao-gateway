// 预览服务：静态文件（vite build 的 dist）+ 假接口（fixtures/ 里的真实快照）。
//
// 为什么要有假接口：面板每一页都真的会去读 `/doubao-gateway/api/*`。用快照喂它，
// 才能在没有网关、没有 DSH 的情况下看到"有数据时的真实排版"，也才能在截图里复现
// 边缘状态（网关关闭 / 首帧 / 读取失败）。
//
// 用法：
//   node preview/serve.mjs                # http://127.0.0.1:7871/?view=panel
//   node preview/serve.mjs --state=offline # 全局把 state 换成离线快照
//   ?view=rail                            # 渲染右栏那一套
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, extname } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const distDir = join(here, 'dist')
const fixtureDir = join(here, 'fixtures')
const PORT = Number(process.env.PREVIEW_PORT || 7871)

const argState = (process.argv.find((a) => a.startsWith('--state=')) || '').split('=')[1] || ''
const LATENCY = Number(process.env.PREVIEW_LATENCY_MS || 60)

function fixture(name) {
  const path = join(fixtureDir, name + '.json')
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** 离线快照：跟宿主 `offlineState()` 同形。 */
function offlineState() {
  const now = new Date().toISOString()
  return {
    ok: true,
    running: false,
    at: now,
    baseUrl: 'http://127.0.0.1:7865',
    panelUrl: 'http://127.0.0.1:7865/panel/#/accounts',
    keySource: 'gateway-config',
    message: '网关未运行',
    gateway: null,
    taskCenterUrl: 'https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry',
    usage: { requests: null, tokens: null, credits: null },
    accounts: [],
    startupCheckin: fixture('startup') || {},
  }
}

function apiPayload(name) {
  if (name === 'state') {
    if (argState === 'offline') return offlineState()
    if (argState === 'empty') {
      const live = fixture('state') || offlineState()
      return Object.assign({}, live, { accounts: [], usage: { requests: null, tokens: null, credits: null }, startupCheckin: {} })
    }
    return fixture('state') || offlineState()
  }
  if (name === 'power') {
    if (argState === 'offline') return { ok: true, running: false, at: new Date().toISOString(), baseUrl: 'http://127.0.0.1:7865', basePort: '7865', exe: 'wb2api-panel.exe', root: '<网关目录>', stopMarker: false, ready: null }
    return fixture('power') || { ok: true, running: true, baseUrl: 'http://127.0.0.1:7865', basePort: '7865' }
  }
  // 写操作：预览里不真写，回一个"看起来正常"的响应（面板的成功路径也要能被看到）
  if (name === 'chat') {
    return { ok: true, model: 'doubaowork:cn:auto', text: '（预览返回）收到。这条是假回复，真实请求要连网关。', finishReason: 'stop', usage: { total_tokens: 42 }, ms: 1860, keyName: '客户端', keyId: 'k-preview' }
  }
  const hit = fixture(name)
  if (hit) return hit
  return { ok: false, error: '预览没有这条 fixture：' + name }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.map': 'application/json' }

const server = createServer(async (req, res) => {
  const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
  const path = url.pathname

  if (path.startsWith('/doubao-gateway/api/')) {
    const name = path.slice('/doubao-gateway/api/'.length).replace(/\/+$/, '')
    await new Promise((resolve) => setTimeout(resolve, LATENCY))
    const body = JSON.stringify(apiPayload(name))
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(body)
    return
  }

  if (path === '/client.js') {
    // 预览页偶尔想直接看"宿主会拿到的那份文件"
    const file = join(here, '..', 'client.js')
    if (existsSync(file)) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
      res.end(readFileSync(file))
      return
    }
  }

  let filePath = join(distDir, path === '/' ? 'index.html' : path)
  if (!existsSync(filePath) || (existsSync(filePath) && statSync(filePath).isDirectory())) {
    filePath = join(distDir, 'index.html')
  }
  if (!existsSync(filePath)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('预览还没构建：先跑 node preview/build.mjs（或 vite build）')
    return
  }
  res.writeHead(200, { 'content-type': MIME[extname(filePath)] || 'application/octet-stream' })
  res.end(readFileSync(filePath))
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`预览：http://127.0.0.1:${PORT}/?view=panel`)
  console.log(`右栏：http://127.0.0.1:${PORT}/?view=rail`)
  console.log(`离线态：http://127.0.0.1:${PORT}/?view=panel  （加 --state=offline 启动才会生效）`)
})
