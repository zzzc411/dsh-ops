# 3 路并发编排实测报告

> 日期：2026-12-04
> 环境：Ubuntu 24.04 (WSL2) + DSH 0.2.3-alpha.2 + ops-sentinel v0.1.0 + nginx 1.24.0 + Redis 7.0.15
> 模型：DeepSeek-V4.1-Flash（推理等级 High）
> 目的：验证"主 agent 派 3 个子代理并行巡检 → 汇总 → 决策 → 出报告"这条链路是否真的成立。

## 结论

**链路成立。** 三个子代理在同一批启动、并行执行、按序返回，主 agent 汇总后调用 `ops_report` 落盘一份 74 行报告。整个巡检从发起到报告产出约 5 分钟（含一次工具缺陷排查）。

但暴露了三个真实问题，其中一个已修。

## 实测证据

### 编排行为

审计表（24 条记录）显示：

| 工具 | 次数 | 失败 | 中位耗时 |
|---|---|---|---|
| `ops_inspect_disk` | 4 | 3 | 2173ms |
| `ops_read_log` | 4 | 0 | 119ms |
| `wait_agent` | 4 | 0 | 3879ms |
| `subagent` | 3 | 0 | 504ms |
| `ops_report` | 2 | 0 | 18ms |
| `ops_inspect_process` | 1 | 0 | 3322ms |
| `ops_inspect_service` | 1 | 0 | 3294ms |
| `ops_inspect_nginx` | 1 | 0 | 1745ms |
| `ops_inspect_redis` | 1 | 0 | 1756ms |
| `ops_inspect_cert` | 1 | 0 | 1747ms |
| **`bash` / `pwsh`** | **0** | — | — |

`subagent` 恰好 3 次，说明编排 persona 的"三组"约束生效，没有派多也没有派少。

各工具耗时 1.7–3.3 秒，而 `wait_agent` 累计约 16 秒——三路的执行是重叠的，不是串行相加。串行跑完这九个工具至少需要约 17 秒，实测整体等待明显短于此。

### 报告质量

生成的报告把"巡检数据本身不可靠"列成了 P2 发现，并说明了理由。这比单纯报数字更有价值：它知道自己的证据链断在哪。

报告里每条发现都带具体行号，例如：

> ops_read_log raw /var/log/nginx/error.log 第 32-43 行：01:11:00→01:22:00 每分钟一条 'upstream timed out (110)'

### 交叉验证抓到的矛盾

system 子代理报 nginx `inactive/dead`，middleware 子代理报 stub_status 有计数且 error.log 在 systemd 停用之后仍在记录。主 agent 没有擅自选一个，而是列为 P1 并建议人工用 `systemctl show nginx` 核实。

**这正是多路并行的价值**：单 agent 顺序跑时，后一个结果容易覆盖前一个印象；分开跑再汇总，矛盾会浮出来。

## 发现的问题

### 已修：`ops_inspect_disk` 输出不是无损 JSON

WSL 把 Windows 盘挂成 drvfs，`df -iP` 对那几条把 `IUse%` 报成 `-`。`parseInt('-')` 得到 `NaN`，DSH 的无损 JSON 校验拒收整个工具结果，返回：

```
tool "ops_inspect_disk" returned invalid output: value is not lossless JSON
```

修复：`parse-system.ts` 增加 `parseCount` / `parsePercent` 两个收口函数，非有限值退化为 0，并在 `parsePs` 里跳过非有限行。补了 3 个 drvfs 场景测试。修复后同一脚本的 `null` 计数从 4 降到 0。

### 已修：主 agent 误判子代理绕过了工具

第一轮报告里写"system 子代理用 shell 绕过工具取数"，依据是它把 `df`、`ps`、`redis-cli` 列为 top CPU 进程。但审计表显示 `bash/pwsh` 调用 **0 次**——那些是巡检命令**自己**在进程列表里留下的痕迹（`ops_inspect_process` 跑 `ps` 时，同批的 `df` 正在执行）。

**判断错误，不是行为错误。** 已在编排 persona 里加一节说明：`ops_inspect_process` 的结果会把巡检自身命令列进去，不要把 `df`/`ps`/`du` 出现当作用户进程；要判断子代理是否绕过工具，应查审计表里的 `bash` 调用，而不是从进程列表猜。第 3 轮确认这条误报消失。

### 已修：编排 persona 内嵌 JSON 模板导致 turn 失败

第 2 轮的 turn 以失败结束，会话日志给出的原因：

```
turn/end reason: error
  message: "DeepSeek Messages stream: tool input is invalid JSON"
  code: MALFORMED_RESPONSE
```

原因：编排 persona 里用完整 JSON 模板规定子代理的返回格式，主 agent 要把这个模板**嵌进字符串参数**再传给 `subagent`，等于要求模型同时维护两层 JSON。模型在转义上出错，整个 turn 失败。

这是概率性故障——第 1 轮和第 3 轮都没触发，只有第 2 轮撞上。对正式巡检来说，这意味着某一轮会随机失败。

修复：persona 改为要求子代理按固定四项顺序输出**纯文本**（Group / Severity / Findings / Warnings），并明确禁止 JSON。主 agent 按小标题切分。第 3 轮确认 `MALFORMED_RESPONSE` 不再出现，且报告正常产出。

### 已修：Redis 碎片率阈值在极小数据量下误报

`used_memory` 约 1MB 时碎片率算出 14.34，触发 P2 告警。小数据量下碎片率由分配器固定开销主导，与真实碎片化无关。

修复：加 16MB 下限，低于此值不评估碎片率（读数仍保留在字段里）。第 3 轮确认该误报消失。

## 三轮结果对比

| 轮次 | 结果 | 关键差异 |
|---|---|---|
| 第 1 轮 | 成功出报告（12 条发现） | `ops_inspect_disk` 4 次调用 3 次失败；误报"子代理绕过了工具" |
| 第 2 轮 | **turn 失败** | `MALFORMED_RESPONSE`：tool input is invalid JSON |
| 第 3 轮 | 成功出报告（13 条发现） | 全部工具 0 失败；两份误报都消失 |

第 2 轮的失败是这轮排查最有价值的发现，见下文。

## 环境备注

- WSL2 的 web 需要绑网卡 IP 而非回环，宿主才能访问（`scripts/start-web-wsl.sh`）；
- 后台进程必须用 `setsid` 脱离会话，普通 `nohup` 在 `wsl -c` 命令结束后会被回收；
- 端口 3080 需从宿主访问，无需额外转发（绑的是 WSL 网卡 IP 而非 127.0.0.1）；
- 会话日志是 `session.v4.jsonl.zstd`，容器里没有 `zstd` 命令；用 `scripts/read-session.mjs`（Node 内置 zstd）读。

## 第 3 轮的额外收益

报告里出现了两条我没有预料到的判断：

**它认出了测试夹具。** 我为了造数据往 `/var/log/nginx/error.log` 追加了 12 行 upstream 超时，agent 指出"时戳是 ISO-8601，而同文件其余行是 nginx 原生格式；PID 与其余记录不符；时间顺序倒置"，判定为插入的测试数据而非真实事件，并建议"把测试数据移出生产日志路径，否则后续巡检会反复误报"。这个建议是对的。

**它发现了真实的系统问题。** `wsl-pro` 单元卡在 `activating / auto-restart`，反复尝试连接一个不存在的 Windows Agent socket，约 20 次后退出。这是我造数据时完全没注意到的环境问题，agent 从系统日志里捡了出来。

## 下一步

1. **把测试夹具移出生产日志路径。** `seed-wsl-fixtures.sh` 现在直接往 `/var/log/nginx/error.log` 和 `/var/log/syslog` 追加，每轮巡检都要花力气分辨真假。改为写独立文件，让 `logRoots` 覆盖它。
2. **连续跑 3 轮确认 `MALFORMED_RESPONSE` 不再出现。** 只验证了 1 轮无故障；这是概率性故障，需要多次才能说修好了。
3. **再考虑扩到 7 路。** 先确认 `maxActiveSubagents`（默认 8）够用，以及 API 限流表现。
