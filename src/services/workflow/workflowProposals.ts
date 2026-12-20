import { uiText } from "@shared/i18n/text"
import { apiClient, isApiError } from "../api"
import { workflowProposalClient } from "./proposalProtocol"

export { SKILL_CURATOR_ID, type AuthoredDefinition, type WorkflowDraftProposal, type WorkflowProposal, type PublishedWorkflow } from "./proposalProtocol"
export const { workflowProposals } = workflowProposalClient(apiClient, uiText)

export function workflowProposalError(error: unknown, operation: "start" | "read" | "save"): string {
  if (isApiError(error)) {
    if (error.status === 401 || error.status === 403) return uiText("workflow_run_not_authorized")
    if (error.status === 404) return uiText("workflow_authoring_unavailable")
    if (error.status === 409) return uiText("workflow_authoring_conflict")
    if (error.status === 422) return uiText("workflow_authoring_invalid_proposal")
    if (error.status === 501) return uiText("workflow_authoring_update_unavailable")
    if (error.status === 400 || error.status === 413) return uiText("workflow_authoring_rejected")
  }
  return uiText(operation === "save" ? "workflow_authoring_save_unconfirmed" :
    operation === "start" ? "workflow_authoring_start_unconfirmed" : "workflow_authoring_unavailable")
}
