// ───────────────────────── 取数层 ─────────────────────────
//
// 两条路，跟插件原来的做法一致：
//   1) `/doubao-gateway/api/*` —— 宿主 webServer 的同源路由（DSH 页面里首选）；
//   2) `http://127.0.0.1:7866/api/*` —— 兜底独立端口（预览页 / 命令行 / 桌面端 fetch 桥挡掉同源时）。
// 同源失败才回落，且回落成功后记住这条"当前可用基址"，后面都走它（免得每次都先失败一次）。

let ACTIVE_BASE = ''

function requestSignal(ms) {
  const timeout = Number(ms) || 20000
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(timeout)
    }
  } catch (e) { /* 老浏览器没有 AbortSignal.timeout */ }
  try {
    if (typeof AbortController === 'function') {
      const ac = new AbortController()
      setTimeout(() => { try { ac.abort() } catch (e) { /* ignore */ } }, timeout)
      return ac.signal
    }
  } catch (e) { /* ignore */ }
  return undefined
}

async function readJson(response) {
  const text = await response.text()
  if (!text) return { body: null, text: '' }
  try {
    return { body: JSON.parse(text), text }
  } catch (e) {
    return { body: null, text }
  }
}

/**
 * 发一次请求。返回 `{ ok, status, body, text, error }`。
 *
 * 注意 `ok` 的语义：**HTTP 通了且业务没报错**。宿主路由在失败时会用 200 + `{ok:false}`
 * 回（它自己已经处理过上游异常），所以业务失败也要落进 `ok:false`，否则按钮会把
 * "没成功"当"成功"报给用户。
 */
async function fetchJson(path, init) {
  const options = Object.assign({ cache: 'no-store' }, init || {})
  if (!options.signal) options.signal = requestSignal()
  if (options.body && !options.headers) options.headers = { 'content-type': 'application/json' }
  const bases = ACTIVE_BASE ? [ACTIVE_BASE] : [ROUTE, FALLBACK]
  let lastError = ''
  for (const base of bases) {
    const url = base + path
    let response
    try {
      response = await fetch(url, options)
    } catch (error) {
      lastError = (error && error.message) ? error.message : String(error)
      continue
    }
    const { body, text } = await readJson(response)
    if (base !== ROUTE) ACTIVE_BASE = base
    if (!response.ok) {
      const message = (body && (body.error || body.message)) || text || `HTTP ${response.status}`
      return { ok: false, status: response.status, body, text, error: String(message).slice(0, 400) }
    }
    if (body && body.ok === false) {
      return { ok: false, status: response.status, body, text, error: String(body.error || body.message || '上游返回失败').slice(0, 400) }
    }
    return { ok: true, status: response.status, body, text, error: '' }
  }
  return { ok: false, status: 0, body: null, text: '', error: lastError || '请求没有发出去' }
}

/** 读：失败时抛错（调用方要自己 catch 才能给出可行动提示）。 */
async function getJson(path, init) {
  const out = await fetchJson(path, Object.assign({ method: 'GET' }, init || {}))
  if (!out.ok) throw new Error(out.error || '读取失败')
  return out.body
}
/** 写：同 getJson。 */
async function postJson(path, payload, init) {
  const out = await fetchJson(path, Object.assign({ method: 'POST', body: JSON.stringify(payload || {}) }, init || {}))
  if (!out.ok) throw new Error(out.error || '操作失败')
  return out.body
}

/**
 * 面板的通用取数钩子。
 *
 * 语义照 workbuddy 面板的 `useJson`：
 *   - `data` 是**上一次成功**的值（失败时不清空：宁可显示旧数据 + 错误条，也不要突然空白）；
 *   - `status` 保留 HTTP 状态码，调用方据此区分 404（宿主旧构建）/ 503（网关没起）/ 0（网络）；
 *   - `reload()` 手动重取；`opts.intervalMs` 给了就轮询（页面不可见时自动停，见
 *     `document.visibilityState` —— 后台标签页里每 30 秒打一次网关毫无意义）。
 */
function useJson(path, opts) {
  const options = opts || {}
  const [state, setState] = useState({ data: options.initial === undefined ? null : options.initial, error: '', status: 0, loading: true, at: 0 })
  const aliveRef = useRef(true)
  const seqRef = useRef(0)

  const load = useCallback(async () => {
    if (!path || options.enabled === false) return null
    const seq = ++seqRef.current
    setState((prev) => ({ ...prev, loading: true }))
    const out = await fetchJson(path, { method: 'GET' })
    if (!aliveRef.current || seq !== seqRef.current) return null
    if (out.ok) {
      setState({ data: out.body, error: '', status: out.status, loading: false, at: Date.now() })
      return out.body
    }
    setState((prev) => ({ ...prev, error: out.error, status: out.status, loading: false, at: Date.now() }))
    return null
  }, [path, options.enabled])

  useEffect(() => {
    aliveRef.current = true
    void load()
    return () => { aliveRef.current = false }
  }, [load])

  useEffect(() => {
    const interval = Number(options.intervalMs) || 0
    if (!interval || !path || options.enabled === false) return undefined
    if (typeof setInterval !== 'function') return undefined
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState && document.visibilityState !== 'visible') return
      void load()
    }, interval)
    if (timer && typeof timer.unref === 'function') timer.unref()
    return () => clearInterval(timer)
  }, [load, options.intervalMs, options.enabled, path])

  /** 直接接管一份"刚拿到的"数据（写操作回填的 `body.state` 走这条，不必等轮询）。 */
  const setData = useCallback((next) => {
    if (!aliveRef.current) return
    seqRef.current += 1 // 让还在飞的旧请求不要覆盖刚写进来的值
    setState((prev) => ({ ...prev, data: next, error: '', loading: false, at: Date.now() }))
  }, [])

  return { data: state.data, error: state.error, status: state.status, loading: state.loading, at: state.at, reload: load, setData }
}
