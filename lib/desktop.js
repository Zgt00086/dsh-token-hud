// 桌面 DSH Web surface：composer dock 读数 + /token-hud 路由。WorkBuddy 网关隐藏。
import {
  account, miku, modelsCache, officialState, refreshProviders, liveModels,
  refreshOfficial, computeUsage, desktopStrip, summaryText, STATION_LABEL,
  fmtMoney, fmtCostShort, fmtTokens, fmtExact, showNum,
  readState, writeState, beijingDay
} from './core.js'
import { saveToken, clearToken, readToken } from './mod/miku.js'

function desktopData(usage, acc, models) {
  const m = (v) => (v === null || v === undefined ? '—' : fmtTokens(v))
  return {
    strip: desktopStrip(usage, acc),
    // 与官方统计并排的紧凑读数：余额 / 整会话总价 / 本轮总价 / 在用模型数
    totals: {
      balance: acc?.balance && acc.balance !== '—' ? acc.balance : '未登录',
      session: fmtCostShort(usage.cost),
      turn: fmtCostShort(usage.turnCost),
      models: `${usage.models.filter((x) => x.station !== 'gateway').length} 个`
    },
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
    accountItems: [
      ['今日消耗', acc?.todayCost ?? '—'],
      ['累计消耗', acc?.totalCost ?? '—'],
      ['今日 / 累计 Token', `${m(acc?.todayTokens)} / ${m(acc?.totalTokens)}`],
      ['今日输入', m(acc?.todayInput)],
      ['今日输出', m(acc?.todayOutput)],
      ['今日缓存命中', m(acc?.todayCached)],
      ['今日 / 累计请求', `${showNum(acc?.todayRequests)} / ${showNum(acc?.totalRequests)}`],
      ['读数时间', acc?.checkedAt ? new Date(acc.checkedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '—']
    ],
    loggedIn: Boolean(acc?.username),
    loginLabel: acc?.username ? `已登录 ${acc.username}` : '未登录 MIKU',
    breakdown: [
      ['未缓存输入', fmtExact(usage.uncachedInput)],
      ['缓存读取', fmtExact(usage.cacheRead)],
      ['缓存写入', fmtExact(usage.cacheWrite)],
      ['输出', fmtExact(usage.output)],
      ['计费请求', `${usage.requests} 次`],
      ['缓存节省', fmtMoney(usage.saved)]
    ],
    modelBreakdown: usage.models
      .filter((x) => x.station !== 'gateway')
      .map((x) => ({
        name: x.name,
        station: STATION_LABEL[x.station] ?? x.station,
        tokens: fmtTokens(x.tokens),
        cost: x.unpriced ? '未计价' : fmtMoney(x.cost)
      })),
    modelPrices: models.map((x) => ({
      name: x.name,
      multiplier: x.multiplier,
      price: `输入 ${x.input} / 输出 ${x.output}`
    })),
    priceNote: [
      models.length ? '官方按官方价 · 中转按本站实价' : '官方按官方价（本站模型未取到）',
      usage.unpricedTokens > 0 ? `${fmtTokens(usage.unpricedTokens)} tok 旧站模型未计价` : ''
    ].filter(Boolean).join('；')
  }
}

async function desktopSnapshot(ctx, sessionId, caps = {}) {
  await Promise.all([
    refreshProviders(),
    liveModels(),
    refreshOfficial(ctx, caps),
    account.refresh()
  ])
  const usage = computeUsage(ctx, sessionId, true)
  const acc = account.get()
  const state = await readState()
  const data = desktopData(usage, acc, modelsCache.rows)
  data.loginNotice = account.notice()
  data.checkin = {
    enabled: Boolean(state.autoCheckin),
    last: state.lastCheckin ?? null,
    username: state.username || ''
  }
  return {
    strip: desktopStrip(usage, acc),
    data
  }
}

async function readJson(req) {
  if (typeof req.json === 'function') return await req.json()
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

function sendJson(res, value, code = 200) {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*'
  })
  res.end(JSON.stringify(value))
}

async function desktopAction(ctx, sessionId, action, payload = {}) {
  if (action === 'captcha') {
    return await miku.captcha()
  }
  if (action === 'login') {
    const username = String(payload.username || '').trim()
    const password = String(payload.password || '')
    if (!username || !password) return { toast: '请先填写用户名和密码' }
    const token = await miku.login(username, password, payload.captcha_id, payload.captcha_code)
    await saveToken(token)
    await writeState({ username })
    account.forget()
    const acc = await account.refresh(true)
    return { toast: `已登录 ${acc?.username ?? username}，余额 ${acc?.balance ?? '—'}` }
  }
  if (action === 'checkin-toggle') {
    const enabled = Boolean(payload.enabled)
    await writeState({ autoCheckin: enabled })
    return { toast: enabled ? '自动每日签到已开启' : '自动每日签到已关闭', enabled }
  }
  if (action === 'checkin-status') {
    const token = await readToken()
    if (!token) return { loggedIn: false }
    return { loggedIn: true, ...(await miku.checkinStatus(token)) }
  }
  if (action === 'checkin') {
    const token = await readToken()
    if (!token) return { toast: '还没登录 MIKU' }
    let result
    try {
      const r = await miku.checkin(token)
      result = { date: beijingDay(Date.now()), ok: true, message: `签到成功，获得 ¥${Number(r.reward).toFixed(4)}`, at: Date.now() }
    } catch (error) {
      result = { date: beijingDay(Date.now()), ok: false, message: String(error?.message || error), at: Date.now() }
    }
    await writeState({ lastCheckin: result })
    return { toast: result.message, checkin: result }
  }
  if (action === 'logout') {
    await clearToken()
    account.forget()
    return { toast: '已退出登录' }
  }
  if (action === 'refresh') {
    const acc = await account.refresh(true)
    return acc ? { toast: `余额 ${acc.balance}` } : { toast: '还没登录 MIKU' }
  }
  if (action === 'copy') {
    const usage = computeUsage(ctx, sessionId, true)
    if (usage.tokens === 0) return { toast: '当前会话还没有用量' }
    return { copy: summaryText(usage, account.get()), toast: '已复制' }
  }
  return { toast: '未知操作' }
}

export { desktopSnapshot, desktopAction }

export function registerDesktop(ctx) {
  ctx.inject(['webServer'], (scoped) => {
    scoped.effect(
      () => scoped.webServer.register({
        kind: 'prefix',
        path: '/token-hud',
        handler: async (req, res) => {
          const url = new URL(req.url || '/token-hud', 'http://localhost')
          try {
            if (req.method === 'OPTIONS') {
              res.writeHead(204, {
                'access-control-allow-origin': '*',
                'access-control-allow-methods': 'GET,POST,OPTIONS',
                'access-control-allow-headers': 'content-type'
              })
              return res.end()
            }
            if (req.method === 'POST' && url.pathname.startsWith('/token-hud/actions/')) {
              const action = url.pathname.slice('/token-hud/actions/'.length)
              const body = await readJson(req)
              const result = await desktopAction(ctx, url.searchParams.get('sessionId'), action, body)
              return sendJson(res, result)
            }
            if (req.method !== 'GET' || url.pathname !== '/token-hud') {
              return sendJson(res, { error: 'Not found' }, 404)
            }
            const snapshot = await desktopSnapshot(ctx, url.searchParams.get('sessionId'), { locale: 'zh-CN' })
            return sendJson(res, snapshot)
          } catch (error) {
            return sendJson(res, { error: String(error?.message || error).slice(0, 160) }, 400)
          }
        }
      }),
      'local-token-hud: desktop composer HUD data'
    )
  })}
