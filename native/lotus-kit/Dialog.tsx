import { View, Text, Scroll, type ViewRef, type JSX, windowSize } from "nsh"
import { Dialog, Sheet } from "nsh/base"
import { Icon } from "./Glyph"
import { Button } from "./Button"
import { labels } from "./labels"
import { trackDialog } from "./DialogPresence"
import { focusRing, fitWidth, overlay } from "./tokens"

/** Mounted only while open. The platform traps Tab and dismisses the top sheet first. */
export function SideSheet(props: { title: string; width: number; dismiss: () => void; children?: JSX.Element }) {
  return (
    <Sheet
      side="left"
      open
      accessibilityLabel={props.title}
      backdropStyle={{ backgroundColor: overlay.softBackdrop }}
      popupStyle={{ width: props.width }}
      onOpenChange={({ open }) => { if (!open) props.dismiss() }}
    >
      {props.children}
    </Sheet>
  )
}

export interface DialogFrameProps {
  title: string
  onDismiss: () => void
  /** Ask the owner before Escape, backdrop or swipe can close this frame.
   * When omitted, the platform dismisses it and then notifies the owner. */
  guardDismiss?: boolean
  description?: string
  width?: number
  variant?: "standard" | "palette" | "preview"
  danger?: boolean
  backdropId?: string
  onOpen?: () => void
  children?: JSX.Element
}

const frames = {
  standard: { width: 512, margin: 16, maxHeight: "92%", backdrop: overlay.backdrop },
  palette: { width: 580, margin: 16, maxHeight: "90%", backdrop: overlay.softBackdrop },
  preview: { width: 960, margin: 20, maxHeight: "96%", backdrop: overlay.deepBackdrop },
} as const

/** A controlled, mounted dialog. The owner handles dismissal and removes it. */
export function DialogFrame(props: DialogFrameProps) {
  trackDialog()
  const frame = () => frames[props.variant ?? "standard"]
  return (
    <Dialog
      animation="fade"
      role={props.danger ? "alertdialog" : "dialog"}
      accessibilityLabel={props.title}
      accessibilityDescription={props.description}
      backdropStyle={{ backgroundColor: frame().backdrop }}
      backdropTestID={props.backdropId}
      onOpen={props.onOpen}
      closeOnEscape={!props.guardDismiss}
      closeOnBackdropPress={!props.guardDismiss}
      closeOnSwipe={!props.guardDismiss}
      onCancel={() => { if (props.guardDismiss) props.onDismiss() }}
      onOpenChange={({ open }) => {
        if (!open) props.onDismiss()
      }}
      style={{
        margin: "auto",
        width: fitWidth(props.width ?? frame().width, frame().margin),
        maxHeight: frame().maxHeight,
      }}
    >
      {props.children}
    </Dialog>
  )
}

export interface ModalProps {
  title: string
  guardDismiss?: boolean
  width?: number
  compact?: boolean
  subject?: string
  detail?: string
  alertIcon?: boolean
  description?: string
  cancel: () => void
  confirm: () => void
  action: string
  danger?: boolean
  disabled?: boolean
  /** Hold all dismissal and confirmation actions while a write is in progress. */
  busy?: boolean
  children?: JSX.Element
}

export function Modal(props: ModalProps) {
  let cancel: ViewRef | undefined
  return (
    <DialogFrame
      title={props.title}
      guardDismiss={props.guardDismiss || props.busy}
      description={[props.subject, props.description, props.detail].filter(Boolean).join("\n")}
      danger={props.danger}
      width={props.width}
      backdropId="dismiss"
      onOpen={() => {
        if (props.danger) cancel?.focus()
      }}
      onDismiss={() => { if (!props.busy) props.cancel() }}
    >
      <View
        testID="modal"
        class={
          props.compact
            ? "shrink gap-2 rounded-2xl border border-border bg-card p-4 shadow-xl"
            : "shrink gap-4 rounded-xl border border-border bg-background px-6 py-5 shadow-xl"
        }
      >
        <View class="flex-row items-center gap-2">
          <If when={props.alertIcon}>
            <Icon name="shield" size={20} color={overlay.warning} />
          </If>
          <Text
            class={
              props.compact
                ? "min-w-0 flex-1 text-base font-semibold text-foreground"
                : "min-w-0 flex-1 text-[17px] font-semibold text-foreground"
            }
          >
            {props.title}
          </Text>
          <View
            testID="close-dialog"
            disabled={props.busy}
            role="button"
            focusable
            accessible
            accessibilityLabel={labels().close}
            focusVisibleStyle={focusRing()}
            class="size-6 items-center justify-center rounded-md hover:bg-accent"
            onPress={props.cancel}
          >
            <Text class="text-lg text-muted-foreground">×</Text>
          </View>
        </View>
        <If when={Boolean(props.description)}>
          <Scroll class="shrink" style={{ maxHeight: Math.max(44, windowSize().height - 166) }}>
            <View class="gap-2">
              <If when={Boolean(props.subject)}>
                <Text class="text-sm font-medium leading-5 text-foreground">{props.subject}</Text>
              </If>
              <Text class="text-sm leading-5 text-muted-foreground">{props.description}</Text>
              <If when={Boolean(props.detail)}>
                <Text class="text-sm leading-5 text-muted-foreground">{props.detail}</Text>
              </If>
            </View>
          </Scroll>
        </If>
        {props.children}
        <View class="flex-row justify-end gap-2">
          <Button
            id="cancel"
            disabled={props.busy}
            compact={props.compact}
            label={labels().cancel}
            focusRef={(r) => {
              cancel = r
            }}
            onPress={props.cancel}
          />
          <Button
            id="confirm"
            compact={props.compact}
            variant={props.danger ? "danger" : "primary"}
            disabled={props.disabled || props.busy}
            label={props.action}
            onPress={props.confirm}
          />
        </View>
      </View>
    </DialogFrame>
  )
}
