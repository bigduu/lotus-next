import { apiClient } from "@services/api"
import { uiText } from "@shared/i18n/text"
import type { ScopeBinding, SnapshotRef } from "./types"

const path = "tickets/token-budget"
// The range and number of explicit Work caps come from the Bamboo ledger.
const maxTokens = 1_000_000_000_000
export const maxWorkTokenLimits = 64

export interface WorkTokenLimits {
  work_tokens: Record<string, number>
  utc_day_tokens: number
  total_tokens: number
}

interface Configuration {
  revision: number
  committed_seq: number
  limits: WorkTokenLimits | null
}

interface Accounting {
  total_charged: number
  daily_charged: number
  accounting_utc_day: number | null
  accounting_halted: boolean
  work_charged: Record<string, number>
  reservations: {
    total: number
    pending_usage: number
    unknown_usage: number
    known_usage: number
    over_cap_usage: number
  }
}

interface BudgetScope {
  binding: ScopeBinding
  authorityEpoch: number
}

export interface WorkTokenBudget {
  binding: ScopeBinding
  observed: SnapshotRef
  configured: boolean
  quotas_enforced: boolean
  budget_revision: number
  current_configuration: Configuration | null
  accounting: Accounting | null
}

const counter = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const tokenLimit = (value: unknown): value is number =>
  counter(value) && value >= 1 && value <= maxTokens

export function parseWorkTokenLimit(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null
  const value = Number(text)
  return tokenLimit(value) ? value : null
}

function validTokenMap(map: unknown, validValue: (value: unknown) => boolean): boolean {
  return !!map && typeof map === "object" && !Array.isArray(map)
    && Object.values(map).every(validValue)
}

function validLimits(value: WorkTokenLimits): boolean {
  if (!value || !tokenLimit(value.utc_day_tokens) || !tokenLimit(value.total_tokens)
    || !validTokenMap(value.work_tokens, tokenLimit)) return false
  const size = Object.keys(value.work_tokens).length
  return size >= 1 && size <= maxWorkTokenLimits
}

function validConfiguration(value: Configuration): boolean {
  return !!value && counter(value.revision) && value.revision > 0 && counter(value.committed_seq)
    && (value.limits === null || validLimits(value.limits))
}

function validAccounting(value: Accounting): boolean {
  const counts = value?.reservations
  return !!value && !!counts && typeof value.accounting_halted === "boolean"
    && [value.total_charged, value.daily_charged, counts.total, counts.pending_usage,
      counts.unknown_usage, counts.known_usage, counts.over_cap_usage].every(counter)
    && (value.accounting_utc_day === null || counter(value.accounting_utc_day))
    && validTokenMap(value.work_charged, counter)
}

export function sameWorkTokenLimits(left: WorkTokenLimits | null, right: WorkTokenLimits | null): boolean {
  if (!left || !right) return left === right
  const entries = Object.entries(left.work_tokens)
  return left.utc_day_tokens === right.utc_day_tokens && left.total_tokens === right.total_tokens
    && entries.length === Object.keys(right.work_tokens).length
    && entries.every(([id, limit]) => Object.hasOwn(right.work_tokens, id) && right.work_tokens[id] === limit)
}

export async function readWorkTokenBudget(scope: BudgetScope, signal: AbortSignal): Promise<WorkTokenBudget> {
  const budget = await apiClient.getOnce<WorkTokenBudget>(path, { signal, cache: "no-store" })
  const { binding, observed, current_configuration: configuration } = budget ?? {}
  if (!budget || !binding || !observed
    || binding.scope_id !== scope.binding.scope_id
    || binding.supervisor_session_id !== scope.binding.supervisor_session_id
    || binding.binding_revision !== scope.binding.binding_revision
    || observed.authority_epoch !== scope.authorityEpoch || !counter(observed.seq)
    || typeof observed.commit !== "string" || !observed.commit
    || typeof budget.configured !== "boolean" || typeof budget.quotas_enforced !== "boolean"
    || !counter(budget.budget_revision)
    || budget.configured !== (budget.budget_revision > 0)
    || budget.quotas_enforced !== !!configuration?.limits
    || (budget.configured
      ? !configuration || !validConfiguration(configuration) || configuration.revision !== budget.budget_revision
        || configuration.committed_seq > observed.seq || !budget.accounting || !validAccounting(budget.accounting)
      : configuration !== null || budget.accounting !== null)) {
    throw new Error(uiText("work_token_limits_unavailable"))
  }
  return budget
}

export async function saveWorkTokenLimits(
  scope: BudgetScope, expectedRevision: number, limits: WorkTokenLimits, signal: AbortSignal,
): Promise<Configuration> {
  const receipt = await apiClient.putOnce<Configuration>(path, {
    binding: scope.binding,
    authority_epoch: scope.authorityEpoch,
    expected_revision: expectedRevision,
    limits,
  }, { signal })
  if (!validConfiguration(receipt) || receipt.revision !== expectedRevision + 1 || !sameWorkTokenLimits(receipt.limits, limits)) {
    throw new Error(uiText("work_token_limits_save_unconfirmed"))
  }
  return receipt
}
