import { Scroll, Text, View, signal, token, windowSize } from "nsh"
import { IconButton } from "./Button"
import { DialogFrame } from "./Dialog"
import { Icon } from "./Glyph"
import { labels } from "./labels"
import { Menu } from "./Menu"
import { focusRing } from "./tokens"

export interface LinkDialogProps {
  title: string
  description?: string
  address: string
  copyLabel: string
  openLabel: string
  externalLabel: string
  internalLabel?: string
  error?: string
  busy?: boolean
  onCopy: () => void
  onInternal?: () => void
  onExternal: () => void
  onDismiss: () => void
}

/** Controlled link preview. The caller validates and dispatches the destination. */
export function LinkDialog(props: LinkDialogProps) {
  const open = signal(false)
  const narrow = () => windowSize().width < 360
  return (
    <DialogFrame
      title={props.title}
      description={props.address}
      width={448}
      onDismiss={props.onDismiss}
      backdropId="link-dismiss"
    >
      <View class="shrink gap-3 rounded-2xl border border-border bg-card px-5 pt-3 pb-4 shadow-xl">
        <View class="gap-1">
          <View class="flex-row items-center gap-2">
            <Icon name="globe" size={16} />
            <Text class="min-w-0 flex-1 text-base font-semibold text-foreground">{props.title}</Text>
            <IconButton id="link-cancel" icon="close" label={labels().cancel} onPress={props.onDismiss} />
          </View>
          <If when={!!props.description}>
            <Text class="text-sm text-muted-foreground">{props.description}</Text>
          </If>
        </View>
        <Scroll class="shrink" style={{ maxHeight: Math.max(44, windowSize().height - 242) }}>
          <View selectable class="rounded-xl bg-muted px-3 py-3">
            <Text class="font-mono text-sm leading-5 text-foreground">{props.address}</Text>
          </View>
        </Scroll>
        <If when={!!props.error}>
          <Text class="text-xs text-destructive">{props.error}</Text>
        </If>
        <View class={narrow() ? "gap-2" : "flex-row flex-wrap gap-2"}>
          <View
            role="button"
            accessible
            focusable
            testID="link-copy"
            accessibilityLabel={props.copyLabel}
            disabled={props.busy}
            onPress={props.onCopy}
            focusVisibleStyle={focusRing()}
            class={
              "min-h-9 max-w-full flex-row items-center justify-center gap-2 rounded-[10px] border border-border bg-background px-3 py-1.5 hover:bg-accent disabled:opacity-50" +
              (narrow() ? "" : " grow")
            }
          >
            <Icon name="copy" size={15} />
            <Text class="min-w-0 shrink text-center text-sm font-medium text-foreground">{props.copyLabel}</Text>
          </View>
          <View class={narrow() ? "w-full" : "max-w-full grow"}>
            <If
              when={!!props.onInternal && !!props.internalLabel}
              else={
                <View
                  testID="link-external"
                  role="button"
                  accessible
                  focusable
                  accessibilityLabel={props.externalLabel}
                  disabled={props.busy}
                  focusStyle={focusRing()}
                  class="min-h-9 items-center justify-center rounded-[10px] bg-primary px-4 py-2 hover:opacity-80 disabled:opacity-50"
                  onPress={props.onExternal}
                >
                  <Text class="text-center text-sm font-medium text-primary-foreground">{props.externalLabel}</Text>
                </View>
              }
            >
              <Menu
                id="link"
                open={open()}
                setOpen={open.set}
                width={206}
                align="end"
                options={[
                  { id: "internal", label: props.internalLabel ?? "", glyph: <Icon name="globe" size={15} /> },
                  { id: "external", label: props.externalLabel, glyph: <Icon name="next" size={15} /> },
                ]}
                choose={(id) => {
                  if (!props.busy) {
                    if (id === "internal") props.onInternal?.()
                    else if (id === "external") props.onExternal()
                  }
                }}
                trigger={
                  <View
                    testID="link-open"
                    role="button"
                    accessible
                    focusable
                    accessibilityLabel={props.openLabel}
                    disabled={props.busy}
                    focusVisibleStyle={focusRing()}
                    class="min-h-9 w-full flex-row items-center justify-center gap-2 rounded-[10px] bg-primary px-3 py-2 hover:opacity-80 disabled:opacity-50"
                  >
                    <Text class="min-w-0 shrink text-center text-sm font-medium text-primary-foreground">{props.openLabel}</Text>
                    <Icon name="down" color={token("primary-foreground")} size={13} />
                  </View>
                }
              />
            </If>
          </View>
        </View>
      </View>
    </DialogFrame>
  )
}
