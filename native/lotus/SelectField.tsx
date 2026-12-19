import { text } from "./preferences"
import { computed, signal, Text, View, windowSize } from "nsh"
import { Select } from "nsh/base"
import { Icon } from "./Glyph"
import { focusRing } from "./theme"

export interface FieldOption {
  value: string
  label: string
  disabled?: boolean
  group?: string
}
export interface FieldProps {
  id: string
  label: string
  options: readonly FieldOption[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  searchable?: boolean
  editable?: boolean
  placeholder?: string
  width?: number
  compact?: boolean
}

/** The host owns the selection. A typed value is just a query until a row is chosen. */
export function SelectField(props: FieldProps) {
  const custom = signal("")
  const items = computed(() => {
    const rows = props.options.map(({ value, label, disabled, group }) => ({ value, title: label, disabled, group }))
    const extra = custom().trim()
    if (props.editable && extra && !rows.some((item) => item.value === extra || item.title === extra)) {
      rows.push({ value: extra, title: extra, disabled: false, group: undefined })
    }
    return rows
  })
  const label = () =>
    props.options.find((o) => o.value === props.value)?.label || props.value || props.placeholder || "请选择"
  return (
    <View class="min-w-0 shrink" style={{ width: props.width ?? "100%", maxWidth: "100%" }}>
      <Select
        testID={props.id}
        accessibilityLabel={props.label}
        value={props.value}
        disabled={props.disabled}
        items={items()}
        searchable={props.searchable || props.editable}
        searchTestID={props.id + "-search"}
        searchPlaceholder={props.editable ? "搜索或输入自定义值" : text("search_a249f60c")}
        searchAccessibilityLabel={text("search_44ce7ae9") + " " + props.label}
        onQueryChange={({ query }) => {
          if (props.editable) custom.set(query)
        }}
        onOpenChange={({ open }) => {
          if (!open) custom.set("")
        }}
        onChange={({ value }) => {
          if (value === null || value === props.value || props.disabled) return
          const current = props.options.find((item) => item.value === value)
          if (current ? !current.disabled : props.editable && value.trim()) props.onChange(value)
        }}
        cover={false}
        align="start"
        offset={4}
        margin={8}
        popupClass="gap-1 rounded-[10px] border border-border bg-popover p-1 shadow-lg"
        popupStyle={{
          maxHeight: Math.min(320, Math.max(110, windowSize().height / 2 - 36)),
          maxWidth: windowSize().width - 16,
        }}
        itemClass="group min-h-8 flex-row items-center gap-2 rounded-lg px-2 py-1.5 focus:bg-accent hover:bg-accent disabled:opacity-45"
        searchClass="h-8 mx-1 my-1 rounded-lg border border-input bg-background px-2 text-sm text-foreground"
        groupClass="px-2 py-1"
        renderGroup={(entry) => <Text class="text-xs text-muted-foreground">{entry.title}</Text>}
        renderItem={(entry) => (
          <View class="w-full flex-row items-center gap-2">
            <View class="opacity-0 group-selected:opacity-100">
              <Icon name="check" size={15} />
            </View>
            <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{entry.title}</Text>
          </View>
        )}
        empty={<Text class="px-3 py-4 text-sm text-muted-foreground">{text("no_matching_options_e4a57cc0")}</Text>}
        trigger={
          <View
            class={
              props.compact
                ? "h-9 w-full min-w-0 flex-row items-center gap-2 rounded-[10px] border border-input bg-background px-3 hover:bg-accent"
                : "h-10 w-full min-w-0 flex-row items-center gap-2 rounded-[10px] border border-border bg-card px-3 hover:bg-accent"
            }
            focusStyle={focusRing()}
            style={{ opacity: props.disabled ? 0.5 : 1 }}
          >
            <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{label()}</Text>
            <Icon name="down" size={14} />
          </View>
        }
      />
    </View>
  )
}
