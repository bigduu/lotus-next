import { Card, focusRing, hint, Icon, Segments, SelectField, SettingRow, TextField, Toggle } from "../lotus-kit"
import type { DesktopUpdates } from "./DesktopUpdates"
import { UpdateCard } from "./UpdateCard"
import { isBamboo } from "./Product"
import { cleanup } from "nsh"
import type { MetricsSummary } from "../../src/services/metrics/types"
import { request } from "./BambooSession"
import { colorScheme, signal, Text, View, token, windowSize } from "nsh"
import {
  APP_LOCALE_NATIVE_NAMES,
  SUPPORTED_APP_LOCALES,
  isSupportedAppLocale,
} from "../../src/shared/i18n/localeOptions"
import { GLOBAL_ACCENT_PRESETS } from "../../src/shared/theme/accentPalette"
import { isHexColor, USER_MESSAGE_COLOR_PRESETS } from "../../src/shared/theme/userMessageColors"
import { text, localize as l } from "./preferences"
import type { Conversation } from "./conversation"
import type { SettingsTab } from "../../src/solid/shell/settingsSections"

const narrow = () => windowSize().width < 560 || (windowSize().width >= 768 && windowSize().width < 870)

type Swatch = { id: string; label: string; color: string; pick: () => void }
function Colors(props: { id: string; options: Swatch[]; value: string; custom: string; onColor: (v: string) => void }) {
  const custom = signal(props.custom)
  return (
    <View class="gap-1.5 pt-4 pb-5">
      <View class={narrow() ? "gap-2" : "flex-row justify-between items-center gap-2"}>
        <View class="flex-row items-center gap-2.5">
          <Icon name={props.id === "accent" ? "palette" : "chat"} />
          <Text class="text-sm font-medium text-foreground">
            {text(props.id === "accent" ? "accent_color" : "bubble_colors")}
          </Text>
        </View>
        <View role="radiogroup" class="flex-row flex-wrap items-center gap-1">
          <Each of={props.options} key={(o) => o.id}>
            {(o) => (
              <View
                testID={props.id + "-" + o().id}
                focusVisibleStyle={focusRing()}
                tooltip={hint(o().label)}
                role="radio"
                accessible
                focusable
                accessibilityLabel={o().label}
                accessibilityState={{ checked: o().id === props.value }}
                class="size-[34px] items-center justify-center rounded-full hover:bg-accent"
                onPress={() => o().pick()}
                style={{ borderWidth: 2, borderColor: o().id === props.value ? token("foreground") : "transparent" }}
              >
                <View
                  style={{
                    backgroundColor: o().color,
                    borderWidth: 1,
                    borderColor: "#80808040",
                    backgroundImage:
                      o().id === "custom"
                        ? "linear-gradient(130deg,#fc6770,#9964f3,#3e8cff,#32ae86,#ebb439)"
                        : undefined,
                  }}
                  class="size-[22px] items-center justify-center rounded-full"
                >
                  <If when={o().id === "custom"}>
                    <View class="size-[18px] rounded-full" style={{ backgroundColor: o().color }} />
                  </If>
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>
      <Text class="pl-[26px] text-sm text-muted-foreground">
        {props.options.find((o) => o.id === props.value)?.label}
      </Text>
      <If when={props.value === "custom"}>
        <View class="flex-row items-center gap-3 pl-[26px]">
          <View class="size-6 rounded-full border border-border" style={{ backgroundColor: props.custom }} />
          <TextField
            testID={props.id + "-hex"}
            value={custom()}
            variant="compact"
            class="w-32 px-2"
            accessibilityLabel={text(props.id === "accent" ? "accent_custom_color" : "bubble_custom_color")}
            placeholder="#rrggbb"
            onChange={({ value }) => {
              custom.set(value)
              if (isHexColor(value)) props.onColor(value)
            }}
            onBlur={() => custom.set(props.custom)}
          />
          <If when={!isHexColor(custom())}>
            <Text class="text-xs text-destructive">#RRGGBB</Text>
          </If>
        </View>
      </If>
    </View>
  )
}
const counters = [
  ["total_sessions", "total_sessions_ef3cbace"],
  ["active_sessions", "active_dc9591e5"],
  ["completed_sessions", "completed_f28461bb"],
  ["total_tool_calls", "tool_calls_a8ca3c13"],
  ["error_sessions", "errors_01ad2bc5"],
  ["total_tokens_saved", "tokens_saved_2bc165cb"],
] as const
function Statistics(props: { base: string }) {
  const stats = signal<MetricsSummary | null>(null),
    failed = signal(false)
  let gone = false
  cleanup(() => {
    gone = true
  })
  void request(props.base + "/api/v1/metrics/summary")
    .then((r) => r.json())
    .then((value) => {
      if (!gone) stats.set(value)
    })
    .catch(() => {
      if (!gone) failed.set(true)
    })
  return (
    <View class="flex-row flex-wrap gap-3 pb-4">
      <If
        when={!!stats()}
        else={
          <Text class="text-sm text-muted-foreground">
            {failed()
              ? l(
                  "暂时无法获取用量统计",
                  "Usage data is temporarily unavailable.",
                  "暫時無法取得用量統計",
                  "現在、使用状況を取得できません。",
                  "Les statistiques d’utilisation sont temporairement indisponibles.",
                  "उपयोग के आँकड़े अभी उपलब्ध नहीं हैं।",
                )
              : text("loading_4927a53b")}
          </Text>
        }
      >
        <Each of={counters} key={(pair) => pair[0]}>
          {(pair) => (
            <View class="min-w-24 grow gap-1 rounded-xl bg-card p-3">
              <Text class="text-lg font-semibold text-foreground">{stats()?.[pair()[0]] ?? "—"}</Text>
              <Text class="text-xs text-muted-foreground">{text(pair()[1])}</Text>
            </View>
          )}
        </Each>
      </If>
    </View>
  )
}
export function GeneralSettings(props: {
  chat: Conversation
  choose: (tab: SettingsTab) => void
  owner: boolean
  updates?: DesktopUpdates
}) {
  const c = props.chat,
    { prefs, change } = c.preferences,
    statistics = signal(false)
  const accents = () => [
    ...GLOBAL_ACCENT_PRESETS.map((p) => ({
      id: p.id,
      label: text(`accent_${p.id}`),
      color: p[colorScheme()].primary,
      pick: () => change({ accent: p.id }),
    })),
    {
      id: "custom",
      label: text("accent_custom"),
      color: prefs().customAccent,
      pick: () => change({ accent: "custom" }),
    },
  ]
  const bubbles = () => [
    ...USER_MESSAGE_COLOR_PRESETS.map((p) => ({
      id: p.id,
      label: text(`bubble_${p.id}`),
      color: p[colorScheme()],
      pick: () => change({ bubble: p.id }),
    })),
    {
      id: "custom",
      label: text("bubble_custom"),
      color: prefs().customBubble,
      pick: () => change({ bubble: "custom" }),
    },
  ]
  return (
    <View class="gap-5">
      <If when={!!props.updates}>
        <UpdateCard updates={props.updates!} />
      </If>
      <Card horizontal padding={6}>
        <SettingRow icon="language" title={text("language_label")} stacked={narrow()}>
          <SelectField
            id="language"
            label={text("language_label")}
            value={prefs().locale}
            width={narrow() ? undefined : 256}
            options={SUPPORTED_APP_LOCALES.map((value) => ({ value, label: APP_LOCALE_NATIVE_NAMES[value] }))}
            onChange={(locale) => {
              if (isSupportedAppLocale(locale)) change({ locale })
            }}
          />
        </SettingRow>
        <SettingRow
          icon="keyboard"
          divider
          title={text("chat_draft_completion")}
          note={text("chat_draft_completion_hint")}
        >
          <Toggle
            compact
            id="draft-completion"
            label={text("chat_draft_completion")}
            value={prefs().completion}
            change={(completion) => change({ completion })}
          />
        </SettingRow>
      </Card>
      <Card horizontal padding={6}>
        <SettingRow icon="sun" title={text("appearance_86a63f23")} stacked={narrow()}>
          <Segments
            compact={narrow()}
            id="appearance"
            value={c.appearance()}
            options={[
              { value: "light", label: text("light_aa0819df"), icon: "sun" },
              { value: "dark", label: text("dark_a6b75d06"), icon: "moon" },
              { value: "system", label: text("system_217cfe7d"), icon: "monitor" },
            ]}
            change={(v) => {
              if (v === "light" || v === "dark" || v === "system") c.theme(v)
            }}
          />
        </SettingRow>
        <View class="border-t border-border">
          <Colors
            id="accent"
            value={prefs().accent}
            options={accents()}
            custom={prefs().customAccent}
            onColor={(customAccent) => change({ customAccent })}
          />
        </View>
        <View class="border-t border-border">
          <Colors
            id="bubble"
            value={prefs().bubble}
            options={bubbles()}
            custom={prefs().customBubble}
            onColor={(customBubble) => change({ customBubble })}
          />
        </View>
      </Card>
      <Card horizontal padding={6}>
        <SettingRow
          icon="gauge"
          title={text("experience_mode_94057abe")}
          note={text("simple_mode_hides_advanced_settings_such_as_skills_envi_23e359c3")}
          stacked={narrow()}
        >
          <Segments
            compact={narrow()}
            id="mode"
            value={prefs().advanced ? "advanced" : "simple"}
            options={[
              { value: "simple", label: text("simple_aa55960e") },
              { value: "advanced", label: text("advanced_d6e61888") },
            ]}
            change={(v) => change({ advanced: v === "advanced" })}
          />
        </SettingRow>
        <If when={props.owner}>
          <SettingRow divider icon="monitor" title={text("default_model_1e2933c6")}>
            <View
              role="button"
              accessible
              focusable
              testID="configure-model"
              onPress={() => props.choose("providers")}
              class="h-8 flex-row items-center gap-2 rounded-lg px-3 hover:bg-accent"
            >
              <Text class="text-sm text-foreground">{text("config_148d195e")}</Text>
              <Icon name="next" size={14} />
            </View>
          </SettingRow>
        </If>
      </Card>
      <If when={props.owner}>
        <Card horizontal padding={6}>
          <View
            role="button"
            accessible
            focusable
            testID="usage-summary"
            accessibilityState={{ expanded: statistics() }}
            class="h-14 flex-row items-center gap-2.5"
            onPress={() => statistics.set(!statistics())}
          >
            <Icon name="chart" />
            <Text class="flex-1 text-sm font-medium text-foreground">{text("usage_statistics_3ce933a3")}</Text>
            <Icon name={statistics() ? "down" : "next"} />
          </View>
          <If when={statistics()}>
            <Statistics base={c.base()} />
          </If>
        </Card>
      </If>
      <View class="gap-2 px-2">
        <Text class="text-sm text-muted-foreground">{text("about_52d25a9e")}</Text>
        <Text class="text-sm font-medium text-foreground">{isBamboo() ? "Bamboo" : "Bodhi · Lotus Native"}</Text>
      </View>
    </View>
  )
}
