// 登录验证码契约 + 签到 + 403 不清 token + 自动签到幂等（本地 stub，不触网）
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'hud-checkin-'))
process.env.TOKEN_HUD_HOME = home
process.env.DSH_HOME = home
delete process.env.DSH_PROFILE_DIR

const calls = []
let meStatus = 200
let checkinPostStatus = 200
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url)
  calls.push({ path: u.pathname, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
  const json = (data, status = 200) => ({ status, ok: status < 400, async json() { return data } })
  if (u.pathname === '/api/auth/captcha') return json({ data: { id: 'cap-1', svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' } })
  if (u.pathname === '/api/auth/login') return json({ data: { token: 'tok-checkin-123456', user: { username: 'tester' } } })
  if (u.pathname === '/api/me') return meStatus === 200
    ? json({ data: { username: 'tester', balanceMicro: 5000000, stats: {} } })
    : json({ error: { message: '拒绝访问' } }, meStatus)
  if (u.pathname === '/api/checkin' && (init.method || 'GET') === 'GET') {
    return json({ data: { checkedToday: false, eligible: true, rewardMin: 0.1, rewardMax: 0.5, todayReward: 0 } })
  }
  if (u.pathname === '/api/checkin') {
    return checkinPostStatus === 200
      ? json({ data: { reward: 0.23 } })
      : json({ error: { message: '需近 7 天内单笔充值金额达 10 元即可签到' } }, checkinPostStatus)
  }
  if (u.pathname === '/api/models') return json({ data: { models: [] } })
  return json({ data: {} })
}

const { MikuClient, loadAccount, saveToken, readToken, readState, writeState, BASES } = await import('../lib/mod/miku.js')
const { runCheckinOnce } = await import('../lib/core.js')

test('login 必须带 captcha_id/captcha_code，captcha 返回 id+svg', async () => {
  const client = new MikuClient()
  const cap = await client.captcha()
  assert.equal(cap.id, 'cap-1')
  assert.match(cap.svg, /<svg/)
  const token = await client.login('tester', 'secret', cap.id, 'AB12')
  assert.equal(token, 'tok-checkin-123456')
  const login = calls.find((c) => c.path === '/api/auth/login')
  assert.equal(login.body.captcha_id, 'cap-1')
  assert.equal(login.body.captcha_code, 'AB12')
  await assert.rejects(() => client.login('tester', 'secret', 'cap-1', ''), /验证码/)
})

test('401/403 都保留 token；401 只标记失效，恢复后可继续读数', async () => {
  await saveToken('tok-keep-123456')
  const client = new MikuClient()
  const acc = loadAccount(client)
  meStatus = 403
  await acc.refresh(true)
  assert.equal(await readToken(), 'tok-keep-123456', '403 不应删除 token')
  assert.match(acc.notice(), /403/)
  assert.equal(acc.isExpired(), false)
  meStatus = 401
  await acc.refresh(true)
  assert.equal(await readToken(), 'tok-keep-123456', '401 只标记失效，不应删除 token')
  assert.equal(acc.get(), null)
  assert.equal(acc.isExpired(), true)
  assert.match(acc.notice(), /失效/)
  meStatus = 200
  const recovered = await acc.refresh(true)
  assert.equal(recovered.username, 'tester')
  assert.equal(acc.isExpired(), false)
  assert.equal(acc.notice(), '')
  assert.equal(await readToken(), 'tok-keep-123456')
})

test('签到状态归一化与 POST reward；失败保留服务端原话', async () => {
  const client = new MikuClient()
  const st = await client.checkinStatus('tok-checkin-123456')
  assert.equal(st.eligible, true)
  assert.equal(st.rewardMin, 0.1)
  const ok = await client.checkin('tok-checkin-123456')
  assert.equal(ok.reward, 0.23)
  checkinPostStatus = 400
  await assert.rejects(() => client.checkin('tok-checkin-123456'), /近 7 天/)
  checkinPostStatus = 200
})

test('自动签到：同日只跑一次，成功与失败都落状态', async () => {
  await writeState({ autoCheckin: true })
  await saveToken('tok-checkin-123456')
  const client = new MikuClient()
  const day = '2026-12-13'
  const postsBefore = calls.filter((c) => c.path === '/api/checkin' && c.method === 'POST').length
  const first = await runCheckinOnce({ client, now: () => Date.parse(day + 'T08:00:00+08:00') })
  assert.equal(first.ok, true)
  assert.match(first.message, /0\.23/)
  const again = await runCheckinOnce({ client, now: () => Date.parse(day + 'T09:00:00+08:00') })
  assert.equal(again.skipped, true, '同日不重复签到')
  const posts = calls.filter((c) => c.path === '/api/checkin' && c.method === 'POST').length - postsBefore
  assert.equal(posts, 1)
  checkinPostStatus = 400
  const nextDay = await runCheckinOnce({ client, now: () => Date.parse('2026-12-14T08:00:00+08:00') })
  assert.equal(nextDay.ok, false)
  assert.match(nextDay.message, /近 7 天/)
  const state = await readState()
  assert.equal(state.lastCheckin.ok, false)
  checkinPostStatus = 200
})

test('新主站 api.mikumc.com 优先，网络失败或 5xx 切到备用 ai.mikumc.com', async () => {
  assert.deepEqual(BASES, ['https://api.mikumc.com', 'https://ai.mikumc.com'])
  for (const failure of ['network', 503]) {
    const seen = []
    const client = new MikuClient(async (url) => {
      seen.push(String(url))
      if (String(url).startsWith('https://api.mikumc.com')) {
        if (failure === 'network') throw new TypeError('fetch failed')
        return { status: 503, ok: false, async json() { return { error: { message: '服务暂不可用' } } } }
      }
      return { status: 200, ok: true, async json() { return { data: { id: 'cap-backup', svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' } } } }
    })
    const cap = await client.captcha()
    assert.equal(cap.id, 'cap-backup', `primary ${failure} should fall back`)
    assert.match(seen[0], /^https:\/\/api\.mikumc\.com\//)
    assert.match(seen[1], /^https:\/\/ai\.mikumc\.com\//)
  }
})

test('主站 402（验证码/参数拒绝）不切备用，直接返回主站原话', async () => {
  const seen = []
  const client = new MikuClient(async (url) => {
    seen.push(String(url))
    return { status: 402, ok: false, async json() { return { error: { message: '验证码错误或已过期' } } } }
  })
  await assert.rejects(() => client.login('tester', 'secret', 'cap-1', 'AB12'), /验证码错误或已过期/)
  assert.equal(seen.length, 1)
  assert.match(seen[0], /^https:\/\/api\.mikumc\.com\//)
})

test('关闭自动签到时不发起 POST', async () => {
  await writeState({ autoCheckin: false })
  const before = calls.filter((c) => c.path === '/api/checkin' && c.method === 'POST').length
  const r = await runCheckinOnce({ client: new MikuClient(), now: () => Date.parse('2026-12-15T08:00:00+08:00') })
  assert.equal(r.skipped, true)
  assert.equal(calls.filter((c) => c.path === '/api/checkin' && c.method === 'POST').length, before)
})
