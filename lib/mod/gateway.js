// 自部署 All In 网关（可多台）：只读积分余额与真实扣费。
// 扣费口径：后端每账号 used 的正增量（两次读数之间）；没有 used 的接口退用 remaining 下降。
// 口令按台存 0600 私有文件，只用于查询请求。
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

/** 一次读数：每账号剩余与已用 + 观测时刻（毫秒）。workbuddy 接口没有时退 allowance。 */
export async function readCredits(gw, key, fetchImpl = (...args) => globalThis.fetch(...args)) {
  const headers = { Authorization: 'Bearer ' + key }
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
    if (!res.ok) throw new Error('网关 ' + res.status)
    const j = await res.json()
    at = Number(j.observedAt) || at
    for (const p of j.providers ?? []) {
      for (const a of p.accounts ?? []) {
        if (a && a.ok !== false) accounts.push({ id: String(a.accountId ?? ''), name: String(a.name ?? a.accountId ?? '账号'), remaining: num(a.remaining), used: null })
      }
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
            : (Number.isFinite(was.remaining) ? was.remaining - a.remaining : 0)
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
