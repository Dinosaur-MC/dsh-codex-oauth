# dsh-codex-oauth · 额度显示版（非官方 Fork）

基于 [callqh/dsh-codex-oauth v0.1.1](https://github.com/callqh/dsh-codex-oauth/commit/3a6d3fe440f90b9de2b47fb283898d5310887d18)，原作者 Liuqh233，保留 [MIT 许可](LICENSE)。本分支由 [zc1378273677-create](https://github.com/zc1378273677-create) 维护，不代表上游、OpenAI 或 DeepSeek。

**本 Fork 的改动**：在 [zc1378273677-create 的额度版](https://github.com/zc1378273677-create/dsh-codex-oauth) 基础上适配 **DeepSeek Harness 0.4.0-rc.1**：客户端 Remote 命名改为 `remote:codexAuth`、UI primitives 改用 `/client` 入口、补齐 React 19 与 `react-dom` 平台模块声明、升级 0.4 开发依赖，并更新冷启动、真实浏览器与回归测试。保留模型选择器旁的订阅额度、分窗口重置倒计时和刷新，以及原 OAuth 和 KEYLESS 路由。新增的宿主请求及隐私边界见 [安全说明](SECURITY.md)。额度功能已通过模拟测试，尚未用真实账号实测；登录截图已在 DSH 0.4.0-rc.1 的隔离、未登录环境中重新生成。

**在 DeepSeek Harness 里用 ChatGPT Plus / Pro 订阅登录 OpenAI Codex。**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DSH%20tested-0.4.0--rc.1-4B6EF5)](https://github.com/deepseek-ai/deepseek-harness)

[English](README.en.md) | 中文

Harness 其实已经把 Codex 该有的都带上了：OAuth 流程、token 刷新、凭证存储、连
`chatgpt.com/backend-api` 的传输层。唯独缺一个发起登录的入口——`openai-codex` 的
flow 早就注册好了，但没有任何地方去调它。

这个插件提供登录入口和对话框里的订阅额度查询。它不实现 OAuth，不另存 token，也不负责刷新 token。

## 主要流程

![Codex 登录主流程：登录卡片 → 插件宿主服务 → Harness 与 pi-ai 授权 → 返回脱敏登录状态](assets/architecture-flow-simple.svg)

插件负责发起登录、转达授权提示，并在卡片里展示脱敏状态；OAuth、凭证存储和刷新仍由 Harness 与 pi-ai 负责。

## 桌面端安装测试版

在 **插件 → 添加插件** 中输入以下 GitHub 地址，确认安装来源后启用：

```text
github:zc1378273677-create/dsh-codex-oauth#dsh-0.4.0-rc.1
```

该分支的版本为 `0.2.0-quota.0`，只声明兼容 DSH `^0.4.0-rc.1`。仍在 DSH 0.2/0.3 上使用的环境请保留旧版 `v0.1.2-quota.2`，不要混装。

> **安装前提示：** 该分支尚未推送时，上面的 GitHub 地址无法解析；需要先推送分支（见 [VERIFICATION.md](VERIFICATION.md)），或改用本地 tarball/链接安装。

上游和本分支的包名相同。已安装旧版时，先确认来源，再通过插件管理器移除旧包并安装测试版。**不必退出登录**，退出会删除现有凭证。

在 **账号菜单 → 设置 → 模型** 确认已添加 `openai-codex`，使用订阅登录时不要填写 API Key。已配置的路由无需重复添加。请完全退出并重开一次 Harness，确认插件仍可用。其他安装方式和排错见 [INSTALL.md](INSTALL.md)。

## 用法

打开 **账号菜单 → 设置 → Codex 登录**。

![Codex 登录，未登录状态](assets/screenshot-settings.png)

点按钮，选登录方式：**浏览器登录**（默认，授权页会在新标签页打开，回调落到
`127.0.0.1:1455`）或者 **设备码**（浏览器不在这台机器上时用）。

登录后卡片会显示脱敏账号、套餐和 token 有效期，而且不用刷新页面就会切过去。点退出
登录就把凭证删掉。

### 查看剩余额度

![实机截图：输入框底部，模型名称左侧的圆环显示剩余 36%](assets/codex-quota.webp)

选择 `openai-codex` 后，模型选择器旁的圆环显示各窗口中**最低的剩余百分比**，不是当前对话的上下文占用。点击圆环即可查看各窗口（例如 5 小时、7 天）的剩余比例、重置倒计时和更新时间，也可以手动刷新。

控件每 5 分钟及窗口重置时重新查询。倒计时在本地运行，不会每秒请求接口。切换到其他供应商即隐藏并停止定时查询；新会话尚未提供供应商信息时不显示。需要宿主提供 `conversation.input.right`、`modelSelection.next` 和 `useDocumentPortal`。

`—` 表示暂时读不到额度，并非已经用完。点击查看原因。若授权过期，插件不会自行续期；正常使用 Codex 让 pi-ai 刷新凭证后再查，或重新登录。

### 彩蛋：关于上面那张小图

> AI：「已将新版介绍截图裁剪至额度控件区域，避免展示人像及聊天内容。」

于是我把这句话截了个全屏。

![Harness 全屏截图：AI 正在解释为什么要裁掉人像和聊天内容，两侧工作区已打码](docs/desktop-easter-egg.webp)

## 验证到什么程度

本版在 DSH `0.4.0-rc.1` 上验证了打包安装（`hoisted`/`isolated` × `autoInstallPeers`）、本地链接和冷启动，并在隔离实例中跑通真实浏览器加载、设置页登录卡片与模型选择器旁的额度控件。自动测试使用模拟账号和额度响应；隔离实例的 OAuth 探测只走到授权地址提示或设备码提示，不完成真实登录，也不请求真实额度或模型。`0.4.0-rc.1` 以下版本不在本分支的支持范围内。测试范围和上游历史记录见 [VERIFICATION.md](VERIFICATION.md)。

## 出问题了

反馈时请提供 DSH 版本、插件版本、安装方式和脱敏错误，不要发送授权链接、设备码或凭证。

| 卡片显示 | 含义 |
|---|---|
| 「正在连接 Harness…」 | 宿主接口还没发布，约 2 秒后会放弃并报错 |
| 「连不上 Harness 的登录服务」 | bundle 加载了，但宿主拒绝了它的 Remote contribution |
| 「Codex 路由尚未在配置里声明」 | 在模型设置中添加 `openai-codex`，保留订阅认证 |
| 「界面组件缺失 …」 | 宿主重命名了某个 UI primitive |

真正的原因在浏览器控制台里，日志以 `[dsh-codex-oauth]` 开头，最后一条会告诉你它走
到了哪一步。

重启后若提示 `ERR_MODULE_NOT_FOUND`，先检查插件版本和安装来源，参见 [排错](INSTALL.md#排错)。

## 开发

```sh
pnpm install
npm run check     # 类型检查（宿主 + 客户端）→ 构建 → 预检断言
npm test
```

`src/` 是 TypeScript 源码。改动后运行 `npm run check`，将 `lib/` 和 `client/client.js` 的构建结果与源码一并提交，用户安装时无需构建。

### 宿主依赖与升级

安装时不构建，也不安装 DSH 服务包。授权、凭证和 Typert 协议模块声明为可选 peer：
本地链接安装时，DSH 会从宿主加载它们；pnpm 不会自动安装另一份，避免旧版包覆盖
内置授权和账号服务（[Issue #3](https://github.com/callqh/dsh-codex-oauth/issues/3)）。
`hoisted` 和 `isolated` 均可使用，无需更改 profile 的依赖布局。

未来宿主 API 变更可能影响兼容性。请通过插件管理器升级，不要手动删改其他插件的依赖。

## 安全

token 只留在宿主侧。凭证只存一份——harness 凭证库里 `llm-pi-ai/openai-codex` 那条
记录，由 pi-ai 按它自己的格式写入。宿主用现有 OAuth 凭证向 ChatGPT 查询额度，浏览器端只拿到脱敏登录信息和额度摘要。
完整边界见 [SECURITY.md](SECURITY.md)。

## 许可

[MIT](LICENSE)
