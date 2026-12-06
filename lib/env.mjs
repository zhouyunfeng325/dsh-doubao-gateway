// 运行环境探测：仓库里不留任何机器路径，跟机器相关的位置一律从环境变量推。
//
// 自测/预览脚本需要三样东西：react + react-dom（客户端渲染）、vite（预览打包）、
// 网关的 config.json（拿 api_key）。这三样都不属于本仓库，按下面的顺序找：
//
//   1. 显式环境变量        DOUBAO_WEB_NODE_MODULES / DSH_NODE_MODULES / DOUBAO_GATEWAY_CONFIG
//   2. DSH 的 desktop profile  node_modules（插件装在那里时，react 就在旁边）
//   3. DSH 安装目录        %LOCALAPPDATA%\Programs\DeepSeek\resources\app\dsh\node_modules
//
// 找不到就明确报错，让调用方提示用户设哪个变量 —— 不猜路径，也不静默降级。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

/** 依次尝试的 node_modules 根目录（去重、保留顺序，不检查是否存在）。 */
export function nodeModuleCandidates() {
  const out = []
  const push = (value) => {
    if (!value) return
    if (!out.includes(value)) out.push(value)
  }
  push(process.env.DOUBAO_WEB_NODE_MODULES)
  push(process.env.DSH_NODE_MODULES)
  push(process.env.DSH_HOME && join(process.env.DSH_HOME, 'profiles', 'desktop', 'node_modules'))
  push(join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules'))
  if (process.env.LOCALAPPDATA) {
    push(join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek', 'resources', 'app', 'dsh', 'node_modules'))
  }
  return out
}

/** 第一个真的装了这个包的 node_modules 根目录；都没有返回 '' 。 */
export function findNodeModules(pkg = 'react') {
  for (const root of nodeModuleCandidates()) {
    if (existsSync(join(root, pkg))) return root
  }
  return ''
}

/** 网关 config.json：只认显式配置（DOUBAO_GATEWAY_CONFIG 或 $DSH_HOME/doubao-gateway.json）。 */
export function gatewayConfigPath() {
  return process.env.DOUBAO_GATEWAY_CONFIG || ''
}

/** 统一的环境变量缺失提示。 */
export function missingEnvHint(what) {
  const hint = {
    'react': '找不到 react / react-dom：设 DOUBAO_WEB_NODE_MODULES 指向装了 react 的 node_modules',
    'react-dom': '找不到 react / react-dom：设 DOUBAO_WEB_NODE_MODULES 指向装了 react 的 node_modules',
    'vite': '找不到 vite：设 DOUBAO_WEB_NODE_MODULES 指向装了 vite 的 node_modules',
    'config': '找不到网关 config.json：设 DOUBAO_GATEWAY_CONFIG 指向网关目录下的 config.json',
  }[what]
  return hint || ('缺少 ' + what + '：用环境变量指定它的位置')
}
