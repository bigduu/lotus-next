import { apiClient, isApiError } from "../api"
import { uiText } from "@shared/i18n/text"
import { workflowRunClient } from "./runProtocol"

export type { WorkflowRunStatus, WorkflowStepStatus, WorkflowFailureCode, WorkflowRunSnapshot, WorkflowRunEvent } from "./runProtocol"
export const { parseWorkflowRun, workflowRunUnavailableReason, prepareWorkflowRun, workflowRuns, isWorkflowRunTerminal } =
  workflowRunClient(apiClient, uiText)

/** Do not render arbitrary response bodies or transport diagnostics in run history. */
export function workflowRunError(error: unknown, mutation = false): string {
  if (isApiError(error)) {
    if (error.status === 401 || error.status === 403) return uiText("workflow_run_not_authorized")
    if (error.status === 404) return uiText("workflow_run_not_found")
    if (error.status === 409) return uiText("workflow_run_conflict")
    if (error.status === 400) {
      try {
        if (JSON.parse(error.body ?? "null")?.code === "workflow_monetary_budget_unsupported") {
          return uiText("workflow_run_monetary_budget_unsupported")
        }
      } catch { /* An unrecognized response keeps the general rejection message. */ }
      return uiText("workflow_run_rejected")
    }
  }
  return uiText(mutation ? "workflow_run_unconfirmed" : "workflow_run_unavailable")
}
