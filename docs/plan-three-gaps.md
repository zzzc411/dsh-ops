# 计划：三项能力缺口改造

> 2026-12-12
> 来源：云端部署后的真实能力评估。三项都来自实测，不是推测。

---

## 背景

云端部署完成后实测发现三个缺口，按收益排序：

| # | 缺口 | 实测证据 | 影响 |
|---|---|---|---|
| 1 | `ops_inspect_disk` 在云端耗时 16.3 秒 | `/home` 扫描占 8127 ms，其中 buildcloud 源码 5.3 GB | 每次巡检被拖慢一个数量级 |
| 2 | 容器化中间件完全看不到 | 8 个容器在 Compose 里，`ops_inspect_service` 查 systemd 单元 | 漏掉整个中间件层 |
| 3 | 界面改动不落盘 | `ops_save_config` 工具可用，但 client 调不到 | 界面是只读展示，不是配置工具 |

---

## 改造 1：磁盘扫描范围

### 问题

`packages/ops/ops-sentinel/src/tools/system.ts:23`：

```ts
const DISK_SCAN_TARGETS = ['/var/log', '/var/lib', '/var/cache', '/tmp', '/home'] as const
```

`/home` 在开发机上通常是小目录，但在云服务器上是**源码与构建产物**，`du -ahx /home` 要遍历 GB 级源码树。

实测（2026-12-12，云端）：

| 目标 | 耗时 |
|---|---|
| `/var/log` | 2 ms |
| `/var/lib` | 138 ms |
| `/var/cache` | 53 ms |
| `/tmp` | 360 ms |
| **`/home`** | **8127 ms** |

### 改法

把扫描目标改成**配置项**，默认值去掉 `/home`：

```ts
diskScanTargets: z.array(z.string()).default(['/var/log', '/var/lib', '/var/cache', '/tmp'])
```

理由：

- 运维关心的"磁盘满了"主要在系统分区，`/home` 属于用户数据；
- 需要时通过配置加回来，显式选择比默认扫描更安全；
- 保留"扫描目标可配"这个能力，同时给一个快得起的默认值。

### 验收

- 云端 `ops_inspect_disk` 从 16.3 秒降到 **2 秒内**
- 单元测试覆盖：默认值不含 `/home`；配置传入时扫描该目录；路径校验与 `logRoots` 同源

---

## 改造 2：容器化中间件

### 问题

云端 8 个中间件全在 Docker Compose 里：

```
bc-mysql  bc-postgres  bc-redis  bc-rmq-broker
bc-rmq-namesrv  bc-nacos  bc-seata  bc-minio
```

`ops_inspect_service` 查的是 `systemctl` 单元，**一个也看不到**。所以"巡检 system 模块"时中间件层是空白。

### 改法

新增 `ops_inspect_container` 工具，只读，通过 `docker` 命令采集：

| 字段 | 来源 | 用处 |
|---|---|---|
| 名称 / 状态 | `docker ps -a --format` | 看谁挂了 |
| 内存用量 vs 限额 | `docker stats --no-stream` | 发现贴墙的容器 |
| 重启次数 / OOMKilled | `docker inspect` | 发现反复重启 |
| 堆上限 vs 限额 | `/proc/1/cmdline`（容器内） | 发现 Seata 那类配置错误 |

**不做的**：不 exec 任意命令进容器（只读边界）、不采集日志内容（体积与敏感）、不做 Prometheus 指标。

### 边界

- `docker` 不可用时返回**明确说明**，不是空数组
- 无 `docker` 权限时同样如实报错
- 只读：只调用 `ps`/`inspect`/`stats`，不 start/stop/restart

### 验收

- 云端能列出 8 个容器及其内存/限额
- 能复现 Seata 那类"堆上限 > 限额"的判断
- 无 docker 时返回诊断信息

---

## 改造 3：界面落盘

### 问题

`ops_save_config` 已经能用（实测写入 `cordis.patch.yml` 并热重载），但前端调不到它。

上次评估过三条路，结论是：

- `plugins.row.config` —— 对 profile patch 插入的包没有渲染点，已排除
- `ctx.remote.commands.execute()` —— 会话级，配置页是全局的
- **自建 client→host 通道** —— 未探明

### 改法（待验证后再定）

先做一个最小验证：**client 侧能否通过 `useResource` 或现有 remote 调到一个 host 方法**。

如果不行，退路是：

**B 方案**：界面生成一条"配置变更指令"，用户点一次复制，粘到对话里由 agent 调 `ops_save_config`。体验差但真实可用，且不需要新通道。

### 验收

- 界面改动能写进 `cordis.patch.yml` 并生效，或
- 明确降级为 B 方案并在界面标注

---

## 执行顺序

1. **改造 1**（最小、纯收益、当天可完成）
2. **改造 2**（新增工具 + 测试，半天）
3. **改造 3**（先验证再决定，风险最高）

每项完成后同步更新 `docs/scope-and-boundaries.md` 的能力清单与 `docs/plan.md` 的进度。

---

## 不做的

- 不改 DSH 核心
- 不做 Prometheus 接入
- 不做多主机（仍是单机）
- 不让 agent 改自己的监控配置（`config/` 仍在 workspace 外）
