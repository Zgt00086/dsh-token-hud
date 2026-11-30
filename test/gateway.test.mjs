// 网关积分：余额归一化 + 扣费追踪（used 正增量记在观测时刻）
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCredits, observe, consumedBetween, resetTracker, fmtCredits, saveKey, readKey } from '../lib/mod/gateway.js'

process.env.TOKEN_HUD_HOME = mkdtempSync(join(tmpdir(), 'gw-t-'))

test('readCredits 归一化：过滤坏账号、求和、取观测时刻', async () => {
  const snap = await readCredits('k', async () => ({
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

test('readCredits 非 200 抛错', async () => {
  await assert.rejects(() => readCredits('k', async () => ({ ok: false, status: 401 })), /网关 401/)
})

test('扣费＝used 正增量，记在观测时刻；下降与新增账号不算', () => {
  resetTracker()
  observe({ at: 1000, accounts: [{ id: 'a', used: 10 }, { id: 'b', used: 5 }] })
  observe({ at: 2000, accounts: [{ id: 'a', used: 12.5 }, { id: 'b', used: 4 }, { id: 'c', used: 9 }] })
  assert.equal(consumedBetween(0, 1000), 0)
  assert.equal(consumedBetween(1000, 2000), 2.5)
  assert.equal(consumedBetween(0, 2000), 2.5)
  assert.equal(consumedBetween(2000, 3000), 0)
  observe({ at: 3000, accounts: [{ id: 'a', used: 12.5 }, { id: 'b', used: 4 }, { id: 'c', used: 9 }] })
  assert.equal(consumedBetween(2000, 3000), 0, '没变就不记')
})

test('窗口非法返回 0', () => {
  assert.equal(consumedBetween(null, 5), 0)
  assert.equal(consumedBetween(1, undefined), 0)
})

test('fmtCredits 两位小数，坏值给 —', () => {
  assert.equal(fmtCredits(4564.82), '4564.82')
  assert.equal(fmtCredits(0), '0.00')
  assert.equal(fmtCredits(NaN), '—')
})

test('口令存取 round-trip', async () => {
  await saveKey('mp-test-123')
  assert.equal(await readKey(), 'mp-test-123')
})
