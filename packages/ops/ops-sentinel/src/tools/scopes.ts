/**
 * 模块名的唯一来源。
 *
 * 单独成文件而不是放在某个工具里：`report` / `recall` / `lesson` 三个工具都要用，
 * 从其中一个导入会让另外两个通过它间接依赖那个工具的实现。
 */

/** 允许的模块名。与 `config/modules.yml` 的模块一一对应，加 `global`。 */
export const KNOWN_SCOPES = ['global', 'nginx', 'redis', 'agent', 'system'] as const

/** 模块名的类型。 */
export type KnownScope = (typeof KNOWN_SCOPES)[number]
