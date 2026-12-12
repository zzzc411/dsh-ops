/**
 * 系统层巡检工具：磁盘、进程、服务、证书。
 *
 * 每个工具都是"跑一条固定命令 → 交纯函数解析 → 按 schema 返回"，
 * 命令字符串是本文件里的字面量，模型无法改写。
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ResolvedConfig } from '../config.ts'
import { runReadOnlyCommand } from './shell.ts'
import {
  parseCertificate,
  parseDf,
  parseDfInodes,
  parseDu,
  parseOomEvents,
  parsePs,
  parseSystemctlShow,
} from './parse-system.ts'

/** 每个目录返回的大文件条目数。 */
const DISK_TOP_ENTRIES = 10

/** 进程列表返回的条目数。 */
const PROCESS_TOP_ENTRIES = 15

/**
 * 注册 `ops_inspect_disk`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyInspectDiskTool(ctx: Context, config: ResolvedConfig): void {
  ctx.systemPrompt.section({
    name: 'tool:ops_inspect_disk',
    order: ctx.systemPrompt.getSectionOrder('TOOL_READ') + 10,
    text: ({ scope }) => ctx.tools.get('ops_inspect_disk', scope) === undefined
      ? ''
      : 'Use ops_inspect_disk to check filesystem capacity, inode exhaustion, and the largest files under known directories.',
    retirement: 'ops_inspect_disk is no longer available.',
  })

  ctx.tools.register(defineTool({
    name: 'ops_inspect_disk',
    description: 'Report filesystem usage, inode usage, and the largest files under the configured scan targets (default: /var/log, /var/lib, /var/cache, /tmp).',
    parameters: {
      topEntries: { type: 'number', description: `Largest entries per directory. Defaults to ${DISK_TOP_ENTRIES}.` },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          filesystems: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                source: { type: 'string', required: true },
                fstype: { type: 'string', required: true },
                size: { type: 'string', required: true },
                used: { type: 'string', required: true },
                avail: { type: 'string', required: true },
                usePercent: { type: 'integer', required: true },
                mount: { type: 'string', required: true },
              },
            },
          },
          inodes: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                source: { type: 'string', required: true },
                total: { type: 'integer', required: true },
                used: { type: 'integer', required: true },
                usePercent: { type: 'integer', required: true },
                mount: { type: 'string', required: true },
              },
            },
          },
          largest: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                size: { type: 'string', required: true },
                path: { type: 'string', required: true },
              },
            },
          },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const lines = ['磁盘巡检：']
        for (const fs of value.filesystems) {
          lines.push(`  ${fs.mount} (${fs.fstype}) ${fs.used}/${fs.size} 用了 ${fs.usePercent}%`)
        }
        for (const inode of value.inodes) {
          if (inode.usePercent >= 80) lines.push(`  inode 告警：${inode.mount} ${inode.usePercent}%`)
        }
        if (value.largest.length > 0) {
          lines.push('最大文件：')
          for (const entry of value.largest.slice(0, 10)) lines.push(`  ${entry.size}\t${entry.path}`)
        }
        for (const warning of value.warnings) lines.push(`警告：${warning}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const top = Math.min(Math.max(1, Math.trunc(args.topEntries ?? DISK_TOP_ENTRIES)), 50)
      const warnings: string[] = []

      const dfResult = await runReadOnlyCommand(ctx, config, 'df -h --output=source,fstype,size,used,avail,pcent,target', exec.signal)
      if (dfResult.exitCode !== 0) warnings.push(`df 退出码 ${dfResult.exitCode}`)
      const filesystems = parseDf(dfResult.stdout)
      for (const fs of filesystems) {
        if (fs.usePercent >= 90) warnings.push(`${fs.mount} 使用率 ${fs.usePercent}%`)
      }

      const inodeResult = await runReadOnlyCommand(ctx, config, 'df -iP', exec.signal)
      const inodes = parseDfInodes(inodeResult.stdout)

      // 每个目录单独跑，一个目录不可读不影响其它目录。
      // 目标来自配置：默认不含 /home（实测云端扫它要 8 秒，其余四项合计不到 0.6 秒）。
      const targets = config.diskScanTargets
      if (targets.length === 0) {
        warnings.push('diskScanTargets 为空，未扫描任何目录')
      }
      const largest: { size: string; path: string }[] = []
      for (const target of targets) {
        const result = await runReadOnlyCommand(
          ctx, config,
          `du -ahx ${target} 2>/dev/null | sort -rh | head -n ${top}`,
          exec.signal,
        ).catch(() => null)
        if (result === null) {
          warnings.push(`无法扫描 ${target}`)
          continue
        }
        largest.push(...parseDu(result.stdout))
      }

      return { filesystems, inodes, largest: largest.slice(0, top * Math.max(targets.length, 1)), warnings }
    },
  }))
}

/**
 * 注册 `ops_inspect_process`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyInspectProcessTool(ctx: Context, config: ResolvedConfig): void {
  ctx.tools.register(defineTool({
    name: 'ops_inspect_process',
    description: 'Report the top CPU and memory processes plus kernel OOM kill records.',
    parameters: {
      topEntries: { type: 'number', description: `Processes per list. Defaults to ${PROCESS_TOP_ENTRIES}.` },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          byCpu: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                pid: { type: 'integer', required: true },
                cpuPercent: { type: 'number', required: true },
                memPercent: { type: 'number', required: true },
                vsz: { type: 'string', required: true },
                rss: { type: 'string', required: true },
                command: { type: 'string', required: true },
              },
            },
          },
          byMemory: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                pid: { type: 'integer', required: true },
                cpuPercent: { type: 'number', required: true },
                memPercent: { type: 'number', required: true },
                vsz: { type: 'string', required: true },
                rss: { type: 'string', required: true },
                command: { type: 'string', required: true },
              },
            },
          },
          oomEvents: { type: 'array', required: true, items: { type: 'string' } },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const lines = ['进程巡检：', 'CPU 最高：']
        for (const p of value.byCpu.slice(0, 8)) lines.push(`  ${p.cpuPercent}% pid=${p.pid} ${p.command}`)
        lines.push('内存最高：')
        for (const p of value.byMemory.slice(0, 8)) lines.push(`  ${p.memPercent}% pid=${p.pid} ${p.command}`)
        if (value.oomEvents.length > 0) {
          lines.push('OOM 记录：')
          for (const line of value.oomEvents) lines.push(`  ${line}`)
        }
        for (const warning of value.warnings) lines.push(`警告：${warning}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const top = Math.min(Math.max(1, Math.trunc(args.topEntries ?? PROCESS_TOP_ENTRIES)), 100)
      const warnings: string[] = []

      const cpuResult = await runReadOnlyCommand(ctx, config, `ps aux --sort=-%cpu | head -n ${top + 1}`, exec.signal)
      const memResult = await runReadOnlyCommand(ctx, config, `ps aux --sort=-%mem | head -n ${top + 1}`, exec.signal)
      if (cpuResult.exitCode !== 0) warnings.push(`ps 退出码 ${cpuResult.exitCode}`)

      // journalctl 需要权限；读不到不是错误。
      const oomResult = await runReadOnlyCommand(
        ctx, config,
        'journalctl -k --since "24 hours ago" --no-pager 2>/dev/null | grep -iE "out of memory|oom-kill|killed process" | tail -n 20',
        exec.signal,
      ).catch(() => null)
      if (oomResult === null) warnings.push('无法读取内核日志（journalctl 权限不足？）')

      return {
        byCpu: parsePs(cpuResult.stdout).slice(0, top),
        byMemory: parsePs(memResult.stdout).slice(0, top),
        oomEvents: parseOomEvents(oomResult?.stdout ?? '').map((e) => e.line),
        warnings,
      }
    },
  }))
}

/**
 * 注册 `ops_inspect_service`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyInspectServiceTool(ctx: Context, config: ResolvedConfig): void {
  ctx.tools.register(defineTool({
    name: 'ops_inspect_service',
    description: 'Report ActiveState, SubState, LoadState, and RestartCount for the named systemd services.',
    parameters: {
      services: {
        type: 'array',
        required: true,
        items: { type: 'string' },
        description: 'systemd unit names without the .service suffix, e.g. ["nginx","redis-server"].',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          services: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                state: { type: 'string', required: true },
                active: { type: 'string', required: true },
                restartCount: { type: 'integer' },
                loaded: { type: 'string' },
              },
            },
          },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const lines = ['服务状态：']
        for (const s of value.services) {
          const restarts = s.restartCount === undefined ? '' : ` 重启 ${s.restartCount} 次`
          lines.push(`  ${s.name}: ${s.active}${restarts}`)
        }
        for (const warning of value.warnings) lines.push(`警告：${warning}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const warnings: string[] = []
      // 服务名白名单校验在 guard 之外这里再拦一道：名称必须是字面的 unit 名。
      const services = args.services
        .map((name) => name.trim().replace(/\.service$/, ''))
        .filter((name) => /^[A-Za-z0-9@._-]+$/.test(name))
      if (services.length !== args.services.length) {
        warnings.push('部分服务名含非法字符，已跳过')
      }
      const statuses: {
        name: string
        state: string
        active: string
        restartCount?: number
        loaded?: string
      }[] = []
      for (const name of services) {
        const result = await runReadOnlyCommand(
          ctx, config,
          `systemctl show ${name} -p ActiveState,SubState,RestartCount,LoadState --no-pager 2>/dev/null`,
          exec.signal,
        ).catch(() => null)
        if (result === null) {
          warnings.push(`无法查询 ${name}`)
          continue
        }
        const parsed = parseSystemctlShow(result.stdout, name)
        statuses.push({
          name: parsed.name,
          state: parsed.state,
          active: parsed.active,
          ...parsed.restartCount === null ? {} : { restartCount: parsed.restartCount },
          ...parsed.loaded === null ? {} : { loaded: parsed.loaded },
        })
      }
      return { services: statuses, warnings }
    },
  }))
}

/**
 * 注册 `ops_inspect_cert`。
 * @param ctx - 插件上下文。
 * @param config - 已解析配置。
 */
export function applyInspectCertTool(ctx: Context, config: ResolvedConfig): void {
  ctx.tools.register(defineTool({
    name: 'ops_inspect_cert',
    description: 'Report issuer, validity window, and days-until-expiry for the configured domains.',
    parameters: {
      domains: {
        type: 'array',
        items: { type: 'string' },
        description: 'Domains to check. Defaults to the deployment-configured list.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          certificates: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                domain: { type: 'string', required: true },
                port: { type: 'integer', required: true },
                notBefore: { type: 'string' },
                notAfter: { type: 'string' },
                issuer: { type: 'string' },
                daysLeft: { type: 'integer' },
              },
            },
          },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const lines = ['证书巡检：']
        for (const cert of value.certificates) {
          const days = cert.daysLeft === undefined ? '未知' : `${cert.daysLeft} 天`
          lines.push(`  ${cert.domain}:${cert.port} 剩余 ${days}（到期 ${cert.notAfter ?? '?'}）`)
        }
        for (const warning of value.warnings) lines.push(`警告：${warning}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const warnings: string[] = []
      const domains = (args.domains ?? config.certDomains)
        .map((d) => d.trim())
        .filter((d) => /^[A-Za-z0-9.-]+$/.test(d))
      if (domains.length === 0) {
        warnings.push('未配置任何域名（certDomains 为空）')
      }
      const certificates: {
        domain: string
        port: number
        notBefore?: string
        notAfter?: string
        issuer?: string
        daysLeft?: number
      }[] = []
      for (const domain of domains) {
        const command = `echo | openssl s_client -connect ${domain}:${config.certPort} -servername ${domain} 2>/dev/null | openssl x509 -noout -dates -issuer 2>/dev/null`
        const result = await runReadOnlyCommand(ctx, config, command, exec.signal).catch(() => null)
        if (result === null || result.stdout.trim().length === 0) {
          warnings.push(`${domain} 无法获取证书`)
          continue
        }
        const parsed = parseCertificate(result.stdout, domain, config.certPort)
        certificates.push({
          domain: parsed.domain,
          port: parsed.port,
          ...parsed.notBefore === null ? {} : { notBefore: parsed.notBefore },
          ...parsed.notAfter === null ? {} : { notAfter: parsed.notAfter },
          ...parsed.issuer === null ? {} : { issuer: parsed.issuer },
          ...parsed.daysLeft === null ? {} : { daysLeft: parsed.daysLeft },
        })
      }
      for (const cert of certificates) {
        if (cert.daysLeft !== undefined && cert.daysLeft <= 14) {
          warnings.push(`${cert.domain} 证书 ${cert.daysLeft} 天后到期`)
        }
      }
      return { certificates, warnings }
    },
  }))
}
