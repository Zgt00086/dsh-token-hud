// local-token-hud 入口：手机 surface 与桌面 surface 分层装配，共享 lib/core.js。
import { registerGo } from './go.js'
import { registerDesktop, desktopSnapshot, desktopAction } from './desktop.js'
import { account, startCheckin } from './core.js'

export { name } from './core.js'
export { desktopSnapshot, desktopAction }

export function apply(ctx) {
  // 每轮结束后刷新一次账户读数（成功后 5 分钟内不重复请求）
  try {
    ctx.on('session/event', (_session, event) => {
      if (event?.type === 'turn/end') {
        account.refresh().catch((error) => console.error('[token-hud] account refresh:', error))
      }
    })
  } catch {
    // ctx.on 不可用：读数靠面板/小窗打开时 refresh
  }
  registerGo(ctx)
  registerDesktop(ctx)
  startCheckin(ctx)
}
