/**
 * 系统层采集命令的输出解析。
 *
 * 全部是纯函数：输入命令输出的文本，输出结构化数据。
 * 文件系统与进程在 {@link ../tools/system.ts} 里调用，本文件不碰 I/O，
 * 因此可以用真实命令输出的样本直接单测。
 */

/** 一个文件系统的用量。 */
export interface FilesystemUsage {
  /** 设备名或来源。 */
  source: string
  /** 文件系统类型。 */
  fstype: string
  /** 总容量，人类可读。 */
  size: string
  /** 已用容量，人类可读。 */
  used: string
  /** 可用容量，人类可读。 */
  avail: string
  /** 使用率，百分比数值（去掉 `%`）。 */
  usePercent: number
  /** 挂载点。 */
  mount: string
}

/** 一个 inode 用量条目。 */
export interface InodeUsage {
  /** 文件系统来源。 */
  source: string
  /** inode 总数。 */
  total: number
  /** 已用 inode 数。 */
  used: number
  /** 使用率百分比。 */
  usePercent: number
  /** 挂载点。 */
  mount: string
}

/** 一个占用磁盘的大文件或目录。 */
export interface DiskEntry {
  /** 人类可读的容量。 */
  size: string
  /** 路径。 */
  path: string
}

/** 一个进程条目。 */
export interface ProcessEntry {
  /** 进程 ID。 */
  pid: number
  /** 占用 CPU 百分比。 */
  cpuPercent: number
  /** 占用内存百分比。 */
  memPercent: number
  /** 虚拟内存大小，人类可读。 */
  vsz: string
  /** 常驻内存大小，人类可读。 */
  rss: string
  /** 命令行（已截断）。 */
  command: string
}

/** 一条内核 OOM 记录。 */
export interface OomEntry {
  /** 原始的 journalctl 行。 */
  line: string
}

/** 一个 systemd 服务的状态。 */
export interface ServiceStatus {
  /** 服务名。 */
  name: string
  /** `Active:` 行的原文。 */
  active: string
  /** 从 Active 行解析出的状态词（active/inactive/failed 等）。 */
  state: string
  /** 累计重启次数；无法解析时为 null。 */
  restartCount: number | null
  /** 加载状态（loaded/not-found 等）。 */
  loaded: string | null
}

/** 一个 TLS 证书的到期信息。 */
export interface CertificateExpiry {
  /** 被检查的域名。 */
  domain: string
  /** 端口。 */
  port: number
  /** `notAfter` 的原始文本。 */
  notAfter: string | null
  /** `notBefore` 的原始文本。 */
  notBefore: string | null
  /** 签发者。 */
  issuer: string | null
  /** 距到期的天数；无法解析时为 null。负数表示已过期。 */
  daysLeft: number | null
}

/** 命令行截断长度。 */
const MAX_COMMAND_LENGTH = 160

/**
 * 把命令输出里的计数字段解析成非负整数，解析不出来时返回 0。
 *
 * 工具输出必须是无损 JSON，`NaN` 与 `Infinity` 会让 DSH 拒收整个结果，
 * 所以任何 `parseInt` 的结果都要在这里收口，不允许裸奔到返回值里。
 * @param text - 数字文本，可能带 `-` 这类占位。
 * @returns 有限的非负整数。
 */
function parseCount(text: string | undefined): number {
  const value = Number.parseInt(text ?? '', 10)
  return Number.isFinite(value) && value >= 0 ? value : 0
}

/**
 * 把百分比字段解析成 0..100 的整数，解析不出来时返回 0。
 * @param text - 形如 `12%` 或 `-` 的文本。
 * @returns 有限的 0..100 整数。
 */
function parsePercent(text: string | undefined): number {
  const value = Number.parseInt((text ?? '').replace('%', ''), 10)
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}

/** 解析 `df -h --output=source,fstype,size,used,avail,pcent,target` 的输出。 */
export function parseDf(output: string): FilesystemUsage[] {
  const rows: FilesystemUsage[] = []
  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    // 跳过表头：表头含 "Filesystem" 或 "Use%"。
    if (/^Filesystem\b/i.test(trimmed) || /^Source\b/i.test(trimmed)) continue
    const parts = trimmed.split(/\s+/)
    if (parts.length < 7) continue
    const [source, fstype, size, used, avail, pcent, ...rest] = parts
    rows.push({
      source: source!,
      fstype: fstype!,
      size: size!,
      used: used!,
      avail: avail!,
      usePercent: parsePercent(pcent),
      mount: rest.join(' '),
    })
  }
  return rows
}

/** 解析 `df -iP` 的输出。 */
export function parseDfInodes(output: string): InodeUsage[] {
  const rows: InodeUsage[] = []
  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    if (/^Filesystem\b/i.test(trimmed)) continue
    const parts = trimmed.split(/\s+/)
    if (parts.length < 6) continue
    const [source, total, used, , pcent, ...rest] = parts
    // drvfs 之类的文件系统（WSL 挂载的 Windows 盘）把 IUse% 报成 `-`，
    // 因为那条路径没有有意义的 inode 计数。解析成 NaN 会让输出不再是
    // 无损 JSON，DSH 会拒收整个工具结果，所以这里退化成 null。
    rows.push({
      source: source!,
      total: parseCount(total),
      used: parseCount(used),
      usePercent: parsePercent(pcent),
      mount: rest.join(' '),
    })
  }
  return rows
}

/** 解析 `du -ahx <dir> | sort -rh | head -N` 的输出。 */
export function parseDu(output: string): DiskEntry[] {
  const rows: DiskEntry[] = []
  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    const match = /^(\S+)\s+(.+)$/.exec(trimmed)
    if (match === null) continue
    rows.push({ size: match[1]!, path: match[2]! })
  }
  return rows
}

/** 解析 `ps aux --sort=-%cpu` 的输出。 */
export function parsePs(output: string): ProcessEntry[] {
  const rows: ProcessEntry[] = []
  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    if (/^USER\b/i.test(trimmed)) continue
    // USER PID %CPU %MEM VSZ RSS TTY STAT START TIME COMMAND...
    const parts = trimmed.split(/\s+/)
    if (parts.length < 11) continue
    const pid = Number.parseInt(parts[1]!, 10)
    const cpu = Number.parseFloat(parts[2]!)
    const mem = Number.parseFloat(parts[3]!)
    // 任何一项不是有限数就跳过这一行：宁可少一行，也不能让 NaN 进返回值。
    if (!Number.isFinite(pid) || !Number.isFinite(cpu) || !Number.isFinite(mem)) continue
    const command = parts.slice(10).join(' ')
    rows.push({
      pid,
      cpuPercent: cpu,
      memPercent: mem,
      vsz: parts[4]!,
      rss: parts[5]!,
      command: command.length > MAX_COMMAND_LENGTH ? `${command.slice(0, MAX_COMMAND_LENGTH)}…` : command,
    })
  }
  return rows
}

/** 从 journalctl 输出里挑出 OOM 相关行。 */
export function parseOomEvents(output: string): OomEntry[] {
  const entries: OomEntry[] = []
  for (const line of output.split('\n')) {
    if (/\b(out of memory|oom-kill|killed process|oom_reaper)\b/i.test(line)) {
      entries.push({ line: line.trim() })
    }
  }
  return entries
}

/**
 * 解析 `systemctl show <unit> -p ActiveState,SubState,RestartCount,LoadState` 的输出。
 *
 * 用 `systemctl show` 而不是 `systemctl status`：前者是稳定的 `key=value` 格式，
 * 后者的文本会随 systemd 版本变化。
 * @param output - 命令输出。
 * @param name - 被查询的服务名。
 * @returns 解析出的服务状态；关键字段缺失时对应字段为 null。
 */
export function parseSystemctlShow(output: string, name: string): ServiceStatus {
  const fields = new Map<string, string>()
  for (const line of output.split('\n')) {
    const index = line.indexOf('=')
    if (index <= 0) continue
    fields.set(line.slice(0, index), line.slice(index + 1).trim())
  }
  const activeState = fields.get('ActiveState') ?? ''
  const subState = fields.get('SubState') ?? ''
  const restartCount = Number.parseInt(fields.get('RestartCount') ?? '', 10)
  return {
    name,
    state: activeState === '' ? 'unknown' : activeState,
    active: [activeState, subState].filter((part) => part !== '').join(' / ') || 'unknown',
    restartCount: Number.isFinite(restartCount) ? restartCount : null,
    loaded: fields.get('LoadState') ?? null,
  }
}

/**
 * 解析 openssl 输出的证书日期。
 *
 * 输入形如 `notBefore=Nov  1 00:00:00 2026 GMT\nnotAfter=Feb  1 00:00:00 2027 GMT`，
 * 也可能来自 `-dates` 后面跟 `-issuer` 的组合输出。
 * @param output - openssl 的标准输出。
 * @param domain - 被检查的域名。
 * @param port - 被检查的端口。
 * @param now - 计算剩余天数的基准时刻，便于测试注入。
 * @returns 结构化的证书到期信息。
 */
export function parseCertificate(output: string, domain: string, port: number, now: Date = new Date()): CertificateExpiry {
  const notBefore = /notBefore=([^\n]+)/.exec(output)?.[1]?.trim() ?? null
  const notAfter = /notAfter=([^\n]+)/.exec(output)?.[1]?.trim() ?? null
  const issuer = /issuer=([^\n]+)/.exec(output)?.[1]?.trim() ?? null
  let daysLeft: number | null = null
  if (notAfter !== null) {
    const expiry = new Date(notAfter)
    if (!Number.isNaN(expiry.getTime())) {
      daysLeft = Math.floor((expiry.getTime() - now.getTime()) / (24 * 60 * 60 * 1000))
    }
  }
  return { domain, port, notBefore, notAfter, issuer, daysLeft }
}

/** 人类可读的"最近一次错误日志"行数上限。 */
export const ERROR_LOG_TAIL_LINES = 50
