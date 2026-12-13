// 每日签到：状态读取 + 自动签到（可开关）+ 结果提示。
// 站点规则：近 7 天单笔充值 ≥10 元才可签到；签到奖励随机，金额由站点返回。
// 自动签到按北京时间跨天判断，每天最多一次；结果写盘，重启不丢。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const HOME = () => process.env.TOKEN_HUD_HOME || process.env.DSH_HOME || join(process.env.HOME || '/root', '.dsh')
const STATE_PATH = () => join(HOME(), 'dsh-go/private/token-hud/checkin.json')

// 北京时间（UTC+8）的日期键，站点按北京时间算“今天”
export function dayKey(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10)
}

export function createCheckin({ client, token: readTokenFn, now = () => Date.now() }) {
  const state = {
    auto: false,
    status: null, // {checkedToday, eligible, rewardMin, rewardMax, todayReward}
    last: null, // {ok, reward, at, message}
    lastAutoDay: '', // 自动签到已尝试的日期
    at: 0,
    busy: false,
    error: null,
  }
  let loaded = false

  async function load() {
    if (loaded) return
    loaded = true
    try {
      const raw = JSON.parse(await readFile(STATE_PATH(), 'utf8'))
      if (typeof raw?.auto === 'boolean') state.auto = raw.auto
      if (typeof raw?.lastAutoDay === 'string') state.lastAutoDay = raw.lastAutoDay
      if (raw?.last && typeof raw.last === 'object') state.last = raw.last
    } catch {
      // 首次运行没有状态文件
    }
  }

  async function persist() {
    const path = STATE_PATH()
    try {
      await mkdir(dirname(path), { recursive: true })
      const tmp = `${path}.${process.pid}.tmp`
      await writeFile(tmp, JSON.stringify({ auto: state.auto, lastAutoDay: state.lastAutoDay, last: state.last }), { mode: 0o600 })
      await rename(tmp, path)
    } catch {
      // 写盘失败不影响本次会话内的状态
    }
  }

  async function token() {
    // 复用账户模块已保存的 token；没有就跳过
    if (readTokenFn) return readTokenFn()
    const { readToken } = await import('./miku.js')
    return readToken()
  }

  async function refreshStatus(force = false) {
    await load()
    const t = now()
    if (!force && state.at && t - state.at < 60_000) return state.status
    const tok = await token()
    if (!tok) {
      state.status = null
      state.error = '未登录'
      return null
    }
    try {
      state.status = await client.checkinStatus(tok)
      state.at = t
      state.error = null
    } catch (error) {
      state.error = String(error?.message || error).slice(0, 40)
    }
    return state.status
  }

  async function run(trigger = 'manual') {
    if (state.busy) return state.last
    state.busy = true
    const day = dayKey(now())
    if (trigger === 'auto') state.lastAutoDay = day
    try {
      const tok = await token()
      if (!tok) throw new Error('未登录')
      const reward = await client.checkin(tok)
      state.last = { ok: true, reward, at: now(), message: `签到成功 +¥${reward.toFixed(4)}` }
      await refreshStatus(true)
    } catch (error) {
      state.last = { ok: false, reward: 0, at: now(), message: String(error?.message || error).slice(0, 40) }
    } finally {
      state.busy = false
      await persist()
    }
    return state.last
  }

  /** 每个 tick 调一次：开着自动、今天没签过、状态允许，就签。 */
  async function maybeAuto() {
    await load()
    if (!state.auto || state.busy) return
    const day = dayKey(now())
    if (state.lastAutoDay === day) return
    const st = await refreshStatus()
    if (!st) return
    if (st.checkedToday) {
      state.lastAutoDay = day
      await persist()
      return
    }
    if (!st.eligible) {
      state.lastAutoDay = day
      await persist()
      return
    }
    await run('auto')
  }

  async function setAuto(on) {
    await load()
    state.auto = Boolean(on)
    if (state.auto) state.lastAutoDay = '' // 打开后立刻检查一次
    await persist()
    return state.auto
  }

  return { state, refreshStatus, run, maybeAuto, setAuto }
}
