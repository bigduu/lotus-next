import { cleanup, effect, signal, Text, View, type ViewRef } from "nsh"
import { focusRing, Icon } from "../lotus-kit"
import { guidance } from "./locales/subagent"
import { text } from "./preferences"
import { nativeProfileScope, profileAvailable } from "./ProfileIdentity"
import { api, object } from "./ProviderAPI"
import { watchAuthorization } from "./Transport"
import { checkOwner } from "./settingsCatalog"

// Read only on expansion. The host returns its whole configuration, but only
// the optional u32 belongs in this UI. Missing is distinct from an explicit 0.
async function hostLimit(base: string) {
  const config = await api(base, "bamboo/config")
  if (!object(config) || !object(config.subagents)) return null
  const value = config.subagents.max_spawn_depth
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff ? value : null
}

function Details(props: { name: string; base: string; close: () => void }) {
  const limit = signal<number | null | undefined>(undefined)
  const base = props.base, profile = nativeProfileScope(base), account = watchAuthorization(base)
  let live = true
  cleanup(() => { live = false })
  const current = () => live && base === props.base && account() && profileAvailable(base) && nativeProfileScope(base) === profile
  effect(() => { if (!current()) props.close() })
  async function load() {
    let depth: number | null = null
    try {
      if (current() && await checkOwner(base) && current()) {
        const value = await hostLimit(base)
        if (value !== null && current() && await checkOwner(base)) depth = value
      }
    } catch { /* Keep the labeled example when the host cannot confirm the limit. */ }
    if (live) limit.set(current() ? depth : null)
  }
  void load()
  return (
    <View testID={props.name + "-guide"} class="min-w-0 gap-2 rounded-lg bg-muted p-3">
      <Text class="text-sm leading-5 text-foreground">{guidance.modes()}</Text>
      <Text class="text-sm leading-5 text-foreground">
        {guidance.priority() + " " + text("default_for_new_subagents_falls_back_to_fast_then_chat__41df0ee5")}
      </Text>
      <Text class="text-sm leading-5 text-foreground">{guidance.configure()}</Text>
      <Text class="text-sm leading-5 text-foreground">{guidance.rules()}</Text>
      <Text class="text-sm leading-5 text-foreground">{guidance.depth()}</Text>
      <View accessibilityLiveRegion="polite">
        <If when={limit() === undefined}>
          <Text class="text-sm text-muted-foreground">{text("loading_4927a53b")}</Text>
        </If>
        <If when={limit() === null}>
          <Text testID={props.name + "-example"} class="text-sm leading-5 text-muted-foreground">
            {guidance.unknown() + " " + guidance.example()}
          </Text>
        </If>
        <If when={typeof limit() === "number"}>
          <Text testID={props.name + "-limit"} class="text-sm font-medium leading-5 text-foreground">
            {guidance.limit(limit()!) + (limit() === 0 ? " " + guidance.zero() : limit() === 4 ? " " + guidance.example() : "")}
          </Text>
        </If>
      </View>
    </View>
  )
}

export function SubagentHelp(props: {
  name: string
  label: string
  base: string
  describe: (ref: ViewRef | undefined) => void
}) {
  const expanded = signal(false)
  let button: ViewRef | undefined
  cleanup(() => props.describe(undefined))
  return (
    <View class="min-w-0 gap-1">
      <View
        testID={props.name + "-help"}
        ref={ref => { button = ref }}
        role="button"
        focusable
        accessible
        accessibilityState={{ expanded: expanded() }}
        accessibilityLabel={props.label + " · " + guidance.title()}
        focusVisibleStyle={focusRing()}
        class="min-h-9 flex-row items-center gap-2 rounded-lg px-1 hover:bg-accent"
        onPress={() => { button?.focus(); expanded.set(!expanded()) }}
      >
        <Icon name={expanded() ? "down" : "next"} />
        <Text
          ref={props.describe}
          accessibilityLabel={guidance.modes() + " " + guidance.priority()}
          class="min-w-0 flex-1 text-sm text-muted-foreground"
        >
          {guidance.title()}
        </Text>
      </View>
      <If when={expanded()}>
        <Details name={props.name} base={props.base} close={() => expanded.set(false)} />
      </If>
    </View>
  )
}
