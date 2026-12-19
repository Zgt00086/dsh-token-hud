# 用量与费用（本地插件 local-token-hud）

## 分支与分层

- `main`：手机 dsh-go 原版形态，保持不动。
- `desktop`：桌面 DSH Web 适配版（本分支）。源码按端分层，互不引用：
  - `lib/core.js`：共享计价 / 会话折叠 / 格式化 / MIKU 账户与模型读数。
  - `lib/go.js`：手机 dsh-go 条带 + 面板 surface。
  - `lib/desktop.js`：桌面 composer dock 读数 + `/token-hud` 路由。
  - `client.js`：桌面浏览器胶囊与详情弹层（唯一接触 DSH Client API 的文件，升级适配只改这里）。
  - `lib/index.js`：入口，仅装配两端 surface。

当前 `desktop` 为 v1.4.1：声明支持 DSH `0.3.0-alpha.1`–`0.3.x`，`lib/mod/gateway.js` 已同步 `main` 的多网关与缺失读数修正（桌面展示仍隐藏网关）；验证码登录、签到与 `main` 的手机 surface 各自保留，避免破坏桌面手工验证码和本地 toast。

dsh-go 手机原生插件 + DSH 桌面/Web 插件：本会话费用，官方 DeepSeek 与 MIKU 中转分开记账。
桌面端在输入框下方与官方统计同行显示一枚 MIKU 费用胶囊，点击展开与官方同风格的详情弹层（官方/MIKU 费用、账户明细、分模型用量、登录/刷新/退出）。
**WorkBuddy 自建网关已隐藏**：不读口令、不轮询、不进任何显示面；实现保留在 `lib/mod/gateway.js`，恢复时重新接线即可。
速度 / 总 tokens / 上下文占用由宿主原生显示，本插件不再重复。

**装在本地目录并用 link 方式安装，pnpm 重装依赖不会覆盖代码。**

- 目录：`~/.dsh/dsh-go/plugins/local-token-hud/`
- 安装：`dsh plugin --profile web add ~/.dsh/dsh-go/plugins/local-token-hud`
- 桌面 DSH：插件管理 → 添加插件 → 选择本目录（link 安装），或 `plugin_manager install_bundle` 指向本目录
- 站点主地址 `https://api.mikumc.com`，备用 `https://ai.mikumc.com`（主站网络失败 / 5xx / 429 自动切备用；验证码或密码被拒等 4xx 不换站重试）；换域名只改 `lib/mod/miku.js` 的 `BASES` 一行

## 登录（一次）

站点自 2026-12-09 版起登录必须带图片验证码（`captcha_id` + `captcha_code`），只发用户名密码会被拒（402）。
- 桌面：输入框下方 MIKU 胶囊 → 详情弹层 → 「登录 / 切换账号」→ 填用户名密码 + 看图回填 4 位验证码 → 登录；登录失败自动换一张验证码。
- 手机：面板内「刷新验证码」把验证码 SVG 复制到剪贴板，浏览器打开后回填 4 位码再登录。
**密码只用于这次登录请求，不保存**；存下的是 session token（AES-256-GCM）。桌面存于 profile 的 `private/token-hud/miku-token.bin`，手机存于 `~/.dsh/dsh-go/private/token-hud/miku-token.bin`（0600）。
401 只标记失效并提示「登录已失效」，不自动删除 token；瞬时失败恢复后可继续读数。403（站点拒绝/风控）保留登录态并提示。只有主动「退出登录」或重新登录才替换凭据。

## 每日签到

- 详情弹层「每日签到」：开关控制自动每日签到（北京时间按天幂等，一天最多一次），另有「立即签到」手动按钮。
- 签到成功与失败都有提示：自动签到结果落在状态里，桌面轮询发现新结果即弹 toast；失败保留服务端原话（如「需近 7 天内单笔充值金额达 10 元即可签到」）。
- 签到资格由站点判定：近 7 天内单笔充值 ≥ 10 元；不满足时按钮禁用并显示原因。

## 面板内容

- **官方 DeepSeek**：余额 / 本轮消耗 / 本会话消耗（按官方价）
- **MIKU 中转**：余额 / 本轮消耗 / 本会话消耗（按本站实价）
- 输出速度 / 总 tokens / 缓存命中（一行一项，含实测时刻）
- 上下文占用
- MIKU 账户：今日/累计消耗、今日/累计 Token、今日输入/输出/缓存命中、累计请求
- 本站模型列表（实时拉 `/api/models`，不预设）+ 倍率与单价
- 明细：未缓存输入/缓存读取/缓存写入/输出、高峰/空闲 tokens、计费请求、缓存节省

## 网关积分口径（已隐藏，仅留档）

- `lib/mod/gateway.js` 已同步 `main`：支持 `All In · 6868` 与 `All In · 3425`，按台独立读数和追踪；桌面端仍不读口令、不轮询、不展示
- 余额：只读查询；新接口 `providers/billing` 无 `used` 时，扣费才退用 `remaining` 的下降；读数缺失 `null` 不算扣费
- 消耗：后端每账号 `used`（或 `remaining` 下降）的正增量，记在观测时刻上；不自己编单价、不用公开倍率表猜
- 网关约 1 分钟刷新一次积分，所以本轮/本会话数字有约 1 分钟滞后；口径含同网关的其他对话
- 重启引擎后消耗从本次启动重新累计
- 口令按台存 `~/.dsh/dsh-go/private/token-hud/gateway-key.bin` / `gateway-key-3425.bin`（0600），只用于查询请求；网关配置见 `lib/mod/gateway.js` 的 `GATEWAYS`

## 口径（费用）

- 官方与中转分开计价：provider 含 `mikumc`/`miku` → 中转；含 `deepseek` → 官方；其余按模型是否在本站列表判断
- 中转价取 `/api/models` 实时倍率；旧站已下架模型**不虚构价格**，单独标「未计价」
- 峰谷时段读 `/api/site-config` 的 `peakWindow`（默认北京时间工作日 09–12、14–18）
- 输出速度 = 官方 `outputTokens` ÷ **真实耗时**（`step/start` → 消息落盘，含首字延迟 TTFT）；重试从重试点重新计时，超过 90 秒的排队样本丢弃
- 不用 `dt[]` 跨度：那只覆盖首字之后的流式段，漏掉 2–8 秒的 TTFT，小消息会算出 400–580 tok/s 的假速度（637 条真实回答回放：dt 法中位 101.6，真实耗时法中位 22.2、大输出 47）

## 已知问题（不在插件范围内）

状态条由 App 在多个插件之间**轮流显示**（App 说明书写明「多个插件轮流显示」）。同时注册状态条的插件有 `local-shizuku-bridge`、`local-root-bridge` 和本插件，切换时两条底色不同的胶囊交叉淡入淡出，看起来会闪一下半黑灰。

插件只能控制自己的文字/图标/语气/推送频率（已做到内容不变不推，实测 6.5 秒 1 次），无法消除切换动画。要完全不闪，只能在 App 的插件详情里关掉另外两个插件的「状态条」位置，只留一条。

## 开发

```sh
npm test                                                        # 速度口径回归
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs . --load --app 1.2.0
```

`lib/` 改动后在 App「引擎」页重启引擎生效。
