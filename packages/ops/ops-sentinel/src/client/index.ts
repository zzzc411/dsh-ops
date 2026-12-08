// @ts-nocheck
/**
 * 运维监控配置界面：卡片列表 + 详情页。
 *
 * 当前阶段：UI 与交互完整，数据来自浏览器本地状态（config 的初始快照）。
 * 持久化与 host 数据通道（typert remote）在下一阶段接入。
 *
 * ctx discipline：组件只接 props，所有数据与回调从 apply 的 inject 注入。
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { OpsMonitorPage } from './OpsMonitorPage.tsx'
import { createConfigStore, type ModuleConfig, type OpsConfig } from './config-store.ts'

const PANEL_ID = 'ops-monitor'

export const inject = ['slots', 'locale']

/** 四个模块的初始配置（与 config/modules.yml 对齐）。 */
const INITIAL: OpsConfig = {
  modules: [
    {
      id: 'nginx',
      title: 'nginx',
      enabled: true,
      tools: ['ops_inspect_nginx', 'ops_read_log'],
      allowShell: false,
      schedule: { enabled: true, cron: '0 2 * * *' },
      prompt: '重点关注 upstream 超时、5xx 比例、连接数是否接近上限。',
      lastPatrol: '2026-12-04 21:30',
    },
    {
      id: 'redis',
      title: 'redis',
      enabled: true,
      tools: ['ops_inspect_redis'],
      allowShell: false,
      schedule: { enabled: true, cron: '0 2 * * *' },
      prompt: '重点看内存上限、命中率、碎片率、持久化状态、慢日志。',
      lastPatrol: '2026-12-04 21:10',
    },
    {
      id: 'agent',
      title: 'AI 智能体',
      enabled: true,
      tools: ['ops_read_log', 'ops_inspect_process', 'ops_agent_traces'],
      allowShell: false,
      schedule: { enabled: true, cron: '0 2 * * *' },
      prompt: '按 traceId 看迭代次数、工具成败、耗时、token、预算熔断。',
      lastPatrol: '—',
    },
    {
      id: 'system',
      title: '系统',
      enabled: true,
      tools: ['ops_inspect_disk', 'ops_inspect_process', 'ops_inspect_service', 'ops_inspect_cert'],
      allowShell: false,
      schedule: { enabled: true, cron: '0 2 * * *' },
      prompt: '磁盘与 inode、OOM、systemd 单元、证书到期。',
      lastPatrol: '2026-12-04 21:39',
    },
  ],
}

/** 全部可选工具。 */
const ALL_TOOLS = [
  'ops_inspect_nginx', 'ops_inspect_redis', 'ops_inspect_disk', 'ops_inspect_process',
  'ops_inspect_service', 'ops_inspect_cert', 'ops_read_log', 'ops_report',
  'ops_recall', 'ops_record_lesson', 'ops_agent_traces', 'ops_schedule', 'bash',
]

/**
 * 注册侧边栏入口、主页面与插件页的配置入口。
 * @param ctx - 浏览器侧根上下文。
 */
export function apply(ctx: ClientContext): void {
  const store = createConfigStore(INITIAL)
  const injected = {
    store,
    allTools: ALL_TOOLS,
    note: '配置保存在浏览器会话内；落盘请让 agent 调用 ops_save_config。',
  }

  ctx.effect(() => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 30,
    label: () => '运维监控',
  }, () => null), 'ops-sentinel: panel entry')

  ctx.effect(() => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    inject: () => injected,
  }, OpsMonitorPage), 'ops-sentinel: panel page')
}
