/**
 * 契约测试：验证 ops-sentinel 的集成面在"结构上"满足 DSH 的要求。
 *
 * 与 `apply-integration.test.ts` 的分工：那个文件验证 `apply()` 的行为（注册了
 * 什么），这里验证"导出长什么样"和"配置解析的不变量"。这两层都会在 DSH
 * 升级时最先破裂——Loader 读不到 `name` / `inject` / `Config` / `apply` 就直接
 * 丢弃插件，而且不会有运行时错误可看。
 *
 * 另外，混入 default export 会让 Loader 丢弃 function plugin 的命名空间，所以
 * "没有 default export"是一条要一直钉住的约束，不是风格偏好。
 * 理由见 `src/index.ts` 的模块注释与 `docs/architecture.md`。
 */

import { describe, expect, it } from 'vitest'
import * as plugin from '../src/index.ts'
import { Config, resolveConfig } from '../src/config.ts'
import type { Config as ConfigShape } from '../src/config.ts'

/**
 * 造一份"schema 已填好默认值"的配置。
 *
 * `resolveConfig` 的入参契约是"schemastery 已填空值的结果"，所以这里直接取
 * schema 的默认值再展开覆盖，避免测试里手抄一份默认值（抄了就会漂移）。
 * @param patch - 需要覆盖的字段。
 * @returns 一份完整的 `ResolvedConfig` 形状。
 */
function resolvedInput(patch: Partial<ConfigShape> = {}): ConfigShape {
  const defaults: unknown = Config(undefined)
  return { ...(defaults as ConfigShape), ...patch }
}

describe('DSH function plugin 的导出契约', () => {
  it('name 是字符串 ops-sentinel', () => {
    expect(typeof plugin.name).toBe('string')
    expect(plugin.name).toBe('ops-sentinel')
  })

  it('inject 包含 tools / systemPrompt / shell / fs', () => {
    expect(Array.isArray(plugin.inject)).toBe(true)
    for (const service of ['tools', 'systemPrompt', 'shell', 'fs']) {
      expect(plugin.inject).toContain(service)
    }
  })

  it('inject 里没有重复项', () => {
    expect(new Set(plugin.inject).size).toBe(plugin.inject.length)
  })

  it('Config 是 schemastery schema（typeof === function）', () => {
    expect(typeof plugin.Config).toBe('function')
    // 与 index.ts 的 `export const Config = ConfigSchema` 是同一个运行时值。
    expect(plugin.Config).toBe(Config)
  })

  it('apply 是函数', () => {
    expect(typeof plugin.apply).toBe('function')
  })

  it('apply 声明了两个参数（ctx, config）', () => {
    expect(plugin.apply.length).toBe(2)
  })

  it('没有 default export', () => {
    // 混用 default 与命名导出会让 Loader 丢失 function plugin 的命名空间。
    expect('default' in plugin).toBe(false)
  })

  it('导出面就是契约声明的五项，不多也不少', () => {
    // 运行时导出：name / inject / Config / apply；`Config` 的类型侧同名声明
    // 不产生运行时值。多出来的运行时导出意味着契约变了，需要显式改这里。
    expect(Object.keys(plugin).sort()).toEqual(['Config', 'apply', 'inject', 'name'])
  })
})

describe('Config schema 的默认值', () => {
  it('默认 logRoots 覆盖日志、运行时与 proc', () => {
    expect(resolvedInput().logRoots).toEqual(['/var/log', '/var/run', '/proc'])
  })

  it('默认 reportDir 落在 workspaceRoot 下，auditDir 在 workspace 外', () => {
    const config = resolvedInput()
    expect(config.workspaceRoot).toBe('/var/dsh-ops/workspace')
    // 报告在 workspace 内（agent 可写），审计在 workspace 外（agent 不可写）
    expect(config.reportDir).toBe('/var/dsh-ops/workspace/global/reports')
    expect(config.reportDir!.startsWith(`${config.workspaceRoot!}/`)).toBe(true)
    expect(config.auditDir!.startsWith('/var/dsh-ops/')).toBe(true)
    expect(config.tracesDir).toBe('/var/dsh-ops/traces')
  })

  it('所有上限都是正整数的默认值', () => {
    const config = resolvedInput()
    for (const key of ['readMaxBytes', 'readMaxLines', 'extractMaxInputBytes', 'extractMaxOutputBytes', 'extractTopErrors', 'shellTimeoutMs'] as const) {
      const value = config[key]
      expect(Number.isInteger(value)).toBe(true)
      expect(value).toBeGreaterThan(0)
    }
  })

  it('默认阈值与连接参数符合文档', () => {
    const config = resolvedInput()
    expect(config.certDomains).toEqual([])
    expect(config.certPort).toBe(443)
    expect(config.nginxStatusUrl).toBe('http://127.0.0.1/nginx_status')
    expect(config.nginxEnabled).toBe(true)
    expect(config.redisHost).toBe('127.0.0.1')
    expect(config.redisPort).toBe(6379)
    expect(config.redisAuthEnv).toBe('REDISCLI_AUTH')
    expect(config.redisEnabled).toBe(true)
    expect(config.redisFragmentationWarning).toBe(1.5)
    expect(config.redisHitRateWarning).toBe(0.7)
  })

  it('磁盘扫描默认不包含 /home', () => {
    // 实测：云端 du -ahx /home 耗时 8127 ms（buildcloud 源码 5.3 GB），
    // 其余四项合计不到 600 ms。默认扫 /home 会让整个工具慢一个数量级。
    const config = resolvedInput()
    expect(config.diskScanTargets).toEqual(['/var/log', '/var/lib', '/var/cache', '/tmp'])
    expect(config.diskScanTargets).not.toContain('/home')
  })

  it('扫描目标可以显式加回 /home', () => {
    const config = resolveConfig(resolvedInput({
      diskScanTargets: ['/var/log', '/home'],
    }))
    expect(config.diskScanTargets).toEqual(['/var/log', '/home'])
  })

  it('环境变量名配置的是变量名而不是密码本身', () => {
    // 密码绝不能出现在配置里（会进命令行 / 进日志），只能配变量名。
    expect(resolvedInput().redisAuthEnv).toBe('REDISCLI_AUTH')
  })
})

describe('resolveConfig 填满默认值', () => {
  it('返回的对象每个字段都有值', () => {
    const resolved = resolveConfig(resolvedInput())
    for (const [key, value] of Object.entries(resolved)) {
      expect(value, `${key} 不应为 undefined`).not.toBeUndefined()
    }
  })

  it('返回值与 schema 默认值一致', () => {
    const resolved = resolveConfig(resolvedInput())
    const defaults = resolvedInput()
    for (const key of Object.keys(defaults) as (keyof ConfigShape)[]) {
      expect(resolved[key]).toEqual(defaults[key])
    }
  })

  it('保留显式覆盖的值', () => {
    const resolved = resolveConfig(resolvedInput({
      readMaxBytes: 1024,
      // reportDir 必须与 workspaceRoot 一致地改，否则会被新约束拒绝。
      workspaceRoot: '/tmp/ws',
      reportDir: '/tmp/ws/global/reports',
    }))
    expect(resolved.readMaxBytes).toBe(1024)
    expect(resolved.reportDir).toBe('/tmp/ws/global/reports')
  })

  it('返回的对象是冻结的', () => {
    const resolved = resolveConfig(resolvedInput())
    expect(Object.isFrozen(resolved)).toBe(true)
  })

  it('冻结后写入在严格模式下抛错', () => {
    const resolved = resolveConfig(resolvedInput())
    // 冻结是 fail loud 的一部分：工具拿到配置后不能悄悄改写它。
    expect(() => {
      ;(resolved as { reportDir: string }).reportDir = '/tmp/evil'
    }).toThrow(TypeError)
  })
})

describe('resolveConfig 拒绝非正整数的上限', () => {
  it('readMaxBytes 为 0 时抛错', () => {
    expect(() => resolveConfig(resolvedInput({ readMaxBytes: 0 }))).toThrow(/readMaxBytes must be a positive integer/)
  })

  it('readMaxLines 为 -1 时抛错', () => {
    expect(() => resolveConfig(resolvedInput({ readMaxLines: -1 }))).toThrow(/readMaxLines must be a positive integer/)
  })

  it('非整数的上限被拒绝', () => {
    expect(() => resolveConfig(resolvedInput({ readMaxBytes: 1.5 }))).toThrow(/positive integer/)
  })

  it('NaN 的上限被拒绝', () => {
    expect(() => resolveConfig(resolvedInput({ readMaxLines: Number.NaN }))).toThrow(/positive integer/)
  })

  it('其余四个上限同样校验（各自报自己的名字）', () => {
    expect(() => resolveConfig(resolvedInput({ extractMaxInputBytes: 0 }))).toThrow(/extractMaxInputBytes/)
    expect(() => resolveConfig(resolvedInput({ extractMaxOutputBytes: 0 }))).toThrow(/extractMaxOutputBytes/)
    expect(() => resolveConfig(resolvedInput({ extractTopErrors: 0 }))).toThrow(/extractTopErrors/)
    expect(() => resolveConfig(resolvedInput({ shellTimeoutMs: 0 }))).toThrow(/shellTimeoutMs/)
  })
})

describe('resolveConfig 拒绝空 logRoots', () => {
  it('空数组抛错', () => {
    expect(() => resolveConfig(resolvedInput({ logRoots: [] }))).toThrow(/logRoots must not be empty/)
  })
})

describe('resolveConfig 拒绝相对路径', () => {
  it('logRoots 里的相对路径抛错', () => {
    expect(() => resolveConfig(resolvedInput({ logRoots: ['/var/log', 'var/log'] }))).toThrow(
      /logRoots entries must be absolute paths, got var\/log/,
    )
  })

  it('logRoots 里的 . 与 .. 开头的路径也抛错', () => {
    expect(() => resolveConfig(resolvedInput({ logRoots: ['./logs'] }))).toThrow(/must be absolute paths/)
    expect(() => resolveConfig(resolvedInput({ logRoots: ['../logs'] }))).toThrow(/must be absolute paths/)
  })

  it('reportDir 是相对路径时抛错', () => {
    expect(() => resolveConfig(resolvedInput({ reportDir: 'reports' }))).toThrow(
      /reportDir must be an absolute path, got reports/,
    )
  })

  it('auditDir 是相对路径时抛错', () => {
    expect(() => resolveConfig(resolvedInput({ auditDir: 'audit' }))).toThrow(
      /auditDir must be an absolute path, got audit/,
    )
  })

  it('绝对路径的报告与审计目录被接受', () => {
    const resolved = resolveConfig(resolvedInput({
      workspaceRoot: '/srv/ws',
      reportDir: '/srv/ws/global/reports',
      auditDir: '/srv/audit',
    }))
    expect(resolved.reportDir).toBe('/srv/ws/global/reports')
    expect(resolved.auditDir).toBe('/srv/audit')
  })

  it('reportDir 不在 workspaceRoot 下时拒绝', () => {
    // 报告必须落在 guard 覆盖的 workspace 内，否则越界写入无从校验。
    expect(() => resolveConfig(resolvedInput({
      workspaceRoot: '/srv/ws',
      reportDir: '/srv/reports',
    }))).toThrow(/reportDir must be under workspaceRoot/)
  })
})

describe('resolveConfig 校验 redisHitRateWarning 在 0..1 内', () => {
  it('大于 1 抛错', () => {
    expect(() => resolveConfig(resolvedInput({ redisHitRateWarning: 1.01 }))).toThrow(
      /redisHitRateWarning must be within 0\.\.1/,
    )
  })

  it('小于 0 抛错', () => {
    expect(() => resolveConfig(resolvedInput({ redisHitRateWarning: -0.01 }))).toThrow(
      /redisHitRateWarning must be within 0\.\.1/,
    )
  })

  it('边界值 0 与 1 被接受', () => {
    expect(resolveConfig(resolvedInput({ redisHitRateWarning: 0 })).redisHitRateWarning).toBe(0)
    expect(resolveConfig(resolvedInput({ redisHitRateWarning: 1 })).redisHitRateWarning).toBe(1)
  })

  it('中间值被接受', () => {
    expect(resolveConfig(resolvedInput({ redisHitRateWarning: 0.85 })).redisHitRateWarning).toBe(0.85)
  })
})
