import { uiText } from "@shared/i18n/text"
import { apiClient, getErrorMessage, isApiError, isRequestError } from "../api/index.ts"
import {
  NotificationConfigAuthorityError, NotificationConfigContractError, parseNotificationConfigEnvelope,
  notificationMutation, isRecord, type NotificationConfigEnvelope, type NotificationConfigErrorCode,
  type NotificationMutationData,
} from "./notificationContract"
export * from "./notificationContract"

const NOTIFICATION_CONFIG_PATH = "bamboo/config/notifications"

export const getNotificationChannelsConfig = async (
  options?: RequestInit,
): Promise<NotificationConfigEnvelope> =>
  parseNotificationConfigEnvelope(
    await apiClient.get<unknown>(NOTIFICATION_CONFIG_PATH, options),
  )

export const putNotificationChannelsConfig = async (
  before: NotificationConfigEnvelope,
  mutation: NotificationMutationData,
): Promise<NotificationConfigEnvelope> => {
  const { body, verify } = notificationMutation(before, mutation)
  return verify(await apiClient.putOnce<unknown>(NOTIFICATION_CONFIG_PATH, body))
}

export const testNotificationChannels = async (): Promise<{
  attempted: string[]
}> => apiClient.post<{ attempted: string[] }>("notifications/test")

export const getNotificationSaveRecovery = (error: unknown): "conflict" | "refresh" | "none" => {
  if (!isApiError(error)) return "refresh"
  if (error.status === 409) return "conflict"
  return error.status >= 500 || [401, 403, 408].includes(error.status) ? "refresh" : "none"
}

export const getNotificationConfigErrorCode = (
  error: unknown,
): NotificationConfigErrorCode | null => {
  if (!isApiError(error) || error.status !== 409 || !error.body) return null
  try {
    const body = JSON.parse(error.body) as unknown
    if (!isRecord(body) || !isRecord(body.error)) return null
    const code = body.error.code
    return code === "config_revision_conflict" || code === "config_recovery_pending"
      ? code
      : null
  } catch {
    return null
  }
}

/** User-facing errors never echo a server body or a submitted credential. */
export const getSafeNotificationErrorMessage = (
  error: unknown,
  submittedCredentials: readonly string[] = [],
): string => {
  void submittedCredentials
  if (error instanceof NotificationConfigContractError) {
    return uiText("notification_channel_configuration_is_incompatible_with_ab158aa6")
  }
  if (error instanceof NotificationConfigAuthorityError) {
    return uiText("notification_channel_configuration_is_in_an_unsafe_reco_7e9e365c")
  }
  if (isApiError(error)) {
    const code = getNotificationConfigErrorCode(error)
    if (code === "config_recovery_pending") {
      return uiText("notification_channel_configuration_is_awaiting_recovery_0d61f50c")
    }
    if (code === "config_revision_conflict") {
      return uiText("another_client_updated_notification_channel_configurati_2a2b3c35")
    }
    if (error.status === 409) return uiText("notification_channel_save_conflict")
    if (error.status === 401) return uiText("authentication_failed_notification_channel_configuratio_3cacc841")
    if (error.status === 403) return uiText("this_identity_cannot_modify_notification_channel_config_89535271")
    if (error.status === 404) return uiText("this_bamboo_version_does_not_support_partitioned_notifi_df8200cd")
    if (error.status >= 500) return uiText("bamboo_cannot_process_notification_channel_configuratio_f026d98b")
    return uiText("bamboo_rejected_notification_channel_settings_check_the_f7dcb65f")
  }

  if (isRequestError(error)) return getErrorMessage(error)
  return uiText("could_not_complete_the_notification_channel_request_try_1bfd8d61")
}
