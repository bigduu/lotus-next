import { Text, View } from "nsh"
import { Button, Modal } from "../lotus-kit"
import type { RoomDraft } from "./DiscussionDraft"
import { handoffText as t } from "./locales/handoff"

export function DeliveryNotice(props: { id: string; disabled: boolean; review: () => void }) {
  return (
    <View class="flex-row items-center gap-2">
      <Text class="min-w-0 flex-1 text-sm text-foreground">{t("deliveryUnknown")}</Text>
      <Button id={props.id} compact variant="outline" label={t("roomReview")} disabled={props.disabled} onPress={props.review} />
    </View>
  )
}

export function DeliveryReview(props: {
  draft: RoomDraft | null
  hideRecipients?: boolean
  name: (id: string) => string | undefined
  disabled: boolean
  cancel: () => void
  confirm: () => void
}) {
  return (
    <Modal
      title={t("roomReview")}
      description={t("roomReviewHint")}
      subject={props.hideRecipients ? undefined : props.draft?.ids.map((id) => "@" + (props.name(id) || id)).join(" ")}
      detail={props.draft?.pending?.text}
      action={t("roomReviewed")}
      danger
      disabled={props.disabled}
      cancel={props.cancel}
      confirm={props.confirm}
    />
  )
}
