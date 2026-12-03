import { describe, expect, it } from 'vitest'
import {
  parseCertificate,
  parseDf,
  parseDfInodes,
  parseDu,
  parseOomEvents,
  parsePs,
  parseSystemctlShow,
} from '../src/tools/parse-system.ts'

describe('parseDf', () => {
  const output = [
    'Source       Fstype  Size Used Avail Use% Mounted on',
    '/dev/vda1    ext4    79G  12G   64G  16% /',
    'tmpfs        tmpfs   2G   0     2G   0% /dev/shm',
  ].join('\n')

  it('解析文件系统用量', () => {
    const rows = parseDf(output)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ source: '/dev/vda1', fstype: 'ext4', mount: '/', usePercent: 16 })
  })

  it('跳过表头', () => {
    expect(parseDf(output).every((r) => r.source !== 'Source')).toBe(true)
  })

  it('空输入返回空数组', () => {
    expect(parseDf('')).toEqual([])
  })
})

describe('parseDfInodes', () => {
  it('解析 inode 用量', () => {
    const output = [
      'Filesystem      Inodes  IUsed   IFree IUse% Mounted on',
      '/dev/vda1      5242880 123456 5119424    3% /',
    ].join('\n')
    const rows = parseDfInodes(output)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ source: '/dev/vda1', total: 5242880, used: 123456, usePercent: 3 })
  })
})

describe('parseDu', () => {
  it('解析大小与路径', () => {
    const rows = parseDu('6.1G\t/var/log/nginx/access.log\n12K\t/var/log/syslog')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({ size: '6.1G', path: '/var/log/nginx/access.log' })
  })

  it('保留路径中的空格', () => {
    const rows = parseDu('1.0K\t/var/log/my app/log.txt')
    expect(rows[0]?.path).toBe('/var/log/my app/log.txt')
  })
})

describe('parsePs', () => {
  const output = [
    'USER       PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND',
    'root         1  0.0  0.1 167344 11234 ?        Ss   Dec02   0:05 /sbin/init splash',
    'www-data  1234 45.2  3.1 245678 99887 ?        S    10:00   2:11 nginx: worker process',
  ].join('\n')

  it('解析进程条目', () => {
    const rows = parsePs(output)
    expect(rows).toHaveLength(2)
    expect(rows[1]).toMatchObject({ pid: 1234, cpuPercent: 45.2, memPercent: 3.1 })
  })

  it('拼接命令行', () => {
    const rows = parsePs(output)
    expect(rows[0]?.command).toBe('/sbin/init splash')
  })

  it('跳过表头', () => {
    expect(parsePs(output).every((r) => r.command !== 'COMMAND')).toBe(true)
  })

  it('截断超长命令', () => {
    const long = `root 1 0.0 0.1 100 100 ? S 10:00 0:00 ${'x'.repeat(300)}`
    const rows = parsePs(long)
    expect(rows[0]?.command.length).toBeLessThanOrEqual(161)
  })
})

describe('parseOomEvents', () => {
  it('挑出 OOM 行', () => {
    const output = [
      'Dec 03 01:00:00 kernel: normal message',
      'Dec 03 01:01:00 kernel: Out of memory: Killed process 1234 (java)',
      'Dec 03 01:02:00 kernel: oom-kill:constraint=CONSTRAINT_NONE',
      'Dec 03 01:03:00 kernel: another normal',
    ].join('\n')
    const events = parseOomEvents(output)
    expect(events).toHaveLength(2)
    expect(events[0]?.line).toContain('Out of memory')
  })

  it('无 OOM 时返回空数组', () => {
    expect(parseOomEvents('normal line')).toEqual([])
  })
})

describe('parseSystemctlShow', () => {
  it('解析服务状态', () => {
    const output = [
      'LoadState=loaded',
      'ActiveState=active',
      'SubState=running',
      'RestartCount=12',
    ].join('\n')
    const status = parseSystemctlShow(output, 'nginx')
    expect(status).toMatchObject({ name: 'nginx', state: 'active', restartCount: 12, loaded: 'loaded' })
    expect(status.active).toBe('active / running')
  })

  it('未找到服务时状态为 unknown', () => {
    const status = parseSystemctlShow('LoadState=not-found\nActiveState=inactive\nSubState=dead', 'ghost')
    expect(status.state).toBe('inactive')
    expect(status.loaded).toBe('not-found')
  })

  it('RestartCount 无法解析时为 null', () => {
    expect(parseSystemctlShow('ActiveState=active', 'x').restartCount).toBeNull()
  })
})

describe('parseCertificate', () => {
  const output = [
    'notBefore=Nov  1 00:00:00 2026 GMT',
    'notAfter=Feb  1 00:00:00 2027 GMT',
    'issuer=C = US, O = Let\'s Encrypt, CN = R11',
  ].join('\n')

  it('解析有效期与签发者', () => {
    const cert = parseCertificate(output, 'example.com', 443, new Date('2026-12-03T00:00:00Z'))
    expect(cert.notBefore).toBe('Nov  1 00:00:00 2026 GMT')
    expect(cert.notAfter).toBe('Feb  1 00:00:00 2027 GMT')
    expect(cert.issuer).toContain("Let's Encrypt")
  })

  it('计算剩余天数', () => {
    const cert = parseCertificate(output, 'example.com', 443, new Date('2026-12-03T00:00:00Z'))
    // 2026-12-03 到 2027-02-01 是 60 天。
    expect(cert.daysLeft).toBe(60)
  })

  it('过期证书得到负数', () => {
    const cert = parseCertificate(output, 'example.com', 443, new Date('2027-03-01T00:00:00Z'))
    expect(cert.daysLeft).toBeLessThan(0)
  })

  it('无 notAfter 时 daysLeft 为 null', () => {
    expect(parseCertificate('garbage', 'x.com', 443).daysLeft).toBeNull()
  })
})
