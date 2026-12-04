// @ts-nocheck
/**
 * Browser half of ops-sentinel: registers the 运维监控 panel.
 *
 * @ts-nocheck 的原因：client 半区的类型来自 deepseek-harness workspace 的
 * `@deepseek-ai/dsh-client-*` 包，它们不发布到 npm（npm 上同名包是另一条
 * 0.0.1-rc.x 发布线，类型与运行中的 DSH 0.2.3-alpha.2 不一致）。esbuild 打包
 * 不查类型，运行时的 slot 契约由 DSH 在注册时校验（undeclared slot 直接报错）。
 * Host 半区仍在主 tsconfig 下全量类型检查。
 *
 * 第一步只验证注册通路（Phase D 风险 2）：面板出现在左侧边栏，点开是一个
 * 说明页。数据通道（typert remote）在注册通路验证通过后再接。
 *
 * 规则来源：packages/client/AGENTS.md —— 组件只接 props，ctx 留在 apply 闭包。
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { OpsMonitorPage } from './OpsMonitorPage.tsx'

const PANEL_ID = 'ops-monitor'

/** 侧边栏面板与主页面所需的服务。 */
export const inject = ['slots', 'locale']

/** 面板文案。面板是唯一消费方，先用 apply 闭包常量；多语言化等有第二个消费方再做。 */
const COPY = {
  panel: '运维监控',
  heading: '运维监控',
  intro:
    '四个模块的巡检配置（nginx / redis / agent / system）：开关、工具白名单、定时频率与提示词。' +
    '当前版本是占位页：配置的读写通道还在接入中，请暂时用 config/modules.yml 直接编辑。',
  files: [
    { name: 'config/modules.yml', desc: '模块开关、工具白名单、定时频率' },
    { name: 'workspace/modules/<模块>/module.md', desc: '模块基线与已知问题' },
    { name: 'docs/workspace-layout.md', desc: '目录与命名规范' },
  ],
}

/**
 * 注册侧边栏入口与主页面。
 * @param ctx - 浏览器侧根上下文。
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 30,
    label: () => COPY.panel,
  }, () => null), 'ops-sentinel: panel entry')

  ctx.effect(() => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    inject: () => COPY,
  }, OpsMonitorPage), 'ops-sentinel: panel page')
}
