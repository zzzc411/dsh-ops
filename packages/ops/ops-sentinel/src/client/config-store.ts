// @ts-nocheck
/**
 * 运维监控配置的状态容器。
 *
 * createSnapshotStore 风格：工厂函数创建句柄，注册时传给页面。
 * 当前只在浏览器会话内保存；host 数据通道接入后替换 actions 的落盘实现。
 */

/** 定时配置。 */
export interface ScheduleConfig {
  enabled: boolean
  cron: string
}

/** 一个模块的配置。 */
export interface ModuleConfig {
  id: string
  title: string
  enabled: boolean
  tools: string[]
  allowShell: boolean
  schedule: ScheduleConfig
  prompt: string
  lastPatrol: string
}

/** 全量配置。 */
export interface OpsConfig {
  modules: ModuleConfig[]
}

/** 可观察源与动作。 */
export interface ConfigStore {
  hooks: { config: { getSnapshot(): OpsConfig } }
  actions: {
    toggleModule(id: string): void
    toggleTool(id: string, tool: string): void
    toggleShell(id: string): void
    toggleSchedule(id: string): void
    setCron(id: string, cron: string): void
    setPrompt(id: string, prompt: string): void
    activate(id: string): void
  }
}

/**
 * 创建配置状态容器。
 * @param initial - 初始配置。
 * @returns 句柄。
 */
export function createConfigStore(initial: OpsConfig): ConfigStore {
  let state: OpsConfig = structuredClone(initial)
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach(l => l())

  const update = (id: string, patch: (m: ModuleConfig) => ModuleConfig) => {
    state = { modules: state.modules.map(m => m.id === id ? patch(m) : m) }
    emit()
  }

  return {
    hooks: {
      config: {
        getSnapshot: () => state,
        subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l) },
      },
    },
    actions: {
      toggleModule: (id) => update(id, m => ({ ...m, enabled: !m.enabled })),
      toggleTool: (id, tool) => update(id, m => ({
        ...m,
        tools: m.tools.includes(tool) ? m.tools.filter(t => t !== tool) : [...m.tools, tool],
      })),
      toggleShell: (id) => update(id, m => ({ ...m, allowShell: !m.allowShell })),
      toggleSchedule: (id) => update(id, m => ({
        ...m,
        schedule: { ...m.schedule, enabled: !m.schedule.enabled },
      })),
      setCron: (id, cron) => update(id, m => ({ ...m, schedule: { ...m.schedule, cron } })),
      setPrompt: (id, prompt) => update(id, m => ({ ...m, prompt })),
      // 激活：当前只更新内存状态，host 通道接入后这里会调用 ops_schedule + tools.restrict。
      activate: (id) => update(id, m => ({ ...m })),
    },
  }
}
