> **感谢原作者 [Liuqh233（@callqh）](https://github.com/callqh)** 开源 [dsh-codex-oauth](https://github.com/callqh/dsh-codex-oauth)，为 DeepSeek Harness 提供了 Codex 登录入口。本 Fork 的额度显示和连接测试都建立在这份工作之上。

# dsh-codex-oauth · DeepSeek Harness 的 Codex 登录与额度监控插件

用 ChatGPT Plus / Pro 订阅登录 OpenAI Codex，无需填写 API Key。这个非官方 Fork 保留了上游的 OAuth 登录流程，并增加了以下功能；同时将 [zc1378273677-create 的额度版](https://github.com/zc1378273677-create/dsh-codex-oauth) 适配到 **DeepSeek Harness 0.4.0-rc.1**（客户端 Remote 名 `remote:codexAuth`、UI primitives `/client`、React 19 与 `react-dom` 平台模块声明、0.4 开发依赖与回归测试），保留 OAuth 与 KEYLESS 路由。

- **5 小时和 7 天剩余额度**：模型选择器旁优先显示 5 小时剩余百分比，点开可查看各窗口的重置倒计时。
- **颜色随用量变化**：可让圆环、百分比和进度条按剩余额度同步变色，默认关闭。
- **测试连接**：在「账号菜单 → 设置 → Codex 登录」检查额度接口并刷新数据，不发送模型请求。
- **同步刷新**：登录页与对话框共用额度数据，退出登录时清除旧额度。
- **额度重置后自动接续**：可开关；分别设置 5 小时/7 天剩余百分比阈值，达到阈值时暂停新的 Codex LLM 请求，额度重置后自动接续；会话内提示条可取消等待或立即接续；0% 时优先根据模型请求返回的额度耗尽错误识别。

本分支基于 [上游 v0.1.1](https://github.com/callqh/dsh-codex-oauth/commit/3a6d3fe440f90b9de2b47fb283898d5310887d18)，由 [zc1378273677-create](https://github.com/zc1378273677-create) 独立维护，沿用 [MIT 许可](LICENSE)，不代表上游、OpenAI 或 DeepSeek。未登录截图及早期集成验证记录来自上游。额度查询的隐私边界见 [安全说明](SECURITY.md)。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DSH%20tested-0.4.0--rc.1-4B6EF5)](https://github.com/deepseek-ai/deepseek-harness)

[English](README.en.md) | 中文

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

![Codex 登录，未登录状态（含自动接续设置）](assets/screenshot-settings.png)

点按钮，选登录方式：**浏览器登录**（默认，授权页会在新标签页打开，回调落到
`127.0.0.1:1455`）或者 **设备码**（浏览器不在这台机器上时用）。

登录后可在本页查看脱敏账号、套餐、登录有效期和各时间窗口的剩余额度。点击 **测试连接** 会用当前账号重新查询额度，并显示结果与更新时间。测试不发送模型请求，成功只表示额度接口可用。点击 **退出登录** 会删除凭证。

### 查看剩余额度

在 **设置 → Codex 登录** 的额度卡片底部，可打开 **颜色随用量变化**。默认关闭，圆环和进度条使用主题文字色。开启后，每个窗口按剩余额度独立变色：超过 50% 为绿色，降到 50% 变橙，降到 20% 变红。开关状态保存在当前设备上。

![Codex 登录页已开启颜色随用量变化，7 天额度剩余 99%，账号资料已遮挡](assets/settings-quota.webp)

选择 `openai-codex` 后，模型选择器旁的圆环优先显示 **5 小时剩余额度**。如果没有 5 小时数据，则显示可用窗口中最低的剩余百分比。点击圆环可查看各窗口（例如 5 小时、7 天）的剩余比例、重置倒计时和更新时间，也可以手动刷新。

![输入框旁的圆环、99% 数字和展开详情中的进度条同步显示为绿色](assets/codex-quota.webp)

登录页和圆环共用额度数据，每 5 分钟及窗口重置时重新查询。倒计时在本地运行，不会每秒请求接口。切换到其他供应商时圆环隐藏；两个界面都关闭后停止定时查询。圆环需要宿主提供 `conversation.input.right`、`modelSelection.next` 和 `useDocumentPortal`。

`—` 表示暂时读不到额度，并非已经用完。点击查看原因。若授权过期，插件不会自行续期；正常使用 Codex 让 pi-ai 刷新凭证后再查，或重新登录。

### 额度重置后自动接续

在设置页的 **额度重置后自动接续** 区域打开开关，并分别填写 **5 小时阈值** 与 **7 天阈值**（剩余百分比，0–100）。剩余额度达到或低于任一阈值时，插件会在 `llm/stream` 入口暂停新的 `openai-codex` 请求；已经在进行的请求不会被中断。额度窗口重置或配额恢复到阈值之上后，暂停的请求会自动接续。暂停期间至少每小时重新检查一次额度：即使重置时间提前（重置卡、系统发放、订阅变动），也会在下一小时内发现并更早接续。

阈值设为 **0%** 时，也会在 API 报告剩余额度为 0 时暂停，并根据模型请求返回的额度耗尽错误（例如 ChatGPT usage limit）来识别额外暂停，在估计的重置时间或配额恢复后继续。设置保存在 `~/.dsh/codex-oauth-guard.json`（或 `$DSH_HOME/codex-oauth-guard.json`），只包含开关与两个阈值，不包含任何凭证。

暂停期间，会话输入框上方会显示「额度重置后自动接续」提示条，列出暂停原因、等待中的请求数与预计恢复时间，并提供 **取消等待**（结束当前等待中的请求，稍后可重新发送）与 **立即接续**（马上放行等待中的请求；在额度恢复到阈值以上之前不再自动暂停）两个操作。

### 彩蛋：关于上面那张小图

> AI：「已将新版介绍截图裁剪至额度控件区域，避免展示人像及聊天内容。」

于是我把这句话截了个全屏。

![Harness 全屏截图：AI 正在解释为什么要裁掉人像和聊天内容，两侧工作区已打码](docs/desktop-easter-egg.webp)

## 验证到什么程度

本版在 DSH `0.4.0-rc.1` 上验证了打包安装（`hoisted`/`isolated` × `autoInstallPeers`）、本地链接和冷启动，并在隔离实例中跑通真实浏览器加载、设置页登录卡片、自动接续控件与模型选择器旁的额度控件。自动测试使用模拟账号和额度响应；隔离实例的 OAuth 探测只走到授权地址提示或设备码提示，不完成真实登录，也不请求真实额度或模型。`0.4.0-rc.1` 以下版本不在本分支的支持范围内。测试范围和上游历史记录见 [VERIFICATION.md](VERIFICATION.md)。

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
