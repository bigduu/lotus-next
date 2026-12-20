import { localize as l, text } from "../preferences"
import { nativeText } from "./native"

// Keys are stable across locale changes. Never send translated captions back as runtime state.
const labels = {
  event: () => l("通知事件", "Notification events", "通知事件", "通知イベント", "Événements notifiés", "सूचना इवेंट"),
  channel: () => text("notification_channels_b2354ceb"),
  secret: () => text("secret_f67bca8f"),
  plain: () => l("普通变量", "Plain variable", "一般變數", "通常の変数", "Variable ordinaire", "सामान्य वेरिएबल"),
  localNode: () => nativeText("localNodes"),
  sshNode: () => nativeText("sshNodes"),
  cluster: () => text("clusters_5318ca46"),
  context: () => l("上下文", "Context", "上下文", "コンテキスト", "Contexte", "संदर्भ"),
  tool: () => text("tool_5ca6730d"),
  memory: () => text("memory_7a6335b3"),
  subagent: () => text("org_child"),
  stream: () => l("流式响应", "Streaming", "串流回應", "ストリーミング", "Réponse en continu", "स्ट्रीमिंग"),
  network: () => l("网络", "Network", "網路", "ネットワーク", "Réseau", "नेटवर्क"),
  overview: () => l("概览", "Overview", "概覽", "概要", "Aperçu", "अवलोकन"),
  model: () => text("model_c98e118e"),
  day: () => l("每日趋势", "Daily trend", "每日趨勢", "日別の推移", "Évolution quotidienne", "दैनिक रुझान"),
  coreTool: () => l("内置工具", "Built-in tools", "內建工具", "組み込みツール", "Outils intégrés", "अंतर्निहित टूल"),
  skill: () => l("技能调用", "Skill calls", "技能呼叫", "スキルの呼び出し", "Appels de compétences", "कौशल कॉल"),
  mcpServer: () => l("MCP 服务", "MCP servers", "MCP 服務", "MCP サーバー", "Serveurs MCP", "MCP सर्वर"),
  mcpTool: () => l("MCP 工具", "MCP tools", "MCP 工具", "MCP ツール", "Outils MCP", "MCP टूल"),
  endpoint: () =>
    l(
      "转发端点",
      "Forwarding endpoints",
      "轉送端點",
      "転送先",
      "Points de terminaison du transfert",
      "फ़ॉरवर्डिंग एंडपॉइंट",
    ),
  request: () =>
    l("转发请求", "Forwarded requests", "轉送請求", "転送リクエスト", "Requêtes transférées", "फ़ॉरवर्ड किए गए अनुरोध"),
  memoryTrend: () => text("memory_trend_73d9cf2f"),
  session: () => text("session_a6328025"),
  provider: () => text("share_providers"),
  scenario: () => l("任务场景", "Task scenarios", "任務情境", "タスクの種類", "Scénarios de tâche", "कार्य परिदृश्य"),
  agentModel: () => text("share_subagent"),
  env: () => text("environment_variables_ae27b474"),
}
export type RuntimeKind = keyof typeof labels
export function runtimeKind(kind: RuntimeKind) {
  return labels[kind]()
}
export function variableStatus(hasValue: boolean) {
  return hasValue ? l("已设置", "Set", "已設定", "設定済み", "Définie", "सेट है") : text("not_set_2f5f1d6f")
}
