window.__ModuleLoader__.load({
  id: 'dsh-remote-web-gateway',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'remoteWebGateway'
    const SLOT = 'plugins.bundle.config'
    const ADMIN = './remote-web-gateway/admin'
    const DEFAULT_PORT = 18081
    const MIN_PORT = 1024
    const MAX_PORT = 65535
    const MIN_PASSWORD_LENGTH = 14
    const MAX_PASSWORD_BYTES = 256

    const en = {
      heading: 'Remote access settings', loading: 'Loading gateway settings…',
      loadFailed: 'Could not load gateway settings.', retry: 'Retry',
      enabled: 'Enable remote access', publicUrl: 'Public HTTPS URL',
      urlHint: 'Enter the root URL of your HTTPS tunnel.',
      port: 'Local tunnel target port',
      portHint: 'Point your tunnel to 127.0.0.1 on this port. Preserve the public Host header and send X-Forwarded-Proto: https.',
      username: 'Username', password: 'Password',
      passwordHint: 'Use at least 14 characters and at most 256 bytes. Leave blank to keep the saved password.',
      save: 'Save settings', saving: 'Saving…', saved: 'Settings saved.',
      saveFailed: 'Could not save gateway settings.',
      invalidUrl: 'Enter an HTTPS root URL without credentials, a subpath, a query, or a fragment.',
      invalidPort: 'Enter a whole port number from 1024 to 65535.',
      invalidUsername: 'Use 1 to 64 letters (A–Z), digits, periods, underscores, or hyphens for the username.',
      invalidPassword: 'Enter a password of at least 14 characters and at most 256 bytes.',
      status: 'Gateway status', running: 'Running', stopped: 'Enabled, but not running',
      disabled: 'Disabled', unconfigured: 'Setup incomplete',
      copy: 'Copy public URL', copied: 'Public URL copied.',
      copyFailed: 'Could not copy the URL automatically. Select and copy it above.',
      open: 'Open public URL',
    }
    const zh = {
      heading: '远程访问设置', loading: '正在加载网关设置…',
      loadFailed: '无法加载网关设置。', retry: '重试',
      enabled: '启用远程访问', publicUrl: '公网 HTTPS 网址',
      urlHint: '请输入 HTTPS 隧道的根网址。',
      port: '本地隧道目标端口',
      portHint: '将隧道指向 127.0.0.1 上的此端口，保留公网 Host 请求头，并发送 X-Forwarded-Proto: https。',
      username: '用户名', password: '密码',
      passwordHint: '至少输入 14 个字符，最多 256 字节。留空可保留已保存的密码。',
      save: '保存设置', saving: '正在保存…', saved: '设置已保存。',
      saveFailed: '无法保存网关设置。',
      invalidUrl: '请输入 HTTPS 根网址，网址中不能包含凭据、子路径、查询参数或片段。',
      invalidPort: '请输入 1024 到 65535 之间的整数端口号。',
      invalidUsername: '用户名须为 1 到 64 个字符，只能使用英文字母、数字、句点、下划线或连字符。',
      invalidPassword: '请输入至少 14 个字符且不超过 256 字节的密码。',
      status: '网关状态', running: '运行中', stopped: '已启用，未运行',
      disabled: '已停用', unconfigured: '尚未配置完成',
      copy: '复制公网网址', copied: '已复制公网网址。',
      copyFailed: '无法自动复制，请选中并复制上方的网址。',
      open: '打开公网网址',
    }

    const STYLES = `
.dsh-rwg { display: grid; gap: 12px; min-width: 0; }
.dsh-rwg h2, .dsh-rwg p { margin: 0; }
.dsh-rwg h2 { font-size: 16px; }
.dsh-rwg form, .dsh-rwg fieldset, .dsh-rwg-field { display: grid; gap: 6px; }
.dsh-rwg fieldset { gap: 12px; padding: 0; margin: 0; border: 0; min-width: 0; }
.dsh-rwg-field input, .dsh-rwg-button {
  box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l3, currentColor);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2, transparent);
  color: inherit;
  font: inherit;
}
.dsh-rwg-field input { width: 100%; padding: 8px 10px; }
.dsh-rwg-hint { color: var(--dsw-alias-label-secondary, inherit); font-size: 12px; }
.dsh-rwg-check, .dsh-rwg-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dsh-rwg-actions { margin-top: 4px; }
.dsh-rwg-button { min-height: 32px; padding: 5px 11px; text-decoration: none; cursor: pointer; }
.dsh-rwg-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, transparent); }
.dsh-rwg-button:disabled { opacity: .6; cursor: default; }
.dsh-rwg-url, .dsh-rwg [role="alert"] { overflow-wrap: anywhere; }
`

    function publicRoot(value) {
      const text = value.trim()
      if (!/^https:\/\/[^/@\\?#\s]+\/?$/i.test(text)) return null
      try {
        return new URL(text).href
      } catch {
        return null
      }
    }

    function formFrom(status) {
      return {
        enabled: status.enabled,
        publicUrl: status.publicUrl,
        port: String(status.port ?? DEFAULT_PORT),
        username: status.username,
        password: '',
      }
    }

    async function request(method, signal, body) {
      const headers = { 'X-DSH-Remote-Admin': '1' }
      const options = {
        method, headers, signal, mode: 'same-origin', credentials: 'same-origin',
        redirect: 'error', cache: 'no-store',
      }
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json'
        options.body = JSON.stringify(body)
      }
      const response = await fetch(ADMIN, options)
      const data = await response.json().catch(() => null)
      const error = typeof data?.error === 'string' ? data.error : ''
      if (!response.ok || typeof data?.enabled !== 'boolean' ||
          typeof data.publicUrl !== 'string' || typeof data.username !== 'string' ||
          typeof data.configured !== 'boolean' || typeof data.running !== 'boolean') {
        return { error }
      }
      return { status: data }
    }

    function GatewayPanel({ t }) {
      const id = React.useId()
      const activeRequest = React.useRef(null)
      const [attempt, setAttempt] = React.useState(0)
      const [pending, setPending] = React.useState('load')
      const [status, setStatus] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [failure, setFailure] = React.useState(null)
      const [notice, setNotice] = React.useState(null)

      React.useEffect(() => {
        const controller = new AbortController()
        activeRequest.current = controller
        void request('GET', controller.signal).then(({ status, error }) => {
          if (controller.signal.aborted) return
          if (status) {
            setStatus(status)
            setDraft(formFrom(status))
          } else {
            setFailure({ key: 'loadFailed', detail: error })
          }
        }).catch(() => {
          if (!controller.signal.aborted) setFailure({ key: 'loadFailed' })
        }).finally(() => {
          if (!controller.signal.aborted) {
            activeRequest.current = null
            setPending(null)
          }
        })
        return () => {
          activeRequest.current?.abort()
          activeRequest.current = null
        }
      }, [attempt])

      function update(key, value) {
        setDraft(previous => ({ ...previous, [key]: value }))
        setFailure(null)
        setNotice(null)
      }

      async function save(event) {
        event.preventDefault()
        if (activeRequest.current) return
        setFailure(null)
        setNotice(null)
        const enteredUrl = draft.publicUrl.trim()
        const publicUrl = publicRoot(enteredUrl)
        const port = Number(draft.port)
        const username = draft.username.trim()
        if ((draft.enabled || enteredUrl) && !publicUrl) {
          setFailure({ key: 'invalidUrl' })
          return
        }
        if (!/^\d+$/.test(draft.port) || !Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
          setFailure({ key: 'invalidPort' })
          return
        }
        if ((draft.enabled || username) && !/^[a-zA-Z0-9_.-]{1,64}$/.test(username)) {
          setFailure({ key: 'invalidUsername' })
          return
        }
        const needsPassword = draft.enabled && !status.configured && !draft.password
        const invalidPassword = draft.password && (draft.password.length < MIN_PASSWORD_LENGTH ||
          new TextEncoder().encode(draft.password).length > MAX_PASSWORD_BYTES)
        if (needsPassword || invalidPassword) {
          setFailure({ key: 'invalidPassword' })
          return
        }
        const controller = new AbortController()
        activeRequest.current = controller
        setPending('save')
        try {
          const response = await request('POST', controller.signal, {
            enabled: draft.enabled, publicUrl: publicUrl ?? '', port, username, password: draft.password,
          })
          if (controller.signal.aborted) return
          if (response.status) {
            setStatus(response.status)
            setDraft(formFrom(response.status))
            setNotice('saved')
          } else {
            setFailure({ key: 'saveFailed', detail: response.error })
          }
        } catch {
          if (!controller.signal.aborted) setFailure({ key: 'saveFailed' })
        } finally {
          if (!controller.signal.aborted) {
            activeRequest.current = null
            setPending(null)
          }
        }
      }

      const url = status ? publicRoot(status.publicUrl) : null
      async function copyUrl() {
        setNotice(null)
        try {
          await navigator.clipboard.writeText(url)
          setNotice('copied')
        } catch {
          setNotice('copyFailed')
        }
      }

      function field(name, options, hint) {
        const hintId = `${id}-${name}-hint`
        return h('label', { className: 'dsh-rwg-field' },
          h('span', null, t(name)),
          h('input', {
            ...options,
            value: draft[name],
            'aria-describedby': hint ? hintId : undefined,
            onChange: event => update(name, event.target.value),
          }),
          hint && h('span', { className: 'dsh-rwg-hint', id: hintId }, t(hint)),
        )
      }

      const statusKey = status?.running ? 'running' : !status?.enabled ? 'disabled' :
        status.configured ? 'stopped' : 'unconfigured'
      return h('section', { className: 'dsh-rwg', 'aria-labelledby': `${id}-heading` },
        h('style', null, STYLES),
        h('h2', { id: `${id}-heading` }, t('heading')),
        pending === 'load' && h('p', { role: 'status' }, t('loading')),
        failure && h('div', { role: 'alert' },
          h('p', null, t(failure.key)),
          failure.detail && h('p', null, failure.detail),
        ),
        !draft && failure && h('div', null, h('button', {
          className: 'dsh-rwg-button', type: 'button', onClick: () => {
            setFailure(null)
            setPending('load')
            setAttempt(previous => previous + 1)
          },
        }, t('retry'))),
        draft && h(React.Fragment, null,
          h('p', { role: 'status' }, h('strong', null, t('status')), ' · ', t(statusKey)),
          status.error && h('p', { role: 'alert' }, status.error),
          h('form', { noValidate: true, onSubmit: save },
            h('fieldset', { disabled: pending !== null },
              h('label', { className: 'dsh-rwg-check' },
                h('input', {
                  type: 'checkbox', checked: draft.enabled,
                  onChange: event => update('enabled', event.target.checked),
                }),
                t('enabled'),
              ),
              field('publicUrl', { type: 'url', placeholder: 'https://example.com/' }, 'urlHint'),
              field('port', { type: 'number', min: MIN_PORT, max: MAX_PORT, step: 1 }, 'portHint'),
              field('username', { type: 'text', autoComplete: 'username' }),
              field('password', { type: 'password', autoComplete: 'new-password', minLength: MIN_PASSWORD_LENGTH }, 'passwordHint'),
              h('div', { className: 'dsh-rwg-actions' }, h('button', {
                className: 'dsh-rwg-button', type: 'submit',
              }, t(pending === 'save' ? 'saving' : 'save'))),
            ),
          ),
          url && h('div', null,
            h('p', { className: 'dsh-rwg-url' }, url),
            h('div', { className: 'dsh-rwg-actions' },
              h('button', { className: 'dsh-rwg-button', type: 'button', onClick: copyUrl }, t('copy')),
              h('a', { className: 'dsh-rwg-button', href: url, target: '_blank', rel: 'noopener noreferrer' }, t('open')),
            ),
          ),
          h('p', { role: 'status' }, notice && t(notice)),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), `${NS}: dictionaries`)
        ctx.slots.inject(SLOT, () => ctx.slots.register({
          name: SLOT,
          key: 'dsh-remote-web-gateway',
          locale: NS,
        }, ({ t, view }) => view === 'page' ? h(GatewayPanel, { t }) : null))
      },
    }
  },
})
