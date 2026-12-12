/**
 * 插件配置的解析与校验。
 *
 * `Config` 是 schemastery 的声明式 schema（部署可改的字段都走这里，不写死常量）；
 * {@link resolveConfig} 把已填空值的结果再校验一遍跨字段约束，
 * 因为 schema 表达不了"正数""白名单非空"这类不变量。
 */

import z from '@deepseek-ai/schemastery'

/** 插件配置的声明式 schema。 */
export interface Config {
  /** 日志读取的路径白名单根；guard 用 realpath 解析后比对。 */
  logRoots?: string[]
  /** 报告与经验的输出根目录（全局报告与各模块报告都在它下面）。 */
  reportDir?: string
  /** 审计 JSONL 的输出目录；默认位于 reportDir 的兄弟目录 `../audit`。 */
  auditDir?: string
  /**
   * 工作区根，报告与经验的共同上级。
   *
   * 结构见 `docs/workspace-layout.md`：`{workspaceRoot}/global/...` 与
   * `{workspaceRoot}/modules/<模块>/...`。`reportDir` 默认是 `{workspaceRoot}/global/reports`。
   */
  workspaceRoot?: string
  /** 追踪 JSONL 的输出目录，默认 `{workspaceRoot}/../traces`。 */
  tracesDir?: string
  /** `ops_recall` 每次最多读几条近期经验。 */
  recallMaxLessons?: number
  /**
   * 用户 AI 服务的日志路径。
   *
   * 这是**用户自己的服务**（如 buildcloud-module-ai）写出的日志，不是 DSH 的。
   * `ops_agent_traces` 的 collect 动作默认读第一条。
   */
  agentLogPaths?: string[]
  /** 定时巡检的默认 cron（五段式）。 */
  defaultPatrolCron?: string
  /** 定时巡检使用的 IANA 时区。 */
  patrolTimeZone?: string
  /** `raw` 模式单次返回的字节上限。 */
  readMaxBytes?: number
  /** `raw` 模式单次返回的行数上限。 */
  readMaxLines?: number
  /** `summary` 模式的输入字节上限，超出只取尾部。 */
  extractMaxInputBytes?: number
  /** `summary` 模式的输出字节上限。 */
  extractMaxOutputBytes?: number
  /** `summary` 模式返回的最高频错误行数。 */
  extractTopErrors?: number
  /**
   * `ops_inspect_disk` 扫描大文件的目录。
   *
   * 默认不含 `/home`：那里在开发机上是小目录，在服务器上常是 GB 级源码或构建产物。
   * 实测云端 `du -ahx /home` 耗时 8127 ms，而其余四项合计不到 600 ms。
   * 需要时显式加进来，不要默认扫。
   */
  diskScanTargets?: string[]
  /** 证书检查的域名列表。 */
  certDomains?: string[]
  /** 承载证书检查的端口。 */
  certPort?: number
  /** `stub_status` 的读取地址。 */
  nginxStatusUrl?: string
  /** 是否启用 nginx 检查。 */
  nginxEnabled?: boolean
  /** Redis 主机。 */
  redisHost?: string
  /** Redis 端口。 */
  redisPort?: number
  /** 读取 Redis 密码的环境变量名；密码不进命令行。 */
  redisAuthEnv?: string
  /** 是否启用 Redis 检查。 */
  redisEnabled?: boolean
  /** 内存碎片率告警阈值。 */
  redisFragmentationWarning?: number
  /** 命中率告警阈值（0..1）。 */
  redisHitRateWarning?: number
  /** 单条 shell 命令的超时毫秒数。 */
  shellTimeoutMs?: number
  /**
   * 是否启用多子代理编排模式。
   *
   * 开启时 system prompt 加入编排规则：主 agent 把探测维度派给子代理并行执行，
   * 汇总结构化结果后决策。关闭时退回单体顺序巡检。
   * 设计见 `docs/plan-orchestration.md`。
   */
  orchestratorEnabled?: boolean
  /** 编排时建议派出的最大并行子代理数；超过宿主 `maxActiveSubagents` 时以宿主为准。 */
  orchestratorMaxChildren?: number
  /**
   * 界面可编辑的模块配置。
   *
   * `ops_save_config` 通过 `configEditor` 把它写进 profile 的 cordis.patch.yml；
   * 写入后 loader 按 id 热重载，无需重启。字段语义见 docs/workspace-layout.md。
   */
  modules?: ModuleSetting[]
}

/** 界面上的一个模块配置。 */
export interface ModuleSetting {
  /** 模块名，须在 KNOWN_SCOPES 内。 */
  id: string
  /** 是否启用该模块的巡检。 */
  enabled: boolean
  /** 该模块允许的工具名。 */
  tools: string[]
  /** 是否允许模型调用 bash。 */
  allowShell: boolean
  /** 定时巡检配置。 */
  schedule: { enabled: boolean; cron: string }
  /** 附加的巡检提示词。 */
  prompt: string
}

/** schemastery 的配置 schema。 */
export const Config: z<Config> = z.object({
  logRoots: z.array(z.string()).default(['/var/log', '/var/run', '/proc']),
  reportDir: z.string().default('/var/dsh-ops/workspace/global/reports'),
  auditDir: z.string().default('/var/dsh-ops/audit'),
  workspaceRoot: z.string().default('/var/dsh-ops/workspace'),
  tracesDir: z.string().default('/var/dsh-ops/traces'),
  recallMaxLessons: z.number().default(5),
  agentLogPaths: z.array(z.string()).default([]),
  defaultPatrolCron: z.string().default('0 2 * * *'),
  patrolTimeZone: z.string().default('Asia/Shanghai'),
  readMaxBytes: z.number().default(256 * 1024),
  readMaxLines: z.number().default(2000),
  extractMaxInputBytes: z.number().default(2 * 1024 * 1024),
  extractMaxOutputBytes: z.number().default(64 * 1024),
  extractTopErrors: z.number().default(10),
  diskScanTargets: z.array(z.string()).default(['/var/log', '/var/lib', '/var/cache', '/tmp']),
  certDomains: z.array(z.string()).default([]),
  certPort: z.number().default(443),
  nginxStatusUrl: z.string().default('http://127.0.0.1/nginx_status'),
  nginxEnabled: z.boolean().default(true),
  redisHost: z.string().default('127.0.0.1'),
  redisPort: z.number().default(6379),
  redisAuthEnv: z.string().default('REDISCLI_AUTH'),
  redisEnabled: z.boolean().default(true),
  redisFragmentationWarning: z.number().default(1.5),
  redisHitRateWarning: z.number().default(0.7),
  shellTimeoutMs: z.number().default(15_000),
  orchestratorEnabled: z.boolean().default(false),
  orchestratorMaxChildren: z.number().default(3),
  modules: z.array(z.object({
    id: z.string(),
    enabled: z.boolean().default(true),
    tools: z.array(z.string()).default([]),
    allowShell: z.boolean().default(false),
    schedule: z.object({
      enabled: z.boolean().default(false),
      cron: z.string().default('0 2 * * *'),
    }).default({ enabled: false, cron: '0 2 * * *' }),
    prompt: z.string().default(''),
  })).default([]),
})

/**
 * 填完默认值并校验过跨字段约束的配置。
 *
 * `modules` 故意保持可选：界面未写过配置时字段不存在，读取方据此区分
 * "没配置过"与"配置成空数组"。
 */
export type ResolvedConfig = Omit<Required<Config>, 'modules'> & { modules?: ModuleSetting[] }

/** 断言一个值是非负整数。 */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`ops-sentinel: ${name} must be a positive integer, got ${value}`)
  }
}

/**
 * 校验并固化配置。
 *
 * schema 只能表达类型；跨字段不变量在这里一次性 fail loud，
 * 而不是在每个工具的 execute 里重复判断。
 *
 * 入参允许是**未经 schema 填充**的部分配置：Loader 会先跑 `Config` 补默认值，
 * 但直接调用（测试、其它插件复用）时拿到的可能只有几项。这里统一补一遍，
 * 让 `apply()` 对调用方没有"必须先过 schema"的隐藏假设。
 * @param config - 可能只含部分字段的配置。
 * @returns 冻结后的完整配置。
 * @throws Error 当某个上限不是正整数，或白名单根为空/非绝对路径时。
 */
export function resolveConfig(config: Config): ResolvedConfig {
  // Config 是 schemastery schema：当成函数调用即得填好默认值的新对象。
  // 已填过的输入再跑一遍是幂等的。
  const resolved = Config(config) as ResolvedConfig
  assertPositiveInteger('readMaxBytes', resolved.readMaxBytes)
  assertPositiveInteger('readMaxLines', resolved.readMaxLines)
  assertPositiveInteger('extractMaxInputBytes', resolved.extractMaxInputBytes)
  assertPositiveInteger('extractMaxOutputBytes', resolved.extractMaxOutputBytes)
  assertPositiveInteger('extractTopErrors', resolved.extractTopErrors)
  assertPositiveInteger('shellTimeoutMs', resolved.shellTimeoutMs)
  assertPositiveInteger('orchestratorMaxChildren', resolved.orchestratorMaxChildren)
  assertPositiveInteger('recallMaxLessons', resolved.recallMaxLessons)
  if (resolved.logRoots.length === 0) {
    throw new Error('ops-sentinel: logRoots must not be empty')
  }
  for (const root of resolved.logRoots) {
    if (!root.startsWith('/')) {
      throw new Error(`ops-sentinel: logRoots entries must be absolute paths, got ${root}`)
    }
  }
  if (!resolved.reportDir.startsWith('/')) {
    throw new Error(`ops-sentinel: reportDir must be an absolute path, got ${resolved.reportDir}`)
  }
  if (!resolved.auditDir.startsWith('/')) {
    throw new Error(`ops-sentinel: auditDir must be an absolute path, got ${resolved.auditDir}`)
  }
  if (!resolved.workspaceRoot.startsWith('/')) {
    throw new Error(`ops-sentinel: workspaceRoot must be an absolute path, got ${resolved.workspaceRoot}`)
  }
  if (!resolved.tracesDir.startsWith('/')) {
    throw new Error(`ops-sentinel: tracesDir must be an absolute path, got ${resolved.tracesDir}`)
  }
  // reportDir 必须在 workspaceRoot 下，否则报告会落到 guard 不覆盖的地方。
  if (!resolved.reportDir.startsWith(`${resolved.workspaceRoot}/`)) {
    throw new Error(
      `ops-sentinel: reportDir must be under workspaceRoot, got reportDir=${resolved.reportDir} workspaceRoot=${resolved.workspaceRoot}`,
    )
  }
  if (resolved.redisHitRateWarning < 0 || resolved.redisHitRateWarning > 1) {
    throw new Error('ops-sentinel: redisHitRateWarning must be within 0..1')
  }
  return Object.freeze(resolved)
}
