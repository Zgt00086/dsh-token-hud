// 三家分开记账：官方 / MIKU / 自部署网关互不串价；未知与下架模型不计价
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestHost } from '/root/.dsh/skills/dsh-go-plugin/kit/lib/testing.js'
import { fileURLToPath } from 'node:url'

const home = mkdtempSync(join(tmpdir(), 'hud-bill-'))
process.env.TOKEN_HUD_HOME = home
process.env.DSH_HOME = home
mkdirSync(join(home, 'profiles/web'), { recursive: true })
writeFileSync(join(home, 'profiles/web/cordis.patch.yml'), [
  'llm:',
  '  providers:',
  '      custom-2:',
  '        baseURL: https://ai.mikumc.com/v1',
  '      custom-127-0-0-1:',
  '        baseURL: http://127.0.0.1:6868/v1',
  '      custom-backup:',
  '        baseURL: https://47.100.106.67/v1',
  '      deepseek:',
  '        baseURL: https://api.deepseek.com/v1',
  '',
].join('\n'))

test('网关与未知模型不再串到官方价', async () => {
  mkdirSync(join(home, 'dsh-go/private/token-hud'), { recursive: true })
  writeFileSync(join(home, 'dsh-go/private/token-hud/gateway-key.bin'), 'mp-test-6868')
  writeFileSync(join(home, 'dsh-go/private/token-hud/gateway-key-3425.bin'), 'mp-test-3425')
  globalThis.fetch = async (url) => {
    const u = new URL(url)
    if (u.host === '127.0.0.1:6868') {
      return { status: 200, ok: true, async json() { return { observedAt: 1700000000000, results: [{ accountId: 'a', name: '甲', ok: true, remaining: 100, used: 1 }] } } }
    }
    if (u.host === '127.0.0.1:3425') {
      const auth = u.searchParams.get('x') || ''
      if (u.pathname === '/api/config') return { status: 200, ok: true, async json() { return { providers: [{ id: 'workbuddy-ai', enabled: true }] } } }
      if (u.pathname === '/api/providers/billing') return { status: 200, ok: true, async json() { return { provider: 'workbuddy-ai', ok: true, accounts: [{ accountId: 'wb_x', name: 'user@example.com', allowance: { unit: 'credits', total: 350, remaining: 350, observedAt: 1700000000000 } }] } } }
      return { status: 404, ok: false }
    }
    if (u.pathname === '/api/models') {
      return { status: 200, ok: true, async json() { return { data: { models: [
        { id: 'DeepSeek-V4.1-Flash', displayName: 'DeepSeek-V4.1-Flash', multiplier: 0.2, ourPricing: { offPeak: { inputMiss: 0.2, inputHit: 0.02, output: 0.8 }, peak: { inputMiss: 0.4, inputHit: 0.04, output: 1.6 } } },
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
    header('custom-2', 'GoneModel'), msg(2, base + 600000),
    header('custom-127-0-0-1', 'workbuddy/glm-5.3'), msg(3, base + 1200000),
    header('deepseek', 'deepseek-chat'), msg(4, base + 1800000),
    header('custom-backup', 'DeepSeek-V4.1-Flash'), msg(5, base + 2400000),
    { type: 'turn/end', data: { turn: 1 } },
  ]
  const sessions = { get: () => ({ snapshotEvents: () => events }) }
  const plugin = await import('../lib/index.js')
  const host = createTestHost({ dir: fileURLToPath(new URL('..', import.meta.url)), services: { sessions } })
  plugin.apply(host.ctx)
  try {
    const feed = host.subscribe('hud', { sessionId: 's-bill' })
    await feed.settled
    await new Promise((r) => setTimeout(r, 120))
    const d = feed.data
    assert.deepEqual(d.errors ?? [], [])
    const official = Object.fromEntries(d.officialItems.map(([k, v]) => [k, v]))
    const relay = Object.fromEntries(d.relayItems.map(([k, v]) => [k, v]))
    // 官方只算 deepseek 那 1M output：谷价 4 → ¥4.00
    assert.equal(official['本会话消耗'], '¥4.00')
    // MIKU 只算在架模型：0.8 → ¥0.80；下架模型不串进来
    assert.equal(relay['本会话消耗'], '¥1.60')
    // 两台都有数据 → 两个区块都显示；401/不可达的台会自动隐藏（另测）
    assert.equal(d.gwSections.length, 2)
    assert.equal(d.gwSections[0].label, 'All In · 6868 积分')
    assert.equal(d.gwSections[1].label, 'All In · 3425 积分')
    const gw = Object.fromEntries(d.gwSections[0].items.map(([k, v]) => [k, v]))
    assert.equal(gw['本会话 tokens'], '1M')
    assert.equal(gw['总积分'], '100.00')
    const gw2 = Object.fromEntries(d.gwSections[1].items.map(([k, v]) => [k, v]))
    assert.equal(gw2['总积分'], '350.00')
    const view = await host.view('hud', { sessionId: 's-bill' })
    assert.equal(view.view.children[0].label, 'All In · 6868 积分')
    assert.equal(view.view.children[1].label, 'All In · 3425 积分')
    // 分模型明细四家各自一行
    assert.equal(d.modelBreakdown.length, 4)
    const gone = d.modelBreakdown.find((x) => x.title === 'GoneModel')
    assert.match(gone.subtitle, /MIKU · 1M · 未计价/)
    const flash = d.modelBreakdown.find((x) => x.title === 'DeepSeek-V4.1-Flash')
    assert.match(flash.subtitle, /MIKU · 2M · ¥1.60/,'备用 IP 的用量要并进 MIKU 同一模型')
    const glm = d.modelBreakdown.find((x) => x.title === 'workbuddy/glm-5.3')
    assert.match(glm.subtitle, /网关 · 1M · 积分见上/)
  } finally {
    host.dispose()
  }
})
