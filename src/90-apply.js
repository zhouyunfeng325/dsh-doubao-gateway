// ───────────────────────── 注册 ─────────────────────────
//
// 这一个客户端插件往宿主里挂四样东西（与参考件 dsh-plugin-workbuddy 完全同构）：
//
//   1. `settings.section`        设置里的「豆包网关」分区（九页签的那张面板）
//   2. `sidebarRightTabs`        右栏的 tab 类型（右栏靠它认"这一页存在"）
//   3. `sidebar.right.pane.tab`  右栏正文（keyed 槽，key = tab id）
//      `sidebar.right.pane.tab.title` 右栏 chip 标题（同一个 key）
//   4. `conversation.session.header.utilities`  对话页头那颗状态药丸
//
// 三条与核心插件逐字对齐的硬约束（别凭感觉改）：
//   - `exports.inject = ['slots']` 是**模块级**的 cordis 依赖声明：少了它，纤维会在
//     slots 就绪之前跑起来，注册直接抛错；
//   - 注册项的槽位键是 `name`（不是 `key`：`key` 是 keyed 槽的派发键）；
//   - 注册必须包在 `ctx.slots.inject('<槽位>', …)` 里 —— 等这个槽被声明之后再注册，
//     否则"注册一个还没声明的槽"会抛错并让整个纤维失败（面板就静默消失了）。

function apply(ctx) {
  const slots = ctx.slots || (typeof ctx.get === 'function' ? ctx.get('slots') : undefined)
  if (!slots || typeof slots.register !== 'function') {
    try { console.error('dsh-doubao-gateway: slots 服务不可用，面板没有注册') } catch (e) { /* ignore */ }
    return
  }

  ctx.effect(() => {
    const disposeStyles = insertStyles()
    const disposers = []

    /* ── 1. 设置分区 ── */
    // 排在最末尾：内置插件(15) → Agent 预设(20) → 插件市场(dshmarket 的 market，40) → 豆包网关(50)
    const disposeSection = slots.inject('settings.section', () => slots.register({
      name: 'settings.section',
      id: 'doubao-gateway',
      order: 50,
      label: () => '豆包网关',
    }, PanelCardSection))

    /* ── 2. 右栏的 tab 类型（带 `ctx.get` + 有界重试） ── */
    const RAIL_TAB_RETRY_MS = 250
    const RAIL_TAB_RETRIES = 60 // ≈15s：够跨过 ui-sidebar-right 的 apply
    let railTabDispose = null
    let railTabTries = 0
    let railTabTimer = null
    const registerRailTab = () => {
      if (railTabDispose) return true
      /*
       * 只走 `ctx.get()`，**不读 `ctx.sidebarRightTabs` 属性**：客户端这半边是受限上下文，
       * 读未注入的属性会直接抛 `cannot get property "…" without inject`（cordis 的代理陷阱），
       * 而这条抛错会连带打断整个 apply —— 设置页也会一起没。
       */
      let tabs
      try {
        tabs = typeof ctx.get === 'function' ? ctx.get('sidebarRightTabs') : undefined
      } catch (e) {
        tabs = undefined
      }
      if (!tabs || typeof tabs.register !== 'function') return false
      try {
        const dispose = tabs.register({
          id: RAIL_TAB_ID,
          kind: RAIL_KIND,
          priority: 'extension',
          title: () => '豆包网关',
          // 空右栏会把这些列成入口卡片；`order` 必须给：guide 排序是 left.order - right.order，
          // 缺省会算成 NaN，位置就不确定了。
          guide: [{
            id: 'doubao-gateway',
            kind: RAIL_KIND,
            order: 50,
            title: () => '豆包网关',
            description: () => '运行、签到与账号',
            icon: DoubaoRailGlyph,
          }],
        })
        railTabDispose = typeof dispose === 'function' ? dispose : () => {}
        return true
      } catch (error) {
        try { console.warn('dsh-doubao-gateway: 右栏 tab 类型注册失败', error) } catch (e) { /* ignore */ }
        return false
      }
    }
    const pollRailTab = () => {
      railTabTimer = null
      if (registerRailTab()) return
      railTabTries += 1
      if (railTabTries >= RAIL_TAB_RETRIES) {
        try { console.warn('dsh-doubao-gateway: sidebarRightTabs 一直没出现，右栏那一页保持隐藏') } catch (e) { /* ignore */ }
        return
      }
      // 纯 Node 装配测试里没有 setTimeout：右栏是可选能力，不能因为它打断 apply。
      if (typeof setTimeout !== 'function') return
      railTabTimer = setTimeout(pollRailTab, RAIL_TAB_RETRY_MS)
      if (railTabTimer && typeof railTabTimer.unref === 'function') railTabTimer.unref()
    }
    if (!registerRailTab()) pollRailTab()
    if (railTabTimer) disposers.push(() => { if (railTabTimer) { clearTimeout(railTabTimer); railTabTimer = null } })
    disposers.push(() => { if (railTabDispose) { try { railTabDispose() } catch (e) { /* ignore */ } railTabDispose = null } })

    /* ── 3. 右栏正文与 chip 标题（keyed 槽，key 用同一个 id） ── */
    const railRegistrations = [
      ['sidebar.right.pane.tab', DoubaoRail],
      ['sidebar.right.pane.tab.title', DoubaoRailTitle],
    ]
    for (const [name, component] of railRegistrations) {
      try {
        const dispose = slots.inject(name, () => {
          try {
            return slots.register({ name, key: RAIL_TAB_ID }, component)
          } catch (error) {
            try { console.warn('dsh-doubao-gateway: 右栏槽注册失败', name, error) } catch (e) { /* ignore */ }
            return () => {}
          }
        })
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch (error) {
        try { console.warn('dsh-doubao-gateway: 右栏槽不可用', name, error) } catch (e) { /* ignore */ }
      }
    }

    /* ── 4. 对话页头药丸 ── */
    try {
      const dispose = slots.inject('conversation.session.header.utilities', () => {
        try {
          return slots.register({ name: 'conversation.session.header.utilities', id: 'doubao-gateway-quota', order: 10 }, ChatQuotaPill)
        } catch (error) {
          try { console.warn('dsh-doubao-gateway: 对话页药丸注册失败', error) } catch (e) { /* ignore */ }
          return () => {}
        }
      })
      if (typeof dispose === 'function') disposers.push(dispose)
    } catch (error) {
      try { console.warn('dsh-doubao-gateway: 对话页槽不可用', error) } catch (e) { /* ignore */ }
    }

    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch (e) { /* ignore */ }
      }
      try { disposeSection() } catch (e) { /* ignore */ }
      disposeStyles()
    }
  }, 'doubao-gateway.panel')
}

exports.name = 'dsh-doubao-gateway'
exports.apply = apply
/*
 * 只有 `slots` 是硬依赖。**右栏不能写进这个数组**：
 *   - 旧版 dsh / 未启用右栏时它永远不出现，写进来会让整根纤维等到永远（连设置页一起消失）；
 *   - 而且它由 ui-sidebar-right 用 `ctx.reflect.provide()` 挂上去，不参与 cordis 的 inject
 *     追踪，写进来也不会按预期触发。所以右栏走 `ctx.get()` + 有界重试（见 apply 里）。
 */
exports.inject = ['slots']

/* 供回归用例直接引用，不参与注册。 */
exports.DoubaoGatewayPanel = DoubaoGatewayPanel
exports.PanelCardSection = PanelCardSection
exports.DoubaoRail = DoubaoRail
exports.DoubaoRailTitle = DoubaoRailTitle
exports.DoubaoRailGlyph = DoubaoRailGlyph
exports.ChatQuotaPill = ChatQuotaPill
/* 单个分区也导出：SSR 回归要能逐页渲染（外壳一次只渲染当前页签）。 */
exports.OverviewPane = OverviewPane
exports.AccountsPane = AccountsPane
exports.CheckinPane = CheckinPane
exports.UsagePane = UsagePane
exports.ModelsPane = ModelsPane
exports.KeysPane = KeysPane
exports.LogsPane = LogsPane
exports.DiagPane = DiagPane
exports.ChatPane = ChatPane
exports.PANES = PANES
exports.RAIL_TAB_ID = RAIL_TAB_ID
exports.RAIL_KIND = RAIL_KIND
exports.RAIL_TIERS = RAIL_TIERS
exports.RAIL_HEIGHT_TIERS = RAIL_HEIGHT_TIERS
exports.railTierOf = railTierOf
exports.railHeightTierOf = railHeightTierOf
exports.fmtInt = fmtInt
exports.fmtDuration = fmtDuration
exports.daysLeft = daysLeft
exports.BUILD = BUILD
