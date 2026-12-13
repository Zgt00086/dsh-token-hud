// 手机 dsh-go surface：条带 + 面板。与桌面层共享 core，互不引用。
import {
  account, miku, modelsCache, officialState, refreshProviders, liveModels,
  refreshOfficial, computeUsage, desktopStrip, summaryText, STATION_LABEL,
  fmtMoney, fmtTokens, fmtExact, showNum, TICK_MS,
  readState, writeState, beijingDay
} from './core.js'
import { saveToken, clearToken, readToken } from './mod/miku.js'

// 手机面板无法内嵌验证码图：刷新动作把 SVG data URI 复制到剪贴板，浏览器打开后回填 4 位码。
let goCaptchaId = ''

// ── dsh-go surfaces ──────────────────────────────────────────────────────────
function stripText(usage, acc) {
  return desktopStrip(usage, acc).slice(0, 24)
}

function panelData(usage, acc, models) {
  const loggedIn = Boolean(acc?.username)
  const m = (v) => (v === null || v === undefined ? '—' : fmtTokens(v))
  return {
    // 官方归官方、中转归中转
    officialItems: [
      ['余额', officialState.text],
      ['本轮消耗', fmtMoney(usage.turnOfficialCost)],
      ['本会话消耗', fmtMoney(usage.officialCost)]
    ],
    relayItems: [
      ['余额', acc?.balance ?? '—'],
      ['本轮消耗', fmtMoney(usage.turnRelayCost)],
      ['本会话消耗', fmtMoney(usage.relayCost)]
    ],
    // 账户
    accountItems: [
      ['今日消耗', acc?.todayCost ?? '—'],
      ['累计消耗', acc?.totalCost ?? '—'],
      ['今日请求', showNum(acc?.todayRequests)],
      ['今日 / 累计 Token', `${m(acc?.todayTokens)} / ${m(acc?.totalTokens)}`],
      ['今日输入', m(acc?.todayInput)],
      ['今日输出', m(acc?.todayOutput)],
      ['今日缓存命中', m(acc?.todayCached)],
      ['累计请求', showNum(acc?.totalRequests)],
      ['读数时间', acc?.checkedAt ? new Date(acc.checkedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '—']
    ],
    loginLabel: loggedIn ? `已登录 ${acc.username}` : '未登录：展开下方「登录 / 切换账号」',
    loginTone: loggedIn ? 'good' : 'warn',
    // 拆分明细
    breakdown: [
      ['未缓存输入', fmtExact(usage.uncachedInput)],
      ['缓存读取', fmtExact(usage.cacheRead)],
      ['缓存写入', fmtExact(usage.cacheWrite)],
      ['输出', fmtExact(usage.output)]
    ],
    modelItems: models.length
      ? models.map((x) => ({ title: x.name, subtitle: `${x.multiplier} · 输入 ${x.input} / 输出 ${x.output}` }))
      : [{ title: '读取中…', subtitle: '正在从本站拉取模型列表' }],
    // 每个模型在哪一家、用了多少、计了多少价，一眼对账（网关隐藏）
    modelBreakdown: usage.models.filter((x) => x.station !== 'gateway').length
      ? usage.models.filter((x) => x.station !== 'gateway').map((x) => ({
          title: x.name,
          subtitle: `${STATION_LABEL[x.station] ?? x.station} · ${fmtTokens(x.tokens)} · ${
            x.unpriced ? '未计价' : fmtMoney(x.cost)
          }`
        }))
      : [{ title: '本会话还没有用量', subtitle: '' }],
    tiers: [
      ['高峰 tokens', fmtTokens(usage.peakTokens)],
      ['空闲 tokens', fmtTokens(usage.offTokens)],
      ['计费请求', `${usage.requests} 次`],
      ['缓存节省', fmtMoney(usage.saved)],
      ['本会话模型', usage.models.filter((x) => x.station !== 'gateway').length ? usage.models.filter((x) => x.station !== 'gateway').map((x) => x.name).slice(0, 3).join('、') : '—']
    ],
    priceNote: [
      models.length ? '官方按官方价 · 中转按本站实价' : '官方按官方价（本站模型未取到）',
      usage.unpricedTokens > 0 ? `${fmtTokens(usage.unpricedTokens)} tok 旧站模型未计价` : ''
    ].filter(Boolean).join('；')
  }
}

const VIEW = {
  v: 2,
  type: 'stack',
  title: '用量与费用',
  children: [
    {
      type: 'stack',
      label: '官方 DeepSeek',
      children: [{ type: 'keyValue', items: { $: 'data.officialItems' } }]
    },
    {
      type: 'stack',
      label: 'MIKU 中转',
      children: [{ type: 'keyValue', items: { $: 'data.relayItems' } }]
    },
    { type: 'text', text: { $: 'data.priceNote' }, tone: 'muted', style: { size: 'caption' } },
    {
      type: 'collapsible',
      label: '本会话分模型明细',
      children: [{ type: 'list', items: { $: 'data.modelBreakdown' } }]
    },
    {
      type: 'collapsible',
      label: 'MIKU 账户明细 / 登录',
      children: [
        { type: 'keyValue', items: { $: 'data.accountItems' } },
        { type: 'callout', text: { $: 'data.loginLabel' }, tone: { $: 'data.loginTone' } },
        {
          type: 'collapsible',
          label: '登录 / 切换账号',
          children: [
            {
              type: 'form',
              label: '密码只用于本次登录，不保存',
              submit: 'login',
              submitLabel: '登录',
              children: [
                { type: 'textField', label: '用户名', bind: 'data.loginUser', placeholder: 'MIKU 用户名' },
                { type: 'textField', label: '密码', bind: 'data.loginPass', placeholder: '登录密码' },
                { type: 'textField', label: '验证码', bind: 'data.loginCaptcha', placeholder: '先点「刷新验证码」复制图到浏览器查看' }
              ]
            }
          ]
        }
      ]
    },
    {
      type: 'collapsible',
      label: '本站模型与单价（实时）',
      children: [{ type: 'list', items: { $: 'data.modelItems' } }]
    },
    {
      type: 'collapsible',
      label: '拆分明细 / 峰谷',
      children: [
        { type: 'keyValue', items: { $: 'data.breakdown' } },
        { type: 'keyValue', items: { $: 'data.tiers' } }
      ]
    },
    {
      type: 'actions',
      items: [
        { label: '刷新账户', action: 'refreshAccount', style: 'primary' },
        { label: '刷新验证码', action: 'refreshCaptcha' },
        { label: '立即签到', action: 'checkin' },
        { label: '自动签到开关', action: 'checkinToggle' },
        { label: '复制用量', action: 'copyUsage' },
        { label: '退出登录', action: 'logout' }
      ]
    }
  ]
}

export function registerGo(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.strip('strip', (scope, emit, caps) => {
      let stopped = false
      // 内容没变就不推。每秒都推会让 App 每秒重建胶囊，背景会闪一下灰的过去。
      let lastKey = null
      const render = () => {
        if (stopped) return
        try {
          const usage = computeUsage(ctx, scope.sessionId)
          const acc = account.get()
          const text = stripText(usage, acc)
          const tone = acc?.balanceTone === 'bad' ? 'bad' : acc?.balanceTone === 'warn' ? 'warn' : null
          const key = `${text}|${tone ?? ''}`
          if (key === lastKey) return
          lastKey = key
          emit(tone ? { text, icon: 'coin', tone } : { text, icon: 'coin' })
        } catch {
          // 单次读不到数据就跳过这一拍：抛出去会让 App 把胶囊拆掉重建成灰色占位
        }
      }
      // 账户读数是这里仅有的异步输入；官方余额只在面板用
      const tick = () => {
        render()
        void refreshProviders().then(render)
        void account.refresh().then(render)
      }
      tick()
      const timer = setInterval(tick, TICK_MS)
      return () => {
        stopped = true
        clearInterval(timer)
      }
    })

    ctx.dshGo.panel('hud', {
      view: () => VIEW,
      data: (scope, emit, caps) => {
        let stopped = false
        const push = () => {
          if (stopped) return
          try {
            const usage = computeUsage(ctx, scope.sessionId)
            emit(panelData(usage, account.get(), modelsCache.rows))
          } catch {
            // 同上：宁可这一拍不更新，也不要让面板变成「插件出错」
          }
        }
        const tick = () => {
          push()
          void refreshProviders().then(push)
          void account.refresh().then(push)
          void liveModels().then(push)
          void refreshOfficial(ctx, caps).then(push)
        }
        tick()
        const timer = setInterval(tick, TICK_MS)
        return () => {
          stopped = true
          clearInterval(timer)
        }
      },
      actions: {
        // 面板内登录：兼容各版本表单提交的载荷形状
        login: (_scope, event) => {
          const strings = []
          const named = {}
          const walk = (v) => {
            if (typeof v === 'string') { strings.push(v); return }
            if (Array.isArray(v)) { for (const x of v) walk(x); return }
            if (!v || typeof v !== 'object') return
            if (typeof v.bind === 'string' && typeof v.value === 'string') {
              named[String(v.bind).split('.').pop()] = v.value
            }
            for (const [k, x] of Object.entries(v)) {
              if (typeof x === 'string') {
                named[k] = x
                if (k.startsWith('data.')) named[k.split('.').pop()] = x
                walk(x)
              } else walk(x)
            }
          }
          walk(event?.value ?? {})
          const pick = (names) => {
            for (const n of names) if (typeof named[n] === 'string' && named[n] !== '') return named[n]
            return ''
          }
          let username = pick(['loginUser', 'username', 'user', 'u']).trim()
          let password = pick(['loginPass', 'password', 'pass', 'p'])
          const captchaCode = pick(['loginCaptcha', 'captcha', 'code']).trim()
          if (!username || !password) {
            const filled = strings.filter((x) => x !== '' && !x.startsWith('data.') && !x.includes('.'))
            if (!username && filled.length >= 1) username = filled[0].trim()
            if (!password && filled.length >= 2) password = filled[1]
          }
          if (!username || !password) {
            const nothing = Object.keys(named).length === 0 && strings.length === 0
            return { toast: nothing ? '没读到输入框内容，请重开面板' : '请先填写用户名和密码' }
          }
          return {
            pending: { label: '正在登录 MIKU', timeoutMs: 30000 },
            result: async () => {
              try {
                const token = await miku.login(username, password, goCaptchaId, captchaCode)
                await saveToken(token)
                await writeState({ username })
                account.forget()
                const acc = await account.refresh(true)
                return { toast: `已登录 ${acc?.username ?? username}，余额 ${acc?.balance ?? '—'}`, refresh: true }
              } catch (error) {
                return { toast: `登录失败：${String(error?.message || error).slice(0, 26)}` }
              }
            }
          }
        },
        refreshCaptcha: () => ({
          pending: { label: '正在取验证码', timeoutMs: 15000 },
          result: async () => {
            const cap = await miku.captcha()
            goCaptchaId = cap.id
            return {
              copy: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(cap.svg),
              toast: '验证码图已复制：浏览器打开后回填 4 位码'
            }
          }
        }),
        checkin: () => ({
          pending: { label: '正在签到', timeoutMs: 20000 },
          result: async () => {
            const token = await readToken()
            if (!token) return { toast: '还没登录 MIKU' }
            try {
              const r = await miku.checkin(token)
              const message = `签到成功，获得 ¥${Number(r.reward).toFixed(4)}`
              await writeState({ lastCheckin: { date: beijingDay(Date.now()), ok: true, message, at: Date.now() } })
              return { toast: message, refresh: true }
            } catch (error) {
              const message = String(error?.message || error)
              await writeState({ lastCheckin: { date: beijingDay(Date.now()), ok: false, message, at: Date.now() } })
              return { toast: `签到失败：${message.slice(0, 40)}` }
            }
          }
        }),
        checkinToggle: () => ({
          pending: { label: '正在切换', timeoutMs: 10000 },
          result: async () => {
            const state = await readState()
            const enabled = !state.autoCheckin
            await writeState({ autoCheckin: enabled })
            return { toast: enabled ? '自动每日签到已开启' : '自动每日签到已关闭', refresh: true }
          }
        }),
        copyUsage: (scope) => {
          const usage = computeUsage(ctx, scope.sessionId)
          if (usage.tokens === 0) return { toast: '当前会话还没有用量' }
          return {
            copy: summaryText(usage, account.get()),
            toast: '已复制'
          }
        },
        refreshAccount: () => ({
          pending: { label: '正在查询账户', timeoutMs: 30000 },
          result: async () => {
            try {
              const acc = await account.refresh(true)
              if (!acc) return { toast: '还没登录，请展开「登录 / 切换账号」' }
              return { toast: `余额 ${acc.balance}` }
            } catch (error) {
              return { toast: `查询失败：${String(error?.message || error).slice(0, 26)}` }
            }
          }
        }),
        logout: () => ({
          pending: { label: '正在退出', timeoutMs: 15000 },
          result: async () => {
            await clearToken()
            account.forget()
            return { toast: '已退出登录' }
          }
        })
      }
    })
  })
}
