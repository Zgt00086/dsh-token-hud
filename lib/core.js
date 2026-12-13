// local-token-hud — native dsh-go HUD：会话费用（官方/中转分开）+ 自部署网关积分。
// 速度 / 总 tokens / 上下文占用已由 App 原生侧栏显示，这里不再重复。
//
// The dsh-go app draws the manifest surfaces; this file only folds the live
// session's event log and emits strip / panel data. It reuses the same
// replacement + retry semantics as dsh-token-meter's `tokenUsage` projection,
// but keeps per-sample timestamps and models so the peak / off-peak split is
// exact instead of "price everything at now".
import { MikuClient, loadAccount, saveToken, clearToken, showNum, parsePeakWindow, readToken, readState, writeState } from './mod/miku.js'

// 桌面 Web 面板按 profile 读 provider 映射；dsh-go 仍走 profiles/web。
const profileName = () => process.env.DSH_PROFILE || 'desktop'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const name = 'local-token-hud'

const TICK_MS = 3000
const BALANCE_TTL_MS = 5 * 60 * 1000
const RATES = { input: 2, cacheRead: 0.04, output: 8 } // CNY / 1M peak tokens
const HALF = 0.5

const miku = new MikuClient()
const account = loadAccount(miku)

const MODELS_TTL = 10 * 60_000
const modelsCache = { at: 0, rows: [] }
// provider → baseURL：从 profile 的 cordis.patch.yml 读，用来区分官方/中转/网关
const PROVIDER_TTL = 10 * 60_000
const providerMap = { at: 0, map: new Map() }

async function refreshProviders() {
  const now = Date.now()
  if (now - providerMap.at < PROVIDER_TTL) return
  try {
    const home = process.env.DSH_HOME || join(process.env.HOME || '/root', '.dsh')
    const text = await readFile(join(home, 'profiles', profileName(), 'cordis.patch.yml'), 'utf8')
    const map = new Map()
    let cur = null
    for (const line of text.split('\n')) {
      const key = line.match(/^ {6}([A-Za-z0-9_.-]+):\s*$/)
      if (key) { cur = key[1]; continue }
      const url = line.match(/^ {8}baseURL:\s*(\S+)/)
      if (url && cur) map.set(cur, url[1])
    }
    providerMap.map = map
    // 版本号在内容落地后才 bump：否则读盘期间的推送会拿着旧映射进缓存
    providerMap.at = Date.now()
  } catch {
    providerMap.at = now
  }
}
// 峰谷时段与官方价优先用站点配置
const siteState = { ranges: null, weekdaysOnly: true, official: null }
const officialState = { at: 0, text: '—', amount: null, tone: undefined }

// WorkBuddy 自建网关按需求隐藏：不读口令、不轮询、不进任何显示面。
// 实现保留在 lib/mod/gateway.js，恢复时重新接线即可。

function service(ctx, key) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key, false) : undefined
  } catch {
    return undefined
  }
}

const num = (value) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

const totalOf = (b) => b.uncachedInput + b.cacheRead + b.cacheWrite + b.output

function peakRanges() {
  return siteState.ranges ?? [[9 * 60, 12 * 60], [14 * 60, 18 * 60]]
}

/** 峰谷判定：时段来自站点 /api/site-config，默认北京时间工作日 09–12、14–18。 */
function tierAt(time) {
  const t = typeof time === 'number' && Number.isFinite(time) ? time : Date.now()
  const d = new Date(t + 8 * 60 * 60 * 1000)
  const day = d.getUTCDay()
  if (siteState.weekdaysOnly && (day === 0 || day === 6)) return 'off'
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes()
  return peakRanges().some(([a, b]) => minutes >= a && minutes < b) ? 'peak' : 'off'
}

/** 官方价（站点配置优先，回退内置）。 */
function officialPrice(tier) {
  const o = siteState.official
  const p = o ? (tier === 'off' ? o.offPeak : o.peak) : null
  const factor = tier === 'off' ? HALF : 1
  const pick = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback * factor)
  return {
    input: pick(p?.inputMiss, RATES.input),
    cacheRead: pick(p?.inputHit, RATES.cacheRead),
    output: pick(p?.output, RATES.output)
  }
}

/** 这条记录走哪家：官方 / MIKU / 自部署网关 / 未知。按 provider 的 baseURL 判，不靠名字猜。 */
function stationOf(provider, model) {
  if (String(model || '').startsWith('workbuddy/')) return 'gateway'
  const url = String(providerMap.map.get(provider) || '').toLowerCase()
  if (url.includes(':6868')) return 'gateway'
  if (url.includes('mikumc') || url.includes('47.100.106.67')) return 'miku'
  if (url.includes('deepseek.com')) return 'official'
  const p = String(provider || '').toLowerCase()
  if (p.includes('mikumc') || p.includes('miku') || p.includes('君邪')) return 'miku'
  if (p.includes('deepseek')) return 'official'
  return 'unknown'
}

const STATION_LABEL = { official: '官方', miku: 'MIKU', gateway: '网关', unknown: '未知' }

/** 单价：中转用站点实价，官方用官方价；网关走积分不计 CNY；未知与中转无价模型不计价。 */
function priceFor(provider, model, tier) {
  const station = stationOf(provider, model)
  if (station === 'miku') {
    const hit = modelsCache.rows.find((r) => r.name === model || r.id === model)
    const p = hit?.pricing ? (tier === 'off' ? hit.pricing.offPeak : hit.pricing.peak) : null
    if (p && p.inputMiss !== null && p.output !== null) {
      return { input: p.inputMiss, cacheRead: p.inputHit ?? p.inputMiss, output: p.output }
    }
    return null
  }
  if (station === 'official') return officialPrice(tier)
  return null
}

function costOfBucket(b, price = priceFor(b.provider, b.model, b.tier)) {
  if (!price) return null
  return ((b.uncachedInput + b.cacheWrite) * price.input + b.cacheRead * price.cacheRead + b.output * price.output) / 1e6
}

function savedOfBucket(b, price = priceFor(b.provider, b.model, b.tier)) {
  if (!price) return 0
  return Math.max(0, b.cacheRead * (price.input - price.cacheRead)) / 1e6
}

function streamUsage(stream) {
  if (!Array.isArray(stream)) return null
  for (let i = stream.length - 1; i >= 0; i -= 1) {
    const record = stream[i]
    if (record?.type === 'chunk' && record.chunk?.type === 'usage' && record.chunk.usage) return record.chunk.usage
  }
  return null
}

function usageOf(event) {
  if (event === null || typeof event !== 'object') return null
  const data = event.data ?? {}
  if (event.type === 'assistant/chunk') {
    const chunk = data.chunk
    if (!chunk || chunk.type !== 'usage' || !chunk.usage) return null
    return { turn: data.turn, step: data.step, time: event.time, usage: chunk.usage }
  }
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return null
  const usage = data.usage ?? streamUsage(data.stream)
  if (!usage) return null
  return { turn: data.turn, step: data.step, time: event.time, usage }
}

const bucketsOf = (usage) => ({
  uncachedInput: num(usage.inputTokens ?? usage.uncachedInputTokens),
  cacheRead: num(usage.cacheReadTokens),
  cacheWrite: num(usage.cacheWriteTokens),
  output: num(usage.outputTokens)
})

function addTotals(totals, b, sign) {
  totals.uncachedInput = Math.max(0, totals.uncachedInput + sign * b.uncachedInput)
  totals.cacheRead = Math.max(0, totals.cacheRead + sign * b.cacheRead)
  totals.cacheWrite = Math.max(0, totals.cacheWrite + sign * b.cacheWrite)
  totals.output = Math.max(0, totals.output + sign * b.output)
  totals.requests = Math.max(0, totals.requests + sign)
}

const bucketKey = (rec) => `${rec.provider ?? ''}\u0000${rec.model ?? ''}\u0000${rec.tier}`

function addBucket(map, rec, sign) {
  const key = bucketKey(rec)
  const previous = map.get(key)
  const next = {
    provider: rec.provider ?? null,
    model: rec.model ?? null,
    station: rec.station ?? 'unknown',
    tier: rec.tier,
    uncachedInput: Math.max(0, (previous?.uncachedInput ?? 0) + sign * rec.uncachedInput),
    cacheRead: Math.max(0, (previous?.cacheRead ?? 0) + sign * rec.cacheRead),
    cacheWrite: Math.max(0, (previous?.cacheWrite ?? 0) + sign * rec.cacheWrite),
    output: Math.max(0, (previous?.output ?? 0) + sign * rec.output)
  }
  if (totalOf(next) === 0) map.delete(key)
  else map.set(key, next)
}

function emptyUsage() {
  return {
    tokens: 0,
    cost: 0,
    saved: 0,
    cacheHit: null,
    contextPct: null,
    contextWindow: null,
    lastPrompt: null,
    uncachedInput: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    requests: 0,
    turnCost: 0,
    turnTokens: 0,
    officialCost: 0,
    relayCost: 0,
    turnOfficialCost: 0,
    turnRelayCost: 0,
    unpricedTokens: 0,
    turnUnpricedTokens: 0,
    peakTokens: 0,
    offTokens: 0,
    gatewayTokens: 0,
    models: [],
    sessionStart: null,
    turnStart: null
  }
}

/**
 * Fold the complete live session log into one usage summary.
 * @param {object | undefined} session - live Session object.
 * @returns usage summary.
 */
function foldSession(session, excludeGateway = false) {
  const summary = emptyUsage()
  if (!session || typeof session.snapshotEvents !== 'function') return summary

  let events
  try {
    events = session.snapshotEvents()
  } catch {
    return summary
  }
  if (!Array.isArray(events)) return summary

  const totals = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: 0 }
  const buckets = new Map()
  const turnBuckets = new Map()
  let turnNo = null
  let last = null
  let origin = null
  let contextWindow = null
  let lastPrompt = null
  let sessionStart = null
  let turnStart = null

  for (const event of events) {
    try {
      if (sessionStart === null && typeof event.time === 'number') sessionStart = event.time
      if (event.type === 'turn/start' && typeof event.time === 'number') turnStart = event.time
      if (event.type === 'request/header') {
        const config = event.data?.header?.config
        if (config && typeof config.model === 'string' && config.model !== '') {
          origin = { provider: config.provider ?? null, model: config.model }
        }
        continue
      }
      if (event.type === 'request/context') {
        const data = event.data ?? {}
        if (typeof data.contextWindow === 'number' && data.contextWindow > 0) contextWindow = data.contextWindow
        if (typeof data.model === 'string' && data.model !== '') {
          origin = { provider: data.provider ?? null, model: data.model }
        }
        continue
      }
      if (event.type === 'llm/retry-started') {
        if (last && last.turn === event.data?.turn && last.step === event.data?.step) last = null
        continue
      }
      const sample = usageOf(event)
      if (!sample) continue
      if (!Number.isInteger(sample.turn) || !Number.isInteger(sample.step)) continue
      const b = bucketsOf(sample.usage)
      if (totalOf(b) === 0) continue
      const rec = {
        turn: sample.turn,
        step: sample.step,
        time: typeof sample.time === 'number' ? sample.time : null,
        provider: origin?.provider ?? null,
        model: origin?.model ?? null,
        station: stationOf(origin?.provider, origin?.model),
        tier: tierAt(typeof sample.time === 'number' ? sample.time : Date.now()),
        ...b
      }
      // 网关隐藏口径：桌面读数连 token 拆分也不计网关样本
      if (excludeGateway && rec.station === 'gateway') continue
      if (turnNo !== rec.turn) {
        turnBuckets.clear()
        turnNo = rec.turn
      }
      if (last && last.turn === rec.turn && last.step === rec.step) {
        addTotals(totals, last, -1)
        addBucket(buckets, last, -1)
        addBucket(turnBuckets, last, -1)
      }
      addTotals(totals, rec, 1)
      addBucket(buckets, rec, 1)
      addBucket(turnBuckets, rec, 1)
      last = rec
      lastPrompt = b.uncachedInput + b.cacheRead + b.cacheWrite
    } catch {
      // A malformed event must never break the HUD.
    }
  }

  summary.uncachedInput = totals.uncachedInput
  summary.cacheRead = totals.cacheRead
  summary.cacheWrite = totals.cacheWrite
  summary.output = totals.output
  summary.requests = totals.requests
  summary.tokens = totalOf(totals)
  summary.contextWindow = contextWindow
  summary.lastPrompt = lastPrompt
  summary.contextPct =
    lastPrompt !== null && contextWindow !== null ? Math.min(100, (lastPrompt / contextWindow) * 100) : null
  summary.sessionStart = sessionStart
  summary.turnStart = turnStart

  const inputBase = totals.uncachedInput + totals.cacheRead + totals.cacheWrite
  summary.cacheHit = inputBase > 0 ? (totals.cacheRead / inputBase) * 100 : null

  const models = new Map()
  for (const bucket of buckets.values()) {
    const bucketCost = costOfBucket(bucket)
    if (bucket.station === 'gateway') summary.gatewayTokens += totalOf(bucket)
    if (bucketCost === null) {
      if (bucket.station !== 'gateway') summary.unpricedTokens += totalOf(bucket)
    } else {
      summary.cost += bucketCost
      summary.saved += savedOfBucket(bucket)
      if (bucket.station === 'miku') summary.relayCost += bucketCost
      else if (bucket.station === 'official') summary.officialCost += bucketCost
    }
    if (bucket.tier === 'off') summary.offTokens += totalOf(bucket)
    else summary.peakTokens += totalOf(bucket)
    const name = bucket.model ?? '未知模型'
    const mkey = `${bucket.station}\u0000${name}`
    const model = models.get(mkey) ?? { name, station: bucket.station, tokens: 0, cost: 0, unpriced: false }
    model.tokens += totalOf(bucket)
    if (bucketCost === null) model.unpriced = true
    else model.cost += bucketCost
    models.set(mkey, model)
  }
  summary.models = [...models.values()].sort((a, b) => b.cost - a.cost)

  // 本轮（最近一个 turn）
  for (const bucket of turnBuckets.values()) {
    const bucketCost = costOfBucket(bucket)
    summary.turnTokens += totalOf(bucket)
    if (bucketCost === null) {
      summary.turnUnpricedTokens += totalOf(bucket)
      continue
    }
    summary.turnCost += bucketCost
    if (bucket.station === 'miku') summary.turnRelayCost += bucketCost
    else if (bucket.station === 'official') summary.turnOfficialCost += bucketCost
  }
  return summary
}

// ── formatting ───────────────────────────────────────────────────────────────
function fmtMoney(value) {
  const n = Number(value) || 0
  if (n === 0) return '¥0.00'
  if (n < 0.01) return '¥' + n.toFixed(4)
  if (n < 1) return '¥' + n.toFixed(3)
  return '¥' + n.toFixed(2)
}

function fmtCostShort(value) {
  const n = Number(value) || 0
  if (n === 0) return '¥0'
  if (n < 0.01) return '¥' + n.toFixed(3)
  return '¥' + n.toFixed(2)
}

function fmtTokens(value) {
  const n = Number(value) || 0
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'K'
  return String(Math.round(n))
}

function fmtExact(value) {
  return Math.round(Number(value) || 0).toLocaleString('en-US')
}

function fmtPct(value) {
  if (value === null || value === undefined) return '—'
  const n = Number(value) || 0
  return (n >= 10 ? n.toFixed(0) : n.toFixed(1)) + '%'
}

function fmtBalance(amount, currency) {
  const symbol = currency === 'USD' ? '$' : currency === 'CNY' || !currency ? '¥' : currency + ' '
  const n = Math.abs(Number(amount) || 0)
  const text = n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return (Number(amount) < 0 ? '-' : '') + symbol + text
}

function fmtBalanceShort(amount, currency) {
  const symbol = currency === 'USD' ? '$' : '¥'
  const n = Math.abs(Number(amount) || 0)
  if (n >= 10) return symbol + n.toFixed(0)
  if (n >= 1) return symbol + n.toFixed(1)
  return symbol + n.toFixed(2)
}

// ── 官方 DeepSeek 余额（引擎服务，取不到显示 —）─────────────────────────────
function normalizeOfficial(value) {
  if (!value || value.status !== 'ready' || !Array.isArray(value.value)) return null
  const wallets = value.value
    .map((w) => ({ currency: w?.currency, amount: Number(w?.balance) }))
    .filter((w) => Number.isFinite(w.amount))
  if (wallets.length === 0) return null
  const chosen = wallets.find((w) => w.currency === 'CNY') ?? wallets[0]
  const bonus = (Array.isArray(value.bonusWallets) ? value.bonusWallets : [])
    .filter((w) => w?.currency === chosen.currency)
    .reduce((sum, w) => sum + (Number(w?.balance) || 0), 0)
  return { amount: chosen.amount + bonus, currency: chosen.currency }
}

async function refreshOfficial(ctx, caps) {
  const svc = service(ctx, 'deepseekAccount')
  if (!svc || typeof svc.getBalance !== 'function') return
  if (Date.now() - officialState.at < BALANCE_TTL_MS) return
  try {
    const picked = normalizeOfficial(await svc.getBalance({
      version: '0.2.1',
      locale: caps?.locale || 'zh-CN',
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60
    }))
    officialState.at = Date.now()
    if (!picked) return
    officialState.amount = picked.amount
    officialState.text = fmtBalance(picked.amount, picked.currency)
  } catch {
    officialState.at = Date.now()
  }
}

// ── 本站模型与峰谷配置（实时拉取，不预设）──────────────────────────────────
async function liveModels() {
  if (modelsCache.rows.length && Date.now() - modelsCache.at < MODELS_TTL) return modelsCache.rows
  try {
    const [rows, site] = await Promise.all([miku.models(), miku.site().catch(() => null)])
    if (rows.length) {
      modelsCache.rows = rows
      modelsCache.at = Date.now()
    }
    if (site) {
      const ranges = parsePeakWindow(site.peakWindow)
      if (ranges) siteState.ranges = ranges
      siteState.weekdaysOnly = !/每天|每日/.test(site.peakWindow || '')
      if (site.official?.peak && site.official?.offPeak) siteState.official = site.official
    }
  } catch {
    // 接口临时不可达：保留上次列表与时段
  }
  return modelsCache.rows
}

// ── session lookup + short cache ─────────────────────────────────────────────
let usageCache = { sessionId: null, at: 0, value: null }

function computeUsage(ctx, sessionId, excludeGateway = false) {
  if (!sessionId) return emptyUsage()
  const now = Date.now()
  if (
    usageCache.sessionId === sessionId &&
    usageCache.excludeGateway === excludeGateway &&
    now - usageCache.at < 1000 &&
    usageCache.prices === modelsCache.at &&
    usageCache.providers === providerMap.at
  ) {
    return usageCache.value
  }
  const sessions = service(ctx, 'sessions')
  const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
  const value = foldSession(session, excludeGateway)
  usageCache = { sessionId, excludeGateway, at: now, value, prices: modelsCache.at, providers: providerMap.at }
  return value
}

function desktopStrip(usage, acc) {
  const balance = acc?.balance && acc.balance !== '—' ? ` ${acc.balance}` : ' 未登录'
  const turn = usage.turnRelayCost > 0 ? ` · 本轮${fmtCostShort(usage.turnRelayCost)}` : ''
  return `MIKU${balance} · 会话${fmtCostShort(usage.relayCost)}${turn}`
}

function summaryText(usage, acc) {
  if (!usage || usage.tokens === 0) return '当前会话还没有用量。'
  return [
    '用量与费用（本会话估算）',
    `费用：${fmtMoney(usage.cost)} CNY`,
    `tokens：${fmtExact(usage.tokens)}（输入 ${fmtExact(usage.uncachedInput)} / 缓存 ${fmtExact(usage.cacheRead)} / 输出 ${fmtExact(usage.output)}）`,
    `缓存命中：${fmtPct(usage.cacheHit)}`,
    `计费请求：${usage.requests} 次`,
    `官方 · 本轮/会话：${fmtMoney(usage.turnOfficialCost)} / ${fmtMoney(usage.officialCost)}`,
    `中转 · 本轮/会话：${fmtMoney(usage.turnRelayCost)} / ${fmtMoney(usage.relayCost)}`,
    `MIKU 余额：${acc?.balance ?? '—'}`,
    '估算值，以官方账单为准。'
  ].filter(Boolean).join('\n')
}

// ── 每日签到：北京时间按天幂等；成功与失败都落状态供 UI 提示 ─────────────────
const beijingDay = (t) => new Date(t + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)

export async function runCheckinOnce({ client = miku, now = Date.now } = {}) {
  const state = await readState()
  if (!state.autoCheckin) return { skipped: true, reason: 'off' }
  const token = await readToken()
  if (!token) return { skipped: true, reason: 'no-token' }
  const day = beijingDay(now())
  if (state.lastCheckin?.date === day) return { skipped: true, reason: 'done-today' }
  let result
  try {
    const r = await client.checkin(token)
    result = { date: day, ok: true, message: `签到成功，获得 ¥${Number(r.reward).toFixed(4)}`, at: now() }
  } catch (error) {
    result = { date: day, ok: false, message: String(error?.message || error), at: now() }
  }
  await writeState({ lastCheckin: result })
  return result
}

export function startCheckin(ctx) {
  const tick = () => {
    runCheckinOnce().catch((error) => console.error('[token-hud] checkin scheduler:', error))
  }
  ctx.effect(() => {
    tick()
    const timer = setInterval(tick, 60_000)
    return () => clearInterval(timer)
  }, 'token-hud: daily checkin scheduler')
}

export {
  name, TICK_MS, miku, account, modelsCache, officialState,
  refreshProviders, liveModels, refreshOfficial, computeUsage,
  desktopStrip, summaryText, STATION_LABEL,
  fmtMoney, fmtCostShort, fmtTokens, fmtExact, fmtPct, showNum,
  readState, writeState, beijingDay
}
