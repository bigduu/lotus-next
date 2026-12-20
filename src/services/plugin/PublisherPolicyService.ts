import { apiClient } from "../api"
import { parsePolicy, publisherPayload, type PublisherPolicy, type PublisherPolicyChange } from "./publisherValidation"
export type { PublisherMode, OfficialPublisher, PublisherPolicy, PublisherPolicyChange } from "./types"
export { publisherChangeConfirmed } from "./publisherValidation"

export const publisherPolicyService = {
  async get(): Promise<PublisherPolicy> {
    return parsePolicy(await apiClient.get<unknown>("plugins/publishers"))
  },
  async change(reviewed: PublisherPolicy, change: PublisherPolicyChange): Promise<void> {
    await apiClient.post<unknown>("plugins/publishers", publisherPayload(reviewed,change))
  },
}
