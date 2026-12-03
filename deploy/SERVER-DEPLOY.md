# 服务器部署

本文件是**规范与前提**：要把 dsh-ops 装到一台云服务器上，需要满足什么、按什么顺序做、每一项为什么不能省。

安装命令本身在 [scripts/install.sh](../scripts/install.sh)，本文解释它背后的决定。设计理由在 `.agents/notes/`。

## 一、能不能直接从公网访问

**不能直接。** DSH 的 web 服务不是为公网设计的：它只有 token + Cookie 认证，没有用户体系、没有两步验证、没有限流、没有 IP 白名单。仓库根的 `SAFETY.md` 写明它未经安全审计、不应视为可用于生产环境。

同时这个 agent 的工具集里有 `bash`（原因见 [controlled-shell 决策](../.agents/notes/implemented/architecture/2026-12-03-controlled-shell-v1.md)），模型被日志内容带跑后**有能力**执行命令。把这样的服务直接挂到公网，等于把一台能跑 shell 的机器交给任何拿到 URL 的人。

三种访问方式，按推荐顺序：

| 方式 | 做法 | 适合 |
|---|---|---|
| **SSH 端口转发**（推荐起步） | DSH 绑 `127.0.0.1`，本地 `ssh -L 3080:127.0.0.1:3080 user@server` | 自己用，零额外组件 |
| **零信任隧道** | Cloudflare Tunnel + Access（邮箱 OTP），不开任何公网端口 | 多人访问，或需要手机上看 |
| 反向代理 + 域名 | Caddy 自动 HTTPS + Basic Auth，安全组开 443 | 已有域名，能接受单密码风险 |

**不推荐**：安全组直接开 3080，或 `--host 0.0.0.0`。后者的日志会打印一句提醒，但不会阻止你：

```
dsh web: listening on <ip> over plain HTTP; restrict this port to a trusted proxy or network
```

### SSH 转发的完整用法

```sh
# 服务器上：默认就绑 127.0.0.1，不需要加参数
dsh --profile ops-web

# 输出里会有形如 http://127.0.0.1:3080/?token=XXXX 的地址
# 本地另开一个终端：
ssh -N -L 3080:127.0.0.1:3080 ops@<server>

# 浏览器打开服务器打印的那个 URL（把 127.0.0.1 保持一致即可）
```

## 二、部署前提

安装脚本会在第 1 步逐个检查这些，缺任一项直接退出并说明。

| 前提 | 要求 | 为什么 |
|---|---|---|
| 操作系统 | Linux，建议 Ubuntu 22.04+ | 插件用 `df`/`ps`/`systemctl`/`nginx -T`/`redis-cli`，是 Linux 语义 |
| Node | **>= 24** | DSH `engines` 要求 `^24.22.3 \|\| >=26.13.1` |
| DSH | `npm i -g @deepseek-ai/dsh@0.2.3-alpha.2` | 插件的 `engines.dsh` 是 `>=0.2.3-alpha.2 <0.3.0` |
| git / corepack | 随系统与 Node 附带 | 拉代码、装依赖 |
| 网络 | 能访问 github.com 与 npm registry | 拉代码与装依赖 |
| 磁盘 | 约 1 GB（代码 + node_modules + 构建产物） | 实测 `/root/.dsh` 146MB，仓库依赖约 300MB |
| 模型访问 | DeepSeek API key，或 codebuddy 账号 | 没有模型路由，agent 无法工作 |

**关于 `@deepseek-ai/*` 的版本陷阱**：npm 上单独发布的 `@deepseek-ai/dsh-tools` 是 `0.0.1-rc.x`，而 DSH 0.2.3-alpha.2 内部打包的是 `0.2.3-alpha.2`——**两条不同的发布线**。所以本仓库不在 `devDependencies` 里装它们，而是由 `scripts/link-dsh-local.sh` 从全局安装借类型。写错版本会让构建报 `Parameter 'args' implicitly has an 'any' type`。

## 三、安装步骤

```sh
# 以 root 或可 sudo 的用户执行
git clone https://github.com/zzzc411/dsh-ops.git /tmp/bootstrap
sh /tmp/bootstrap/scripts/install.sh
```

默认装到 `/opt/dsh-ops`，profile 名 `ops-web`。可用环境变量覆盖：

```sh
DSH_OPS_HOME=/srv/dsh-ops DSH_OPS_PROFILE=ops sh install.sh
```

脚本的十个步骤：

| # | 步骤 | 失败会怎样 |
|---|---|---|
| 1 | 前置检查 | 缺项直接退出，说明装什么 |
| 2 | 获取代码 | `clone` 或 `reset --hard` 到指定 ref |
| 3 | 安装本仓库依赖 | 需批准 `esbuild` 的 postinstall（脚本自动做） |
| 4 | 链接 DSH 类型 | 找不到全局 DSH 就退出 |
| 5 | 构建插件 | `tsc` 失败则退出 |
| 6 | 校验可被 import | 检查 `name`/`inject`/`Config`/`apply`，且无 default export |
| 7 | 写 profile | 把模板里的插件路径替换成实际安装位置 |
| 8 | 安装 profile 依赖 | `protobufjs` 需批准构建脚本（脚本自动做） |
| 9 | 创建运行目录 | `/var/dsh-ops/workspace/{reports,audit}` |
| 10 | 自检 | `dsh --dump-config`，要求无 patch 警告且插件行存在 |

**每一步都可重入**：重复执行只会更新代码与依赖，不会覆盖 `/var/dsh-ops` 里的报告与审计。

## 四、运行配置

### 服务账号（这条是安全边界，不是建议）

因为 `bash` 工具是开着的，**账号权限成了最后一道防线**。

```sh
sudo sh /opt/dsh-ops/deploy/setup.sh
```

脚本会：建 `dsh-ops` 系统账号、建目录、加入 `adm` 组读日志、**并断言该账号不属于 `sudo` 组、不属于 `docker` 组**。这两项不通过脚本直接报错退出。

`docker` 组成员等价于 root——挂载宿主机文件系统即可提权，所以这条不能放宽。

### 模型与凭据

```sh
# 方式一：DeepSeek API key
# 下面是部署指令示例，不是真实凭据。
echo 'DEEPSEEK_API_KEY=sk-...' | sudo tee /home/dsh-ops/.env >/dev/null # secret-scan:allow 文档示例路径
sudo chmod 600 /home/dsh-ops/.env # secret-scan:allow 文档示例路径

# 方式二：codebuddy 账号（沿用宿主已登录的账号）
# 见 scripts/setup-codebuddy-wsl.mjs 的做法：只改副本的 activeId，不打印令牌
```

凭据**不写在任何被 git 跟踪的文件里**，提交前由 `scripts/check-secrets.mjs` 强制扫描。

### systemd

```sh
sudo cp /opt/dsh-ops/deploy/dsh-ops-web.service /etc/systemd/system/
sudo systemctl enable --now dsh-ops-web
```

单元文件里的加固项（`NoNewPrivileges`、`ProtectSystem=strict`、`ReadWritePaths`）不是可选装饰：它们把"能写哪里"从代码约定变成内核强制。

## 五、内存评估

### 实测占用（WSL2 上量得）

| 项 | 实测值 |
|---|---|
| DSH 单进程 RSS | **537 MB** |
| VmPeak（虚拟峰值） | 10.4 GB（含 V8 预分配，非真实占用） |
| 线程 | 11 |
| `$DSH_HOME`（session + 插件） | 146 MB |
| 报告工作区 | 68 KB |

测量脚本：`scripts/measure-footprint.sh`。

### 与目标服务器的对照

目标机器是 4 核 8 GB（来源见 [cloud-deployment-notes.md](../docs/cloud-deployment-notes.md)）。

| 场景 | 判断 |
|---|---|
| 机器**只跑** DSH | 8 GB 很宽裕，占用不到 7% |
| 机器已跑 5 个 Spring 服务 + 8 个中间件（此前实测 77%） | 剩约 1.8 GB，再塞 537 MB 会紧张；遇到 Maven 构建或 JVM 峰值可能 OOM |
| 机器跑全部 8 个服务 | 不建议再装，应先减负载 |

**部署前必须先量一次当前负载**：

```sh
free -h
ps aux --sort=-%mem | head -8
```

判断依据：`available` 大于 1.5 GB 才够跑 DSH 加一次巡检（巡检时三路子代理并发，峰值比闲时高）。

### 峰值从哪来

巡检时会发生三件事，都会推高内存：

1. **三路子代理并发**，每路一个独立上下文；
2. **日志摘要读取**最多 2 MB 输入，聚类结果要驻留；
3. **subagent 完成通知**累积在主 agent 的上下文里。

`maxActiveSubagents`（宿主默认 8）与 `orchestratorMaxChildren`（本插件默认 3）是控制峰值的手段。降到 2 路能显著降峰值，代价是并行收益变小。

## 六、部署后的验证清单

逐项执行，全部通过才算部署完成。

- [ ] `systemctl status dsh-ops-web` 是 `active (running)`；
- [ ] `ss -tlnp | grep 3080` 显示绑定 `127.0.0.1`，**不是** `0.0.0.0`；
- [ ] 从本机 `ssh -L` 转发后能打开界面；
- [ ] 界面要求 token；
- [ ] 8 个 `ops_` 工具可见（问 agent「列出你能调用的 ops_ 工具」）；
- [ ] 无关工具不可见（`glob`、`write`、`web_fetch`）；
- [ ] `bash` 可见——它必须开着，否则插件停在 pending；
- [ ] 一次完整巡检能产出报告到 `/var/dsh-ops/workspace/reports/<日期>/`；
- [ ] 审计表有对应记录：`/var/dsh-ops/workspace/audit/<日期>.jsonl`；
- [ ] `sudo -u dsh-ops sudo -n true` 失败（无免密 sudo）；
- [ ] `id dsh-ops` 不含 `sudo` 与 `docker` 组；
- [ ] 服务器重启后服务自动恢复。

## 七、运维与回收

| 项 | 做法 | 现状 |
|---|---|---|
| session 清理 | `deploy/session-cleanup.sh` + cron，30 天且保留最近 50 个 | 已写 |
| 报告保留 | 90 天后清理当日目录 | 未实现 |
| 日志轮转 | journald 默认即轮转；文件日志需配 | 未实现 |
| 模型 key 轮换 | 改 `.env` 后 `systemctl restart` | 手工 |
| 升级 | 在 `/opt/dsh-ops` 里 `git pull` 后重跑 `install.sh` | 已支持 |

## 八、已知缺口

1. **定时巡检未启用**。方案已定（DSH schedule + `target: new`），但任务还没创建。web 进程必须常驻才会触发。
2. **headless profile 不能直接复用 web 的 patch**。实测 `preset-ops-patrol` 在 headless 下停在 `pending (waiting for service: agentPresets)`，且报 `NO_ADAPTER: codebuddy-cli`。要做定时巡检，得走 web profile 的 schedule，不是 headless。
3. **`MALFORMED_RESPONSE` 只验证过一轮未复现**。这是概率性故障，需要连续多轮才能确认修好。
4. **只在 WSL 测过**，没在真实云服务器上跑过。

## 九、出问题先查什么

| 症状 | 先查 | 常见原因 |
|---|---|---|
| 界面打不开 | `ss -tlnp \| grep 3080` | 绑了 127.0.0.1 但没做 ssh 转发 |
| 工具全都不见了 | `journalctl -u dsh-ops-web \| grep pending` | 插件停在 `waiting for service: shell`，说明 `tool-bash` 被关了 |
| 进程反复重启 | `journalctl -k \| grep -i 'killed process'` | OOM；看 `free -h` 与 `maxActiveSubagents` |
| 报告没生成 | `/var/dsh-ops/workspace/audit/` 里有没有 `ops_report` | 模型在汇总前就停了，或报告目录不可写 |
| 权限被拒 | `sudo -u dsh-ops ls /var/log` | 没加入 `adm` 组 |
