# dsh-doubao-gateway

把**豆包工作网关**（DoubaoWork2API）搬进 [DSH](https://github.com/deepseek-ai/deepseek-harness) 设置的插件。

设置侧栏里多一项「豆包网关」：顶上是一张控制卡（状态 / 开关 / 重启 / 刷新），下面是网关自带控制台本体；
另有一套原生九页签视图（签到 / 账号 / 用量 / 模型 / 密钥 / 日志 / 诊断 / 对话），以及右栏三页与对话页状态药丸。

- 宿主侧：一个 HTTP 监听（默认 `127.0.0.1:7866`）+ 一条同源路由 `/doubao-gateway/api/*` + 面板反代（默认 `127.0.0.1:7867 → 7865`）
- 客户端侧：`settings.section` 分区 + 右栏 tab + 对话页药丸，单文件 `client.js`（由 `src/` 构建而来）

## 功能

| 区块 | 内容 |
| --- | --- |
| **控制卡** | 网关名称 · 版本 · 已运行时长 · 账号数 · 网关地址；`● 运行中 / 已关闭`；**开关 / 重启 / 刷新**，状态以 `/readyz` 与 `uptime` 归零为准，不看端口 |
| **面板嵌入** | iframe 指向宿主反代，剥掉 `X-Frame-Options` / CSP `frame-ancestors`、注入 `Bearer api_key`，于是嵌进来的是**已登录的原面板** |
| **原生视图**（`⊞`） | 照网关面板复刻的九页签：概览 / 签到 / 账号 / 用量 / 模型 / 密钥 / 日志 / 诊断 / 对话 + 右栏三页；宽窄两套侧栏 |
| **签到** | 账本制：每号每天最多 1 次 `claim=true`（网络类失败可补 1 次）；到账三判据（`credit_log` 流水 / 活动额度包新增 / 余额上涨）；第二轮只读复查，绝不重复提交 |
| **启动即签到** | 15s 一轮的监视器用 `overview.uptime_sec` 反推 boot 键，换进程就跑全量签到，失败 20s 后重试（最多 3 轮），结果落 `$DSH_HOME/doubao-gateway-startup-checkin.json` |
| **运行日志** | 系统 / 任务 / 动作 / 模型调用 / 积分 五个频道合并成一条时间线，支持频道、级别、关键词过滤与 8s 自动刷新 |

## 架构

```
DSH 页面（Electron 渲染进程 / 浏览器）
      │  fetch /doubao-gateway/api/*        ← 首选：宿主 webServer 同源路由（Electron 走 IPC 桥）
      │  fetch http://127.0.0.1:7866/api/*  ← 兜底：独立端口，仅命令行 / 非浏览器环境
      ▼
本插件宿主半边 index.js
      │  Bearer <api_key>；启停则是 spawn / taskkill 本机进程
      ▼
豆包工作网关 127.0.0.1:7865  /panel/api/*
```

端口占用：

| 端口 | 谁 | 用途 |
| --- | --- | --- |
| 7865 | 豆包工作网关 | 上游面板与 API（本插件只读它，不改它） |
| 7866 | 本插件 | JSON API 兜底端口（`DOUBAO_GATEWAY_PORT` 可改） |
| 7867 | 本插件 | 面板反代，iframe 用（`DOUBAO_PANEL_PROXY_PORT` 可改） |

同源路由只放行回环来源（`req.socket.remoteAddress` 不是回环直接 403）；兜底端口只给回环与 `null`/`file://` 回 CORS 头。

## 安装

前置：DSH `>= 0.2.1-rc.5 < 0.3.0`、Node `>= 22.19`、本机跑着豆包工作网关（默认 7865）。

客户端 bundle 被页面缓存，插件装完要**重载页面**；宿主半边被加载器缓存在内存里，改代码后要**重启 DSH**（或用 `restart-dsh.ps1`）。

### 方式一：本地 link（开发用）

```powershell
# profile 的 package.json 里加依赖与 bundle
$p = Join-Path $env:USERPROFILE '.dsh\profiles\desktop\package.json'
$j = Get-Content $p -Raw | ConvertFrom-Json
$j.dependencies | Add-Member -NotePropertyName 'dsh-doubao-gateway' -NotePropertyValue 'link:<本仓库路径>' -Force
$j.dsh.profile.bundles = @($j.dsh.profile.bundles) + 'dsh-doubao-gateway' | Select-Object -Unique
$j | ConvertTo-Json -Depth 6 | Set-Content $p -Encoding UTF8

# 在 profile 目录做 junction（Windows）
New-Item -ItemType Junction -Path (Join-Path $env:USERPROFILE '.dsh\profiles\desktop\node_modules\dsh-doubao-gateway') -Target '<本仓库路径>'
```

### 方式二：从插件目录安装

把仓库放到 `...\profiles\desktop\node_modules\dsh-doubao-gateway`，再按上面的方式把名字加进 `dsh.profile.bundles`。

### 卸载

```powershell
$p = Join-Path $env:USERPROFILE '.dsh\profiles\desktop\package.json'
$j = Get-Content $p -Raw | ConvertFrom-Json
$j.dsh.profile.bundles = @($j.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-doubao-gateway' })
$j.dependencies.PSObject.Properties.Remove('dsh-doubao-gateway')
$j | ConvertTo-Json -Depth 6 | Set-Content $p -Encoding UTF8
Remove-Item (Join-Path $env:USERPROFILE '.dsh\profiles\desktop\node_modules\dsh-doubao-gateway') -Force
```

## 配置

密钥与地址按顺序取**第一个命中的**：

| 来源 | 键 | 说明 |
| --- | --- | --- |
| 环境变量 | `DOUBAO_GATEWAY_KEY` / `WB2API_API_KEY` | 直接给管理员密钥 |
| 设置文件 | `$DSH_HOME/doubao-gateway.json` 的 `apiKey` | 与本插件同目录 |
| 网关配置 | `DOUBAO_GATEWAY_CONFIG` 指向的 `config.json` 的 `api_key` | 最常见：直接读网关自己的配置 |

全部环境变量：

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `DOUBAO_GATEWAY_HOME` | 空 | 网关目录；据此推 `config.json`、`bin/`、`logs/` |
| `DOUBAO_GATEWAY_CONFIG` | `$DOUBAO_GATEWAY_HOME/config.json` | 直接指定网关 `config.json` |
| `DOUBAO_GATEWAY_BASE` | `http://127.0.0.1:7865` | 网关地址 |
| `DOUBAO_GATEWAY_KEY` / `WB2API_API_KEY` | 空 | 管理员密钥（优先于读配置文件） |
| `DOUBAO_GATEWAY_PORT` | `7866` | 插件 JSON API 兜底端口 |
| `DOUBAO_PANEL_PROXY_PORT` | `7867` | 面板反代端口（另可用 `DOUBAO_PANEL_PROXY_HOST` 绑地址） |
| `DSH_HOME` | `~/.dsh` | 设置、启动签到记录、审计日志的落盘根 |
| `DSH_EXE` | 自动探测 | `restart-dsh.ps1` 要找的 `DeepSeek.exe` |
| `DOUBAO_WEB_NODE_MODULES` | 自动探测 | 自测/预览要用的 `node_modules`（react、vite） |

`$DSH_HOME/doubao-gateway.json` 示例：

```json
{
  "baseUrl": "http://127.0.0.1:7865",
  "configPath": "<网关目录>/config.json",
  "panelUrl": "http://127.0.0.1:7865/panel/#/accounts"
}
```

网关换端口或换目录只改这份 JSON，插件代码不用动。

## 接口

同源路由 `/doubao-gateway/api/*` 与兜底端口是同一份实现。完整字段与判定口径见 [docs/replica-spec.md](docs/replica-spec.md) 与 [docs/architecture.md](docs/architecture.md)。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET / POST | `/api/power` | 进程状态；POST `{"action":"start"\|"stop"\|"restart"}` |
| GET / POST | `/api/state` · `/api/schedule` | 聚合快照；签到开关与整点 |
| POST | `/api/checkin` | 账本制签到（`{"ids":[],"claim":true}`，空 ids = 全部） |
| GET / POST | `/api/checkin-verify` | 今日对账（只读），逐号给 `SETTLED / CONFIRMING / REJECTED / …` |
| GET | `/api/checkin-ledger` | 签到账本原文 + 路径 |
| POST | `/api/tasks` · `/api/detail` · `/api/account` | 账号任务视图 / 单号详情 / 暂停·恢复·优先级·分组·模型阻断 |
| POST | `/api/liveness` · `/api/ops` | 单号测活；批量巡检（liveness / keepalive / travel / activity） |
| GET | `/api/logs` · `/api/insights` | 五频道日志聚合；用量 + 密钥 + 签到流水 |
| POST | `/api/routing` · `/api/quota` · `/api/rename` | 路由开关 / 强刷额度 / 改名（走网关导出→导入通道） |

## 自测

```powershell
# 找一份装了 react 的 node_modules（DSH 自带的、或网关面板仓库里的）
$env:DOUBAO_WEB_NODE_MODULES = '<某处 node_modules>'

node preview/ssr.mjs        # 13 个组件逐个 SSR，渲染期抛错会直接出堆栈
node test-client.mjs        # 装配 + 首屏骨架 + 关闭态 + 半加载态
node test-host.mjs          # 真实网关：四个读接口 + 路由开关（会短暂关一次路由，跑完复位）
node test-host.mjs --power  # 真停 → 真启 → 真重启（判据是 /readyz 与 uptime 归零）
node test-e2e.mjs           # 排程读写 / 签到 / 暂停恢复 / 测活 / 批量巡检
node probe.mjs /api/state   # 单接口探针
node preview/panel-proxy.mjs --probe   # 面板反代 5 项自检
```

`test-host.mjs --power` 与 `test-e2e.mjs` 会**真的操作网关**（停进程、发签到），确认没有任务在跑再执行。

## 目录

```
index.js           宿主半边：密钥解析 + 7866 API + 同源路由 + 面板反代 + 进程启停 + 签到账本
client.js          客户端半边（构建产物，别手改）
src/               客户端源码：00-head → 90-apply 按文件名顺序拼进同一个工厂函数
build-client.mjs   构建 client.js
lib/env.mjs        环境探测（node_modules / 网关配置路径），仓库里不留机器路径
docs/              architecture.md（设计说明）· replica-spec.md（面板复刻规格）· pane-contract.md（写新分区前必读）
preview/           离线预览：vite 打包 + 无头截图 + SSR 冒烟 + 脱敏 fixtures
test-*.mjs         自测；probe.mjs 单接口探针
```

改客户端代码的流程：改 `src/*.js` → `node build-client.mjs` → 刷新 DSH 页面。
改宿主代码：改 `index.js` → 重启 DSH（宿主半边是加载时读进内存的）。

## 已知限制

- 面板 iframe 要求网关开着；网关没起时分区显示「正在读取网关状态…」而不是报错。
- 原生视图的数据面依赖网关 1.16.x 的 `/panel/api/*`；上游改字段会先表现在这一侧（字段口径在 `index.js` 的 `summarize()` 里统一）。
- 签到判定依赖额度包指纹，只认 `hidden:true` 的活动包；主包到期时间会随使用变化，不能当指纹。
- 启动签到记录写 `$DSH_HOME`，写不进去会退到 home / cwd / tmp，失败原因回传 `debug.lastError`。
- 只在 Windows + DSH desktop profile 上验证过；`test-*.mjs` 里的路径全部走环境变量，其他平台需要自备启动方式。

## 许可

MIT，见 [LICENSE](LICENSE)。

仓库内的 fixtures 与示例数据均为脱敏后的合成数据，不含任何真实账号、Cookie 或密钥。
