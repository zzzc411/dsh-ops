# 云服务器部署参考（来自另一个项目的经验）

本文件是**参考**，不是教程。它记录另一台云服务器上验证过的部署做法，供 [deploy/README.md](../deploy/README.md) 的步骤在本项目落地时对照。部署步骤的家在 `deploy/README.md`；安全模型在 [scope-and-boundaries.md#security](scope-and-boundaries.md#security)。

**适用性**：以下经验全部来自 **buildcloud 项目**（Spring Cloud 微服务）在**另一台腾讯云轻量服务器**上的部署与排障记录，不是在本项目、本机上验证的结论。dsh-ops 是单进程 Node.js 应用，资源模型与 JVM 微服务完全不同——**每条经验都需要在本机或 WSL 复验后再写成规则**，未复验的条目不进 `deploy/README.md`。

来源代号（文件不在本仓库）：`devops` = 云端运维指南，`deploy` = 服务器部署手册，`lessons` = 踩坑记录，`jvm` = JVM 内存与性能分析，`limits` = 中间件内存限额。

## 服务器规格与内存

**服务器画像**：腾讯云轻量，`<vCPU>` 核 / `<ram>` GB，Ubuntu 22.04，系统盘约 118 GB，SSH 用户 `<deploy-user>`，公网地址 `<cloud-host>`。来源：deploy 目标环境表、devops §1。

**内存按 RSS 记，不按名义配额记**：来源实测每个 JVM 进程实际 RSS 是堆上限的 1.12–1.8 倍，堆利用率只有 24%–38%，结论是**砍堆省不了内存，减进程数才有效**。来源：devops §2、jvm §2。本项目只有一个进程，不存在"服务数 × 固定开销"，但记账习惯成立：**先量 RSS 再定限额**。待复验：Node 的 RSS 波动（V8 堆、session 缓存、报告写入）与 JVM 固定开销不可比。

**Swap 是兜底不是扩容**：4 GB 交换文件，`vm.swappiness` 从 60 调到 10。出现持续换页时结论是**减负载**，不是加 swap。来源：deploy §2.2、§6.2。

**按场景分级启停**：来源按四档预算决定起哪几个服务（devops §3.4、jvm §8）。本项目对等的问题是**是否同时跑 nginx、Redis 与 DSH**，以及是否同机做构建。

## 账号与权限

**服务账号三不准**：不属于 `sudo` 组、不属于 `docker` 组、没有无密码 sudo；`docker` 组成员等价于 root。来源：[deploy/setup.sh](../deploy/setup.sh) 第 4 步即此校验。

**日志读取靠组，不靠 chmod**：把服务账号加入 `adm` 组可读 `/var/log` 下大部分日志，比逐文件放宽权限可维护。来源：同第 3 步。

**凭据不进命令行**：密码经环境变量传给子进程，或写 `chmod 600` 的凭据文件。来源：devops §5.2、lessons L1-8、deploy §1.5。

**"能连上"不等于"密码对"**：来源实测 PostgreSQL 容器 `pg_hba.conf` 对容器内回环地址是 `trust`，`docker exec` 连接根本不校验密码。验证必须**用错误密码试一次**——错密码也能连上就说明验证无效。来源：lessons L1-9。映射到本项目：`ops_inspect_redis` 的凭据校验不能以"本机 `redis-cli` 能连"为充分条件。

## 反向代理（nginx → Caddy）

本项目用 Caddy，来源的 nginx 配置不能照搬，但这几条语义是代理层通用的。来源：deploy §3.9。

**流式连接要放宽超时与缓冲**：来源为 SSE / WebSocket 设 `proxy_read_timeout 300s` 与 upgrade 头；本项目 [Caddyfile.example](../deploy/Caddyfile.example) 用 `flush_interval -1` 表达同一意图。**DSH Web GUI 走流式输出，代理层默认缓冲会把响应攒住，表现为页面卡住不动。**

**前端路由要回落到入口文件**：history 模式的 SPA 缺 `try_files ... /index.html` 时深链 404；Caddy 的 `try_files`/`file_server` 行为不同，需单独确认。

**请求体上限按用途定**：来源为文件上传设 50 MB，本项目 10 MB，没有上传场景。不要设成无限。

**先校验再 reload，顺序不颠倒**：来源是 `nginx -t` → reload → `curl` 本机端口 → 看 error log；Caddy 对应 `caddy validate`、`caddy fmt`、`caddy reload`。reload 语法错误的配置会让正在服务的进程进入失败态。

## systemd 与进程

**"只绑回环"只对唯一入口成立**：来源最贵的一条教训是给服务加 `--server.address=127.0.0.1` 导致服务间调用全断——注册地址是网卡内网 IP，实际只监听回环，两者不匹配。结论：**非入口组件靠防火墙而非绑定地址限制，绑定与暴露要同时对齐**。来源：devops §4.2。本项目 [dsh-ops-web.service](../deploy/dsh-ops-web.service) 让 DSH 只绑 `127.0.0.1`、Caddy 做唯一入口，属于"唯一入口"情形；**一旦有第二个组件要访问 DSH，必须先复查绑定地址**，不要把这个动作复制到非入口组件上。

**单元文件放不变量**：来源的服务全靠 `nohup` + `pkill -f <jar名>` 管理，代价是没有重启策略、没有资源边界、停止靠字符串匹配可能误杀。本项目改用 systemd，把 `Restart=on-failure`、`NoNewPrivileges`、`ProtectSystem=strict` + `ReadWritePaths`、`PrivateTmp` 写进 `[Service]`：**能用单元文件表达的约束，不写进启动脚本**。来源：deploy §3.6、devops §3.1。

**停止用单元名，不用进程名**：`pkill -f <模式>` 在共享机器上会误杀别人的进程，来源踩过一次"并行 worker 互相停掉对方起的服务"。来源：lessons L3-9。

**启动顺序只在有依赖时才需要**：来源的顺序源于注册中心未就绪会导致启动失败；本项目单进程没有这个问题，systemd 单元里保留 `After=network-online.target` 即可。定时巡检由 DSH 的 schedule 驱动，不新增 systemd timer，也不因此引入额外的 `Wants=`。来源：deploy §1.3。

## 防火墙与暴露面

**两层都设，不要二选一**：云厂商安全组只开真正需要的端口，同时把内部组件绑到 `127.0.0.1`——即便云防火墙配错，内部组件也不暴露。来源：devops §1.3、§4.4；deploy §3.10。

**只开放真正对外的那一个端口**：来源把网关端口列为"可关闭（代理已覆盖，无需直连）"。本项目对等判断：**只开 443，80 仅做 ACME 跳转，DSH 端口一律不开**；SSH 限来源 IP 是来源写了但没执行的一条，本项目应更严。来源：devops §4.4。

**验证暴露面用 `ss -tln`，不凭配置推断**：先看实际监听地址，再**从外部**用 `curl --max-time` 打一次确认被挡住，两条都对才算收敛。来源：devops §4.3。

## 故障排查

**判定服务起来没有要点端口**：来源最初轮询 `/actuator/health` 一直超时（依赖是 optional 未传递），最终改为 **TCP 端口探测**，不依赖服务端实现。可复用：[deploy/README.md](../deploy/README.md) 的验证以"端口在听 + HTTP 有响应"两级为准。来源：lessons L2-5、deploy §3.8。

**进程"无故消失"先查内存**：`dmesg | grep -i "out of memory"` 与 `journalctl -k | grep -i "killed process"` 是内核 OOM killer 的唯一证据链。端口被占则用 `ss -tlnp` / `lsof -i :<port>` 定位后再决定，不要直接 `pkill`。来源：deploy §6。

**日志要有轮转上限**：来源在容器侧设 `max-size: 50m` + `max-file: 3`，理由是跑几个月能吃掉几十 GB 磁盘。本项目对等动作是**给 DSH 日志配 logrotate**；目前 [session-cleanup.sh](../deploy/session-cleanup.sh) 只清 session，**日志轮转没有归属**。来源：deploy §2.4。

**改完要跑端到端动作**：来源有"改完索引后再跑一遍真实业务动作才算验证"的记录（lessons L3-12）。本项目含义：任何加固（收紧 `ReadWritePaths`、关掉某个工具）改完要跑一次真实巡检，而不是只看配置文件长得对不对。

## 敏感信息与仓库卫生

**提交前扫密钥**：来源有固定的 `scan-secrets` 自查动作，检查暂存区里有没有真实密码与密钥。来源：deploy §1.5。

**仓库里只放模板**："模板入库、真实文件 gitignore"的配对；本项目对等物是 `Caddyfile.example` 与 `.secrets/`（目录 700、文件 600）。来源：deploy §1.5、§3.2。

**文档里的地址与凭据一律占位符**：`<cloud-host>`、`<domain>`、`<deploy-user>`。来源只在 devops 里这么做了，deploy 里混入了真实公网 IP 与真实部署路径——**这正是本文件只做参考、不复制原文的原因**。

## 与来源不同的地方

| 来源做法 | 来源理由 | 本项目为什么不照搬 |
|---|---|---|
| 全部服务 `nohup` + `pkill` | Java 进程多，启动脚本统一处理 | 单进程，systemd 单元提供重启策略与资源边界 |
| 绑 `0.0.0.0` + 防火墙挡 | 服务间需互访，注册地址与监听要一致 | DSH 是唯一入口，绑回环加 Caddy 更严更简单 |
| 给每个进程设堆/元空间/直接内存上限 | JVM 堆外内存不封顶会撑爆整机 | Node 无元空间与 CodeCache；限额改用 cgroup `MemoryMax`（待试） |
| 16 GB Docker VM + 9 容器预算表 | 中间件数量多 | 本项目只需巡检 nginx 与 Redis，不部署它们 |
| 在服务器上编译 | 增量编译 37 秒可接受 | 构建产物小，本地构建后同步可能更省，待实测 |

## 待复验清单

以下条目在本项目未验证，写成结论前需先在 WSL 或本机跑一遍：

1. DSH 单进程典型 RSS 与峰值（决定是否需要 cgroup `MemoryMax`，以及 OOM 后 `Restart=on-failure` 是否形成重启循环）；
2. `flush_interval -1` 之外，Caddy 是否还需调大上游读超时才能让长巡检不掉线；
3. `/var/dsh-ops/workspace` 连续 30 天巡检下的磁盘占用与增长速率；
4. `adm` 组是否足以读全需要巡检的日志路径（来源的分布与本机可能不同）；
5. 本地构建 + 同步 与 服务器上构建 的实际耗时差。
