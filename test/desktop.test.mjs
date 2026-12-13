// 桌面端 Web HUD：官方 / MIKU 分开记账，WorkBuddy 网关完全隐藏。
// Route 是真实边界：GET 供 Client 轮询，POST 只暴露用户主动的 MIKU 登录。
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'hud-desktop-'))
process.env.TOKEN_HUD_HOME = home
process.env.DSH_HOME = home
process.env.DSH_PROFILE = 'desktop'
process.env.DSH_PROFILE_DIR = join(home, 'profiles/desktop')
mkdirSync(join(home, 'profiles/desktop'), { recursive: true })
writeFileSync(join(home, 'profiles/desktop/cordis.patch.yml'), [
  'llm:',
  '  providers:',
  '      custom-2:',
  '        baseURL: https://ai.mikumc.com/v1',
  '      custom-127-0-0-1:',
  '        baseURL: http://127.0.0.1:6868/v1',
  '      deepseek:',
  '        baseURL: https://api.deepseek.com/v1',
  '',
].join('\n'))

const urls = []
globalThis.fetch = async (url) => {
  urls.push(String(url))
  const path = new URL(url).pathname
  if (path === '/api/auth/captcha') {
    return { status: 200, ok: true, async json() { return { data: { id: 'cap-9', svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' } } } }
  }
  if (path === '/api/auth/login') {
    return { status: 200, ok: true, async json() { return { data: { token: 'tok-desktop-123456' } } } }
  }
  if (path === '/api/checkin') {
    return { status: 200, ok: true, async json() { return { data: { checkedToday: false, eligible: true, rewardMin: 0.1, rewardMax: 0.5, todayReward: 0 } } } }
  }
  if (path === '/api/me') {
    return { status: 200, ok: true, async json() { return { data: {
      username: 'tester', balanceMicro: 12000000,
      stats: { todayCost: 3.2, totalCost: 88.4, todayTokens: 12000, totalTokens: 880000, todayRequests: 4, totalRequests: 91 },
    } } } }
  }
  if (path === '/api/models') {
    return { status: 200, ok: true, async json() { return { data: { models: [
      { id: 'DeepSeek-V4.1-Flash', displayName: 'DeepSeek-V4.1-Flash', multiplier: 0.2,
        ourPricing: { offPeak: { inputMiss: 0.2, inputHit: 0.02, output: 0.8 }, peak: { inputMiss: 0.4, inputHit: 0.04, output: 1.6 } } },
    ] } } } }
  }
  return { status: 200, ok: true, async json() { return { data: {} } } }
}

const base = 1700000000000
const msg = (step, time) => ({ type: 'assistant/message', time, data: {
  turn: 1, step,
  usage: { outputTokens: 1000000 },
  stream: [{ chunk: { type: 'text-chunks', time0: time, dt: [5000], texts: ['x'] } }],
} })
const header = (provider, model) => ({ type: 'request/header', data: { header: { config: { provider, model } } } })
const events = [
  header('custom-2', 'DeepSeek-V4.1-Flash'), msg(1, base),
  header('custom-127-0-0-1', 'workbuddy/glm-5.3'), msg(2, base + 600000),
  header('deepseek', 'deepseek-chat'), msg(3, base + 1200000),
  { type: 'turn/end', data: { turn: 1 } },
]
const sessions = { get: () => ({ snapshotEvents: () => events }) }
const usageCtx = { get: (key) => (key === 'sessions' ? sessions : undefined) }

const plugin = await import('../lib/index.js')

async function callRoute(handler, request) {
  let body = ''
  let status
  const res = {
    writeHead(code) { status = code },
    end(text) { body += String(text ?? '') },
  }
  await handler(request, res)
  return { status, body }
}

test('桌面读数分开计价，且不把网关暴露给 Web UI', async () => {
  const snap = await plugin.desktopSnapshot(usageCtx, 's-desktop')
  assert.match(snap.strip, /MIKU 未登录/)
  assert.match(snap.strip, /会话¥0\.80/)
  const official = Object.fromEntries(snap.data.officialItems)
  const relay = Object.fromEntries(snap.data.relayItems)
  assert.equal(official['本会话消耗'], '¥4.00')
  assert.equal(relay['本会话消耗'], '¥0.800')
  const rendered = JSON.stringify(snap.data)
  assert.doesNotMatch(rendered, /WorkBuddy|网关|gwItems|gateway/)
  assert.equal(snap.data.modelBreakdown.find((row) => row.title === 'workbuddy/glm-5.3'), undefined)
  // 并排读数：余额 / 整会话总价 / 本轮总价 / 在用模型数
  assert.deepEqual(snap.data.totals, { balance: '未登录', session: '¥4.80', turn: '¥4.80', models: '2 个' })
  // 网关隐藏后 Token 拆分也不含网关那 1M 输出
  assert.equal(Object.fromEntries(snap.data.breakdown)['输出'], '2,000,000')
})

test('路由注册桌面数据，登录后主条带显示 MIKU 余额', async () => {
  const registered = []
  const disposers = []
  const host = {
    on() {},
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    dispose() { while (disposers.length) disposers.pop()?.() },
    inject(names, fn) {
      if (names.includes('dshGo')) return
      fn({
        webServer: {
          register(spec) {
            registered.push(spec)
            return () => {}
          },
        },
        effect(fn, _label) { return fn() },
      })
    },
  }
  plugin.apply(host)
  const route = registered.find((spec) => spec.path === '/token-hud')
  assert.equal(route?.kind, 'prefix')
  const preflight = await callRoute(route.handler, { method: 'OPTIONS', url: '/token-hud/actions/login' })
  assert.equal(preflight.status, 204)
  const login = await callRoute(route.handler, {
    method: 'POST',
    url: '/token-hud/actions/login',
    async json() { return { username: 'tester', password: 'secret', captcha_id: 'cap-9', captcha_code: 'AB12' } },
  })
  assert.equal(login.status, 200)
  assert.match(JSON.parse(login.body).toast, /已登录/)
  const cap = JSON.parse((await callRoute(route.handler, {
    method: 'POST',
    url: '/token-hud/actions/captcha',
    async json() { return {} },
  })).body)
  assert.equal(cap.id, 'cap-9')
  const toggle = JSON.parse((await callRoute(route.handler, {
    method: 'POST',
    url: '/token-hud/actions/checkin-toggle',
    async json() { return { enabled: true } },
  })).body)
  assert.equal(toggle.enabled, true)
  const status = JSON.parse((await callRoute(route.handler, {
    method: 'POST',
    url: '/token-hud/actions/checkin-status',
    async json() { return {} },
  })).body)
  assert.equal(status.eligible, true)
  assert.ok(urls.some((url) => url.endsWith('/api/auth/login')))
  assert.ok(!urls.some((url) => url.includes(':6868')))
  const page = JSON.parse((await callRoute(route.handler, {
    method: 'GET',
    url: '/token-hud?sessionId=s-desktop',
  })).body)
  assert.equal(Object.fromEntries(page.data.relayItems)['余额'], '¥12.00')
  assert.match(page.strip, /MIKU ¥12\.00/)
  assert.equal(page.data.checkin.enabled, true)
  assert.equal(typeof page.data.loginNotice, 'string')
  assert.doesNotMatch(JSON.stringify(page), /WorkBuddy|网关|gwItems|gateway/)
  host.dispose()
})
