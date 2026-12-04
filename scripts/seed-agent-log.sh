#!/bin/sh
# 在 WSL 里造一份贴近 buildcloud-module-ai 真实格式的日志，用于验证 ops_agent_traces。
#
# 覆盖三种链路：正常回答、顶到迭代上限、备用供应商 + 工具异常。
# 时间戳用当前时间往前推，这样相对窗口（24h）一定能覆盖到。
set -eu

LOG_DIR=/var/log/ops-fixtures
LOG_FILE="$LOG_DIR/ai-service.log"

mkdir -p "$LOG_DIR"

# 生成 N 分钟前的时间戳，格式与 logback 的 %d{yyyy-MM-dd HH:mm:ss.SSS} 一致
stamp() {
  # $1 = 秒数偏移（越早越大）
  date -d "-$1 seconds" '+%Y-%m-%d %H:%M:%S.%3N' 2>/dev/null \
    || date -v-"$1"S '+%Y-%m-%d %H:%M:%S' 2>/dev/null \
    || echo "2026-12-04 10:00:00.000"
}

{
  # ---- 链路 1：正常回答，2 轮迭代 ----
  echo "$(stamp 900) [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:112 - [agent][开始] traceId=trace-ok-001 question=如何申领材料 userId=7 sessionId=42"
  echo "$(stamp 899) [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:131 - [agent][已加载短期记忆 4 条] traceId=trace-ok-001"
  echo "$(stamp 898) [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:167 - [agent][迭代 1] traceId=trace-ok-001 messages=5 tools=2"
  echo "$(stamp 897) [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.tool.KnowledgeSearchTool:105 - [KnowledgeSearchTool][query=申领 refs=3] traceId=trace-ok-001"
  echo "$(stamp 896) [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:167 - [agent][迭代 2] traceId=trace-ok-001 messages=7 tools=2"
  echo "$(stamp 895) [http-nio-48087-exec-1] INFO  c.b.ai.service.agent.AgentLoopService:181 - [agent][结束] traceId=trace-ok-001 迭代=2 有最终回答"
  echo "$(stamp 894) [http-nio-48087-exec-1] INFO  c.b.ai.controller.admin.qa.QaController:240 - [agentAsk][完成] traceId=trace-ok-001 迭代=2 工具=1 耗时=1800ms tokens=1200"

  # ---- 链路 2：顶到迭代上限 ----
  echo "$(stamp 600) [http-nio-48087-exec-2] INFO  c.b.ai.service.agent.AgentLoopService:112 - [agent][开始] traceId=trace-limit-002 question=库存查询 userId=8 sessionId=43"
  echo "$(stamp 598) [http-nio-48087-exec-2] INFO  c.b.ai.service.agent.AgentLoopService:167 - [agent][迭代 1] traceId=trace-limit-002 messages=3 tools=2"
  echo "$(stamp 596) [http-nio-48087-exec-2] INFO  c.b.ai.service.agent.AgentLoopService:167 - [agent][迭代 5] traceId=trace-limit-002 messages=15 tools=2"
  echo "$(stamp 594) [http-nio-48087-exec-2] WARN  c.b.ai.service.agent.AgentLoopService:211 - [agent][达到迭代上限] traceId=trace-limit-002 iterations=5"

  # ---- 链路 3：备用供应商 + 工具异常（这两类都没有 traceId，是真实日志的局限）----
  echo "$(stamp 300) [http-nio-48087-exec-3] INFO  c.b.ai.service.agent.AgentLoopService:112 - [agent][开始] traceId=trace-fail-003 question=报表导出 userId=9 sessionId=44"
  echo "$(stamp 299) [http-nio-48087-exec-3] WARN  c.b.ai.service.chat.ChatServiceFailover:151 - [failover][使用备供应商] provider=qwen model=qwen-plus"
  echo "$(stamp 297) [http-nio-48087-exec-3] WARN  c.b.ai.service.agent.AgentLoopService:243 - [agent][工具执行异常] tool=knowledge_search"
  echo "$(stamp 295) [http-nio-48087-exec-3] ERROR c.b.ai.service.agent.AgentLoopService:218 - [agent][异常兜底] traceId=trace-fail-003"

  # ---- 一条与链路无关的启动错误 ----
  echo "$(stamp 1200) [main] ERROR c.a.nacos.common.notify.NotifyCenter:116 - 连接注册中心失败，将重试"
  echo "	at com.alibaba.nacos.common.notify.DefaultPublisher.run(DefaultPublisher.java:95)"
} > "$LOG_FILE"

chmod 644 "$LOG_FILE"
echo "已写入 $LOG_FILE（$(wc -l < "$LOG_FILE") 行）"
