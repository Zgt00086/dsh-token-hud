// 网关积分：多台配置、余额归一化、allowance 退路、扣费追踪（used 正增量 / remaining 下降）
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GATEWAYS, readCredits, createTracker, fmtCredits, saveKey, readKey } from '../lib/mod/gateway.js'

process.env.TOKEN_HUD_HOME = mkdtempSync(join(tmpdir(), 'gw-t-'))

test('两台网关配置：旧台保留、新台在列', () => {
  assert.deepEqual(GATEWAYS.map((g) => g.base), ['http://127.0.0.1:6868', 'http://127.0.0.1:3425'])
})

test('readCredits 归一化：过滤坏账号、求和、取观测时刻', async () => {
  const snap = await readCredits(GATEWAYS[0], 'k', async () => ({
    ok: true,
    async json() {
      return {
        observedAt: 1796036837885,
        results: [
          { accountId: 'a', name: '甲', ok: true, remaining: 593.93, used: 56.07 },
          { accountId: 'b', name: '乙', ok: true, remaining: 2106, used: 0 },
          { accountId: 'c', name: '丙', ok: false, remaining: 1, used: 0 },
          { accountId: 'd', name: '丁', ok: true, remaining: '坏', used: 0 },
        ],
      }
    },
  }))
  assert.equal(snap.at, 1796036837885)
  assert.deepEqual(snap.accounts.map((a) => a.id), ['a', 'b'])
  assert.equal(snap.total, 593.93 + 2106)
})

test('workbuddy 接口 404 时退 allowance/all', async () => {
  const urls = []
  const snap = await readCredits(GATEWAYS[1], 'k', async (url) => {
    urls.push(url)
    if (url.endsWith('/api/workbuddy/credits')) return { ok: false, status: 404 }
    return { ok: true, async json() { return { observedAt: 5, providers: [{ accounts: [{ accountId: 'x', name: 'X', ok: true, remaining: 12 }] }] } } }
  })
  assert.equal(urls.length, 2)
  assert.equal(snap.total, 12)
  assert.equal(snap.accounts[0].used, null)
})

test('非 200/404 抛错', async () => {
  await assert.rejects(() => readCredits(GATEWAYS[0], 'k', async () => ({ ok: false, status: 401 })), /网关 401/)
})

test('扣费＝used 正增量，记在观测时刻；下降与新增账号不算', () => {
  const t = createTracker()
  t.observe({ at: 1000, accounts: [{ id: 'a', used: 10, remaining: 90 }, { id: 'b', used: 5, remaining: 95 }] })
  t.observe({ at: 2000, accounts: [{ id: 'a', used: 12.5, remaining: 87.5 }, { id: 'b', used: 4, remaining: 96 }, { id: 'c', used: 9, remaining: 91 }] })
  assert.equal(t.consumedBetween(0, 1000), 0)
  assert.equal(t.consumedBetween(1000, 2000), 2.5)
  assert.equal(t.consumedBetween(2000, 3000), 0)
})

test('没有 used 的接口退 remaining 下降', () => {
  const t = createTracker()
  t.observe({ at: 1000, accounts: [{ id: 'a', used: null, remaining: 100 }] })
  t.observe({ at: 2000, accounts: [{ id: 'a', used: null, remaining: 93.5 }] })
  assert.equal(t.consumedBetween(1000, 2000), 6.5)
  t.observe({ at: 3000, accounts: [{ id: 'a', used: null, remaining: 120 }] })
  assert.equal(t.consumedBetween(2000, 3000), 0, '充值回升不算扣费')
})

test('各台追踪器互不串', () => {
  const a = createTracker()
  const b = createTracker()
  a.observe({ at: 1000, accounts: [{ id: 'x', used: 1, remaining: 9 }] })
  a.observe({ at: 2000, accounts: [{ id: 'x', used: 3, remaining: 7 }] })
  b.observe({ at: 1000, accounts: [{ id: 'x', used: 1, remaining: 9 }] })
  assert.equal(a.consumedBetween(0, 2000), 2)
  assert.equal(b.consumedBetween(0, 2000), 0)
})

test('fmtCredits 两位小数，坏值给 —', () => {
  assert.equal(fmtCredits(4564.82), '4564.82')
  assert.equal(fmtCredits(0), '0.00')
  assert.equal(fmtCredits(NaN), '—')
})

test('口令按台存取 round-trip', async () => {
  await saveKey(GATEWAYS[1], 'mp-test-3425')
  assert.equal(await readKey(GATEWAYS[1]), 'mp-test-3425')
  assert.equal(await readKey(GATEWAYS[0]), '')
})

test('回归：读数缺失（remaining=null）不算扣费，余额不清零', () => {
  const t = createTracker()
  t.observe({ at: 1000, accounts: [{ id: 'a', used: 0, remaining: 350 }, { id: 'b', used: 0, remaining: 260 }] })
  // 中间一次读数两个账号都丢了额度信息（used/remaining 全 null）
  t.observe({ at: 2000, accounts: [{ id: 'a', used: null, remaining: null }, { id: 'b', used: null, remaining: null }] })
  assert.equal(t.consumedBetween(1000, 2000), 0, '缺失读数不得记成扣费')
  // 恢复后也不该倒灌
  t.observe({ at: 3000, accounts: [{ id: 'a', used: 0, remaining: 350 }, { id: 'b', used: 0, remaining: 260 }] })
  assert.equal(t.consumedBetween(0, 3000), 0)
  // 真扣费时仍然要记
  t.observe({ at: 4000, accounts: [{ id: 'a', used: 5, remaining: 345 }, { id: 'b', used: 0, remaining: 260 }] })
  assert.equal(t.consumedBetween(3000, 4000), 5)
})

test('回归：billing 链过滤 remaining=null 的账号', async () => {
  const snap = await readCredits(GATEWAYS[1], 'k', async (url) => {
    if (url.endsWith('/api/workbuddy/credits') || url.endsWith('/api/allowance/all')) return { ok: false, status: 404 }
    if (url.endsWith('/api/config')) return { ok: true, async json() { return { providers: [{ id: 'workbuddy-ai', enabled: true }] } } }
    return { ok: true, async json() { return { accounts: [
      { accountId: 'good', name: '好', allowance: { unit: 'credits', total: 100, remaining: 80, observedAt: 9 } },
      { accountId: 'bad', name: '坏' },
    ] } } }
  })
  assert.deepEqual(snap.accounts.map((a) => a.id), ['good'])
  assert.equal(snap.total, 80)
})
