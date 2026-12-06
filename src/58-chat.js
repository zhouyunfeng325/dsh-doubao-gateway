// ───────────────────────── 对话测试 ─────────────────────────
//
// 这一页存在的理由很具体：**"网关在跑、账号也有额度"不等于"请求真的能通"**。
// 签到/测活验的是凭证，对话验的是整条链路（密钥 → 路由 → 账号池 → 上游 → 计费）。
//
// 两个口径：
//   1. `/v1/chat/completions` 只认**客户端密钥**（宿主端解析，见 `resolveClientKey`）——
//      管理密钥打 /v1 是 401，所以这一页报 401 时要说清"去建客户端密钥"，别让人去查管理密钥。
//   2. 消息与参数由**外壳**持有（`props.chat` / `props.setChat`）：去别的页签看一眼再回来，
//      输入框和对话框还在。放在本组件里的话切页就全没了（参考件踩过这个）。

function ChatPane(props) {
  const { g, running, chat, setChat } = props
  const models = useJson('/api/models', { intervalMs: 120000, enabled: running })
  const list = (models.data && Array.isArray(models.data.models)) ? models.data.models : []

  // 默认模型：优先 auto 通道（最省事），否则取目录第一个。
  useEffect(() => {
    if (chat.model) return
    if (!list.length) return
    const auto = list.find((m) => /:auto$/.test(String(m.id)))
    setChat((prev) => ({ ...prev, model: (auto || list[0]).id }))
  }, [list, chat.model, setChat])

  const busy = !!chat.streaming
  const send = async () => {
    const content = String(chat.input || '').trim()
    if (!content || busy) return
    const messages = chat.messages.concat([{ role: 'user', content }])
    setChat((prev) => ({ ...prev, messages, input: '', streaming: true, error: '' }))
    try {
      const body = await postJson('/api/chat', {
        model: chat.model || undefined,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        maxTokens: chat.maxTokens,
        temperature: chat.temperature,
      })
      const reply = {
        role: 'assistant',
        content: body.text || '（上游返回了空内容）',
        meta: {
          ms: body.ms,
          usage: body.usage,
          finishReason: body.finishReason,
          keyName: body.keyName,
          model: body.model,
        },
      }
      setChat((prev) => ({ ...prev, messages: prev.messages.concat([reply]), streaming: false }))
      g.pushNotice(`对话成功（${fmtDuration(body.ms)}）`, false)
    } catch (error) {
      const message = (error && error.message) || String(error)
      setChat((prev) => ({
        ...prev,
        streaming: false,
        error: /401/.test(message)
          ? message + ' —— 401 通常是"没有可用的客户端密钥"或密钥被停用：到「密钥」页看一眼，或在完整面板里新建一把。'
          : message,
      }))
    }
  }

  const modelOptions = list.map((m) => ({
    value: m.id,
    label: m.name && m.name !== m.id ? `${m.name}（${m.id}）` : m.id,
    hint: m.context_length ? 'ctx ' + fmtInt(m.context_length) : '',
  }))

  if (!running) {
    return h(Card, { title: '对话测试' },
      h(Alert, null, '网关没在跑：对话要经过网关的 /v1 路由，先把它拉起来。'),
      h(Actions, null,
        h(Btn, {
          primary: true,
          disabled: g.busy === 'power:start',
          onClick: () => void g.run('power:start', () => apiPower('start'), { ok: '网关已启动', fail: '网关启动失败' }),
        }, g.busy === 'power:start' ? '启动中…' : '启动网关')))
  }

  return h(Fragment, null,
    h(Card, { title: '对话测试' },
      h(Note, null, '发一条真实请求走完整链路（客户端密钥 → 路由 → 账号池 → 上游）。这条请求会计入网关用量。'),
      h(Row, { label: '模型' },
        modelOptions.length
          ? h(Dropdown, {
            value: chat.model,
            options: modelOptions,
            placeholder: models.loading ? '正在读取模型目录…' : '选择模型',
            onChange: (value) => setChat((prev) => ({ ...prev, model: value })),
          })
          : h('span', { className: 'dbg-note', style: { margin: 0 } },
            models.data ? '网关没有返回模型目录' : '正在读取模型目录…')),
      h(Row, { label: 'max_tokens / temperature' },
        h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center' } },
          h(Input, {
            value: chat.maxTokens,
            type: 'number',
            style: { width: 90 },
            placeholder: '512',
            onChange: (v) => setChat((prev) => ({ ...prev, maxTokens: v })),
            'aria-label': 'max_tokens',
          }),
          h(Input, {
            value: chat.temperature,
            placeholder: '默认',
            style: { width: 90 },
            onChange: (v) => setChat((prev) => ({ ...prev, temperature: v })),
            'aria-label': 'temperature',
          }))),
      chat.error ? h(Alert, { bad: true }, chat.error) : null),

    h(Card, { title: `对话${chat.messages.length ? `（${chat.messages.length} 条）` : ''}` },
      chat.messages.length
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 420, overflow: 'auto', padding: '2px 2px 6px' } },
          chat.messages.map((message, index) => h('div', {
            key: index,
            className: cls2('dbg-msg', message.role === 'user' ? 'user' : 'assistant'),
          },
            message.content,
            message.meta
              ? h('span', { className: 'dbg-msg-meta' },
                [
                  message.meta.model ? String(message.meta.model) : '',
                  message.meta.ms ? fmtDuration(message.meta.ms) : '',
                  message.meta.usage && message.meta.usage.total_tokens != null ? `${fmtInt(message.meta.usage.total_tokens)} tokens` : '',
                  message.meta.finishReason ? 'finish=' + message.meta.finishReason : '',
                  message.meta.keyName ? 'key=' + message.meta.keyName : '',
                ].filter(Boolean).join(' · '))
              : null)))
        : h(Empty, { text: '还没有消息：下面输入一句话发给网关' }),
      h('div', { style: { marginTop: 10 } },
        h(Textarea, {
          value: chat.input,
          rows: 3,
          placeholder: '输入一句话，Ctrl+Enter 发送（这条请求会真的走到豆包上游）',
          onChange: (v) => setChat((prev) => ({ ...prev, input: v })),
          onKeyDown: (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void send()
            }
          },
        }),
        h(Actions, null,
          h(Btn, { primary: true, disabled: busy || !String(chat.input || '').trim(), onClick: () => void send() },
            busy ? '等待回复…' : '发送'),
          chat.messages.length ? h(Btn, { disabled: busy, onClick: () => setChat((prev) => ({ ...prev, messages: [], error: '' })) }, '清空对话') : null,
          h('span', { className: 'dbg-spacer' }),
          h(Note, null, '非流式：一次拿完整回复（流式要宿主端加 SSE 转发，见 docs/replica-spec.md 的"未做"一节）。')))))
}
