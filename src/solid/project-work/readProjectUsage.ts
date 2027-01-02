import { apiClient } from "@services/api"
import type { SessionDetail } from "@services/metrics/types"
import type { ProjectBoardPage } from "@services/tickets/projectBoard"
import type { TicketScope } from "@services/tickets/types"
import { readWorkTokenBudget } from "@services/tickets/workTokenBudget"
import { parseProviderInstancesConfig, resolveAdmittedModelRef } from "@shared/types/providerConfig"
import type { ProviderModelRef } from "@shared/types/providerModelRef"
import type { SystemBambooConfig } from "@shared/types/systemConfig"
import { isReasoningEffort, resolveProviderDefaultReasoningEffort } from "@shared/utils/reasoningEffort"

function read<T>(path: string, signal: AbortSignal) {
  return apiClient.getOnce<T>(path, { signal, cache: "no-store" })
}

export async function sessionUsage(id: string, signal: AbortSignal) {
  const { session } = await read<SessionDetail>(`metrics/sessions/${encodeURIComponent(id)}`, signal)
  const tokens = session?.total_token_usage?.total_tokens
  if (session?.session_id !== id || !Number.isSafeInteger(tokens) || tokens < 0) return null
  return { tokens, model: typeof session.model === "string" ? session.model : "" }
}

export async function roleModels(signal: AbortSignal) {
  const providers = parseProviderInstancesConfig(await read("bamboo/settings/provider-instances", signal))
  const defaults = providers.defaults
  if (!defaults) return null
  const model = (ref: ProviderModelRef) => resolveAdmittedModelRef(providers, ref) && ({
    name: `${ref.provider} / ${ref.model}`,
    effort: resolveProviderDefaultReasoningEffort(providers, ref),
  })
  return { manager: model(defaults.chat), worker: model(defaults.fast ?? defaults.chat), fallback: !defaults.fast }
}

export async function executionDefaults(signal: AbortSignal) {
  const { features } = await read<SystemBambooConfig>("bamboo/config", signal)
  const execution = features?.work_execution
  if (!execution) return null
  const { max_parallel, reasoning_effort } = execution
  return {
    parallel: max_parallel === null || (Number.isSafeInteger(max_parallel) && max_parallel > 0) ? max_parallel : undefined,
    effort: reasoning_effort === null || isReasoningEffort(reasoning_effort) ? reasoning_effort : undefined,
    ultra: features?.work_ultra_by_default === true,
    disabled: features?.ticket_dispatch === false || features?.ticket_mutation === false,
  }
}

// Match the read-only board even when edits are disabled. Never associate another
// scope's counters with the project, or keep unrelated Work in the view model.
export async function workUsage(page: ProjectBoardPage, signal: AbortSignal) {
  const scope = await read<TicketScope>("tickets/scope", signal)
  const { binding, overview } = scope
  const { snapshot, data } = page
  const matches = (observed?: typeof snapshot) => observed?.commit === snapshot.commit
    && observed.seq === snapshot.seq && observed.authority_epoch === snapshot.authority_epoch
  if (signal.aborted || !scope.available || scope.readable !== true || !binding?.scope_id || !binding.supervisor_session_id
    || !Number.isSafeInteger(binding.binding_revision) || binding.binding_revision < 1 || !matches(overview?.snapshot)
    || data.rows.some(row => row.ticket.scope_id !== binding.scope_id)) return null
  const budget = await readWorkTokenBudget({ binding, authorityEpoch: snapshot.authority_epoch }, signal)
  if (!matches(budget.observed)) return null
  const limits = budget.current_configuration?.limits
  const ledger = budget.accounting
  const entries = data.rows.flatMap(({ ticket }) => {
    const charged = ledger && Object.hasOwn(ledger.work_charged, ticket.id) ? ledger.work_charged[ticket.id] : null
    const cap = limits && Object.hasOwn(limits.work_tokens, ticket.id) ? limits.work_tokens[ticket.id] : null
    return charged === null && cap === null ? [] : [{ id: ticket.id, title: ticket.contract.title, charged, cap }]
  })
  return {
    entries, day: limits?.utc_day_tokens, total: limits?.total_tokens,
    halted: ledger?.accounting_halted,
    pending: ledger?.reservations.pending_usage, unknown: ledger?.reservations.unknown_usage,
  }
}
