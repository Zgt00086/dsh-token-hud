window.__ModuleLoader__.load({
  id: 'local-token-hud',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useMemo, useRef, useCallback } = React
    const { createPortal } = require('react-dom')
    const h = React.createElement

    // 桌面 file:// 页面经 __DSH_TRANSPORT__ 拿 Host origin；浏览器页面用相对路径。
    const transport = typeof window !== 'undefined' ? window.__DSH_TRANSPORT__ : undefined
    const BASE = (location.protocol === 'http:' || location.protocol === 'https:')
      ? ''
      : String(transport?.streamBaseUrl || '').replace(/\/$/, '')

    const CSS = `
.tkhud-anchor{display:inline-flex;min-width:0;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px))}
.tkhud-sep{color:var(--dsw-alias-separator-primary);margin:0 6px}
.tkhud-pill{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;max-width:100%;padding:1px 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap}
.tkhud-pill svg{width:14px;height:14px;flex:none}
button.tkhud-pill{cursor:pointer}
button.tkhud-pill[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
@media (hover:hover){button.tkhud-pill:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}
.tkhud-label{min-width:0;overflow:hidden;text-overflow:ellipsis}
.tkhud-panel{position:fixed;z-index:1100;box-sizing:border-box;width:max-content;min-width:min(300px,calc(100vw - 24px));max-width:min(440px,calc(100vw - 24px));padding:16px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:default;max-height:calc(100dvh - 12px - max(12px,var(--dsh-frame-overlay-top,12px)));overflow-x:hidden;overflow-y:auto;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:max(12px,calc(anchor(top) + 8px));left:max(12px,anchor(left));right:12px;position-try-fallbacks:--tkhud-window,--tkhud-opposite,--tkhud-wide-opposite,--tkhud-tall,--tkhud-viewport;align-self:end;justify-self:start;height:fit-content;min-height:0;margin:0}
.tkhud-title{display:flex;justify-content:space-between;gap:16px;margin-bottom:8px;color:var(--dsw-alias-label-primary);font-weight:500}
.tkhud-title-label{display:inline-flex;align-items:center;gap:6px;min-width:0}
.tkhud-title-label svg{width:14px;height:14px;flex:none}
.tkhud-title-value{font-variant-numeric:tabular-nums}
.tkhud-rule{margin-bottom:10px;border-top:.5px solid var(--dsw-alias-border-l2)}
.tkhud-section{margin-top:14px;font-weight:500;color:var(--dsw-alias-label-primary)}
.tkhud-details{display:grid;grid-template-columns:minmax(88px,auto) minmax(0,1fr);gap:6px 16px;margin:6px 0 0;color:var(--dsw-alias-label-tertiary)}
.tkhud-details dt,.tkhud-details dd{min-width:0;margin:0}
.tkhud-details dd{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;text-align:right;overflow-wrap:anywhere}
.tkhud-note{margin-top:10px;color:var(--dsw-alias-label-tertiary);line-height:1.45}
.tkhud-actions{display:flex;gap:8px;margin-top:12px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l2)}
.tkhud-btn{border:1px solid var(--dsw-alias-border-l1);background:transparent;border-radius:var(--dsw-radius-sm);padding:3px 9px;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer}
.tkhud-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.tkhud-btn:disabled{opacity:.55;cursor:not-allowed}
.tkhud-primary{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.tkhud-field{display:grid;grid-template-columns:52px minmax(0,1fr);align-items:center;gap:8px;margin-top:8px}
.tkhud-row{display:flex;align-items:center;gap:8px;margin-top:8px}
.tkhud-grows{flex:1;min-width:0}
.tkhud-captcha{height:38px;width:auto;border-radius:6px;display:block;background:#fff}
.tkhud-switch{width:34px;height:20px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover);position:relative;cursor:pointer;padding:0;flex:none}
.tkhud-switch.on{background:var(--dsw-alias-label-tertiary)}
.tkhud-switch:disabled{opacity:.55;cursor:not-allowed}
.tkhud-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-specific-menu);transition:left .15s}
.tkhud-switch.on .tkhud-knob{left:16px}
.tkhud-input{box-sizing:border-box;width:100%;padding:4px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-input-bg,var(--dsw-alias-interactive-bg-hover));color:var(--dsw-alias-label-primary);font:inherit;outline:0}
.tkhud-input:focus{border-color:var(--dsw-alias-border-l3)}
.tkhud-toast{margin-top:8px;color:var(--dsw-alias-label-secondary)}
@position-try --tkhud-window{position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:max(12px,calc(anchor(top) + 8px));left:12px;right:12px;margin:0;align-self:safe end;justify-self:safe end}
@position-try --tkhud-opposite{top:max(12px,calc(anchor(bottom) + 8px));bottom:12px;align-self:start}
@position-try --tkhud-wide-opposite{top:max(12px,calc(anchor(bottom) + 8px));bottom:12px;left:12px;right:12px;align-self:start;justify-self:safe end}
@position-try --tkhud-tall{position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:12px;left:max(12px,anchor(left));right:12px;margin:0;align-self:safe start;justify-self:start}
@position-try --tkhud-viewport{position-area:none;inset:max(12px,var(--dsh-frame-overlay-top,12px)) 12px 12px;margin:0;align-self:safe start;justify-self:safe end}
`

    const CoinIcon = () => h('svg', { viewBox: '0 0 16 16', 'aria-hidden': true }, [
      h('circle', { cx: 8, cy: 8, r: 6.35, fill: 'none', stroke: 'currentColor', strokeWidth: 1.2 }),
      h('path', { d: 'M5.4 5.4h5.2M8 5.4v5.2M6 8.8l2 1.8 2-1.8', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
    ])

    const rows = (items) => h('dl', { className: 'tkhud-details' }, (items || []).map(([key, value], i) => [
      h('dt', { key: `k${i}` }, key),
      h('dd', { key: `v${i}` }, value),
    ]))

    function TokenHud({ sessionId }) {
      const [page, setPage] = useState(null)
      const [error, setError] = useState('')
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState('')
      const [toast, setToast] = useState('')
      const [form, setForm] = useState({ username: '', password: '', captcha: '' })
      const [captcha, setCaptcha] = useState(null)
      const [ckStatus, setCkStatus] = useState(null)
      const prevCheckinAt = useRef(null)
      const rootRef = useRef(null)
      const panelRef = useRef(null)
      const aliveRef = useRef(true)
      const anchorName = useMemo(() => `--tkhud-${Math.random().toString(36).slice(2, 10)}`, [])

      const load = useCallback(async (signal) => {
        if (!sessionId) return
        const res = await fetch(`${BASE}/token-hud?sessionId=${encodeURIComponent(sessionId)}`, {
          cache: 'no-store',
          signal,
        })
        const value = await res.json()
        if (!res.ok) throw new Error(value?.error || `请求失败 ${res.status}`)
        if (aliveRef.current) {
          setPage(value)
          setError('')
          const last = value?.data?.checkin?.last
          if (last && prevCheckinAt.current !== null && last.at !== prevCheckinAt.current) {
            setToast(last.message)
          }
          prevCheckinAt.current = last?.at ?? null
        }
      }, [sessionId])

      const post = useCallback(async (action, payload = {}) => {
        const res = await fetch(`${BASE}/token-hud/actions/${action}?sessionId=${encodeURIComponent(sessionId || '')}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const value = await res.json()
        if (!res.ok) throw new Error(value?.error || `操作失败 ${res.status}`)
        return value
      }, [sessionId])

      const loadCaptcha = useCallback(() => {
        post('captcha').then(setCaptcha).catch((e) => setToast(String(e.message || e)))
      }, [post])

      const loadCheckinStatus = useCallback(() => {
        post('checkin-status').then(setCkStatus).catch((e) => setToast(String(e.message || e)))
      }, [post])

      useEffect(() => {
        if (!open) return
        loadCheckinStatus()
        if (!page?.data?.loggedIn) loadCaptcha()
      }, [open, page?.data?.loggedIn, loadCaptcha, loadCheckinStatus])

      const refresh = useCallback(() => {
        load().catch((e) => {
          if (aliveRef.current) {
            setToast('')
            setError(String(e.message || e))
          }
        })
      }, [load])

      useEffect(() => {
        aliveRef.current = true
        const ctrl = new AbortController()
        const tick = () => {
          if (document.hidden || ctrl.signal.aborted) return
          load(ctrl.signal).catch((e) => {
            if (!ctrl.signal.aborted && aliveRef.current) {
              setToast('')
              setError(String(e.message || e))
            }
          })
        }
        tick()
        const timer = setInterval(tick, 3000)
        return () => {
          aliveRef.current = false
          ctrl.abort()
          clearInterval(timer)
        }
      }, [load])

      useEffect(() => {
        if (!open) return
        const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
        const onDown = (e) => {
          if (!rootRef.current?.contains(e.target) && !panelRef.current?.contains(e.target)) setOpen(false)
        }
        document.addEventListener('keydown', onKey)
        document.addEventListener('pointerdown', onDown, true)
        document.addEventListener('click', onDown, true)
        return () => {
          document.removeEventListener('keydown', onKey)
          document.removeEventListener('pointerdown', onDown, true)
          document.removeEventListener('click', onDown, true)
        }
      }, [open])

      const run = async (action, payload = {}) => {
        setBusy(action)
        try {
          const value = await post(action, payload)
          if (value?.copy) {
            if (navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(value.copy)
              setToast(value.toast || '已复制')
            } else {
              setToast('复制失败：剪贴板不可用')
            }
          } else {
            setToast(value?.toast || '')
          }
          if (action === 'login') {
            setForm({ username: '', password: '', captcha: '' })
            refresh()
          }
          if (action === 'checkin' || action === 'checkin-toggle') loadCheckinStatus()
          if (action !== 'copy') refresh()
        } catch (e) {
          setToast(String(e.message || e))
          if (action === 'login') loadCaptcha()
        } finally {
          setBusy('')
        }
      }

      if (!sessionId) return null
      const data = page?.data
      const totals = data?.totals
      const segments = totals ? [
        ['余额', totals.balance],
        ['会话', totals.session],
        ['本轮', totals.turn],
        ['模型', totals.models],
      ] : [['MIKU', error ? '加载失败' : '读取中…']]
      const fullText = segments.map(([label, value]) => `${label} ${value}`).join(' · ')
      const toggle = () => { setOpen(!open); refresh() }
      const titleValue = totals?.balance ?? '—'

      return h('span', { ref: rootRef, style: { anchorName }, className: 'tkhud-anchor' }, [
        h('style', { key: 'css' }, CSS),
        h('button', {
          type: 'button',
          className: 'tkhud-pill',
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          'aria-label': fullText,
          title: fullText,
          onClick: toggle,
        }, [
          h(CoinIcon),
          h('span', { className: 'tkhud-label' }, segments.map(([label, value], i) => h(React.Fragment, { key: i }, [
            i > 0 ? h('span', { className: 'tkhud-sep', 'aria-hidden': true }, '·') : null,
            `${label} ${value}`,
          ]))),
        ]),
        open && createPortal([
          h('div', {
            key: 'panel',
            ref: panelRef,
            className: 'tkhud-panel',
            role: 'dialog',
            'aria-label': '用量与费用',
            style: { positionAnchor: anchorName },
          }, [
            h('div', { className: 'tkhud-title' }, [
              h('span', { className: 'tkhud-title-label' }, [h(CoinIcon), '用量与费用']),
              h('span', { className: 'tkhud-title-value' }, `MIKU 余额 ${titleValue}`),
            ]),
            h('div', { className: 'tkhud-rule', 'aria-hidden': true }),
            h('div', { className: 'tkhud-section' }, '官方 DeepSeek'),
            rows(data?.officialItems),
            h('div', { className: 'tkhud-section' }, 'MIKU 中转'),
            rows(data?.relayItems),
            h('div', { className: 'tkhud-section' }, '本会话 Token'),
            rows(data?.breakdown),
            h('div', { className: 'tkhud-section' }, 'MIKU 账户'),
            rows(data?.accountItems),
            h('div', { className: 'tkhud-section' }, '每日签到'),
            h('div', { className: 'tkhud-row' }, [
              h('button', {
                type: 'button', role: 'switch', 'aria-checked': Boolean(data?.checkin?.enabled),
                className: 'tkhud-switch' + (data?.checkin?.enabled ? ' on' : ''),
                disabled: busy !== '',
                title: '自动每日签到',
                onClick: () => run('checkin-toggle', { enabled: !data?.checkin?.enabled }),
              }, h('span', { className: 'tkhud-knob' })),
              h('span', null, '自动每日签到'),
              h('button', {
                className: 'tkhud-btn tkhud-primary', type: 'button',
                disabled: busy !== '' || !data?.loggedIn || !ckStatus || ckStatus.checkedToday || !ckStatus.eligible,
                onClick: () => run('checkin'),
              }, ckStatus?.checkedToday ? '已签到' : '立即签到'),
            ]),
            h('div', { className: 'tkhud-note' },
              !data?.loggedIn ? '登录后可签到'
                : ckStatus?.checkedToday ? `今日已签到 ¥${Number(ckStatus.todayReward).toFixed(4)}`
                : ckStatus?.eligible ? `签到奖励 ¥${Number(ckStatus.rewardMin).toFixed(2)} ~ ¥${Number(ckStatus.rewardMax).toFixed(2)}`
                : ckStatus ? '暂不可签到：需近 7 天内单笔充值达 10 元'
                : '正在读取签到状态…'),
            data?.checkin?.last ? h('div', { className: 'tkhud-note' },
              `${data.checkin.last.ok ? '上次自动签到成功' : '上次自动签到失败'}：${data.checkin.last.message}`) : null,
            h('div', { className: 'tkhud-section' }, '本会话分模型'),
            rows((data?.modelBreakdown || []).map((x) => [x.name, `${x.station} · ${x.tokens} · ${x.cost}`])),
            h('div', { className: 'tkhud-section' }, '本站模型单价'),
            rows((data?.modelPrices || []).map((x) => [x.name, `${x.multiplier} · ${x.price}`])),
            data?.priceNote ? h('div', { className: 'tkhud-note' }, data.priceNote) : null,
            h('div', { className: 'tkhud-note' }, '会话 / 本轮为官方 + MIKU 合计；余额为 MIKU 中转余额。'),
            !data?.loggedIn ? [
              h('div', { className: 'tkhud-section', key: 'login-title' }, '登录 / 切换账号'),
              data?.loginNotice ? h('div', { className: 'tkhud-toast', key: 'notice' }, data.loginNotice) : null,
              h('form', {
                key: 'login',
                onSubmit: (e) => {
                  e.preventDefault()
                  run('login', { username: form.username, password: form.password, captcha_id: captcha?.id || '', captcha_code: form.captcha })
                },
              }, [
                h('label', { className: 'tkhud-field' }, [
                  h('span', null, '用户名'),
                  h('input', {
                    className: 'tkhud-input', value: form.username, autoComplete: 'username',
                    onChange: (e) => setForm((x) => ({ ...x, username: e.target.value })),
                  }),
                ]),
                h('label', { className: 'tkhud-field' }, [
                  h('span', null, '密码'),
                  h('input', {
                    className: 'tkhud-input', type: 'password', value: form.password, autoComplete: 'current-password',
                    onChange: (e) => setForm((x) => ({ ...x, password: e.target.value })),
                  }),
                ]),
                h('label', { className: 'tkhud-field' }, [
                  h('span', null, '验证码'),
                  h('span', { className: 'tkhud-row tkhud-grows' }, [
                    h('input', {
                      className: 'tkhud-input tkhud-grows', value: form.captcha, maxLength: 4, autoComplete: 'off',
                      placeholder: '4 位验证码',
                      onChange: (e) => setForm((x) => ({ ...x, captcha: e.target.value })),
                    }),
                    h('button', {
                      type: 'button', className: 'tkhud-btn', onClick: loadCaptcha,
                      title: '刷新验证码', 'aria-label': '刷新验证码',
                    }, captcha?.svg
                      ? h('img', {
                          className: 'tkhud-captcha', alt: '验证码',
                          src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(captcha.svg),
                        })
                      : '取验证码'),
                  ]),
                ]),
                h('button', { className: 'tkhud-btn tkhud-primary', type: 'submit', disabled: busy === 'login' }, '登录'),
              ]),
            ] : null,
            h('div', { className: 'tkhud-actions' }, [
              h('button', { className: 'tkhud-btn tkhud-primary', type: 'button', disabled: busy !== '', onClick: () => run('refresh') }, '刷新账户'),
              h('button', { className: 'tkhud-btn', type: 'button', disabled: busy !== '', onClick: () => run('copy') }, '复制用量'),
              data?.loggedIn ? h('button', { className: 'tkhud-btn', type: 'button', disabled: busy !== '', onClick: () => run('logout') }, '退出登录') : null,
            ]),
            (error || toast) ? h('div', { className: 'tkhud-toast' }, error || toast) : null,
          ]),
        ], document.body),
      ])
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'token-hud',
          order: 2,
        }, TokenHud))
      },
    }
  },
})
