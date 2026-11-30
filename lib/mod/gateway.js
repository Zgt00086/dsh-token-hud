// 自部署 All In 网关（WorkBuddy 反代）：只读积分余额与真实扣费。
// 扣费口径：后端每账号 used 的正增量（两次读数之间），不自己编单价。
// 口令存 0600 私有文件，只用于查询请求。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const BASE = 'http://127.0.0.1:6868'
const TIMEOUT_MS = 8_000

const HOME = () => process.env.TOKEN_HUD_HOME || process.env.DSH_HOME || join(process.env.HOME || '/root', '.dsh')
const KEY_PATH = () => join(HOME(), 'dsh-go/private/token-hud/gateway-key.bin')

export async function readKey() {
  try {
    return (await readFile(KEY_PATH(), 'utf8')).trim()
  } catch {
    return ''
  }
}

export async function saveKey(key) {
  const value = String(key || '').trim()
  if (!value || value.length > 512) throw new Error('口令无效')
  const path = KEY_PATH()
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, value, { mode: 0o600 })
  await rename(tmp, path)
}

/** 一次读数：每账号剩余与已用 + 观测时刻（毫秒）。 */
export async function readCredits(key, fetchImpl = (...args) => globalThis.fetch(...args)) {
  const res = await fetchImpl(BASE + '/api/workbuddy/credits', {
    headers: { Authorization: 'Bearer ' + key },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) throw new Error('网关 ' + res.status)
  const j = await res.json()
  const accounts = (j.results ?? [])
    .filter((r) => r && r.ok !== false)
    .map((r) => ({
      id: String(r.accountId ?? ''),
      name: String(r.name ?? r.accountId ?? '账号'),
      remaining: Number(r.remaining),
      used: Number(r.used),
    }))
    .filter((a) => a.id && Number.isFinite(a.remaining))
  return {
    at: Number(j.observedAt) || Date.now(),
    accounts,
    total: accounts.reduce((s, a) => s + a.remaining, 0),
  }
}

// ── 扣费追踪：used 正增量记在观测时刻上 ─────────────────────────────────────
let prev = null
const drops = []

export function observe(snapshot) {
  if (prev && snapshot.at > prev.at) {
    for (const a of snapshot.accounts) {
      const was = prev.used.get(a.id)
      if (Number.isFinite(was) && Number.isFinite(a.used) && a.used > was + 1e-9) {
        drops.push({ at: snapshot.at, amount: a.used - was })
      }
    }
    if (drops.length > 500) drops.splice(0, drops.length - 500)
  }
  prev = { at: snapshot.at, used: new Map(snapshot.accounts.map((a) => [a.id, a.used])) }
}

/** (t0, t1] 内观测到的扣费合计。 */
export function consumedBetween(t0, t1) {
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return 0
  let sum = 0
  for (const d of drops) if (d.at > t0 && d.at <= t1) sum += d.amount
  return sum
}

export function resetTracker() {
  prev = null
  drops.length = 0
}

export const fmtCredits = (n) => (Number.isFinite(n) ? n.toFixed(2) : '—')
