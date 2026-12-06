# 分区组件契约（写 `src/5x-*.js` 前必读）

这个面板是照 `dsh-plugin-workbuddy` 的 DSH 客户端面板 1:1 复刻的豆包版。骨架、组件、
排版档位、交互手感全部照搬，数据面换成本插件自己的接口。**分区组件只写内容，不许自己
引样式、不许自己发明交互。**

## 1. 文件与边界

- 每个分区一个片段文件，文件名 `src/5x-<pane>.js`（构建按文件名排序拼进同一个工厂函数体）。
- 一个文件**只导出一个组件**（用 `function 名字(props)`，函数声明，不要 `const`），组件名固定
  （见 §4 的映射）。除此之外**不要**定义任何顶层变量，免得和其它片段撞名；纯局部常量放组件
  内部或包一层 `function 名字Helpers()`。
- 不要写 `import` / `export` / IIFE；不要碰 `module.exports`。
- 写代码的口径：中文注释解释**为什么**（踩过什么坑、为什么不用更简单那种写法），不要解释
  "这行在干嘛"。参考语音见 `src/30-ui.js` 与 `src/40-shell.js` 的注释。

## 2. 已有可直接用的东西（都在同一个作用域里）

React：`React`、`h`（createElement）、`useState` `useEffect` `useCallback` `useMemo` `useRef` `Fragment`。

组件（`src/30-ui.js`，签名照抄，不要另起一套）：

| 组件 | 用法 |
| --- | --- |
| `Card({title, className, actions, children})` | 面板里所有内容的唯一容器；标题走 `h3` |
| `Loading({text})` | 首帧占位（不要用"空表格"当加载态） |
| `Empty({text, action})` | 空态：一句话 + 可选动作 |
| `Row({label, children, align})` | `label …… value` 一行；children 可以是节点 |
| `AlertRow({text, action})` | 长文案待办（文案会换行，按钮永不被挤出去） |
| `Pill({tone, text, title, dot})` | 状态药丸；tone = `'ok' \| 'warn' \| 'bad' \| ''` |
| `Badge({tone, children})` | 小角标（数字/短标签） |
| `Btn({primary, disabled, onClick, title, children})` | 按钮 |
| `Alert({bad, children})` | 页面级提示条（`bad` 用 alert 语义） |
| `Note({children, className})` | 卡片内的说明小字 |
| `SectionTitle({children})` | 卡内分组标题（带一线上边框） |
| `Actions({split, left, right, children})` | 按钮排；`split` 两端对齐 |
| `Stats({items})` | 大号读数；`items = [{key?, label, value, tone?}]` |
| `Meter({value, max, title})` | 4px 进度条 |
| `Metric({label, value, tone})` | 小卡片读数（网格里用） |
| `Table({head, className, children})` | 表格外壳 + `thead`；`head` 可为 `[{text, className}]`；`children` 是 `<tr>` 数组 |
| `Input({value, onChange, placeholder, type, style, onKeyDown})` | 输入框 |
| `Select({value, options, onChange})` | 原生下拉（`options = [{value, label}]`） |
| `Textarea({value, onChange, rows, placeholder})` | 多行输入 |
| `Segmented({value, options, onChange, ariaLabel})` | 胶囊分段控件（选项少时用） |
| `Tabs({value, options, onChange})` | 顶部标签栏（分区内部再分页时用；选项 `{value,label,count}`） |
| `Dropdown({value, options, onChange, placeholder, disabled})` | 长列表下拉（模型列表用这个） |
| `CopyBtn({text, label, title})` | 复制按钮（自带"已复制"反馈） |

工具函数（`src/00-head.js`）：`fmtInt` `fmtNum` `fmtPct(part,total)` `fmtBytes` `fmtTime`
`fmtClock` `fmtDate` `fmtRelative` `daysLeft` `fmtUptime` `fmtDuration` `cls2(...)`
`truncate(text,max)` `maskSecret` `copyText(text)`。
网络（`src/10-net.js`）：`getJson(path)` `postJson(path, body)` `fetchJson(path, init)`
`useJson(path, {intervalMs, enabled, initial})` → `{data, error, status, loading, at, reload, setData}`。
动作（`src/20-actions.js`）：`apiPower` `apiRouting` `apiCheckin` `apiLiveness` `apiQuota`
`apiTasks` `apiDetail` `apiRename` `apiAccount` `apiOps` `apiSchedule` `apiStartup`
`apiLogs` `apiInsights`、`actionOutcome(body, fallback)`。

**只准用 `src/panel.css` 里已经存在的 `dbg-*` 类**。要用新类名就先在 CSS 里加（`src/panel.css`
是唯一样式来源），或者在 `styles` 属性里写极少量几何（宽度/对齐），**不要**写颜色、圆角、阴影、
字号 —— 那些一写就会在暗色主题和容器查询档位上错。

## 3. props

分区组件收到的 props（由 `src/40-shell.js` 传）：

```
{
  g,            // useGatewayStore() 的返回值：
                //   g.state = useJson('/api/state')  → {data, error, status, loading, reload, setData}
                //   g.power = useJson('/api/power')  → {data:{running,phase,error,pid,...}, ...}
                //   g.busy  // 当前忙碌位字符串（'checkin:<id>' / 'ops:liveness' / ''）
                //   g.run(key, fn, texts) —— 所有写操作的唯一入口（见 §5）
                //   g.pushNotice(text, bad) / g.refresh() / g.adopt(nextState)
  data,         // g.state.data（`/api/state` 的快照，可能为 null）
  running,      // 网关进程在跑吗（以 /api/power 为准）
  gw,           // data.gateway：{version, routingOff, uptimeSec, redisMode, healthy, total, cooling, disabled, stickySessions, proxyWarnings}
  accounts,     // data.accounts 数组（字段由宿主侧 summarize() 归一，见 index.js）
  notReady,     // 未就绪时的一句话（本来由外壳渲染，分区不必重复）
  onOpenPanel,  // 打开网关自带完整面板（null 表示拿不到 panelUrl）
}
```

## 4. 分区映射（组件名 → 文件 → 页签 id）

| 组件 | 文件 | 页签 | 内容一句话 |
| --- | --- | --- | --- |
| `OverviewPane` | 50-overview.js | 概览 | 网关开关卡、读数、待办、最近签到 |
| `AccountsPane` | 51-accounts.js | 账号 | 号卡列表 + 批量 + 详情 |
| `CheckinPane` | 52-checkin.js | 签到 | 自动签到排程 + 今日结果 |
| `UsagePane` | 53-usage.js | 用量 | 额度构成 / 用量趋势 / 模型用量 |
| `ModelsPane` | 54-models.js | 模型 | 模型目录 + 屏蔽 |
| `KeysPane` | 55-keys.js | 密钥 | 客户端密钥列表 |
| `LogsPane` | 56-logs.js | 日志 | 运行日志（筛选 + 复制） |
| `DiagPane` | 57-diag.js | 诊断 | 环境诊断项 + 建议 |
| `ChatPane` | 58-chat.js | 对话 | 直接对话验证网关 |

## 5. 写操作的唯一写法

```js
const out = await g.run('checkin:' + account.id, () => apiCheckin([account.id]), {
  ok: '已签到',                        // 也可以写成 (out) => '已签 ' + out.summary.confirmed + ' 个'
  fail: '签到失败',
  after: (out) => { /* 可选的收尾（例如刷新本页数据） */ },
})
```

`g.run` 已经做了：占忙碌位（`g.busy`）、adopt 回来的 `body.state`、成功/失败内联提示、
清忙碌位、异常兜底。**不要**在分区里自己 `try/catch` 之后 `alert()`/`console.log` 当反馈。
危险操作（停网关、停派发、改名）先 `window.confirm`，再 `g.run`。

## 6. 硬性要求（交付会被逐条检查）

1. `running === false` 或 `data === null` 时，**每个分区都要有明确空态**（一句为什么 + 一个动作），
   不能是白底或"暂无数据"。
2. 首帧读数为空时用 `Loading`，不要先渲染 `0`（"0 个账号"和"还没读到"是两件事）。
3. 所有时间/数字都走 `fmt*`（别手拼 `new Date().toLocaleString()`）。
4. 每个按钮点了都要有可见结果；不能静默成功也不能静默失败。
5. 表格里的长文本列给 `className: 'wrap'`，数字列给 `'num'`，操作列给 `'dbg-actions-col'`。
6. 代码里不要出现 `any` 风格的"以后再说"空实现；拿不到的数据就明确写"上游没有这个字段"。
7. 写完后跑 `node build-client.mjs --check` 确认语法通过（构建产物 `client.js` 由主控统一生成，
   你**不要**跑不带 `--check` 的构建，也不要改 `client.js`）。
