import { cleanup, computed, effect, signal, untracked } from "nsh"
import type { ScopeBinding } from "../../src/services/tickets/types"
import { exceedsChatLimit } from "../../src/lib/chatImagePolicy"
import { chatRequest, type SendOptions } from "./BambooChat"
import { sendRequest } from "./Transport"
import { writable } from "./SupervisorTickets"
import { sameBinding } from "./TicketReplies"
import { projectClient, supervisorId } from "./ProjectService"
import { complete, matching, valid, workUnavailableKey, type TicketScope } from "./ProjectTickets"
import { localize as l, text } from "./preferences"

export type WorkBinding = ScopeBinding & { epoch: number }
export type WorkReference = { work_id: string; id: string; title: string; binding?: WorkBinding }
export class IngressProblem extends Error {}
export type WorkMessage = {
  id: string
  text: string
  options: SendOptions & { reference?: WorkReference }
}
export const changedTarget = () => l(
  "无法确认工单发送目标。请核对会话和工单后重试。",
  "Could not verify the work destination. Check the chat and work item before retrying.",
  "無法確認工單傳送目標。請核對對話和工單後重試。",
  "作業の送信先を確認できません。会話と作業項目を確認してから再試行してください。",
  "Destination non confirmée. Vérifiez la conversation et le ticket avant de réessayer.",
  "कार्य का गंतव्य सत्यापित नहीं हुआ। फिर कोशिश करने से पहले चैट और कार्य जाँचें।",
)

// Standard input without a reference is ordinary chat even on a bound
// Supervisor. A citation or a previous semantic delivery can never fall back.
export async function supervisorBinding(
  origin: string,
  active: () => boolean,
  reference?: WorkReference,
  prior?: WorkBinding,
) {
  const api = projectClient(origin, active)
  await api.owner()
  const ordinary = !reference && !prior
  let scope: TicketScope
  try {
    scope = await api.call<TicketScope>("tickets/scope")
  } catch (e) {
    if (ordinary && e instanceof Error && e.message === "unsupported") return
    throw e
  }
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) throw Error(changedTarget())
  const state = workUnavailableKey(scope)
  if (ordinary && !scope.binding &&
    ((state === "scopeOff" && scope.mutation_enabled === false) ||
      (state === "initFromSupervisor" && scope.mutation_enabled === true))) return
  // Hosts predating capability negotiation keep the legacy, unreferenced
  // wire format. Never infer a semantic grant from a session ID alone.
  if (ordinary && scope.capabilities === undefined && (
    !Object.keys(scope).length ||
    (scope.available === true && scope.readable === true && scope.mutation_enabled === true &&
      (!scope.availability || scope.availability.kind === "ready") &&
      (scope.health === undefined || scope.health === "writable") &&
      scope.binding?.supervisor_session_id === supervisorId))) return
  // Sending to a scope does not assert that its entire work list was read.
  // A truncated overview is sufficient here, never for review or approval.
  const { binding, overview } = scope
  if (state || !binding || typeof binding.scope_id !== "string" || !binding.scope_id.trim() ||
      !valid(binding.binding_revision, 1) || !writable(scope) || scope.capabilities?.semantic_messages_v1 !== true ||
      (reference && scope.capabilities.message_references_v1 !== true) ||
      !overview || !matching(overview.snapshot, overview.snapshot) ||
      !(complete(overview) || (overview.truncated === true && valid(overview.omitted_count, 1) &&
        ["complete", "authoritative_scope"].includes(overview.coverage) &&
        valid(overview.index_seq) && overview.index_seq >= overview.snapshot.seq))) throw Error(changedTarget())
  const epoch = overview.snapshot.authority_epoch
  for (const expected of [reference?.binding, prior]) {
    if (expected && (!sameBinding(expected, binding) || expected.epoch !== epoch)) throw Error(changedTarget())
  }
  return {
    scope_id: binding.scope_id, supervisor_session_id: supervisorId, binding_revision: binding.binding_revision, epoch,
  }
}

// While running, the composer has a Stop button and (on old hosts) ordinary
// guidance. Discover the additional action once per active target. Clicking
// it must check the same binding again, even if the run has just ended.
export function runningChannel(origin: () => string, target: () => string, grant: () => () => boolean) {
  const key = computed(target)
  const read = signal(0)
  const state = signal<WorkBinding | "checking" | "failed" | undefined>(undefined)
  effect(() => {
    const current = key(), attempt = read()
    let live = true
    cleanup(() => { live = false })
    untracked(() => {
      state.set(current ? "checking" : undefined)
      if (!current) return
      const same = grant()
      const active = () => live && same() && key() === current && attempt === read()
      void supervisorBinding(origin(), active).then(
        binding => { if (active()) state.set(binding) },
        () => { if (active()) state.set("failed") },
      )
    })
  })
  return {
    state,
    binding: () => { const value = state(); return typeof value === "object" ? value : undefined },
    refresh: () => read.update(i => i + 1),
  }
}

export function prepareIngress({ id, text: message, options }: WorkMessage) {
  if (!message.trim() || new TextEncoder().encode(message).length > 32768) throw new IngressProblem(l(
    "工单消息需要正文，最多 32768 个 UTF-8 字节。",
    "Include text in the work message, up to 32768 UTF-8 bytes.",
    "工單訊息需要正文，最多 32768 個 UTF-8 位元組。",
    "作業メッセージには本文が必要です。上限は UTF-8 で 32768 バイトです。",
    "Le ticket nécessite un texte de 32768 octets UTF-8 maximum.",
    "कार्य संदेश में 32768 UTF-8 बाइट तक का पाठ शामिल करें।",
  ))
  if (options.expectedRootMode || options.localText) throw Error(changedTarget())
  const payload = { ...chatRequest(supervisorId, message, id, options), correlation_id: id }
  if (exceedsChatLimit(payload)) throw new IngressProblem(text("image_request_rejected"))
  return payload
}

export type IngressResult =
  | { state: "unconfirmed" | "rejected" }
  | { state: "saved" | "start_failed"; run?: string }

// No retry loop. A timeout may follow a successful append. In particular,
// a denial on a replay says nothing about the first attempt's persistence.
export async function postIngress(
  origin: string,
  payload: ReturnType<typeof prepareIngress>,
  replay: boolean,
): Promise<IngressResult> {
  try {
    const response = await sendRequest(origin + "/api/v1/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": payload.message_id },
      body: JSON.stringify(payload),
    })
    if (!response.ok) {
      // A conflict after Inbox admission can carry a durable receipt. It
      // cannot safely authorize replacing this delivery with a new ID.
      if (!replay && response.status >= 400 && response.status < 500 && response.status !== 408) {
        const body = await response.json().catch(() => null)
        if (body?.ingress_seq == null) return { state: "rejected" }
      }
      return { state: "unconfirmed" }
    }
    const result = await response.json()
    if (result?.session_id === supervisorId && result.message_id === payload.message_id &&
        Number.isSafeInteger(result.ingress_seq) && result.ingress_seq > 0) {
      if (result.status === "start_failed") return { state: "start_failed" }
      if (["started", "already_running", "completed", "accepted", "queued"].includes(result.status))
        return { state: "saved", run: typeof result.run_id === "string" ? result.run_id : undefined }
    }
  } catch {
    // A malformed or lost receipt is not a refusal.
  }
  return { state: "unconfirmed" }
}
