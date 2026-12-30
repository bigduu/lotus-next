import { permissionModes } from "../../src/shared/i18n/permissionModes"
import type { Conversation } from "./conversation"
import { localize, text } from "./preferences"

// Show the same decision and delegation scope in the composer and the
// file confirmation, including a review reopened after a policy change.
export function permissionScope(c: Conversation) {
  return text(c.info()?.dispatchInherits === true
    ? "permission_scope_supervisor" : c.selected() ? "permission_scope_session" : "permission_scope_next")
}

export function permissionSummary(c: Conversation) {
  const mode = permissionModes.find(item => item.value === c.permission())
  return mode ? permissionScope(c) + " · " + text(mode.label) : ""
}

export const recheckPermission = () => localize(
  "无法确认新会话权限。草稿已保留，请核对权限后重试。",
  "Could not confirm the new session’s permissions. Your draft is saved in the editor. Check permissions and try again.",
  "無法確認新工作階段的權限。草稿已保留，請核對權限後重試。",
  "新しいセッションの権限を確認できません。下書きは残っています。権限を確認して再試行してください。",
  "Autorisations de la nouvelle session non confirmées. Votre brouillon est conservé. Vérifiez les autorisations et réessayez.",
  "नए सत्र की अनुमति की पुष्टि नहीं हुई। आपका ड्राफ़्ट सुरक्षित है। अनुमति जाँचकर फिर कोशिश करें।",
)
