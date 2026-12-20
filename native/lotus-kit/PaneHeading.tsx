import { Text, View } from "nsh"
import { IconButton } from "./Button"
import { labels } from "./labels"
import { typography } from "./tokens"

export interface PaneHeadingProps {
  label: string
  refresh?: () => void
  pending?: boolean
  error?: string
  refreshId?: string
  errorId?: string
}
export function PaneHeading(p: PaneHeadingProps) {
  return (
    <View class="gap-1">
      <View class="min-h-8 flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{p.label}</Text>
        <If when={p.pending}>
          <Text class={typography.muted}>{labels().refreshing}</Text>
        </If>
        <If when={!!p.refresh}>
          <IconButton
            id={p.refreshId ?? "reload-pane"}
            label={labels().refresh}
            icon="refresh"
            onPress={() => p.refresh?.()}
            disabled={p.pending}
          />
        </If>
      </View>
      <If when={!!p.error}>
        <Text testID={p.errorId ?? "panel-error"} class="text-sm text-destructive">
          {p.error}
        </Text>
      </If>
    </View>
  )
}
