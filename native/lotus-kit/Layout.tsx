import { signal, Text, View, token, type JSX, type ViewProps } from "nsh"
import { Icon, type Glyph } from "./Glyph"

const padding = { 0: "p-0", 2: "p-2", 3: "p-3", 4: "p-4", 6: "p-6" }
const inset = { 0: "px-0", 2: "px-2", 3: "px-3", 4: "px-4", 6: "px-6" }
const gap = { 0: "gap-0", 1: "gap-1", 2: "gap-2", 3: "gap-3", 4: "gap-4" }

export interface CardProps {
  variant?: "default" | "panel"
  style?: ViewProps["style"]
  padding?: keyof typeof padding
  gap?: keyof typeof gap
  /** Pad only the horizontal edges when the rows provide their own vertical spacing. */
  horizontal?: boolean
  children?: JSX.Element
}

export function Card(props: CardProps) {
  const panel = () => props.variant === "panel"
  return (
    <View
      style={props.style}
      class={
        (panel() ? "rounded-xl border border-border bg-card " : "rounded-2xl border border-border bg-background ") +
        (props.horizontal ? inset : padding)[props.padding ?? (panel() ? 3 : 4)] +
        " " +
        gap[props.gap ?? (props.horizontal ? 0 : panel() ? 2 : 3)]
      }
    >
      {props.children}
    </View>
  )
}

export interface SettingRowProps {
  title: string
  icon?: Glyph
  note?: string
  divider?: boolean
  stacked?: boolean
  children?: JSX.Element
}

export function SettingRow(props: SettingRowProps) {
  return (
    <View
      style={{ borderTopWidth: props.divider ? 1 : 0, borderColor: token("border") }}
      class={props.stacked ? "gap-3 py-4" : "flex-row items-center justify-between gap-4 py-4"}
    >
      <View class="min-w-0 shrink gap-1.5" style={{ maxWidth: props.note ? 448 : undefined }}>
        <View class="flex-row items-center gap-2.5">
          <If when={!!props.icon}>
            <Icon name={props.icon!} />
          </If>
          <Text class="shrink text-sm font-medium text-foreground">{props.title}</Text>
        </View>
        <If when={!!props.note}>
          <Text
            class={
              props.icon
                ? "pl-[26px] text-sm leading-6 text-muted-foreground"
                : "text-sm leading-6 text-muted-foreground"
            }
          >
            {props.note}
          </Text>
        </If>
      </View>
      {props.children}
    </View>
  )
}

export interface FieldGroupProps {
  /** Use the space measured inside the container, including in split panes. */
  stackBelow?: number
  children?: JSX.Element
}

export function FieldGroup(props: FieldGroupProps) {
  const width = signal(Infinity)
  return (
    <View
      onLayout={({ bounds }) => width.set(bounds.size.width)}
      class={width() < (props.stackBelow ?? 480) ? "w-full gap-3" : "w-full flex-row gap-2"}
    >
      {props.children}
    </View>
  )
}

export interface FieldProps {
  compact?: boolean
  label: string
  children?: JSX.Element
}

export function Field(props: FieldProps) {
  return (
    <View class="min-w-0 grow gap-1.5" style={{ flexBasis: props.compact ? "18%" : "36%" }}>
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      {props.children}
    </View>
  )
}
