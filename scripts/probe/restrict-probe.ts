/**
 * 验证插件：证明 `tools.restrict` 能否按会话拒绝 bash 的**执行**。
 *
 * 第一版失败过：`probe_status` 用 `agent.ctx.tools.get('bash')` 判断可见性，
 * 结果 restrict 之后仍报"可见"。原因是 `tools.get` 只看注册表，不看 restrict 的
 * 拦截层——restrict 影响的是**工具调用被拒绝**，不是工具从表里消失。
 *
 * 这一版改成真的去调 `bash`，用"调用是否失败"作为判据。
 *
 * **不属于产品代码。** 验证完删除。
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-shell'

export const name = 'restrict-probe'
export const inject = ['tools', 'shell']

/** 每个会话的 disposer，用来撤销限制。 */
const disposers = new Map<string, () => void>()

export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'probe_deny_bash',
    description: 'Test helper: deny the bash tool for THIS session only.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sessionId: { type: 'string', required: true },
          applied: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.note }],
    },
    isConcurrencySafe: () => false,
    async execute(_args, exec) {
      const agent = exec.agent
      if (agent === undefined) {
        return { sessionId: '(none)', applied: false, note: '没有 agent，无法取会话 scope' }
      }
      const sessionId = String(agent.session.id)
      if (disposers.has(sessionId)) {
        return { sessionId, applied: true, note: `本会话已处于 deny 状态（${sessionId}）` }
      }
      try {
        const dispose = agent.ctx.tools.restrict({ deny: ['bash'] })
        disposers.set(sessionId, dispose)
        return {
          sessionId,
          applied: true,
          note: `已对会话 ${sessionId} 拒绝 bash。下一步请实际调用一次 bash，看它是不是被拒绝。`,
        }
      } catch (error: unknown) {
        return {
          sessionId,
          applied: false,
          note: `restrict 抛错：${error instanceof Error ? error.message : String(error)}`,
        }
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'probe_exec_bash',
    description: 'Test helper: actually try to run bash in THIS session, and report whether it was denied.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sessionId: { type: 'string', required: true },
          ran: { type: 'boolean', required: true },
          output: { type: 'string', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.note }],
    },
    isConcurrencySafe: () => false,
    async execute(_args, exec) {
      const agent = exec.agent
      const sessionId = agent === undefined ? '(none)' : String(agent.session.id)
      // 用 agent 的 scope 执行：restrict 如果生效，这里应该抛错。
      const scoped = agent === undefined ? ctx : agent.ctx
      try {
        const handle = await scoped.shell.execute({
          command: 'echo probe-alive',
          workdir: '/tmp',
          timeoutMs: 10_000,
          onExpiry: 'kill',
          stdoutMaxBytes: 4096,
          signal: exec.signal,
          sandboxPolicy: undefined,
        })
        const settled = await handle.result()
        const text = String(settled.stdout ?? '').trim()
        return {
          sessionId,
          ran: true,
          output: text,
          note: `bash 执行成功（${sessionId}），stdout="${text}"。restrict 未拦截执行。`,
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          sessionId,
          ran: false,
          output: '',
          note: `bash 执行被拒绝（${sessionId}）：${message}。restrict 生效。`,
        }
      }
    },
  }))
}
