#!/bin/sh
# 初始化 /var/dsh-ops 的目录树与模块卡片。
#
# 幂等：已存在的 module.md 不会被覆盖（那是模块的状态记录，写过就不能丢）。
#
# 用法：sh scripts/init-workspace.sh [根目录]
set -eu

ROOT="${1:-${DSH_OPS_ROOT:-/var/dsh-ops}}"

echo "工作区根：$ROOT"

echo "== 1. 建目录 =="
for d in \
  workspace/global/reports \
  workspace/global/incidents \
  workspace/global/lessons \
  workspace/modules/nginx/reports \
  workspace/modules/nginx/incidents \
  workspace/modules/nginx/lessons \
  workspace/modules/redis/reports \
  workspace/modules/redis/incidents \
  workspace/modules/redis/lessons \
  workspace/modules/agent/reports \
  workspace/modules/agent/incidents \
  workspace/modules/agent/lessons \
  workspace/modules/system/reports \
  workspace/modules/system/incidents \
  workspace/modules/system/lessons \
  config \
  traces \
  audit \
  logs
do
  mkdir -p "$ROOT/$d"
done
echo "已建 $ROOT"

echo "== 2. 写模块卡片（不覆盖已有的）=="
write_module() {
  module="$1"
  title="$2"
  objective="$3"
  tools="$4"
  file="$ROOT/workspace/modules/$module/module.md"
  if [ -f "$file" ]; then
    echo "  跳过 $module（module.md 已存在）"
    return
  fi
  cat > "$file" <<EOF
# 模块：$title

> 本文件由 \`scripts/init-workspace.sh\` 生成，之后由巡检与人工共同维护。
> 基线表与历史行**只增不改**；改基线需人工确认。

## 监控对象

$objective

## 可用工具

$tools

## 基线

> 尚未确认。首轮巡检后由人工核对填入。
> 格式：指标 | 正常范围 | 确认日期 | 证据

| 指标 | 正常范围 | 确认日期 | 证据 |
| --- | --- | --- | --- |
| （待填） | — | — | — |

## 已知问题

> 只追加行；已解决的在"状态"列标注，不删行。

| 问题 | 首次发现 | 状态 | 参考 |
| --- | --- | --- | --- |
| （暂无） | — | — | — |

## 近期经验

> 指向本模块 lessons/ 下的文件，最新的在前。由 \`ops_record_lesson\` 追加。

（暂无）
EOF
  echo "  写入 $module"
}

write_module nginx "nginx" \
  "配置、upstream 定义、stub_status 连接数、error.log 的错误聚类。" \
  "- \`ops_inspect_nginx\`
- \`ops_read_log\`"

write_module redis "redis" \
  "内存用量与上限、命中率、键空间、慢日志、持久化状态。" \
  "- \`ops_inspect_redis\`"

write_module agent "AI 智能体（buildcloud-module-ai）" \
  "**用户自己的 AI 服务**写出的日志。按 traceId 聚合一次问答的迭代次数、工具调用、耗时与 token。
注意：这不是 DSH 自身，数据来自业务日志，本插件只做被动解析。" \
  "- \`ops_read_log\`（读业务日志）
- \`ops_inspect_process\`（进程存活）
- 日志解析（按 traceId 聚合，见 \`src/adapters/agent-log.ts\`）"

write_module system "系统" \
  "磁盘与 inode、进程与 OOM、systemd 单元状态、TLS 证书到期。" \
  "- \`ops_inspect_disk\`
- \`ops_inspect_process\`
- \`ops_inspect_service\`
- \`ops_inspect_cert\`"

echo "== 3. 建全局索引 =="
INDEX="$ROOT/workspace/global/README.md"
if [ -f "$INDEX" ]; then
  echo "  跳过（已存在）"
else
  cat > "$INDEX" <<'EOF'
# 全局层

跨模块的证据与方法论放这里。模块专属的内容放 `../modules/<模块>/`。

- `reports/` —— 全局巡检报告（一次覆盖多个模块）
- `incidents/` —— 跨模块的关联故障
- `lessons/` —— 通用方法论（换台机器也成立）

归属判据见 `docs/workspace-layout.md`。拿不准时归模块。
EOF
  echo "  写入 global/README.md"
fi

echo
echo "== 完成 =="
find "$ROOT" -maxdepth 3 -type d | sort | sed "s|^$ROOT|.|"
