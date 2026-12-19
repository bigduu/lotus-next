import { signal } from "nsh"
import { localize as l, text } from "./preferences"

export const listSeparator = () => l("、", ", ", "、", "、", ", ", ", ")
export const tokenUnit = () => l("tokens", "tokens", "個 Token", "トークン", "tokens", "टोकन")

export function taskStatus(value: string) {
  switch (value) {
    case "pending":
      return text("session_task_dag_pending")
    case "in_progress":
      return text("ticket_in_progress_5026a63b")
    case "completed":
      return text("completed_f28461bb")
    case "blocked":
      return text("session_task_dag_blocked")
    default:
      return value
  }
}

// These codes are returned by Bamboo. Keep unknown values visible for diagnostics.
export function actorLabel(code?: string) {
  switch (code) {
    case "cold":
      return l("未激活", "Inactive", "尚未啟用", "未起動", "Inactif", "निष्क्रिय")
    case "active":
      return l("活跃", "Active", "活躍", "アクティブ", "Actif", "सक्रिय")
    case "retired":
      return l("已退役", "Retired", "已退役", "運用終了", "Retiré", "सेवानिवृत्त")
    case "reserved":
      return l("已预留", "Reserved", "已保留", "予約済み", "Réservé", "आरक्षित")
    case "local":
      return l("本机", "Local", "本機", "ローカル", "Local", "स्थानीय")
    case "remote":
      return l("远程", "Remote", "遠端", "リモート", "Distant", "रिमोट")
    case "docker":
      return "Docker"
    case "ssh":
      return "SSH"
    case "schedulable":
      return l("可调度", "Schedulable", "可排程", "スケジュール可能", "Planifiable", "शेड्यूल किया जा सकता है")
    case "stop_unconfirmed":
      return l("停止待确认", "Stop unconfirmed", "停止待確認", "停止未確認", "Arrêt à confirmer", "रुकने की पुष्टि बाकी")
    case "stopped":
      return text("side_chat_stopped")
    case "planning":
      return l("规划", "Planning", "規劃", "計画", "Planification", "योजना")
    case "execution":
      return l("执行", "Execution", "執行", "実行", "Exécution", "निष्पादन")
    case "verification":
      return l("验证", "Verification", "驗證", "検証", "Vérification", "सत्यापन")
    case "handoff":
      return l("交接", "Handoff", "交接", "引き継ぎ", "Transmission", "हस्तांतरण")
    case "success":
      return l("成功", "Success", "成功", "成功", "Réussite", "सफल")
    case "error":
      return text("workflow_run_status_failed")
    case "running":
    case "succeeded":
    case "failed":
    case "cancelled":
      return text(`workflow_run_status_${code}`)
    default:
      return code
  }
}

export function sideChatStatus(status: string) {
  switch (status) {
    case "running":
      return l("正在生成…", "Generating…", "正在產生…", "生成中…", "Génération…", "जवाब बन रहा है…")
    case "completed":
      return text("side_chat_answer_ready")
    case "failed":
      return text("side_chat_answer_failed")
    case "stopped":
      return text("side_chat_stopped")
    case "interrupted":
      return text("side_chat_interrupted")
    // Preserve the existing literal for the legacy cancellation receipt in zh-CN.
    case "cancelled":
      return l("cancelled", "Cancelled", "已取消", "キャンセル済み", "Annulé", "रद्द")
    default:
      return status
  }
}

export function workbenchTime(value: string) {
  return new Date(value).toLocaleString(l("zh-CN", "en-US", "zh-TW", "ja-JP", "fr-FR", "hi-IN"))
}

// Resolve stored notices when rendered so a language change requires no request.
export function panelMessage() {
  const message = signal<string | (() => string)>("")
  return Object.assign(
    () => {
      const current = message()
      return typeof current === "string" ? current : current()
    },
    { set: message.set },
  )
}
