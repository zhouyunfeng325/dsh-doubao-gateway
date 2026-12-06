// 构建预览：调网关面板仓库里那份 vite，把 preview/ 打包成 preview/dist。
//
// 顺序（build.mjs 会自己串起来）：
//   1. node build-client.mjs        → 生成 client.js（面板本体）
//   2. vite build                   → 打包 preview（含 client.js?raw）
//   3. node preview/capture.mjs     → 抓/刷新 fixtures（可选；--no-capture 跳过）
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { findNodeModules, missingEnvHint } from '../lib/env.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const NM = findNodeModules('vite')
const viteBin = NM ? join(NM, 'vite', 'bin', 'vite.js') : ''
if (!viteBin || !existsSync(viteBin)) {
  console.error(missingEnvHint('vite'))
  process.exit(1)
}

const skipCapture = process.argv.includes('--no-capture')

if (!skipCapture) {
  try {
    execFileSync(process.execPath, [join(here, 'capture.mjs')], { cwd: root, stdio: 'inherit' })
  } catch (error) {
    console.warn('fixtures 抓取失败（继续用已有的）：' + error.message)
  }
}

execFileSync(process.execPath, [join(root, 'build-client.mjs')], { cwd: root, stdio: 'inherit' })
execFileSync(process.execPath, [viteBin, 'build', '--config', join(here, 'vite.config.mjs')], { cwd: root, stdio: 'inherit' })
console.log('预览已构建：preview/dist —— 用 node preview/serve.mjs 起服务')
