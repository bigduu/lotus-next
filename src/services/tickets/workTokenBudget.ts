import { apiClient } from "@services/api"
import { uiText } from "@shared/i18n/text"
import {
  sameWorkTokenLimits, validBudget, validConfiguration,
  type BudgetScope, type Configuration, type WorkTokenBudget, type WorkTokenLimits,
} from "./workTokenProtocol"

export {
  maxWorkTokenLimits, parseWorkTokenLimit, sameWorkTokenLimits, type WorkTokenBudget, type WorkTokenLimits,
} from "./workTokenProtocol"

const path = "tickets/token-budget"

export async function readWorkTokenBudget(scope: BudgetScope, signal: AbortSignal): Promise<WorkTokenBudget> {
  const budget = await apiClient.getOnce<WorkTokenBudget>(path, { signal, cache: "no-store" })
  if (!validBudget(scope, budget)) {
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
