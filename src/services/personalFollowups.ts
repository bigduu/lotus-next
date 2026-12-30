import { apiClient } from "./api"
import {
  actionBody, checked, checkedStatus, followupRoot as root, type FollowupAction, type FollowupSnapshot, type FollowupStatus,
} from "../lib/followups/protocol"

export type {
  BriefSettings, FollowupAction, FollowupSnapshot, FollowupSource, FollowupStatus, Report, Watch,
} from "../lib/followups/protocol"

// A 307/308 can replay a POST body even when transport retries are disabled.
const options = (signal: AbortSignal): RequestInit => ({ signal, cache: "no-store", redirect: "error" })

export const followupApi = {
  async status(signal: AbortSignal) {
    return checkedStatus(await apiClient.getOnce<FollowupStatus>(root + "/status", options(signal)))
  },
  async load(signal: AbortSignal) {
    return checked(await apiClient.getOnce<FollowupSnapshot>(root, options(signal)))
  },
  async apply(action: FollowupAction, revision: string, signal: AbortSignal) {
    return checked(await apiClient.postOnce<FollowupSnapshot>(root + "/actions",
      actionBody(action, revision), options(signal)))
  },
}
