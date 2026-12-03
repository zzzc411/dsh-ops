# 部署

本目录是部署资产：怎么把 dsh-ops 装到云服务器上，并让它以最小权限运行。

部署的具体步骤是教程，放在本文件的"步骤"一节；设计理由在 `.agents/notes/`，安全模型在 [docs/scope-and-boundaries.md](../docs/scope-and-boundaries.md#security)。

## 目标形态

```
浏览器 → Caddy(HTTPS + Basic Auth) → DSH Web(127.0.0.1:3080) → ops-sentinel 插件
                                        │
                     ┌──────────────────┼──────────────────┐
                     ▼                  ▼                  ▼
              报告 /var/dsh-ops/   系统日志只读         session 清理
                workspace/reports  /var/log, /proc     外部 cron
```

## 文件清单

| 文件 | 作用 |
|---|---|
| `dsh-ops-web.service` | systemd 单元，以 `dsh-ops` 账号运行 DSH web（127.0.0.1:3080） |
| `Caddyfile.example` | 反向代理 + 自动 HTTPS + Basic Auth |
| `session-cleanup.sh` | 删除 30 天前或第 50 个之后的 session |
| `session-cleanup.cron` | 每日执行清理 |
| `setup.sh` | 创建账号、目录、权限（幂等，可重复执行） |

## 前置条件

- Ubuntu 22.04 或更新；
- 已安装 Node 24 与 pnpm；
- 已安装 DSH（`npm i -g @deepseek-ai/dsh` 或从源码构建）；
- 一个可用的域名（用于 HTTPS）与 DeepSeek API Key。

## 步骤

### 1. 创建服务账号与目录

```sh
sudo ./setup.sh
```

脚本创建 `dsh-ops` 用户、`/var/dsh-ops` 目录树、把用户加入 `adm` 组（读取 `/var/log`），并确认该账号没有 sudo 与 docker 权限。

### 2. 安装插件

```sh
sudo -u dsh-ops pnpm install
sudo -u dsh-ops pnpm run build
```

### 3. 配置 API Key

```sh
sudo install -d -o dsh-ops -g dsh-ops -m 700 /var/dsh-ops/.secrets
sudo -u dsh-ops sh -c 'printf %s "$YOUR_KEY" > /var/dsh-ops/.secrets/deepseek-key'
sudo chmod 600 /var/dsh-ops/.secrets/deepseek-key
```

### 4. 配置 profile

把 `scripts/profile-template/` 下的两个文件复制到 `/home/dsh-ops/.dsh/profiles/ops-web/`，并把模板里的 `/root/plugins/ops-sentinel` 换成本机安装路径。`deploy-to-wsl.sh` 做的就是这一步，WSL 本地验证走它即可。

profile 的 `dsh.profile.bundles` 里**不要**再列出 `@zzzc411/ops-sentinel`。bundle 列表会给包插入一行不带 `name` 的行，而 DSH 的兼容性 preflight 靠 `name` 解析 manifest，解析不出来就把整行 disable（见[已知限制](#已知限制)）。插件行改由 `cordis.patch.yml` 用 `insert` 显式声明，`name` 与 `id` 同为本包名。

### 5. 反向代理

```sh
sudo cp Caddyfile.example /etc/caddy/Caddyfile
# 修改域名与 Basic Auth 密码哈希：caddy hash-password
sudo systemctl reload caddy
```

### 6. 启动服务

```sh
sudo cp dsh-ops-web.service /etc/systemd/system/
sudo systemctl enable --now dsh-ops-web
sudo systemctl status dsh-ops-web
```

### 7. 定时清理

```sh
sudo cp session-cleanup.sh /usr/local/bin/dsh-ops-session-cleanup.sh
sudo chmod 755 /usr/local/bin/dsh-ops-session-cleanup.sh
sudo cp session-cleanup.cron /etc/cron.d/dsh-ops-session-cleanup
```

验证（不实际删除）：

```sh
sudo -u dsh-ops /usr/local/bin/dsh-ops-session-cleanup.sh --dry-run
```

## 定时自动巡检

定时巡检用 DSH 自带的 `schedule`，不用 systemd timer。理由与约束见 [docs/scope-and-boundaries.md#定时自动巡检](../docs/scope-and-boundaries.md#定时自动巡检) 与 [决策记录](../.agents/notes/proposed/process/2026-12-03-schedule-over-systemd.md)。

**前提**：web 进程必须常驻。schedule 的任务记录能跨重启保留，但 Host 没运行时不会投递；重启后错过的周期只补发最近一次。

在浏览器里对 agent 说，或用 `schedule_create` 工具：

```
每天凌晨 2 点（Asia/Shanghai）巡检这台服务器，调用 ops_report 写报告。
每次开一个新会话，不要复用旧的。
```

对应的任务参数：

```json
{
  "title": "服务器巡检",
  "prompt": "巡检这台服务器，调用 ops_report 写一份报告",
  "timing": { "kind": "cron", "cron": { "expression": "0 2 * * *", "time_zone": "Asia/Shanghai" } },
  "target": { "kind": "new" }
}
```

- `target: new` 让每次投递创建一个新 session，历史不会滚成一个大上下文；
- `new` 目标的最小间隔默认 60 秒，可用 `newSessionIntervalSeconds` 调整；
- 每次投递产生的 session 由第 7 步的 cron 清理，无需额外处理。

用 `schedule_list` 查看任务，`schedule_view` 看最近一次投递，`schedule_edit` 暂停或修改。

## 验证清单

- [ ] `systemctl status dsh-ops-web` 是 active；
- [ ] 浏览器访问域名能打开，且要求 Basic Auth；
- [ ] DSH 登录页要求 token；
- [ ] 8 个 ops 工具可见，无关工具（pwsh/fs/web/subagent 等）不可见；
- [ ] `bash` 工具可见——插件依赖 `ctx.shell`，关掉会让插件停在 pending（见 [边界说明](../docs/scope-and-boundaries.md#主要剩余风险受控-shell)）；
- [ ] 一次巡检能产出报告到 `/var/dsh-ops/workspace/reports/{date}/`；
- [ ] `sudo -u dsh-ops sudo ls /root` 被拒绝；
- [ ] 清理脚本 `--dry-run` 输出合理。

## WSL 本地验证

在动云服务器之前，先用 WSL 跑通同一套 profile。这一节给出从零到"web 界面能打开"的三步命令，以及每一步的预期输出。

### 前置条件

| 项 | 要求 | 检查命令 |
|---|---|---|
| Node | 24（本机实测 v24.23.0） | `node -v` |
| pnpm | 12（本机实测 12.25.1） | `pnpm -v` |
| DSH | 全局安装，`engines.dsh` 要求 `>=0.2.3-alpha.2 <0.3.0`（本机实测 0.2.3-alpha.2） | `dsh --version` |
| 构建产物 | `packages/ops/ops-sentinel/lib/index.js` 存在 | `ls packages/ops/ops-sentinel/lib/index.js` |

插件以全局包形式安装 DSH 时，先跑 `npx tsc -p tsconfig.build.json` 生成 `lib/`。

### 步骤

三步都在 WSL 里、仓库根目录执行：

```sh
cd /mnt/d/Users/ASUS/Desktop/DSH/dsh-ops
```

#### 1. `link-dsh-local.sh`：链接 DSH 包

```sh
sh scripts/link-dsh-local.sh
```

把全局安装的 DSH 内部包链进仓库 `node_modules/@deepseek-ai/`，供类型检查与测试解析。预期每个包一行：

```
linked dsh-tools
linked dsh-shell
linked dsh-fs
linked dsh-llm
linked dsh-util-values
linked dsh-brand
linked cordis
linked schemastery
done
```

`skip <pkg> (not installed)` 表示该包不在全局安装里，不影响构建。

#### 2. `deploy-to-wsl.sh`：装插件并写 profile

```sh
sh scripts/deploy-to-wsl.sh
```

七段输出，关键行如下：

```
== 1. 前置检查 ==
dsh       = /usr/bin/dsh
plugin    = .../packages/ops/ops-sentinel
profile   = /root/.dsh/profiles/ops-web
== 3. 校验 manifest ==
name=@zzzc411/ops-sentinel main=lib/index.js engines.dsh=>=0.2.3-alpha.2 <0.3.0
== 6. 校验插件能否被 import ==
name   = ops-sentinel
inject = ["tools","systemPrompt","shell","fs"]
Config = function
apply  = function
== 7. dump-config 验证层已加载 ==
✓ @zzzc411/ops-sentinel 已出现在 profile 配置里
```

脚本默认写到 `/root/.dsh/profiles/ops-web/`，插件复制到 `/root/plugins/ops-sentinel`。路径可用 `DSH_OPS_PROFILE` 与 `DSH_OPS_DEST` 覆盖。

脚本第 5b 步把 DSH 的 `@deepseek-ai/*` 包链进**插件目录**的 `node_modules`。ESM 从导入方文件位置解析，不是从 profile 解析，所以这些链接必须建在插件目录里。

#### 3. `e2e-wsl.sh`：静态验证

```sh
sh scripts/e2e-wsl.sh
```

默认只做静态检查，不调 LLM：

```
== 1. dump-config 无 patch 警告 ==
✓ 无 patch 警告
== 2. 插件行在配置里 ==
✓ 插件行存在
== 3. 通用工具已关闭 ==
✓ tool-bash 已关闭
✓ tool-pwsh 已关闭
✓ tool-fs 已关闭
✓ tool-fs-search 已关闭
✓ tool-web 已关闭
✓ subprocess 已关闭
✓ tool-subagent 已关闭
✓ tool-workflow 已关闭
== 4. sandbox 模式 ==
    defaultMode: workspace-write

静态验证完成。加 --with-llm 跑真实巡检（需要 DEEPSEEK_API_KEY）。
```

加 `--with-llm` 会跑一次真实巡检并检查报告落盘，需要 `DEEPSEEK_API_KEY` 与 `headless` profile。

#### 4. 启动 web 界面

```sh
dsh --profile ops-web --no-open
```

预期输出一行地址：

```
dsh web: http://127.0.0.1:3080/?token=<43 字符 token>
```

端口是 DSH web 的默认 **3080**，不是 5570。

验证接口：不带 token 返回 `401`，带 token 返回 `303` 并下发 `dsh-auth-*` cookie，随后 `GET /` 返回应用外壳 HTML。

```sh
TOKEN=$(dsh --profile ops-web --no-open 2>&1 | grep -o 'token=[A-Za-z0-9_-]*' | cut -d= -f2)
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:3080/?token=$TOKEN"   # 303
```

`dsh --profile ops-web` 在后台模式下需要 `setsid`（或 systemd）托管：直接把命令放进一次 `bash -lc` 里，会话结束会回收进程。

### 已知限制

以下四条都在 WSL 上实测复现过，是当前 profile 的真实状态。

**1. web 界面必须往 profile 里加 `dsh-web-app`。** 只列 `@deepseek-ai/dsh-base` 时，`dsh --profile ops-web` 不报错、日志为空、也不监听端口，进程挂在那里没有任何界面。`dsh-web-app` 与 `dsh-base` 组成官方的 `web` 模板（见 `@deepseek-ai/dsh-official-bundles` 的 `PROFILE_TEMPLATES.web`）。

**2. `subprocess` 一旦被 disable，web 起不来。** `subprocess` 是 web 端 13 个插件的上游服务。实测日志：

```
dsh: startup failed: 2 required plugins did not activate
  webserver (required)
    Package: @deepseek-ai/dsh-host-webserver
Plugins waiting for services (13):
  web-runtime (required)  webServer
  bash-sandbox            subprocess
  terminal-controller     subprocess
  workspace-changes       subprocess
```

`cordis.patch.yml` 关掉 `subprocess` 后，web 侧的 `webserver` 与 `web-runtime` 双双 pending，启动直接失败。要做 web 界面，`subprocess` 必须保持启用。

**3. `shell` 服务没有独立 provider，插件会一直停在 pending。** 插件的 `inject` 是 `["tools","systemPrompt","shell","fs"]`，而 `shell` 由 `@deepseek-ai/dsh-bash-sandbox` 提供，后者自己又等 `subprocess`。所以把 `tool-bash` 和 `subprocess` 都关掉时：

```
@zzzc411/ops-sentinel (@zzzc411/ops-sentinel): pending (waiting for service: shell)
```

进程能起，8 个 ops 工具一个都不会注册。这是 `cordis.patch.yml` 当前配置下的实际结果，不是偶发。

**4. 端口是 3080。** `dsh-ops-web.service` 与 `Caddyfile.example` 的端口按 3080 配置；用 `--port` 可以改。

### 端口与 profile 的对应关系

| 位置 | 端口 | 说明 |
|---|---|---|
| DSH web 默认监听 | 3080 | `dsh --profile ops-web` 不带 `--port` 时 |
| `dsh-ops-web.service` | 3080 | 与默认值一致，Caddy 反代到它 |
| Caddy 反代上游 | `127.0.0.1:3080` | 见 `Caddyfile.example` |

## 回滚

```sh
sudo systemctl disable --now dsh-ops-web
sudo rm /etc/systemd/system/dsh-ops-web.service
sudo rm /etc/cron.d/dsh-ops-session-cleanup
```

报告与审计数据保留在 `/var/dsh-ops/workspace`，手动删除需确认。
