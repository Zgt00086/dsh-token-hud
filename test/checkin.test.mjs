// 验证码解析 + 签到逻辑（自动签到按北京日期去重、结果落盘、开关）
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MikuClient } from '../lib/mod/miku.js'
import { createCheckin, dayKey } from '../lib/mod/checkin.js'

process.env.TOKEN_HUD_HOME = mkdtempSync(join(tmpdir(), 'ck-t-'))

const SVG = '<svg><line x1="1" y1="2" x2="3" y2="4"/><text x="1">a</text><text x="2">B</text><text x="3">7</text><text x="4">z</text></svg>'
const okJson = (v) => ({ status: 200, ok: true, async json() { return v } })

test('验证码从 SVG <text> 明文解析，忽略图形元素', async () => {
  const c = new MikuClient(async () => okJson({ data: { id: 'cap-1', svg: SVG } }))
  const cap = await c.captcha()
  assert.equal(cap.id, 'cap-1')
  assert.equal(cap.code, 'aB7z')
})

test('验证码解析不到字符时报错，不返回空串', async () => {
  const c = new MikuClient(async () => okJson({ data: { id: 'x', svg: '<svg><path d="M0 0"/></svg>' } }))
  await assert.rejects(() => c.captcha(), /验证码解析失败/)
})

test('登录带上 captcha_id / captcha_code', async () => {
  const seen = []
  const c = new MikuClient(async (url, opts) => {
    seen.push({ url, body: opts?.body ? JSON.parse(opts.body) : null })
    if (url.includes('/api/auth/captcha')) return okJson({ data: { id: 'cap-9', svg: SVG } })
    return okJson({ data: { token: 'tok-123456789' } })
  })
  const token = await c.login('u', 'p')
  assert.equal(token, 'tok-123456789')
  const login = seen.find((x) => x.url.includes('/login'))
  assert.deepEqual(login.body, { username: 'u', password: 'p', captcha_id: 'cap-9', captcha_code: 'aB7z' })
})

test('验证码错自动换一张重试，密码错直接抛', async () => {
  let n = 0
  const c = new MikuClient(async (url) => {
    if (url.includes('/captcha')) { n += 1; return okJson({ data: { id: 'cap-' + n, svg: SVG } }) }
    if (n === 1) return { status: 400, ok: false, async json() { return { error: { message: '验证码错误或已过期，请点击图片刷新' } } } }
    return okJson({ data: { token: 'tok-after-retry' } })
  })
  assert.equal(await c.login('u', 'p'), 'tok-after-retry')
  assert.equal(n, 2, '应重新取一张验证码')

  const bad = new MikuClient(async (url) => {
    if (url.includes('/captcha')) return okJson({ data: { id: 'c', svg: SVG } })
    return { status: 401, ok: false, async json() { return { error: { message: '用户名或密码错误' } } } }
  })
  await assert.rejects(() => bad.login('u', 'p'), /用户名或密码错误/)
})

test('签到状态归一化', async () => {
  const c = new MikuClient(async () => okJson({ data: { checkedToday: true, eligible: true, rewardMin: 0.1, rewardMax: 0.5, todayReward: 0.3 } }))
  const st = await c.checkinStatus('t')
  assert.deepEqual(st, { checkedToday: true, eligible: true, rewardMin: 0.1, rewardMax: 0.5, todayReward: 0.3 })
})

test('北京日期键：UTC 16:00 之后算次日', () => {
  assert.equal(dayKey(Date.UTC(2026, 11, 13, 15, 59)), '2026-12-13')
  assert.equal(dayKey(Date.UTC(2026, 11, 13, 16, 0)), '2026-12-14')
})

function fakeClient({ status, reward = 0.42, fail = null }) {
  return {
    async checkinStatus() { if (fail) throw new Error(fail); return status },
    async checkin() { if (fail) throw new Error(fail); return reward },
  }
}

test('自动签到：可签则签一次并记录结果', async () => {
  const client = fakeClient({ status: { checkedToday: false, eligible: true, rewardMin: 0.1, rewardMax: 0.5, todayReward: 0 } })
  const ck = createCheckin({ client, token: async () => 'tok', now: () => Date.UTC(2026, 11, 13, 2) })
  await ck.setAuto(true)
  await ck.maybeAuto()
  assert.equal(ck.state.last.ok, true)
  assert.equal(ck.state.last.reward, 0.42)
  // 同一天再跑不再签
  const before = ck.state.last.at
  await ck.maybeAuto()
  assert.equal(ck.state.last.at, before, '同一天只签一次')
})

test('自动签到：已签过 / 不可签都不发请求', async () => {
  for (const status of [
    { checkedToday: true, eligible: true, rewardMin: 0, rewardMax: 0, todayReward: 0.3 },
    { checkedToday: false, eligible: false, rewardMin: 0, rewardMax: 0, todayReward: 0 },
  ]) {
    let called = 0
    const client = { async checkinStatus() { return status }, async checkin() { called += 1; return 1 } }
    const ck = createCheckin({ client, token: async () => 'tok', now: () => Date.UTC(2026, 11, 13, 2) })
    await ck.setAuto(true)
    await ck.maybeAuto()
    assert.equal(called, 0)
  }
})

test('自动签到：关闭时不动作', async () => {
  let called = 0
  const client = { async checkinStatus() { called += 1; return { checkedToday: false, eligible: true, rewardMin: 0, rewardMax: 0, todayReward: 0 } }, async checkin() { called += 1; return 1 } }
  const ck = createCheckin({ client, token: async () => 'tok', now: () => Date.UTC(2026, 11, 13, 2) })
  await ck.maybeAuto()
  assert.equal(called, 0)
})

test('签到失败留下可读提示，开关状态写盘', async () => {
  const client = fakeClient({ status: null, fail: '请先登录' })
  const ck = createCheckin({ client, token: async () => 'tok', now: () => Date.UTC(2026, 11, 13, 2) })
  await ck.setAuto(true)
  const r = await ck.run('manual')
  assert.equal(r.ok, false)
  assert.match(r.message, /请先登录/)
  const saved = JSON.parse(readFileSync(join(process.env.TOKEN_HUD_HOME, 'dsh-go/private/token-hud/checkin.json'), 'utf8'))
  assert.equal(saved.auto, true)
  assert.equal(saved.last.ok, false)
})
