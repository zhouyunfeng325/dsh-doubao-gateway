// dsh-doubao-gateway 客户端构建：src/*.js → client.js
//
// 为什么要一个构建步骤：DSH 客户端半边只认一个 `client.js`（lazy-CJS，工厂函数注册到
// `window.__ModuleLoader__`）。这一版面板是照 `dsh-plugin-workbuddy` 的面板逐项复刻的，
// 量级到了几千行 —— 手写一个 4000 行的大文件没法维护。所以拆成片段，构建时按文件名
// 顺序拼进同一个工厂函数体里（等价于手写一个文件，只是可编辑）。
//
// 用法：
//   node build-client.mjs            # 生成 client.js
//   node build-client.mjs --check    # 只做语法检查，不落盘
//
// 片段约定：
//   - 每个片段都是**工厂函数体内部的语句**（缩进 2 空格起），不要写 IIFE、不要写 import；
//   - 只用 `function` 声明导出内部函数（函数声明会提升，片段之间可以互调）；
//   - 文件名决定顺序：00 → 10 → 20 → … → 90 → 99。

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, 'src')
const outFile = join(here, 'client.js')
const checkOnly = process.argv.includes('--check')

/** 片段清单：按前缀排序，一个一个拼。 */
const SKIP = new Set(['panel.css'])
const fragments = readdirSync(srcDir)
  .filter((name) => name.endsWith('.js') && !SKIP.has(name))
  .sort()

if (!fragments.length) {
  console.error('build-client: src/ 里没有片段')
  process.exit(1)
}

/** 样式表单独处理：面板 CSS 原样嵌进模板字符串。 */
function cssFragment() {
  const cssPath = join(srcDir, 'panel.css')
  if (!existsSync(cssPath)) return '  const CSS = \'\'\n'
  let css = readFileSync(cssPath, 'utf8')
  // 模板字符串三件套：反引号、${、反斜杠。CSS 里理论上都不该有，有就转义。
  css = css.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
  return `  const CSS = \`\n${css}\n\`\n`
}

const parts = []
for (const name of fragments) {
  const body = readFileSync(join(srcDir, name), 'utf8')
  parts.push(`  // ═══════════════════ src/${name} ═══════════════════`)
  if (name.startsWith('05-')) parts.push(cssFragment().trimEnd())
  parts.push(body.trimEnd())
}

const banner = `// dsh-doubao-gateway — 客户端半边（DSH Web 页面里跑）
//
// ⚠️ 这个文件是构建产物：**不要直接改 client.js**，改 src/ 里的片段然后
//    node build-client.mjs
//
// 面板设计来源：dsh-plugin-workbuddy 1.24.2 的客户端面板（设置分区页 + 右栏 tab +
// 对话页增强三件套）。这一版是把它 1:1 复刻到豆包网关上：骨架、组件、排版档位、
// 交互手感全部照搬，只把数据面换成本插件的 /doubao-gateway/api/* 与上游网关的
// /panel/api/*。
//
// 复刻清单见 docs/replica-spec.md；参考件的设计拆解见
// _wbplugin/docs/spec-visual.md 与 _wbplugin/docs/spec-ia.md。
`

const out = `${banner}
(function () {
  function factory(require) {
    'use strict'
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, useRef, Fragment } = React

${parts.join('\n\n')}

    return module.exports
  }

  /*
   * dsh 用 **Loader 条目的包名** 作为客户端模块 id。这个插件单包名分发，绑死一个即可；
   * 但从 <script src> 里读真实 id 仍值得留着 —— 换包名安装（例如 github 直装）时不用改代码。
   */
  const ids = new Set(['dsh-doubao-gateway'])
  try {
    const src = document.currentScript && document.currentScript.src
    if (src) {
      const match = /\\/plugins\\/(?:\\?\\?)?([^/]+)\\/client\\.js(?:[?&#]|$)/.exec(String(src))
      if (match) ids.add(decodeURIComponent(match[1]))
    }
  } catch (e) { /* 非浏览器 / 内联加载：用上面的固定包名 */ }

  for (const id of ids) {
    try {
      window.__ModuleLoader__.load({ id, factory })
    } catch (error) {
      if (!/duplicate factory registration/.test(String((error && error.message) || error))) throw error
    }
  }
})();
`

if (checkOnly) {
  const tmp = join(here, '.client.check.js')
  writeFileSync(tmp, out, 'utf8')
  try {
    execFileSync(process.execPath, ['--check', tmp], { stdio: 'inherit' })
    console.log('build-client: 语法检查通过（未落盘）')
  } finally {
    try { (await import('node:fs')).rmSync(tmp) } catch { /* ignore */ }
  }
} else {
  writeFileSync(outFile, out, 'utf8')
  execFileSync(process.execPath, ['--check', outFile], { stdio: 'inherit' })
  const lines = out.split('\n').length
  console.log(`build-client: 写入 ${outFile}（${lines} 行 / ${out.length} 字节，${fragments.length} 个片段）`)
}
