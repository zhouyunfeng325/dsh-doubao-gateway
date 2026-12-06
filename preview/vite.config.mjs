// 预览的构建配置。
//
// 刻意**不** `import { defineConfig } from 'vite'`：这个配置住在插件目录里（那里没有
// node_modules），vite 会试图把它当外部依赖解析然后报 ERR_MODULE_NOT_FOUND。
// 导出一个普通对象就够 —— vite 接受对象配置。
//
// react / react-dom 直接用网关面板仓库里已经装好的那一份（避免再装一遍）：
// 它的 react 是 19.3，和 DSH 客户端平台模块表里的版本同一大版本，够用于排版验证。
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { findNodeModules } from '../lib/env.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const NM = (findNodeModules('react') || '').replace(/\\/g, '/')

export default {
  root: here,
  base: './',
  resolve: {
    alias: [
      { find: /^react-dom\/client$/, replacement: join(NM, 'react-dom/client.js') },
      { find: /^react-dom$/, replacement: join(NM, 'react-dom/index.js') },
      { find: /^react$/, replacement: join(NM, 'react/index.js') },
    ],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    minify: false,
    sourcemap: false,
  },
  server: { port: 7870, strictPort: true },
}
