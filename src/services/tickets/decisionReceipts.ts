import { uiText } from "@shared/i18n/text"
import type { ResponseCommand } from "./types"

const prefix = (session: string) => `lotus-next.ticket-decision.${encodeURIComponent(session)}.`
const key = (session: string, request: string) => prefix(session) + encodeURIComponent(request)

/** An unreadable receipt still needs the existing recovery path. */
export function hasPendingTicketDecision(session: string): boolean {
  try {
    return Object.keys(readDecisionReceipts(session)).length > 0
  } catch {
    return true
  }
}

// Store the exact bounded command before delivery so navigation or reload
// cannot turn an unknown approval into a new, possibly opposite decision.
export function readDecisionReceipts(session: string): Record<string, ResponseCommand> {
  const result: Record<string, ResponseCommand> = Object.create(null)
  const start = prefix(session)
  for (const name of Object.keys(sessionStorage).filter((name) => name.startsWith(start))) {
    const raw = sessionStorage.getItem(name)
    if (!raw || raw.length > 32768) throw new Error(uiText("ticket_request_receipts_could_not_be_verified_answer_4dfb4150"))
    const command = JSON.parse(raw) as ResponseCommand
    const owner = command?.binding?.supervisor_session_id
    const identity = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 512
    const revision = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 1
    if (!command || typeof command !== "object" || Array.isArray(command)
      || !identity(command.operation_id) || !identity(owner)
      || !identity(command.binding?.scope_id) || !revision(command.binding?.binding_revision)
      || !identity(command.target?.request_id) || name !== key(owner, command.target.request_id)
      || !identity(command.target?.work_id)
      || !(command.target?.assignment_id === null || identity(command.target?.assignment_id))
      || !revision(command.target?.generation) || !revision(command.target?.contract_revision) || !revision(command.target?.prompt_revision)
      || !Number.isSafeInteger(command.expected_seq) || command.expected_seq < 0 || !revision(command.expected_epoch)
      || !(command.decision?.kind === "question" && typeof command.decision.answer === "string" && command.decision.answer.trim().length > 0
        || command.decision?.kind === "approval" && identity(command.decision.fingerprint) && typeof command.decision.approve === "boolean")) {
      throw new Error(uiText("ticket_request_receipts_could_not_be_verified_answer_4dfb4150"))
    }
    // Dots in either ID survive encodeURIComponent. Only a fully validated
    // command with its exact storage key can prove the receipt belongs elsewhere.
    if (owner === session) result[command.target.request_id] = command
  }
  return result
}

export function saveDecisionReceipt(session: string, command: ResponseCommand) {
  const raw = JSON.stringify(command)
  if (raw.length > 32768) throw new Error(uiText("ticket_the_request_receipt_exceeds_the_storage_limit_34b4aced"))
  sessionStorage.setItem(key(session, command.target.request_id), raw)
  if (sessionStorage.getItem(key(session, command.target.request_id)) !== raw) throw new Error(uiText("ticket_the_request_receipt_was_not_saved_nothing_was_bf0abec3"))
}

export function clearDecisionReceipt(session: string, command: ResponseCommand) {
  const name = key(session, command.target.request_id)
  if (sessionStorage.getItem(name) === JSON.stringify(command)) sessionStorage.removeItem(name)
}
