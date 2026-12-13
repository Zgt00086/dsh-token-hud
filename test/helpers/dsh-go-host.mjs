// Windows/DSH-local stand-in for the dsh-go test kit. It only needs the
// strip/panel registration and subscribe surface used by local-token-hud tests.
export function createTestHost({ services = {} } = {}) {
  const strips = new Map()
  const panels = new Map()
  const disposers = []
  const dshGo = {
    strip(id, render) { strips.set(id, render) },
    panel(id, spec) { panels.set(id, spec) },
  }
  const ctx = {
    get: (key) => services[key],
    on() {},
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(names, fn) {
      if (!names.every((name) => name === 'dshGo' || name in services)) return
      fn({ ...services, dshGo, get: (key) => services[key] })
    },
  }
  return {
    ctx,
    subscribe(panelId, scope) {
      const panel = panels.get(panelId)
      if (!panel?.data) throw new Error(`unknown panel: ${panelId}`)
      const feed = { data: null, settled: new Promise((resolve) => setTimeout(resolve, 0)) }
      const disposer = panel.data(scope, (value) => { feed.data = value })
      if (typeof disposer === 'function') disposers.push(disposer)
      return feed
    },
    dispose() {
      while (disposers.length) disposers.pop()?.()
    },
  }
}
