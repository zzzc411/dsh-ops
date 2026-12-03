# Agent Note: 第三方插件与 codebuddy 账号接入 WSL

Status: implemented

## Problem

WSL 里的 ops-web profile 需要两个宿主已经在用的插件：`dsh-codebuddy-cli`（CodeBuddy CLI 面板）与 `dsh-context`（上下文洞察）。同时要用 codebuddy 账号的 `Hy4 flash` 免费模型做测试。

接入过程暴露了四个不属于 DSH 文档、只能靠实测发现的问题。

## Decision

### 1. 用 `pnpm approve-builds <pkg>` 批准构建脚本，不改配置

`dsh-codebuddy-cli` 依赖 `@earendil-works/pi-ai` → `@google/genai` → `protobufjs`，后者的 postinstall 生成静态 protobuf 代码。pnpm 10 起默认拒绝执行它，安装以 `ERR_PNPM_IGNORED_BUILDS` 结束。

两种看起来合理的配置写法在 pnpm 12 上**都无效**：

- `pnpm-workspace.yaml` 的 `onlyBuiltDependencies` —— 被忽略；
- `package.json` 的 `pnpm.onlyBuiltDependencies` —— 日志明确写 `The "pnpm" field in package.json is no longer read by pnpm`。

正确做法是把包名传给命令：`pnpm approve-builds protobufjs`。它把批准记录写进 pnpm 自己的位置，之后 `install` 不再拦截。只批准这一个包，不用 `--all`。

### 2. profile 的第三方插件走 `package.json` + `pnpm install`，不走 `dsh plugin add`

`dsh plugin add` 把参数转发给 pnpm，在非交互环境里会卡在依赖解析的提示上。直接写 profile 的 `package.json`（`dependencies` 加包、`dsh.profile.bundles` 加 bundle 名）再 `pnpm install` 更可控，过程也可审计。

这一步由 `scripts/sync-profile-wsl.sh` 承载，与负责插件包本身的 `deploy-to-wsl.sh` 分工。

### 3. 账号切换只改副本，不碰宿主文件

宿主 `.codebuddy-cli-accounts.json` 里有四个账号，`activeId` 指向"波波"。需求是让 **WSL 用"紫菜葱花粥"、宿主不变**，所以流程是：

1. 备份宿主文件；
2. 复制一份到临时路径；
3. 在副本里改 `activeId`；
4. 把副本 `install -m 600` 到 WSL 的 `$DSH_HOME/.codebuddy-cli-accounts.json`；
5. 删除临时副本，并把 `.tmp-accounts*.json` 加进 `.gitignore`。

`scripts/setup-codebuddy-wsl.mjs` 只打印昵称与到期时间，从不打印令牌。

## Alternatives considered

**让操作者在 WSL 里重新登录**：最干净——凭据由 WSL 自己生成，不复制令牌。但需要一次扫码/短信验证，且本机已验证 WSL 能直接复用宿主令牌（到期时间 25 天后，带 refreshToken）。选了复制，但把备份与权限收窄作为补偿。

**用 `--dangerously-allow-all-builds` 一次放行全部**：省事，但会放行所有传递依赖的 postinstall，包括来源不明的包。只批准确实需要的那一个。

**直接把宿主 `activeId` 改成紫菜葱花粥**：会让宿主当前会话也换账号，影响操作者正在进行的工作。

**把凭据路径写进 profile 配置**：`.codebuddy-cli-accounts.json` 的查找基于 `$DSH_HOME`，没有配置项能改路径；只能按约定放置。

## Consequences

**得到**：两个插件在 WSL 里正常加载（侧边栏出现 "CodeBuddy CLI" 与 "上下文洞察"，会话视图多出"上下文" tab）；模型选择器出现 codebuddy 账号提供的六个模型；选中免费的 `Hy4 flash · ×0.00` 后状态栏显示 `积分不可用 · Provider CodeBuddy`，一次对话 3 秒返回，不消耗积分。

**代价**：WSL 里有了一份完整的 accessToken/refreshToken 副本，且 DSH 以 root 运行。令牌 25 天后过期，需要重新同步或重新登录。宿主那份保持不变，两份凭据互不影响，但也意味着账号状态需要分别维护。

**可复现**：`scripts/sync-profile-wsl.sh` → `scripts/approve-builds-wsl.sh` → `scripts/setup-codebuddy-wsl.mjs` → `scripts/deploy-to-wsl.sh` → `scripts/start-web-wsl.sh`，每步都有自检输出。
