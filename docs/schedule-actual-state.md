# 定时巡检的实测状态

> 日期：2026-12-04
> 结论先行：**任务能创建、能持久化、调度器会推进下次时间，但投递到新会话后 agent 没有执行。**

---

## 已验证能工作的部分

| 项 | 证据 |
|---|---|
| `ops_schedule` 创建任务 | 返回任务 id 与正确的 `scheduledAt`（cron `10 21 * * *` + `Asia/Shanghai` → `2026-12-04T13:10:00Z`，即北京时间 21:10） |
| 任务持久化 | `$DSH_HOME/storages/schedule.json` 的 `tables.tasks` 里有记录 | <!-- secret-scan:allow 说明存储路径，非凭据 -->
| 列表查询 | `ops_schedule list` 返回 `patrol:system（启用中，下次 …）` |
| 调度器推进下次时间 | 21:10 过后，`scheduledAt` 自动变成次日同一时刻——说明定时器确实触发了 |
| `run` 手动触发被接受 | 返回成功，未报 `schedule_execution_pending` |

## 没有工作的部分：投递后没有执行

新建的会话里只有 5 个事件：

```
session             (header)
permission/preset   {"preset":"workspace-write"}
sandbox/mode        {"mode":"workspace-write"}
approval/policy     {"policy":"ask"}
session/end-seed    {}
```

**缺 `user/message` 和 `turn/start`。** 提示词没有变成一次对话，agent 从未开始巡检。

## 排查过的方向

### 已排除：cron 表达式或时区写错

第一次测试把触发时刻设成"2 分钟后"，但创建完成时那一分钟已经过去，调度器正确地推到了次日。这是正确行为，不是缺陷。第二次换成 3 分钟后，`scheduledAt` 精确落在预期时刻。

### 已排除：任务未持久化

`schedule.json` 里能看到完整记录：`id / kind / title / prompt / expression / timeZone / scheduledAt`。

**注意：记录里没有 `target` 字段**，尽管创建时传了 `target: { kind: 'new' }`。按 `ScheduleCreateRequest` 的文档，省略 `target` 时默认"首次投递创建会话并复用"——所以这未必是原因，但没有按预期保存下来这件事本身值得记一笔。

### 未排除：审批策略

`@deepseek-ai/dsh-user-approval` 的默认策略是：

```yaml
policy: !!js "(process.env.DSH_PERMISSION_MODE ?? 'workspace-write') === 'danger-full-access' ? 'never' : 'ask'"
```

默认 `workspace-write` → `policy: 'ask'`。**定时巡检是无人值守的，`ask` 意味着需要审批的调用会一直等。** 我试过显式设成 `never` 然后重启重跑 `run`，结果会话数没有增加（24 → 24），旧会话反而多了一条 `session/end-seed`。

所以审批**可能是**因素之一，但改成 `never` 并没有让投递成功，说明还有别的原因。实验已回滚。

### 未排除：会话激活

`runtime.ts` 的注释写着"Host timer over standalone tasks; **target Session activation is a delivery operation**"。投递要做两件事：建会话、激活 agent 去消费 inbox。会话建出来了，但 agent 似乎没有被激活。

## 现在的判断

这是 **DSH schedule 的行为问题，不是本插件的缺陷**。插件正确地调用了 `create` / `list` / `edit` / `run`，参数形状与返回处理都按类型定义写。

要推进，需要先弄清 DSH 在 web profile 下投递到 `new` 目标时的激活路径。可能的调查方向：

1. 读 `runtime.ts` 的 `DeliveryTarget` 激活实现，看它依赖哪个服务；
2. 检查 web profile 是否缺少某个激活所需的服务（如 `workspace` 注册、`agents` 运行时）；
3. 试 `target: { kind: 'session' }` 指向一个**当前活跃**的会话，看是不是只有 `new` 有问题——这能区分"激活逻辑坏了"与"新会话建好后没被驱动"。

## 对用户的影响

**定时巡检现在不能依赖。** 界面上的开关可以做，但打开它不会真的按时跑巡检。

在修好之前，巡检只能手动发起。这一点必须写进界面提示与部署文档，不能让人以为开了就有人看着。
