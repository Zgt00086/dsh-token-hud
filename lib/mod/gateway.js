// 自部署 All In 网关（可多台）：只读积分余额与真实扣费。
// 扣费口径：后端每账号 used 的正增量（两次读数之间）；没有 used 的接口退用 remaining 下降。
// 口令按台存 0600 私有文件，只用于查询请求。
// 两种后端：6868 桌面版（workbuddy/credits、allowance/all，Bearer 口令）；
//          3425 Android 版（providers/billing，凭据是 App 私有管理凭据，
//          root 读 /data/data/com.gaeul.allin/files/gateway-management-credential，UI 不显示）。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const TIMEOUT_MS = 8_000

const HOME = () => process.env.TOKEN_HUD_HOME || process.env.DSH_HOME || join(process.env.HOME || '/root', '.dsh')
const keyPath = (gw) => join(HOME(), 'dsh-go/private/token-hud', gw.keyFile)

// 加一台网关：在这里加一行 + 存口令文件。没数据/不可达的台在面板自动隐藏。
export const GATEWAYS = [
  { id: 'allin-6868', label: 'All In · 6868', base: 'http://127.0.0.1:6868', keyFile: 'gateway-key.bin' },
  { id: 'allin-3425', label: 'All In · 3425', base: 'http://127.0.0.1:3425', keyFile: 'gateway-key-3425.bin' },
]

export async function readKey(gw) {
  try {
    return (await readFile(keyPath(gw), 'utf8')).trim()
  } catch {
    return ''
  }
}

export async function saveKey(gw, key) {
  const value = String(key || '').trim()
  if (!value || value.length > 512) throw new Error('口令无效')
  const path = keyPath(gw)
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, value, { mode: 0o600 })
  await rename(tmp, path)
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null)

/** 管理请求头：两种后端都兼容（6868 只认 Bearer，3425 优先认 x-all-in-management）。 */
const authHeaders = (key) => ({ Authorization: 'Bearer ' + key, 'x-all-in-management': key })

/** 新版 Android 网关：/api/providers/billing?provider=…（allowance.remaining / total）。 */
async function readBilling(gw, key, fetchImpl) {
  const cfg = await (await fetchImpl(gw.base + '/api/config', { headers: authHeaders(key), signal: AbortSignal.timeout(TIMEOUT_MS) })).json()
  const providers = (cfg.providers ?? []).filter((p) => p && p.enabled !== false)
  const accounts = []
  let at = Date.now()
  for (const p of providers) {
    const r = await fetchImpl(gw.base + '/api/providers/billing?provider=' + encodeURIComponent(p.id), { headers: authHeaders(key), signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!r.ok) continue
    const j = await r.json()
    for (const a of j.accounts ?? []) {
      const al = a.allowance ?? {}
      if (al.unit && al.unit !== 'credits') continue
      accounts.push({
        id: String(a.accountId ?? ''),
        name: String(a.name ?? a.displayName ?? a.accountId ?? '账号'),
        remaining: num(al.remaining),
        // 没有逐笔 used：用 total−remaining 当已用（充值/加包会让它回落，追踪器只认正增量，不影响）
        used: num(al.total) !== null && num(al.remaining) !== null ? num(al.total) - num(al.remaining) : null,
      })
      if (Number.isFinite(Number(al.observedAt))) at = Math.max(at, Number(al.observedAt))
    }
  }
  return { at, accounts: accounts.filter((a) => a.id && a.remaining !== null), total: accounts.reduce((s, a) => s + (a.remaining || 0), 0) }
}

/** 一次读数：每账号剩余与已用 + 观测时刻（毫秒）。三代接口逐级退路。 */
export async function readCredits(gw, key, fetchImpl = (...args) => globalThis.fetch(...args)) {
  const headers = authHeaders(key)
  const signal = () => AbortSignal.timeout(TIMEOUT_MS)
  let res = await fetchImpl(gw.base + '/api/workbuddy/credits', { headers, signal: signal() })
  let accounts = []
  let at = Date.now()
  if (res.ok) {
    const j = await res.json()
    at = Number(j.observedAt) || at
    accounts = (j.results ?? [])
      .filter((r) => r && r.ok !== false)
      .map((r) => ({ id: String(r.accountId ?? ''), name: String(r.name ?? r.accountId ?? '账号'), remaining: num(r.remaining), used: num(r.used) }))
  } else if (res.status === 404) {
    res = await fetchImpl(gw.base + '/api/allowance/all', { headers, signal: signal() })
    if (res.ok) {
      const j = await res.json()
      at = Number(j.observedAt) || at
      for (const p of j.providers ?? []) {
        for (const a of p.accounts ?? []) {
          if (a && a.ok !== false) accounts.push({ id: String(a.accountId ?? ''), name: String(a.name ?? a.accountId ?? '账号'), remaining: num(a.remaining), used: null })
        }
      }
    } else if (res.status === 404) {
      return readBilling(gw, key, fetchImpl)
    } else {
      throw new Error('网关 ' + res.status)
    }
  } else {
    throw new Error('网关 ' + res.status)
  }
  accounts = accounts.filter((a) => a.id && a.remaining !== null)
  return { at, accounts, total: accounts.reduce((s, a) => s + a.remaining, 0) }
}

/** 每台网关一个独立追踪器：used 正增量（或 remaining 下降）记在观测时刻上。 */
export function createTracker() {
  let prev = null
  const drops = []
  return {
    observe(snapshot) {
      if (prev && snapshot.at > prev.at) {
        for (const a of snapshot.accounts) {
          const was = prev.map.get(a.id)
          if (!was) continue
          const delta = a.used !== null && was.used !== null
            ? (Number.isFinite(a.used) && Number.isFinite(was.used) ? a.used - was.used : 0)
            // 两侧都必须是有限数：读数缺失（null）不是余额清零，不能算扣费
            : (Number.isFinite(was.remaining) && Number.isFinite(a.remaining) ? was.remaining - a.remaining : 0)
          if (delta > 1e-9) drops.push({ at: snapshot.at, amount: delta })
        }
        if (drops.length > 500) drops.splice(0, drops.length - 500)
      }
      prev = { at: snapshot.at, map: new Map(snapshot.accounts.map((a) => [a.id, { used: a.used, remaining: a.remaining }])) }
    },
    consumedBetween(t0, t1) {
      if (!Number.isFinite(t0) || !Number.isFinite(t1)) return 0
      let sum = 0
      for (const d of drops) if (d.at > t0 && d.at <= t1) sum += d.amount
      return sum
    },
    reset() {
      prev = null
      drops.length = 0
    },
  }
}

export const fmtCredits = (n) => (Number.isFinite(n) ? n.toFixed(2) : '—')
