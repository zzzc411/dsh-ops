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

### 云端实测路径（2026-12-12）

`scripts/install.sh` 在真实云服务器上会撞到三个环境差异，`scripts/cloud-deploy.sh` 把这些适配都包进去了：

```sh
DSH_CLOUD_HOST=user@host DSH_CLOUD_SSH_KEY=~/.ssh/deploy_key \
  sh scripts/cloud-deploy.sh
```

三个必须知道的差异：

| 差异 | 表现 | 处理 |
|---|---|---|
| **HTTPS 到 GitHub 超时** | `GnuTLS recv error` / `Failed to connect to github.com port 443` | 改用 SSH + deploy key；`install.sh` 的 `DSH_OPS_REPO` 支持覆盖 |
| **`install.sh` 不含 client 构建** | 侧边栏不出现「运维监控」，启动日志无报错 | 补跑 `node scripts/build-client.mjs` |
| **装到 `/opt` 需 sudo** | `could not create work tree dir` | `DSH_OPS_HOME=$HOME/dsh-ops`，DSH 不该以 root 跑 |

### 通用安装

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

### 让模型可用（云端特有）

两件事都不会在启动时报错，但会让每次对话都失败：

**① 模型名要按 API 实际返回的 id 填。**

```sh
curl -H "Authorization: Bearer $KEY" https://api.deepseek.com/models
```

返回的 `id` 是 `deepseek-flash` / `deepseek-v4-pro`（显示名分别是 DeepSeek-V4.1-Flash / DeepSeek-V4-Pro）。填 `deepseek-v4.1-flash` 会得到：

```
The supported API model names are deepseek-flash, deepseek-v4-pro,
but you passed deepseek-v4.1-flash.
```

那个名字是 CodeBuddy 侧的命名，不是 DeepSeek 官方 API 的。

**② 界面的模型选择存在浏览器 localStorage，优先级高于 profile 配置。**

改完 `agent-default-model` 后，已打开的浏览器仍会用旧选择。换掉它要：模型按钮 → 模型 → 选正确项。选 `Auto` 会路由到 CodeBuddy——云端没登录那里，会报「API 密钥无效」。

### 注册工作区

界面首次使用需要至少一个工作区，否则停在「选择一个工作区开始」。界面添加会弹**原生目录选择器**，自动化无法操作；`headless` profile 也不写 Web 层的工作区表。

直接写 `$DSH_HOME/storages/workspace.json` 时，**记录必须符合 `workspaceRecord`**（`dsh-workspace/lib/index.js`）：

```json
{
  "path": "/realpath/to/project",
  "title": "显示名",
  "sessionIds": [],
  "createdAt": "ISO-8601",
  "updatedAt": "ISO-8601"
}
```

`id` 不是记录字段——它是 `workspaces` 表的键。**漏掉 `sessionIds` 会让 `workspaceRegistry` 起不来**，连带 `session-controller`、`workspace-controller` 全部 pending，而启动日志只有一行 schema 错误。

脚本：`scripts/cloud-add-workspace.sh`（含 schema 自检与幂等判断）。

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

### 目标服务器实测（2026-12-12）

| 项 | 值 |
|---|---|
| 系统 / CPU | Ubuntu 22.04.5 LTS / 4 核 |
| 内存 | 7745 MB 总量，可用约 1500 MB |
| Swap | 4095 MB，常态已用约 3000 MB |
| 磁盘 | 118 GB，可用 92 GB |
| Node / Java / nginx | v24.14.0 / 17.0.21 / 1.18.0 |
| 容器 / Java 进程 | 8 个容器 / 12 个 Java 进程 |
| buildcloud 目录 | 约 3.8 GB |

采集方式：`scripts/collect-cloud-facts.sh`（云端执行，只输出规格，不含主机与凭据）→ `scripts/make-cloud-profile.mjs`。

### 判断结论

**可用内存必须 ≥ 1500 MB 才装。** 低于这个值时，DSH 的 537 MB 会把 swap 压力推高——服务器常态已经用掉 3000 MB swap，`vmstat` 的 si/so 长期非零，说明一直在换页。

上线前的实测是 1102 MB 可用，不够。**腾内存的顺序是先修配置错误，再考虑停服务**：

| 手段 | 回收 | 代价 |
|---|---|---|
| 修 `bc-seata` 堆参数 | 约 400 MB | 无（本来就是错配，见下） |
| 停 `report` 服务 | 约 330 MB | 失去报表能力 |
| 扩内存到 16 GB | 约 8 GB | 花钱 |

### 已修复的容量缺陷：bc-seata

`bc-seata` 原本把堆设成 `-Xmx2048m`、`MaxDirectMemorySize=1024m`，而容器 `mem_limit` 只有 768m——分别是限额的 **2.7 倍**与 **1.3 倍**。JVM 按 2 GiB 规划堆，cgroup 只给 768m，只能靠换页撑着。

修法是显式设镜像真正读取的变量：

```yaml
JVM_XMX: "512m"
JVM_XMS: "256m"
JVM_MaxDirectMemorySize: "256m"
```

**变量名是这类修复最容易踩的坑**：

- `JAVA_OPT` 无效——它被拼在 `-Xmx2048m` 之前，会被后面的默认值覆盖；
- `JAVA_OPT_EXT` 是 RocketMQ 镜像的变量名，Seata 不读它。

判断依据是 `/seata-setup.sh:139` 的 `-Xmx${JVM_XMX:="2048m"}`。

| 指标 | 修复前 | 修复后 |
|---|---|---|
| Seata 实际占用 | 681 MB | 258 MB |
| 宿主机可用内存 | 1102 MB | 1506 MB |

验证方式：`docker exec bc-seata sh -c 'tr "\0" "\n" < /proc/1/cmdline | grep -E "^-Xmx"'`，**不要只看环境变量传进去了没有**。

复查命令：`scripts/cloud-jvm-audit.sh`（读容器内 PID 1 的真实命令行，不读外层包装脚本——后者只是镜像默认值，会误报）。

### 巡检这些服务时的两个适配点

1. **中间件不是 systemd 单元**，`ops_inspect_service` 查不到。要判断容器存活，用 `docker ps` 的等价方式。
2. **Redis 在容器里**：`bc-redis`（`redis:7.4-alpine`）映射 `127.0.0.1:16379`，另有宿主机 `redis-server` 在 6379。`redisPort` 要按实际指向配，默认的 6379 在容器场景下可能是另一个实例。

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
