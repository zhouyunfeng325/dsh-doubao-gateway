# dsh-doubao-gateway

把**豆包工作网关**（DoubaoWork2API，`http://127.0.0.1:7865/panel/#/accounts`）搬进 DSH 设置：
设置侧栏里多一项「豆包网关」—— 顶上是一张控制卡（状态 / 开关 / 重启 / 刷新），下面是**网关自带的面板本体**。

> **面板 = 网关自带控制台，原样嵌进来（2026-12-06 第二版）**
>
> 这一版照 `dsh-wb2api-panel`（WorkBuddy2API 的 DSH 插件）逐层复刻：
> 宿主侧起一个反代 **127.0.0.1:7867 → 7865**，剥掉面板的 `X-Frame-Options` / CSP `frame-ancestors`、
> 把 `api_key` 注入进去，于是 iframe 里就是**已登录的原面板**（左侧栏导航 + 顶栏 + 10 个页，一个像素不差）。
> 控制接口：`/__gateway/*`（反代端口，带 CORS）与 `/__doubaogw/*`（DSH 同源）。
>
> - 复刻说明与端口表：**[docs/replica-spec.md](docs/replica-spec.md)** §A–§C
> - 反代自检：`node preview/panel-proxy.mjs --probe`（5 项：面板 200 / 无 XFO / 无 frame-ancestors / 免密钥可读接口 / 控制快照）
>
> 卡片行最右的 `⊞` 可以切到**原生视图**：DSH 里重画的那套九页签面板（签到 / 账号 / 用量 / 模型 / 密钥 / 日志 / 诊断 / 对话），
> 走本插件自己的 `/doubao-gateway/api/*`。默认不显示，只在你想在 DSH 里直接点动作时用。
>
> **宿主改动要完全退出 DeepSeek 再打开**（托盘退出）；只改客户端刷新页面即可。

```
设置
├─ 账号与余额        -10
├─ 通用设置            0
├─ 模型               10
├─ 内置插件           15
├─ Agent 预设         20
├─ 插件市场           40（dshmarket 的 market）
└─ 豆包网关           50  ← 本插件，排在插件相关项之后（最末尾）
```

## v1/v2 的历史说明（保留）

`client.js` 是构建产物（`node build-client.mjs`），源码在 `src/`：`45-panelcard.js` 是控制卡 + iframe，
`40-shell.js` + `5x-*.js` 是原生视图那九页签面板，`70-rail.js` 是右栏三页 + 对话页药丸。

## 原生视图长什么样（v2，`⊞` 切换）

原生渲染（不是 iframe），九页签 + 右栏：


**导航一比一照 wb2api 面板**（`web/src/components/Shell.tsx` 的 `Sidebar` + `index.css` 的 `.wb-sidebar` / `Drawer`），两套模式同一份侧栏：

| | 宽容器（面板里是视口 ≥1024px，这里换成容器 ≥760px） | 窄容器 |
| --- | --- | --- |
| 侧栏 | 常驻左列 `14.5rem`，可收成 `4rem` 图标栏 | 不占位，收进抽屉 |
| 切换 | 顶栏左侧 `variant=ghost` 图标按钮（`LayoutSideContentLeft`），`aria-label` 展开/收起侧边栏，Tooltip 带 `Ctrl+B` | 顶栏左侧 `variant=secondary` 40px 圆形 `☰`（`aria-label="打开菜单"`） |
| 宽度动画 | `transition: width 220ms cubic-bezier(.22,1,.36,1)`，`--dbg-side-w` 在 14.5rem ↔ 4rem 之间切 | — |
| 文字 | `.dbg-side-label` 用 `max-width:11rem→0` + `opacity→0` + `margin-inline-start→0` 淡出；组标题 `max-height→0` | 一直展开 |
| 收起态 | 头部换成 36px「豆」方块（面板是 `WB`）、组间补 24px `Separator`、底部只剩状态圆点 | — |
| 抽屉 | — | `Drawer.Content placement=left` → `Dialog w-64`（256px）+ 遮罩，点遮罩 / 条目收起 |

共同的：条目 `h-9`(36px) / `px-[13px]` / `rounded-xl` / 18px 内联 SVG 图标（不引图标库）、组标题 11px、选中项浅色药丸 + `font-medium`、右侧计数徽标；`Ctrl/⌘+B` 开合（桌面切收起、窄屏开关抽屉），输入框里不抢键；`prefers-reduced-motion` 时不动画；收起状态按面板同构记在 `localStorage` 的 `dsh.doubaoGateway.nav.mode`（`expanded|collapsed`），当前分区记 `.nav.pane`。

内容分成六个分区：**概览 / 签到 / 账号 / 观测 / 日志 / 系统**，只显示当前分区（六个 pane 常驻 DOM，切的是显示）。开关卡、头部状态行、动作行固定在顶部，切分区不丢。

| 区块 | 内容 |
| --- | --- |
| **导航** | 宽容器常驻可收起侧栏、窄容器 `☰` + 抽屉；顶栏标题就是当前分区名。网关没就绪时强制停在「概览」并给一句原因 |
| **开关卡** | 名字 + 状态说明（v1.16.0 · 已运行 1 小时 · 网关地址）+ `● 运行中/已关闭` + **开关** + **重启**（红字，跟 DSH 插件页一个样子） |
| **签到卡** | 自动签到开关（写 `schedule.checkin_task_enabled`，即 Windows 计划任务 `doubaowork2api-checkin` 的开关；网关内置排程 `provider_checkin_enabled` 固定关，避免同分钟双提交）、时点编辑（默认 09:00/21:00，保存时**同步改计划任务触发器**）、今日状态（已签 / 到上限·照排程提交 / 待确认（未到账）/ 失败）、`立即签到全部`、**启动签到结果**（已通过/未通过 · 时间 · 已签x · 到账y/z · 待确认 · 到上限 · 失败）+ `重跑启动签到`、最近一次手动签到结果 |
| 头部 | 路由状态 pill · 版本 · 已运行时长 · 网关地址 · `打开完整面板 ↗` |
| 动作行 | `关闭路由`（/`开启路由`）· `刷新` · `全部签到` · `全部测活` · `全部保活` · `旅行巡检` · `观测数据` · `豆包任务中心 ↗` |
| **账号任务** | 卡片 `任务` 按钮展开，按面板弹窗一行一项：每日签到（已签 / 到上限·照排程提交 / 待确认（未到账）/ 失败 + 连续天数）· 额度到期（今天/N 天后到期 + 剩余 + 日均需消耗）· 测活（正常/失败/未测活）· 保活（按需 + 说明）· 登录态（有效/已过期 + 到期时间），底部 `测活` `立即签到` `打开任务中心 ↗`（→ `https://www.doubao.com/pc/agent-explore?enter_method=fixed_entry`）`关闭` |
| 账号列表 | 每号一张卡：备注名 · **登录身份 `uid …xxxxxx`（会话前缀）** · 可用/暂停/停用 · **今日签到状态** · 余额（有总额时显示 `剩余 / 总额`）· 额度包 · 登录态到期 · 最近测活 · 提示 · `签到` `测活` `暂停选号` `余额` `详情`；名称里没带登录身份指纹时，名称旁会出现可点的「名称未对齐」
| **详情（对齐面板抽屉）** | 展开后按面板分节：状态（在途/冷却/最近成功/延迟/速率/会话到期/出站代理）· 分组与优先级（优先级可改 0–99）· 额度与到期（额度包逐个到期 · 最早到期）· 请求统计（成功/失败、成功率、累计请求、token、成本 credits、平均延迟/速率）· 最近测活 · 签到 · 模型（可用数、测活模型、不接的模型可加可删）· 停止派发/恢复派发（两段确认） |
| 观测 | 用量、客户端密钥条数/最近使用、签到流水（credit_log）、最近 12 条运行日志 |
| **运行日志**（工具栏 `运行日志`） | 五个频道合并成一条时间线：`系统`（网关 log）/`任务`/`动作`（本插件做的每个操作，含失败原因）/`模型调用`（request_logs：账号·模型·HTTP·耗时·首字·密钥·request-id）/`积分`（签到到账）；支持 频道 / 级别（警告及错误、仅错误）/ 关键词 过滤 + 8s 自动刷新 |
| 页脚 | 密钥来源（网关 config.json / 环境变量）· 数据读取时间 |

面板专属（表单型/危险型）保持"一键跳面板"：添加账号、改名/绑代理/模型阻断/账号分组、分组管理、移除账号、导出凭证、密钥增删、配置全量编辑、请求明细、日志清理、版本更新。逐项比对与理由见 [docs/replica-spec.md](docs/replica-spec.md)。

**开关 = 网关进程启停**：

- 打开 → 宿主拉起 `bin/wb2api-panel.exe`（cwd=网关目录，隐藏窗口，stdout/stderr 追加到 `logs/gateway-{out,err}.log`），清掉 `data/power.off`，然后轮询 `/readyz` 直到通过才算成功；**通过后立刻跑一次全量签到并校验结果**；
- 关闭 → 走面板 `POST /panel/api/gateway/exit` 优雅停机，25s 不落地就 `taskkill /F /IM wb2api-panel.exe` 兜底，最后写 `data/power.off`（看门狗不再自动拉起）；
- 重启 → 面板 `POST /panel/api/gateway/restart`，**以 uptime 归零**判断真的换了进程（面板停机时端口可能一直占着，只看端口会误判成功）。

**启动即签到**：插件装了 15s 一轮的监视器，用 `overview.uptime_sec` 反推 boot 键；不管网关是谁拉起的（开关、开机自启计划任务、看门狗、手动双击、面板重启），只要换了进程就认为"启动完毕"，立刻跑全量签到：

- 判据：本轮所有账号 `failed === 0` 才算通过（`confirmed` / `completed` / `pending` 都不算失败）；
- 有失败的号间隔 20s 重试，最多 3 轮；`pending` 单独说明"上游结算中，09:00–23:30 每 10 分钟自动复查"；
- 结果落 `$DSH_HOME/doubao-gateway-startup-checkin.json`（写不进去自动退到 home / cwd / tmp，失败原因回传 `debug.lastError`）；设置页签到卡显示「启动签到 已通过/未通过 · 时间 · 已签x/待确认y/失败z」，也能手动 `重跑启动签到`。

网关自己的 9/21 整点排程与 Windows 计划任务（09:05 / 21:05）**保持不变**，三层并存互不打架。

每个动作都有右下角浮层提示：进行中蓝色、成功绿色、失败红色（失败会在 7 秒里挂在屏幕上）。**成功提示只在实测通过后才弹**——启动要 `/readyz` 通过、重启要观察到新进程。

## 签到判定（2026-12-06 二版）

签到从「按轮次盲目重投」改成「按账本判定」。账本 `logs/checkin-ledger.json` 与计划任务脚本 `checkin-all.ps1` **共用同一份**，也用同一把跨进程锁 `logs/checkin.lock`（Node `openSync(lock,'wx')` / PowerShell `FileMode.CreateNew + FileShare.None`），谁先拿到谁跑，另一个直接降级为不提交。

| 规则 | 值 |
| --- | --- |
| 每号每天 `claim=true` | 最多 **1** 次；仅网络类失败允许补试，累计 ≤ **2** 次 |
| 触发时点 | Windows 计划任务 `doubaowork2api-checkin`：**09:00 / 21:00** 两条 |
| 第二轮（21:00） | 对已提交 / 已签 / 确认中的号只做**只读复查**（强刷额度 + 读回执），绝不重复写 |
| 到账判据 | 三条或关系：`credit_log` 今日流水 / **活动额度包新增**（`hidden:true` 包的 `total+到期时间` 指纹）/ 余额上涨 |
| 没有基线时 | 只建基线，不判到账 —— 集合差是「全部」，否则每个号都会假到账 |
| 当天停手条件 | SETTLED / SIGNED_NO_CREDIT / CAP_REACHED / CONFIRMING / REJECTED / SESSION_DEAD / RISK_CAPTCHA |

为什么不能只看 `credit_log`：实测号「示例账号」的额度包每天在新增，但 `credit_log` 两天没有条目（那条流水只记录网关自己发起的领取结果，不记录上游真实入账），只按流水判定会一直报「到账 0/2」。反过来，主包（`hidden:false`，名字带「剩 5000」那条）的到期时间会随使用变化，拿它做指纹会天天算「新增」——所以指纹只取活动包。

字段口径两处统一：面板原始接口是 `snake_case`（`checked_in_today`），插件 `summarize` 之后是 `camelCase`（`checkedInToday`），读写都做双认。

## 架构：为什么要宿主半边，以及为什么走同源路由

```
DSH 页面（http://127.0.0.1:62803 或 Electron file://）
      │  fetch /doubao-gateway/api/*        ← 首选：宿主 webServer 同源路由（Electron 走 IPC 桥）
      │  fetch http://127.0.0.1:7866/api/*  ← 兜底：独立端口（命令行/非浏览器环境）
      ▼
本插件宿主半边 index.js
      │  带 Bearer <api_key>；启停则是 spawn / taskkill 本机进程
      ▼
豆包网关 127.0.0.1:7865  /panel/api/*
```

**踩过的坑**：最初只有 7866 独立端口，浏览器里报 `Failed to fetch` —— 页面直接 fetch 另一个端口在
桌面端被 fetch 桥挡掉（CORS 头其实是对的，脚本侧 curl 也通）。改成挂宿主 `webServer` 的
`/doubao-gateway` 前缀路由后，浏览器是同源、Electron 由宿主 IPC 桥接，两条路都通；7866 留着当兜底。
同源路由只放行回环来源（`req.socket.remoteAddress` 非回环直接 403），带密钥的活儿仍在宿主侧做。

对外暴露的接口（同源路由与兜底端口同一份实现）：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/power` | 进程状态：`running` / exe 路径 / 网关根目录 / 是否留着 `power.off` |
| POST | `/api/power` | `{"action":"start"\|"stop"\|"restart"}` → 启停/重启后带上刷新过的状态 |
| GET | `/api/startup` | 上一次启动签到的结果 + 监视器诊断（`debug.started/ticks/lastKey/lastError/statePath`） |
| POST | `/api/startup` | 立刻重跑一次启动签到并校验（`{"force":true}`），返回逐号结果与 `verified` |
| GET | `/api/state` | 聚合 `/panel/api/overview` + `/panel/api/providers` + `config.schedule` + `startupCheckin` 成一份快照（没在跑时返回 `running:false`，不是报错） |
| GET | `/api/schedule` | 读自动签到开关与时点（`schedule.provider_checkin_*`，兼保活/余额刷新） |
| POST | `/api/schedule` | 写自动签到：读整份 config → 只改两个键 → 原样写回（面板校验通过才落盘，热生效） |
| POST | `/api/checkin` | `{"ids":[...],"claim":true,"force":false}` 空 ids=全部：**账本制**，每号每天最多 1 次 `claim=true`；已签/到账/确认中的号只做只读复查。返回 `rows[]`（`submitted`/`verdict`/`basis`/`attempt`/`decision`/`quota`）与 `summary`（`settled`/`signed`/`submitted`/`pending`/`failed`/`verifyOnly`/`locked`） |
| GET·POST | `/api/checkin-verify` | 今日对账（只读）：`refresh=1`（默认）逐号强刷额度，`refresh=0` 只用账本基线。每号给 `kind`（SETTLED / SIGNED_NO_CREDIT / CAP_REACHED / CONFIRMING / REJECTED / SESSION_DEAD / RISK_CAPTCHA / FAILED / UNKNOWN）、`basis`、`evidence`、`attempts`、`canSubmit`、`decision` |
| GET | `/api/checkin-ledger` | 签到账本原文 + 路径：`logs/checkin-ledger.json`（每号每天的 attempts / verdict / 额度基线指纹） |
| POST | `/api/liveness` | `{"id":"pa_xxx"}` 单号测活，模型缺省回落 `doubaowork:cn:auto` |
| POST | `/api/ops` | `{"action":"liveness"\|"keepalive"\|"travel"\|"activity"}` 批量巡检（对应面板顶栏那四颗按钮） |
| GET | `/api/logs` | 运行日志聚合：`lines` / `channel`(sys·task·action·model·credit) / `level`(warn·error) / `q` 过滤，返回 `{entries:[{at,channel,level,text}]}` |
| POST | `/api/tasks` | `{"id":"pa_xxx"}` → 账号任务视图（对齐面板「账号任务」弹窗）：每日签到 · 额度到期（最近批次剩余/日均需消耗）· 测活 · 保活 · 登录态 + `taskCenterUrl`（豆包 PC 任务中心） |
| POST | `/api/rename` | `{"id":"pa_xxx","name":"新名字"}` → 走网关「导出→导入」通道改名（先备份 `data/providers.json`，只留最近 5 份），面板与分区同时生效 |
| POST | `/api/detail` | `{"id":"pa_xxx"}` → 单号详情聚合：状态（在途/冷却/最近成功/延迟/速率/会话到期/代理）· 分组与优先级 · 额度与到期（含额度包、最早到期）· 请求统计与成本（成功/失败/成功率/token/credits/平均延迟）· 最近测活 · 签到 · 模型（可用数 / 测活模型 / 不接的模型） |
| POST | `/api/account` | `{"id","action"}`：`pause` / `resume` / `disable` / `revive` / `priority`(0–99) / `join_group` / `leave_group` / `block_models` / `unblock_models`（`models:[]`） |
| GET | `/api/insights` | 用量 + 客户端密钥摘要 + 签到流水 + 最近日志 |
| POST | `/api/routing` | `{"off":true\|false}` → `/panel/api/routing/off` / `on` |
| POST | `/api/quota` | `{"id":"pa_xxx"}` → 去上游 **force 真查一次**，返回 `before/after/verified/changed`：`verified` 要求时间戳前进或数值变化，否则说明还在用缓存 |

兜底端口的来源限制：只回 CORS 头给回环来源（`127.0.0.1` / `localhost` 任意端口）和 `null`/`file://`（Electron）；别的 Origin 直接 403，免受「任意网页借本机浏览器读网关数据 / 关你网关」之害。

## 密钥与地址从哪来

按顺序取第一个命中的：

1. 环境变量 `DOUBAO_GATEWAY_KEY` / `WB2API_API_KEY`
2. `$DSH_HOME/doubao-gateway.json` 的 `apiKey`
3. 网关自己的 `config.json` 的 `api_key`（路径由 `DOUBAO_GATEWAY_CONFIG` 或上面那份 JSON 的 `configPath` 指定）

当前落盘的配置（本机已写好）：

```json
// <DSH_HOME>\doubao-gateway.json
{
  "baseUrl": "http://127.0.0.1:7865",
  "configPath": "<网关目录>/config.json",
  "panelUrl": "http://127.0.0.1:7865/panel/#/accounts"
}
```

网关换端口 / 换目录只改这份 JSON，插件代码不用动。地址也可用 `DOUBAO_GATEWAY_BASE` 覆盖。

## 安装（desktop profile，已完成）

```text
<DSH_HOME>\profiles\desktop\package.json
  dependencies      "dsh-doubao-gateway": "link:<repo>"
  dsh.profile.bundles  末尾追加 "dsh-doubao-gateway"
node_modules\dsh-doubao-gateway -> Junction 到本目录
backup            package.json.bak-doubaogw-20261203-231502
```

**装完必须让 DSH 重新装配一次**：宿主半边会被插件加载器**热挂载**（7866 会立刻起来，日志里有
`[dsh-doubao-gateway] http://127.0.0.1:7866 -> ...`），但设置页那半边（客户端 bundle）要页面重载
或整个 app 重启才会出现在导航里：

1. 先按 `Ctrl+R` 刷新 DSH 页面，`设置（Ctrl+,）` 看有没有「豆包网关」；
2. 还没有就重启进程（重启脚本）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>\restart-dsh.ps1"
```

## 自测

```powershell
cd <repo>

# 只读检查：解析密钥 → 拉真实网关 → 起 7867（避开宿主已占的 7866）→ 四个读接口 + 路由开关
node test-host.mjs

# 进程启停实测：真的 停 → 启 → 重启，每一步都以 readyz / uptime 判成功；跑完必须回到运行中
node test-host.mjs --power

# 全链路实测：排程读写/空时点拒绝/签到/暂停恢复/测活/批量巡检/观测（--liveness 会真发对话与批量巡检）
node test-e2e.mjs --liveness

# 单接口探针：node probe.mjs /api/state      node probe.mjs /api/schedule '{"providerCheckinHours":"9,21"}'
node probe.mjs /api/state

# 客户端半边：真 React 把分区渲染成 HTML，断言开关、签到卡、账号按钮、关闭态都在
node test-client.mjs
```

`test-host.mjs` 会短暂把网关路由**关掉再打开**；`--power` 会真的停一次网关（几秒）。两条跑完都要求
`routingOff = false`、`running = true` 收尾。

## 卸载 / 摘掉

```powershell
# 1) 从 bundle 列表与依赖里去掉（编辑器改也行）
$p = '<DSH_HOME>\profiles\desktop\package.json'
$j = Get-Content $p -Raw | ConvertFrom-Json
$j.dsh.profile.bundles = @($j.dsh.profile.bundles | Where-Object { $_ -ne 'dsh-doubao-gateway' })
$j.dependencies.PSObject.Properties.Remove('dsh-doubao-gateway')
$j | ConvertTo-Json -Depth 6 | Set-Content $p -Encoding UTF8
# 2) 删 junction 与运行时设置
Remove-Item '<DSH_HOME>\profiles\desktop\node_modules\dsh-doubao-gateway' -Force
Remove-Item '<DSH_HOME>\doubao-gateway.json' -Force
# 3) 重启 DSH
```

回滚到改动前（连 profile 一起）：把 `package.json.bak-doubaogw-20261203-231502` 拷回 `package.json`，删 junction，重启。

## 实现要点（踩过的坑）

- **客户端 `exports.inject = ['slots']` 必须写**：客户端 ctx 只放行声明过的服务，否则读 `ctx.slots` 直接报 `service "slots" is not declared by your plugin`。
- **`dsh.client.inject` 只能列磁盘上真实存在的包**：这一版 DSH 没有 `@deepseek-ai/dsh-client-ui-slots`，要写 `@deepseek-ai/dsh-client-ui-settings-general`（它声明了 `settings.section` 这个 slot）。
- **`settings.section` 的 order**：`账号与余额 -10`、`通用设置 0`、`模型 10`、`内置插件 15`、`Agent 预设 20`、`插件市场 40`（dshmarket）；本插件 50，排在最后。想改成紧跟「内置插件」就把 `client.js` 里的 `order: 50` 换成 16–19。
- **未知 section id 的图标**是设置齿轮（外壳里按 id 硬编码图标表），不影响功能。
- 分区组件的 props 只有 `{ close }`，没有其它上下文；数据全靠自己取。
- **页面直接 fetch 另一个端口会失败**：CORS 头给对了、curl 也通，但桌面端渲染进程的 fetch 被桥接层挡住，浏览器里表现为 `Failed to fetch`。取数一律先用同源路径 `/doubao-gateway/api/*`，独立端口只做兜底。
- **改完 `index.js` 要重新装配一次**：宿主半边是加载时读进内存的。最简单是 touch 一下 `profiles/desktop/cordis.patch.yml`（改注释即可）触发 loader 重读，不用重启整个 app；客户端那半刷新页面就行。
- **重启的判据是 uptime 归零**，不是端口通不通——面板停机期间端口可能一直有人应，只看端口会得到"2ms 重启成功"的假结果。
- **启停要走 `data/power.off` 标记**：网关自带看门狗，不留标记会被几秒后自动拉起，开关就变成"关了又自己开"。
- **提示只在实测通过后弹**：启动等 `/readyz`、重启等 uptime 归零；失败就把网关的原始错误（含日志目录路径）弹出来。
- 浮层提示用原生 DOM 挂在 `document.body` 上（`position:fixed` + `z-index:2147483000`），因为客户端半边只拿得到 `React`，没有 `react-dom` 做 portal。

## 文件

| 文件 | 作用 |
| --- | --- |
| `package.json` | 插件清单（`dsh.bundle.patch` + `dsh.client`） |
| `cordis.patch.yml` | bundle patch：`insert` 一行 `dsh-doubao-gateway` |
| `index.js` | 宿主半边：密钥解析 + 7866 反代 + 同源路由 + 进程启停 + 签到/测活/巡检/排程聚合 |
| `client.js` | 客户端半边：`settings.section`「豆包网关」分区（开关卡 + 签到卡 + 账号 + 观测 + 浮层提示） |
| `test-host.mjs` / `test-e2e.mjs` / `test-client.mjs` / `probe.mjs` | 自测与探针 |
| `restart-dsh.ps1` | 重启 DSH（宿主 bundle 生效） |
