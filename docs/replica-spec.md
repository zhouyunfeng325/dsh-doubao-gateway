# WorkBuddy 插件面板 → 豆包网关插件：一比一复刻说明

- 复刻日期：2026-12-06（第二版；第一版的参考件判断有误，见 §A）
- 目标件：`dsh-doubao-gateway`（本文所在插件）

## A. 正确参考件：`dsh-wb2api-panel`（WorkBuddy2API 的 DSH 插件）

**它的设置页 = 一张控制卡 + 一个 iframe 指向宿主反代的原面板。**
面板本体就是网关自带的那套控制台（左侧栏导航 + 毛玻璃顶栏 + 账号池/代理/模型/密钥/用量/请求/积分/任务/配置/日志），
反代把 `X-Frame-Options` / `frame-ancestors` 剥掉、并把 `api_key` 注入进去 —— 嵌进 DSH 就是**已登录的原面板**。

豆包版照它逐层复刻（upstream 从 7863 换成 7865）：

| 层 | 参考件（`dsh-wb2api-panel`） | 豆包版（本插件） |
| --- | --- | --- |
| 反代 | `index.js` `proxyHandler` / `scrub` / `upstreamHeaders` / `onUpgrade`，7864 → 7863 | 同结构，**7867 → 7865**（`DOUBAO_PANEL_PROXY_PORT` 可改） |
| 反代细节 | 剥 `x-frame-options`、删 CSP `frame-ancestors`、`Location` 改端口、补 `Bearer api_key`、删 `accept-encoding`、WebSocket 穿透 | 全部照做，另加一条：HTML 注入"≥860px 也显示侧栏"的样式（见 §B） |
| 控制接口 | `/__gateway/*`（反代端口，带 CORS）+ 同源 `/__wb2api/*` | `/__gateway/*`（7867）+ 同源 `/__doubaogw/*`，`status/start/stop/restart` |
| 设置页 | `client.js` 的 `Section`：控制卡（标题 + 状态药丸 + `v版本 · 已运行 · N 个账号 · pid` + 开关/重启/刷新/↗）+ 面板 iframe + 底部气泡 | 逐条对齐：轮询 15s / 出错 4s、忙时每秒重算"已等几秒"、**按后端真实状态（running / pid 变化）判定动作完成**、忙时点开关=取消等待、成功后 iframe 换 key 重载 |
| 额外 | — | 卡片行多一个 `⊞`：切到第一版做的"原生视图"（九页签面板），默认不显示 |

为什么必须 iframe 而不是把面板重画一遍：面板是 Tailwind 4 + HeroUI v3 + TanStack Router 的整套前端，
还带更新提示、命令面板（Ctrl+K）、主题切换、抽屉、就地编辑 —— 重画只能"像"，做不到"一模一样"。

## B. 端口与那一处样式改动

| 端口 | 谁 | 说明 |
| --- | --- | --- |
| 7865 | 豆包网关本体 | `/panel/` 面板、`/panel/api/*` 接口、`/v1` 模型入口 |
| 7866 | 本插件的 JSON API | `/doubao-gateway/api/*` 的兜底直连（同源路由为主） |
| **7867** | **面板反代** | iframe 指向 `http://127.0.0.1:7867/panel/#/accounts` |

面板自己的断点是 `lg:`（视口 ≥1024px 才出侧栏），而 DSH 设置页内容区通常只有 900 上下 ——
嵌进来会变成"汉堡菜单 + 无侧栏"。反代给 HTML 注入了一段样式：**≥860px 固定显示侧栏 + 隐藏汉堡**，
再窄才回落到抽屉。这是唯一一处对面板自身样式的改动。

## C. 第一版走错的那条路（保留作设计资料）

第一版把参考件当成了另一个插件 `dsh-plugin-workbuddy` 的"九页签设置面板"（11 833 行 / 615 KB），
照它手写了一套 `src/panel.css` + 九页签原生面板。拆解本身没错（产物在
`../_wbplugin/docs/spec-visual.md`、`../_wbplugin/docs/spec-ia.md`），但**那不是用户说的面板**。
这套原生面板现在作为设置页的"原生视图"保留（`⊞` 切换），继续提供 DSH 里的签到/测活/额度/重启等动作。

---

## 0. 参考件（第一版误判的那套）的设计拆解结论

参考件的"面板"其实是**三套 UI**，缺一套就不完整：

| 套件 | 挂载点 | 形态 | 参考件行号 |
| --- | --- | --- | --- |
| 设置分区面板 | `slots.inject('settings.section')`（id `workbuddy`, order 60） | 面板头（标题 + 两行说明 + 状态药丸 + 语言开关）→ 页签条 → 页容器（切页重放入场动画）→ 内联提示条 | 9923–10243 |
| 右栏面板 | `sidebarRightTabs` 注册 tab 类型 + `sidebar.right.pane.tab` / `.title` 两个 keyed 槽 | `.wb-rail → body → inner → (head) / Segmented / (alert) / page(key) → scroll / dock` | 10391–11608 |
| 对话页增强 | `conversation.session.header.utilities`、`conversation.hero.options`、`conversation.chat.turnTail` | 页头额度药丸 / hero 登录按钮 / 本轮扣费 | 10820–11560 |

设计系统的关键事实（决定"1:1"能不能成立）：

1. **样式只有一处真源**：一个 1 107 行的模板字符串（`const CSS`，132–1240），全部类挂在 `.wb-root` 下；
   颜色一律走 `var(--dsw-alias-*, light-dark(浅, 深))` —— 所以面板自动跟随 DSH 主题。
2. **286 个类名**，18 个职责组；没有 `Drawer`、没有 `Kbd`、没有浮层 `Toast`：
   所谓"抽屉"是**表格行内展开**，所谓"提示"是**内联 `Alert` + 4 秒自动消退**。
3. **排版分档靠 `@container`**，阈值 4 宽（<300 / ≥300 / ≥460 / ≥620）+ 3 高（≤419 / ≥420 / ≥720），
   CSS 管排版、JS 管内容（少渲染几条、换短文案）。
4. **指示条靠 JS 量真实几何**（页签、分段控件都是）：文字变长 / 换行 / 切语言都要重测，
   只靠 CSS 猜位置会出现"白框没包住当前标签"。
5. **写操作一律"实测后置"**：回来的是网关/桥的真实状态，不搞"先乐观改成已签到"。

---

## 1. 复刻后的豆包版是什么

```
dsh-doubao-gateway/
  build-client.mjs        # src/*.js → client.js（单文件 lazy-CJS，DSH 客户端只认这一个入口）
  src/
    00-head.js            # 常量 / 格式化 / 样式注入           ← 对应参考件的常量段与 fmt*
    05-css.js             # CSS 插入点（构建时嵌入 panel.css）
    panel.css             # 105 KB / 286 类：参考件 CSS 逐字移植（wb- → dbg- 前缀替换）
    10-net.js             # 取数层：同源路由 + 7866 兜底、useJson（含 setData）
    20-actions.js         # 动作层（15 个 api*）+ useGatewayStore（状态 / 忙碌位 / 提示条）
    30-ui.js              # 基础组件：Card Row Pill Btn Alert Note Actions Stats Meter Metric
                          # Table Segmented Tabs Dropdown Input Select Textarea CopyBtn Loading Empty
    40-shell.js           # 面板外壳：头 / 提示 / 页签条（键盘 + 动画）/ 页容器 / 分区派发
    50-overview.js        51-accounts.js   52-checkin.js   53-usage.js
    54-models.js          55-keys.js       56-logs.js      57-diag.js     58-chat.js
    70-rail.js            # 右栏三页（运行 / 签到 / 账号）+ 对话页状态药丸
    90-apply.js           # 注册四件套（设置分区 / 右栏 tab 类型 / 右栏两个 keyed 槽 / 对话页药丸）
  preview/                # 离线预览与截图（真实 fixtures + 无头 Chrome）
  docs/pane-contract.md   # 分区组件契约（写新分区前必读）
```

### 1.1 分区映射表（参考件 → 豆包版）

| 参考件页签 | 豆包版 | 映射依据 | 取舍 |
| --- | --- | --- | --- |
| `overview` 概览 | `overview` 概览 | 桥状态 → 网关进程；同款大号读数 + 待办条 | 桥启停换成网关启停/重启；控制台启动/迁移等动作无对应物，删 |
| `accounts` 账号 | `accounts` 账号 | 账号卡 + 批量选择 + 行内详情 + 任务展开 + 就地改名 | 参考件的"备份与找回（rebuild/archive）"在豆包没有；绑代理/分组/屏蔽模型不内联，跳完整面板 |
| `usage` 用量 | `usage` 用量 | 参考件 README 的"用量趋势 + 结构 + 模型用量" | 换成网关真实 `totals / series / by_model`；额度构成聚合各号 `packages` |
| `requests` 最近请求 | 并入 `usage` | 两者同源（`/api/usage` 与 `/api/requests` 都是同一份流量账本） | **偏差**：不单开页签，`usage` 里给最近 60 条 + 成功率/耗时 |
| `checkin` 签到 | `checkin` 签到 | 自动签到排程 + 今日结果 + 逐号表 | 参考件签到的是"成长任务"，豆包是"平台账号签到 + 启动签到校验"，语义更窄、加了启动校验卡 |
| `diagnose` 环境诊断 | `diag` 诊断 | 逐项体检 + 可行动建议 + 复制诊断报告 | 8 项全部换成网关侧判据（进程 / readyz / 密钥来源 / 路由 / 账号池 / 登录态 / 排程 / 启动签到） |
| `models` 可用模型 | `models` 模型 | 模型清单 + 只留想要的 | 网关不提供"模型显示偏好"，改成"目录 + 每号屏蔽模型（block/unblock）" |
| `chat` 对话测试 | `chat` 对话 | 一条真实请求验整条链路 | 参考件是流式；豆包版先做非流式（宿主没有 SSE 转发），见 §4 未做清单 |
| `log` 运行日志 | `logs` 日志 | 级别/通道/关键字筛选 + 复制 + 下载 | 通道换成网关的 `sys/task/model/credit/action` |
| —（参考件无） | `keys` 密钥 | 豆包网关有客户端密钥（`sk-…`） | 新增页签；列表遮码、按条按需显示明文 |
| 右栏 `model/checkin/account` | 右栏 `运行/签到/账号` | 同构三页 + 常驻 dock | 参考件"用量上限 / 凭据切换"两卡无对应物 |
| 对话页三槽 | 对话页一槽（状态药丸） | 药丸显示"可用号 / 今日已签 / 剩余额度合计" | 参考件的"hero 登录按钮"（插件自建 OAuth 登录）与"本轮扣费"（按轮记账）在豆包没有对应数据 |

### 1.2 保真清单（逐条可核对）

| # | 参考件的做法 | 豆包版的实现 | 核对点 |
| --- | --- | --- | --- |
| 1 | CSS 单真源、`.wb-root` 作用域 | `src/panel.css` 1 107 行，逐字移植，类前缀 `wb-` → `dbg-`（0 处残留） | `Select-String 'wb-' src/panel.css` → 0 |
| 2 | 颜色走 `var(--dsw-alias-*, light-dark())` | 完全保留；面板根按宿主实际前景色定 `color-scheme` | `40-shell.js` 的 `rootRef` effect |
| 3 | 页签条指示块**量几何** | `useIndicator()`（resize + ResizeObserver + 30ms 补量） | `30-ui.js` |
| 4 | 切页重放入场动画（方向随切换） | `.dbg-tab-panel` + `key=tab` + `dbg-slide-left/right` | `40-shell.js` |
| 5 | 页签键盘导航（←/→/Home/End） | `tabsKeyHandler` | `40-shell.js` |
| 6 | 内联 `Alert` 提示 + 4 秒消退，失败不消退 | `useGatewayStore.pushNotice`（成功 4s、失败常驻） | `20-actions.js` |
| 7 | 卡片 = `.wb-card` + `h3` + 18/20 内边距 | `Card` | `30-ui.js` |
| 8 | `Row`（label…值）/ `AlertRow`（长文案待办）分开 | 同 | `30-ui.js` |
| 9 | 大号读数 `Stats`、4px `Meter` | 同（`Meter` 补了 `role=progressbar`/`aria-valuenow`） | `30-ui.js` |
| 10 | 表格粘性表头 + `num`/`wrap`/`actions-col` 列语义 | 同 | `panel.css` L163–L184 |
| 11 | 批量选择 + 浮动操作条（只在有选中时出现） | 账号页 | `51-accounts.js` |
| 12 | 行内详情（一次只展开一个） | 账号页 `openId` | `51-accounts.js` |
| 13 | 就地改名（Enter 保存 / Esc 取消） | 账号卡 | `51-accounts.js` |
| 14 | 危险操作 `window.confirm` 二次确认 | 关网关 / 停派发（单个与批量）/ 批量停派发 | `50/51-overview/accounts.js` |
| 15 | 复制到剪贴板 + 即时反馈 | `CopyBtn`（"已复制" 1.4s） | `30-ui.js` |
| 16 | 右栏 tab 类型 + 两个 keyed 槽 + `ctx.get` 有界重试 | 同（250ms × 60） | `90-apply.js` |
| 17 | 右栏宽高档位（CSS 排 + JS 内容） | `RAIL_TIERS` / `RAIL_HEIGHT_TIERS` | `70-rail.js` |
| 18 | 右栏常驻 dock（没待办就整条不渲染） | 同 | `70-rail.js` |
| 19 | 对话页状态药丸（刷新只让点呼吸，不改文案） | `ChatQuotaPill` | `70-rail.js` |
| 20 | 对话状态提到容器（切页不丢输入） | `40-shell.js` 的 `chat` state | `40-shell.js` |
| 21 | 页面不可见时停表 / 停轮询 | `useNowTick` 与 `useJson` 的 visibility 门控 | `70-rail.js` / `10-net.js` |
| 22 | 首帧 `Loading`，不先渲染 0 | 每个分区都有 | 各 `5x-*.js` |

---

## 2. 后端补强（不补的话新面板只能写成空壳）

### 2.1 三处数据缺陷（已修）

| # | 缺陷 | 影响 | 修法（`index.js`） |
| --- | --- | --- | --- |
| 1 | `summarize()` 把 `providers.usage` 当对象读 | `usage.requests/tokens/credits` 恒为 `null` → 概览"累计请求"永远不显示 | 新增 `summarizeUsage(rows)`：`usage` 是**数组**（账号×模型×密钥明细），按 `requests / prompt+completion+unknown / charge(charge_known)` 汇总 |
| 2 | `shapeAccount()` 丢掉 `checkin` 的 4 个键 | 今日签到状态只剩 4 个字段，`checked_in_today`、`last_checkin_date` 看不见 | 补 `checkedInToday / lastCheckinDate / lastQueryAt / rewardType` |
| 3 | `readAccountDetail()` 没有 `identity` | 详情页永远"读不到登录身份" | 复用 `readIdentities(cfg)`（读盘 `data/providers.json` 的 `uid_tt` 指纹）补 `identity` |

### 2.2 新增只读路由（上游都已 200，宿主只做整形）

| 路由 | 转发 | 用途 | 备注 |
| --- | --- | --- | --- |
| `GET /api/usage?from&to&hours` | `/panel/api/usage` | 用量页：`totals / series / by_model / by_account / by_key` | 真时间序列，可手写 SVG |
| `GET /api/models` | `/panel/api/models` | 模型页：`{count, warnings, models[]}` | 本机 14 条 |
| `GET /api/keys` | `/panel/api/keys` | 密钥页 | **`secret` 一律遮码**，明细里带 `secretMasked:true` |
| `POST /api/key {id,action:'reveal'}` | `/panel/api/keys` | 按条取明文 | 审计留痕；面板 5 秒后自动重新遮起来 |
| `GET /api/requests?limit` | `/panel/api/request_logs` + `request_metrics` | 用量页的最近请求与成功率 | `limit` 夹到 1–500 |
| `GET /api/credits?limit` | `/panel/api/credit_log` | 签到积分流水 | `total/count/entries/bySource/byAccount` |
| `GET /api/config` | `/panel/api/config` | 只读配置结构 | **整份脱敏**（键名含 `api_key/secret/token/password/cookie/credential` → `<已脱敏 N 字符>`） |
| `POST /api/chat` | `/v1/chat/completions` | 对话测试 | 见下条 |

`/api/chat` 的关键实现细节：**`/v1` 只认客户端密钥**（`sk-…`），管理密钥打 `/v1` 是 401
（实测：`admin 401 / 客户端 sk 200`）。所以宿主去 `/panel/api/keys` 里挑一把启用中的密钥再转发，
401 时返回可行动的报错（"去建一把客户端密钥"），而不是把上游原文甩给用户。

### 2.3 排程写入扩面

`saveSchedule()` 原来只认 `providerCheckinEnabled / providerCheckinHours` 两个键，签到页要能改
保活与额度刷新，所以扩到 7 个键，且**只改 patch 里出现的键**（只关自动签到时不能顺手重置保活时点）。

---

## 3. 与参考件的已知偏差（都是有意为之，写在这里免得被当成 bug）

1. **不做中英双语开关**：参考件有词条表 + 右上角 `EN/中` 开关；豆包版只出中文。
   （面板头右上角那个方形按钮位置保留，改成"刷新"，视觉节奏一致。）
2. **没有 `requests` 独立页签**：并进 `usage`（同源数据，拆两页只会让两边各看一半）。
3. **`logs` 的 `info` 过滤在前端做**：上游 `level=info` 不过滤（实测），所以 `warn/error` 走服务端、
   `info` 本地收窄。
4. **对话是非流式**：宿主没做 SSE 转发；流式要新增 `/api/chat/stream`（§4）。
5. **右栏的高度档位只在 JS 生效**：`.dbg-rail` 是 `container-type: inline-size`，不能查询高度，
   所以 CSS 里那组 `@container dbg-rail (max-height:…)` 是**死的**——参考件同样如此（照搬事实）。
   内容级高度适配由 `RAIL_HEIGHT_TIERS` 负责。
6. **密钥明文不进页面状态**：参考件的凭据是本地文件读取，直接明文；这里列表遮码、按需 reveal。
7. **`Meter` 补了 ARIA**（`role=progressbar` / `aria-valuenow`）：参考件同类组件没有，读屏读不到。

## 4. 未做清单（下一步可以做的，按性价比排）

| # | 能力 | 需要补什么 |
| --- | --- | --- |
| 1 | 对话流式 | 宿主 `GET /api/chat/stream`（SSE 转发上游 `stream:true`）+ 面板增量渲染 |
| 2 | 长任务进度（签到/测活逐号进度条） | 宿主 `GET /api/events`（SSE）推送逐号进度；现在只有一次性 toast |
| 3 | 密钥新建 / 删除 / 重置 | 上游 `keys` 系列只探测到 405（存在但只收 POST），需要实测出准确路径与入参 |
| 4 | 模型路由编辑（默认模型、路由规则） | 上游 `config.model_routes` 写入，需要只改该键的 patch 语义 |
| 5 | 代理 / 分组 / 绑代理表单 | 上游 `proxies/*`、`groups/*` 系列（405，仅 POST），需实测 |
| 6 | 诊断里的"端口占用 / 计划任务" | 纯宿主自建（`netstat`/`schtasks`），上游无对应端点 |
| 7 | 中英双语 | 把 `t()` 词条表搬回来（机制可以参考件，成本主要在词条量） |

## 5. 验证方式（可复跑）

```powershell
cd <repo>
node --check index.js            # 宿主半边语法
node build-client.mjs            # src/*.js → client.js（内含 node --check）
node build-client.mjs --check    # 只做语法检查，不落盘

# 离线预览（不需要 DSH、不需要网关在跑：用 preview/fixtures 的真实快照喂面板）
node preview/capture.mjs         # 抓一份真实数据（宿主 7866 + 上游 7865）
node preview/build.mjs --no-capture
node preview/serve.mjs           # http://127.0.0.1:7871/?view=panel  /  ?view=rail  /  ?view=pane&name=UsagePane
node preview/shoot.mjs           # 无头 Chrome 截图 → preview/shots/（产物不入库）

# 两个不开浏览器的回归
node preview/ssr.mjs             # 13 个组件 × 3 种数据形态的渲染冒烟 + apply 注册链
node preview/host-selftest.mjs   # 直接调宿主 dispatch()：13 条路由 + 3 条口径检查（网关要在跑）
```

预览里的 `main.jsx` 会**原样 eval 构建产物 `client.js`**，并用真实的 `react-dom` 挂载，
还会用桩 slots 真跑一遍 `apply()` —— 注册链、样式注入、右栏重试都走真实代码路径，
所以"预览能起来"本身就是一次集成验证。

### 5.1 本轮实测结果

| 检查 | 结果 |
| --- | --- |
| `node --check index.js` | 通过（2 284 行） |
| `node build-client.mjs` | 通过：**6 388 行 / 317 KB / 17 个片段**，产物 `client.js` 语法自检通过 |
| `preview/ssr.mjs` | **13 个组件 × 3 种数据形态全部无抛错**；`apply()` 注册项 5 条：`settings.section#doubao-gateway`、`sidebarRightTabs(type)#dsh-doubao-gateway/rail`、`sidebar.right.pane.tab[dsh-doubao-gateway/rail]`、`sidebar.right.pane.tab.title[dsh-doubao-gateway/rail]`、`conversation.session.header.utilities#doubao-gateway-quota` |
| `preview/host-selftest.mjs` | **13 条路由全绿**（`/api/usage·models·keys·requests·credits·config·logs·insights·schedule·startup·power·state` = 200，未知路径 = 404）；三条口径检查：`state.usage = {requests:177,...}`（不再是 null）、`keys[0].secret = sk-****…` 已遮码、`/api/config` 里没有明文 `api_key` |
| 截图 | 本地跑 `preview/shoot.mjs` 生成 `preview/shots/`：`panel-overview`、9 个 `pane-*`、`rail`、`rail-wide`（不入库） |

修掉的三个真实缺陷（都在本轮渲染冒烟里现形，不是猜的）：

1. `AccountsPane` 读了没解构的 `notReady` → 整个账号页渲染成空白（浏览器里只看到一片白）；
2. `DoubaoRail` 的常驻 dock 数组没有 `key` → React 报 key 警告；
3. `pane-*` 视图早期先渲染 0 再跳数（模型/密钥页）→ 改为首帧只画 `Loading`。

另外模型页 / 密钥页最初各 8 列，在 760px 设置列里横向溢出去（`操作` 列跑出视口）。
按参考件"列只留必要信息"的口径收窄：模型页去掉 `target`（已在分组徽标里）、可用性文案缩成 `可用/不可用/N 屏蔽`；
密钥页把"允许的目标"并进名称格、"最近使用"并进请求格，8 列 → 6 列。

### 5.2 一个必须说明的副作用

`client.js` 是**构建产物**：`node build-client.mjs` 会整份覆写它。上一版（103 KB 的侧边栏式面板）
已被这次构建覆盖，插件目录里只留了更早的一份 `client.js.bak-card-20261204-203417`（75 KB 的卡片版），
**不是**被覆盖的那一份。上一版的行为在开发期做过逐函数盘点（未随仓库分发）
（6 个 pane / 28 个动作 / 10 处跳面板），要回退行为可以照它重建；但要"原样回滚文件"没有副本。
以后改面板前先 `Copy-Item client.js client.js.bak-<日期>`。

## 6. 装回 DSH

```powershell
# 已经是 link 形态（profile 的 package.json 里是 link:...），不用重装
cd <DSH_HOME>\profiles\desktop

# 只改 client.js → 刷新页面一般就够（若页面还显示旧 build 标记，说明宿主缓存了 bundle，重启一次）
# 改了 index.js（宿主）→ **必须完全退出 DeepSeek 再打开**（托盘退出），否则新路由 404
Stop-Process -Name DeepSeek -Force ; Start-Process "<DSH 安装目录>\DeepSeek.exe"
```

页面能对上号的两个标记：设置里出现「豆包网关」分区（order 50），页面底部/系统卡里的
`客户端 build 20261206-panel-parity-wb`。看不到这两个就说明还在跑旧构建。
