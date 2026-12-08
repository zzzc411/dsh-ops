# 插件页配置入口：调查结论

> 日期：2026-12-08
> 结论：**`plugins.row.config` 对"profile patch 独立插入的插件"不生效**，这条路走不通。

---

## 想做什么

DSH 的插件页有一个 `plugins.row.config` slot，官方描述是：

> The configuration of one row a bundle declares, keyed by `<package name>#<row id>`.
> The row on the bundle's page gains a configure control that opens the entry's page.

如果能把运维监控挂进去，就得到官方形态的配置入口，比自建侧边栏面板更符合惯例。`dsh-codebuddy-cli` 就是这么做的。

## 实际结果

注册本身**成功了**（用 `globalThis` 标记确认 `ctx.slots.register` 返回正常），但：

- 插件页的 `@zzzc411/ops-sentinel` 卡片**没有出现配置入口**；
- 点击卡片**不进入详情页**——说明这个包在插件页里没有 row 详情页可挂载；
- 卡片只显示标题和描述（`package.json` 的 description），渲染的是"已安装插件"的简版条目。

## 原因

`rowConfigKey(bundle, rowId)` 拼的是 `<bundle 包名>#<row id>`，且渲染发生在 **bundle 详情页的行列表**里：

```tsx
// PluginManagerPage.tsx:707
const key = rowConfigKey(pkg.name, row.rowId)
// :725
renderSlot('plugins.row.config', { view: 'summary' }, { entryKey: key })
```

关键在 `pkg` —— 它是**被点开的 bundle**。`codebuddy-cli` 是 bundle，它的 patch 里声明了 `llm-codebuddy-cli` 这一行，所以有 bundle 页 → 有行列表 → row.config 能挂。

而 `@zzzc411/ops-sentinel` 是通过 **profile patch 的 `insert`** 直接挂到 profile 上的独立插件。它在插件页里以"已安装插件"的身份出现，**没有 bundle 详情页**，`plugins.row.config` 的渲染点不存在。

## 试过但没用的做法

| 尝试 | 结果 |
|---|---|
| `ctx.effect(() => ctx.slots.inject(...))` | 注册未生效 |
| 裸 `ctx.slots.inject(...)` | 注册未生效 |
| 裸 `ctx.slots.register(...)` | **注册成功**，但页面无渲染点 |
| 在 `dsh.client.inject` 里加 `@deepseek-ai/dsh-client-ui-plugin-manager` | 无改善（该字段只影响加载顺序，不提供运行时服务） |
| 给组件加 `view: 'summary' \| 'page'` 分支 | 保留，无害且将来若走通可直接用 |

## 顺带确认的两件事

**① `cordis_inspect` 的 client provider 与 ego 控制的浏览器不是同一个实例。**
我用它查 `sidebar.panellist` 时看到的结果里没有 ops-sentinel，但 DOM 里明确有「运维监控」。**client 侧的观察必须用 DOM，不能用 `cordis_inspect`。** 这个误判浪费了不少时间。

**② 插件页的开关是安装/启用状态，灰色代表未启用。**
把 ops-sentinel 的开关打开后，`plugins.row.config` 的注册才可能生效——但即使打开了，仍然没有渲染点（见上）。

## 结论与替代

插件页入口这条路放弃。界面继续走**自建侧边栏面板**（已经可用），配置落盘走 **`ops_save_config`**（已经可用）。

两条链路拼起来的用法：

```
打开「运维监控」面板 → 看到四个模块的开关/工具/cron/提示词
→ 在对话里让 agent 调用 ops_save_config 保存
→ 写进 cordis.patch.yml 并热重载
```

体验不是一步到位，但**数据是真的落盘、真的生效**。

要把它变成一步到位，可行的方向是让 client 能直接触发 host 工具。`ctx.remote.commands.execute()` 是会话级的，配置页是全局的——这条路还没探明。
