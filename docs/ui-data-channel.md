# Phase D 前端配置界面：当前状态与数据通道设计

> 日期：2026-12-04
> 结论：**面板与交互已完成并验证；host 数据通道尚未接入，页面明确标注了这一点。**

---

## 已完成并验证

| 项 | 验证方式 |
|---|---|
| 侧边栏出现「运维监控」 | 浏览器 DOM 查 `aria-label` |
| 四张模块卡片 | 渲染出 nginx / redis / AI 智能体 / 系统，工具数与上次巡检时间正确 |
| 详情页 | 16 个工具 checkbox、shell 开关、定时开关、cron、提示词、激活按钮全部渲染 |
| 交互生效 | 切换 nginx 停用后返回列表显示"已停用" |
| 构建链 | esbuild → closure-factory → boot graph → combo 路由 → slots.register 全链路通 |

两个关键坑记录在 commit `ed0c83d`：
1. 普通 ESM 产物被当文本加载、静默不注册；必须包 `window.__ModuleLoader__.load({id, factory})`。
2. package.json 两个同名 `dsh` 键，后者覆盖前者，`dsh.client` 被吞；必须合并成一个键。

## 尚未完成：host 数据通道

页面上写着"当前配置保存在浏览器会话内；写入 config/modules.yml 的通道正在接入"。
**激活按钮目前是占位**，不调用 `tools.restrict`、不改调度器。

### 为什么没直接做完

调研了 DSH 的三条 client→host 路径：

| 路径 | 适用性 | 结论 |
|---|---|---|
| **typert remote namespace** | 官方插件（如 `ctx.remote.schedule.catalog()`）走这条 | namespace 需要接入 harness 的 generated remote assembly；外部插件无法单独声明一个全新 namespace 并让 client 拿到类型。**工作量与风险都大** |
| **session command** | skill `user-actions.md` 推荐，`ctx.remote.commands.execute()` 调用 | 命令是会话级、返回 text 而非结构化 JSON；与"全局配置读写"语义不合 |
| **configEditor 服务** | host 侧 `@deepseek-ai/dsh-config-editor` 提供 `configuration()` / 持久化写入 | 能力完整，但**没有现成的 client 桥**；仍需接一条 remote |

`user-actions.md` 规定的正确形态是：**一个操作一个 host 服务方法，UI 与 agent tool 都调它**。这要求先有 client 可调用的 remote 入口。

### 下一步的具体做法

按 `user-actions.md` 的 "one operation, two callers"：

1. **Host 侧**：在 ops-sentinel 增加一个只读的 configuration seam（读 `config/modules.yml` 与模块 `module.md`），再暴露一个 DSH 可识别的 client-callable 入口。优先调研能否复用 `dsh-api-settings-controller` 的 namespace 注册扩展点——它已有 "configuration surfaces" 的 Remote owner，比自建 namespace 更契合。
2. **Client 侧**：把 `config-store.ts` 的初始快照替换为 remote 读取；把 `activate` / `toggle*` 的落盘部分接到 host 方法。
3. **Agent 侧**：已有 `ops_schedule` / `ops_record_lesson` 等工具，与 UI 共用同一份操作语义即可，避免两套逻辑。

**在通道接通前，不要改页面上的说明文字**——它是准确的状态陈述，不是 TODO 占位符。

## 已验证的相关基础设施

| 能力 | 状态 | 证据 |
|---|---|---|
| `tools.restrict` 按会话控制 bash | 通过 | deny 会话模型看不到 bash，新会话可执行 `echo isolation-ok` |
| `ops_schedule` 定时巡检端到端 | 通过 | 3 次投递 + 3 份报告，见 [schedule-actual-state.md](schedule-actual-state.md) |
| 默认模型 Hy4 flash 免费档 | 通过 | 投递会话 `request/header` 为 `provider: codebuddy-cli, model: hy4flash-free` |
| 经验库读写闭环 | 通过 | `ops_recall` / `ops_record_lesson` 实测 |
| AI 服务链路解析 | 通过 | `ops_agent_traces` 实测 3 条链路 |
