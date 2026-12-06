// ───────────────────────── 基础组件 ─────────────────────────
//
// 全部按 src/panel.css 里的类写到"结构对得上"为止：类名就是契约，行高/圆角/阴影全在
// CSS 里，组件只负责 DOM 结构与状态，不内联样式（内联样式会和容器查询档位打架）。
//
// 这一层与 dsh-plugin-workbuddy 面板的同名组件一一对应：Card / Row / Pill / Btn /
// Alert / Note / Segmented / Tabs / Table / Metric / Badge / Meter / Stats / Loading。

/** 卡片：面板里所有内容的唯一容器（.dbg-card + h3 标题 + 内边距 18/20）。 */
function Card(props) {
  return h('div', { className: cls2('dbg-card', props.className) },
    props.title ? h('h3', null, props.title) : null,
    props.actions ? h('div', { className: 'dbg-actions' }, props.actions) : null,
    props.children)
}

/** 统一的"正在加载"占位（首帧闪空表格会被当成坏了）。 */
function Loading(props) {
  return h('div', { className: 'dbg-loading' },
    h('span', { className: 'dbg-spinner' }),
    h('span', null, (props && props.text) || '正在读取…'))
}

/** 空态：一句话 + 可选动作。 */
function Empty(props) {
  return h('div', { className: 'dbg-loading', style: { color: 'var(--dsw-alias-label-tertiary)' } },
    h('span', { className: 'dbg-dot' }),
    h('span', null, props.text || '暂无内容'),
    props.action ? h('span', { style: { marginInlineStart: 'auto' } }, props.action) : null)
}

/** 一行 label …… value。值允许是节点（按钮、药丸、进度条）。 */
function Row(props) {
  return h('div', { className: 'dbg-row' },
    h('span', { className: 'dbg-label' }, props.label),
    h('span', { className: 'dbg-value', ...(props.align ? { style: { textAlign: props.align } } : {}) }, props.children))
}

/**
 * 「需要你动手」的一条待办：文案可能很长，所以不能复用 Row（Row 的 space-between
 * 会把右侧按钮挤出卡片边界 —— 参考件踩过，实拍里按钮被裁掉一半）。
 */
function AlertRow(props) {
  return h('div', { className: 'dbg-alert-row' },
    h('div', { className: 'dbg-alert-text' }, props.text),
    props.action ? h('div', { className: 'dbg-alert-action' }, props.action) : null)
}

/** 药丸：状态点 + 文案，永不换行。tone = ok / warn / bad / '' */
function Pill(props) {
  return h('span', { className: cls2('dbg-pill', props.className), ...(props.title ? { title: props.title } : {}) },
    props.dot === false ? null : h('span', { className: cls2('dbg-dot', props.tone) }),
    props.text !== undefined ? props.text : props.children)
}

function Badge(props) {
  return h('span', { className: cls2('dbg-badge', props.tone), title: props.title }, props.children)
}

function Btn(props) {
  return h('button', {
    // 对话页的 hero / header 可能被宿主包在 form 里：没有 type 的按钮默认 submit。
    type: 'button',
    className: cls2('dbg-btn', props.primary ? 'primary' : null, props.className),
    disabled: !!props.disabled,
    onClick: props.onClick,
    title: props.title,
    'aria-label': props['aria-label'],
    'aria-pressed': props['aria-pressed'],
    'aria-expanded': props['aria-expanded'],
  }, props.children)
}

function Alert(props) {
  return h('p', {
    className: cls2('dbg-alert', props.bad ? 'bad' : null),
    role: props.bad ? 'alert' : 'status',
    'aria-live': props.bad ? 'assertive' : 'polite',
  }, props.children)
}

function Note(props) {
  return h('p', { className: cls2('dbg-note', props.className) }, props.children)
}

function SectionTitle(props) {
  return h('div', { className: 'dbg-section-title' }, props.children)
}

function Actions(props) {
  return h('div', { className: cls2('dbg-actions', props.split ? 'split' : null) },
    props.left ? h('div', { className: 'dbg-actions-group' }, props.left) : null,
    props.children,
    props.right ? h('div', { className: 'dbg-actions-group' }, props.right) : null)
}

/** 大号读数 + 小字说明。几个并排回答"整体怎么样"，明细才逐行展开。 */
function Stats(props) {
  return h('div', { className: 'dbg-stats' }, (props.items || []).map((item, index) =>
    h('div', { className: 'dbg-stat', key: item.key || index },
      h('b', { ...(item.tone === 'bad' ? { style: { color: 'light-dark(#dc2626,#f87171)' } } : item.tone === 'warn' ? { style: { color: 'light-dark(#a15c00,#e8a33d)' } } : {}) }, item.value),
      h('span', null, item.label))))
}

/** 进度条：value/max 都给不出比例时退化成 0 宽的条，不显示假进度。 */
/**
 * 进度条。
 *
 * 参考件（workbuddy 面板）的同类组件没有 ole="progressbar" / ria-valuenow，
 * 读屏读到的是一个空 div。复刻时补上：语义、可见数值、标题三者都给。
 */
function Meter(props) {
  const pct = fmtPct(props.value, props.max)
  return h('div', {
    className: 'dbg-meter',
    role: 'progressbar',
    'aria-valuemin': 0,
    'aria-valuemax': 100,
    'aria-valuenow': pct == null ? 0 : pct,
    'aria-label': props.title || undefined,
    title: props.title || undefined,
  }, h('i', { style: { width: (pct == null ? 0 : pct) + '%' } }))
}

function Metric(props) {
  return h('div', { className: cls2('dbg-metric', props.tone) },
    h('span', null, props.label),
    h('b', null, props.value))
}

function Table(props) {
  return h('div', { className: 'dbg-scroll' },
    h('table', { className: cls2('dbg-table', props.className) },
      props.head ? h('thead', null, h('tr', null, props.head.map((cell, index) =>
        h('th', { key: index, className: typeof cell === 'object' && cell ? cell.className : undefined }, typeof cell === 'object' && cell ? cell.text : cell)))) : null,
      h('tbody', null, props.children)))
}

function Input(props) {
  return h('input', {
    type: props.type || 'text',
    className: cls2('dbg-input', props.className),
    value: props.value == null ? '' : props.value,
    placeholder: props.placeholder,
    disabled: props.disabled,
    spellCheck: false,
    style: props.style,
    'aria-label': props['aria-label'],
    onChange: (e) => { if (props.onChange) props.onChange(e.target.value, e) },
    onKeyDown: props.onKeyDown,
  })
}

function Select(props) {
  return h('select', {
    className: cls2('dbg-select', props.className),
    value: props.value == null ? '' : String(props.value),
    disabled: props.disabled,
    'aria-label': props['aria-label'],
    onChange: (e) => { if (props.onChange) props.onChange(e.target.value, e) },
  }, (props.options || []).map((opt) =>
    h('option', { key: String(opt.value), value: String(opt.value) }, opt.label == null ? String(opt.value) : opt.label)))
}

function Textarea(props) {
  return h('textarea', {
    className: cls2('dbg-textarea', props.className),
    value: props.value == null ? '' : props.value,
    placeholder: props.placeholder,
    disabled: props.disabled,
    rows: props.rows || 3,
    style: props.style,
    'aria-label': props['aria-label'],
    onChange: (e) => { if (props.onChange) props.onChange(e.target.value, e) },
    onKeyDown: props.onKeyDown,
  })
}

/**
 * 量一下"当前选中项"的几何，把指示框挪过去。
 *
 * 为什么不用纯 CSS：指示框要**滑过去**（transition left/top/width），纯 CSS 只能靠
 * 兄弟选择器猜位置。参考件两个地方都踩过同一个坑 —— 选项文字宽度变了（切语言 /
 * 数据刷新后数字变长）而 value 没变，effect 不重跑，指示框就停在旧宽度上。所以这里
 * 同时监听 resize 与 ResizeObserver，并且扫描自身容器的尺寸变化。
 */
function useIndicator(deps) {
  const containerRef = useRef(null)
  const [style, setStyle] = useState({ opacity: 0 })
  useEffect(() => {
    if (!containerRef.current || typeof window === 'undefined') return undefined
    const update = () => {
      const root = containerRef.current
      if (!root) return
      const active = root.querySelector('.on')
      if (!active) { setStyle({ opacity: 0 }); return }
      setStyle({
        left: active.offsetLeft + 'px',
        top: active.offsetTop + 'px',
        width: active.offsetWidth + 'px',
        height: active.offsetHeight + 'px',
        opacity: 1,
      })
    }
    update()
    const timer = setTimeout(update, 30)
    window.addEventListener('resize', update)
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    if (ro) ro.observe(containerRef.current)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', update)
      if (ro) ro.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps || [])
  return { containerRef, style }
}

/** 分段胶囊选择器（等比原生 select 好用，同时同步渲染一个隐藏 select 兼容自动化）。 */
function Segmented(props) {
  const options = props.options || []
  const selectRef = useRef(null)
  const { containerRef, style } = useIndicator([props.value, options.map((o) => o.label).join('|')])
  return h('div', { className: cls2('dbg-segmented-wrap', props.className) },
    h('select', {
      ref: selectRef,
      className: 'dbg-select dbg-hidden-select',
      value: String(props.value),
      'aria-label': props.ariaLabel,
      onChange: (e) => { if (props.onChange) props.onChange(e) },
    }, options.map((opt) => h('option', { key: String(opt.value), value: String(opt.value) }, opt.label))),
    h('div', { ref: containerRef, className: cls2('dbg-segmented', style.opacity ? 'has-indicator' : null), role: 'radiogroup', 'aria-label': props.ariaLabel },
      style.opacity ? h('div', { className: 'dbg-segmented-indicator', style }) : null,
      options.map((opt) => h('button', {
        type: 'button',
        key: String(opt.value),
        className: cls2('dbg-segmented-item', String(opt.value) === String(props.value) ? 'on' : null),
        onClick: () => {
          if (selectRef.current) selectRef.current.value = String(opt.value)
          if (props.onChange) props.onChange({ target: { value: opt.value } })
        },
      }, opt.label))))
}

/** 顶部标签栏（比分段控件更"页级"）：下划线指示条 + 页切换动画）。 */
function Tabs(props) {
  const options = props.options || []
  const { containerRef, style } = useIndicator([props.value, options.map((o) => o.label).join('|')])
  return h('div', { ref: containerRef, className: cls2('dbg-tabs', style.opacity ? 'has-indicator' : null), role: 'tablist' },
    style.opacity ? h('div', { className: 'dbg-tab-indicator', style }) : null,
    options.map((opt) => h('button', {
      type: 'button',
      key: String(opt.value),
      role: 'tab',
      'aria-selected': String(opt.value) === String(props.value) ? 'true' : 'false',
      className: cls2('dbg-tab', String(opt.value) === String(props.value) ? 'on' : null),
      onClick: () => { if (props.onChange) props.onChange(opt.value) },
    }, opt.label, opt.count ? h('span', { className: 'dbg-badge' }, String(opt.count)) : null)))
}

/** 圆角悬浮下拉（长列表用；原生 select 在 Windows 是直角菜单，风格割裂）。 */
function Dropdown(props) {
  const options = props.options || []
  const [open, setOpen] = useState(false)
  const [dropUp, setDropUp] = useState(false)
  const wrapRef = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDocDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKey)
    const rect = wrapRef.current ? wrapRef.current.getBoundingClientRect() : null
    if (rect && typeof window !== 'undefined' && rect.bottom + 260 > window.innerHeight) setDropUp(true)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  const current = options.find((opt) => String(opt.value) === String(props.value))
  return h('div', { ref: wrapRef, className: cls2('dbg-dropdown', open ? 'open' : null, dropUp ? 'drop-up' : null) },
    h('button', {
      type: 'button',
      className: 'dbg-dropdown-trigger',
      disabled: props.disabled,
      'aria-haspopup': 'listbox',
      'aria-expanded': open ? 'true' : 'false',
      onClick: () => setOpen((v) => !v),
    }, h('span', null, current ? current.label : (props.placeholder || '请选择')), h('span', { className: 'dbg-dropdown-arrow' }, '▾')),
    open ? h('div', { className: 'dbg-dropdown-menu', role: 'listbox' }, options.map((opt) =>
      h('button', {
        type: 'button',
        key: String(opt.value),
        role: 'option',
        'aria-selected': String(opt.value) === String(props.value) ? 'true' : 'false',
        className: cls2('dbg-dropdown-item', String(opt.value) === String(props.value) ? 'on' : null),
        onClick: () => {
          setOpen(false)
          if (props.onChange) props.onChange(opt.value)
        },
      }, opt.label, opt.hint ? h('span', { className: 'dbg-note', style: { margin: 0 } }, opt.hint) : null))) : null)
}

/** 复制按钮：点了给一次可见反馈（右栏 / 卡片里都在用）。 */
function CopyBtn(props) {
  const [done, setDone] = useState('')
  return h(Btn, {
    title: props.title || '复制',
    onClick: async () => {
      try {
        await copyText(props.text)
        setDone('已复制')
        if (props.onDone) props.onDone(true)
      } catch (error) {
        setDone('复制失败')
        if (props.onDone) props.onDone(false)
      }
      setTimeout(() => setDone(''), 1400)
    },
  }, done || props.label || '复制')
}
