import { readSession, type Connection, type SessionSnapshot } from "./BambooSession"
import { projectClient, supervisorId } from "./ProjectService"
import { workUnavailableKey, type TicketScope } from "./ProjectTickets"
import { localize } from "./preferences"

// Bamboo treats bound Ultra Supervisor input as a ticket even without a
// reference. Never drop the Root precondition to switch admission paths.
export async function readProtectedSession(
  target: Connection,
  mode: SessionSnapshot["mode"] | undefined,
  active: () => boolean,
) {
  if (target.session === supervisorId && mode === "ultra") {
    const client = projectClient(target.base, active)
    try {
      await client.owner()
      const scope = await client.call<TicketScope>("tickets/scope")
      const state = workUnavailableKey(scope)
      const ordinary = (state === "scopeOff" && scope.mutation_enabled === false) ||
        (state === "initFromSupervisor" && scope.mutation_enabled === true)
      if (!ordinary || scope.binding != null || !active()) throw Error("unconfirmed")
    } catch {
      throw Error(localize(
        "无法确认为普通对话。请切换为标准模式或使用其他会话。草稿已保留。",
        "Ordinary chat could not be verified. Switch to Standard or use another session. Your draft is intact.",
        "無法確認為普通對話。請切換為標準模式或使用其他工作階段。草稿已保留。",
        "通常のチャットを確認できません。標準モードに切り替えるか、別のセッションを使用してください。下書きは保持されます。",
        "Impossible de vérifier le mode de discussion. Passez en mode Standard ou choisissez une autre session. Votre brouillon est conservé.",
        "सामान्य चैट की पुष्टि नहीं हुई। मानक मोड चुनें या किसी और सत्र का उपयोग करें। आपका ड्राफ़्ट सुरक्षित है।",
      ))
    }
  }
  return readSession(target)
}
