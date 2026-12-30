import { Floating, focusRing, hint, Icon, TextField } from "../lotus-kit"
import {
  cleanup,
  effect,
  keymap,
  Scroll,
  Text,
  View,
  batch,
  computed,
  signal,
  token,
  windowSize,
  type InputRef,
  type ViewRef,
} from "nsh"
import {
  modelPickerState,
  effortLabels,
  effortAccents,
  type ModelPickerProps,
  type PickerSelection,
} from "./modelEffort"
import { t } from "nsh/i18n"
import { EffortSlider } from "./EffortSlider"

type Page = "effort" | "models" | "levels"
const description = (level: PickerSelection) => t(`effort_hint_${level}`)

export function ModelEffortPicker(props: ModelPickerProps & { repairFor?: string }) {
  const state = modelPickerState(props)
  const open = signal(false)
  const page = signal<Page>("effort")
  const query = signal("")
  const preview = signal<number | null>(null)
  const available = signal(140)
  const rows = computed(() => state.filter(query()))
  const displayedIndex = () => (state.effortDisabled() ? state.index() : (preview() ?? state.index()))
  const displayed = () => state.efforts()[displayedIndex()] ?? state.selected()
  const currentLabel = () =>
    state.unconfirmed() ? t("unconfirmed_c098e854") : t(effortLabels[state.selected()])
  const displayLabel = () => (state.unconfirmed() ? currentLabel() : t(effortLabels[displayed()]))
  const model = () => (!props.repairFor && props.model) || t("select_a_model_1afed6a8")
  const shortName = () => model().split("/").pop() || model()
  const selected = () => model() + " · " + currentLabel()
  // Native inputs consume caret keys before onKeyDown. Scope these bindings
  // to the focused search field and let the IME own them during composition.
  let unbind: (() => void) | undefined
  let searchFocused = false
  const release = () => {
    unbind?.()
    unbind = undefined
  }
  cleanup(release)
  function watchSearch(composing = false) {
    release()
    if (searchFocused && !composing)
      unbind = keymap.bind(
        {
          up: () => moveFocus("ArrowUp"),
          down: () => moveFocus("ArrowDown"),
        },
        { when: "always", forFocus: true },
      )
  }
  const levels: ViewRef[] = []
  const models = new Map<string, ViewRef>()
  let search: InputRef | undefined
  let modelButton: ViewRef | undefined
  let trigger: ViewRef | undefined
  let slider: ViewRef | undefined
  const changePage = (next: Page) =>
    batch(() => {
      release()
      searchFocused = false
      models.clear()
      levels.length = 0
      query.set("")
      preview.set(null)
      page.set(next)
    })
  let repairTarget: string | undefined
  const changeOpen = (next: boolean) => {
    if (next && state.triggerDisabled()) return
    batch(() => {
      repairTarget = next ? props.repairFor : undefined
      if (repairTarget && !state.unavailableModels()) changePage("models")
      open.set(next)
      if (!next) changePage("effort")
    })
  }
  effect(() => {
    if (open() && props.repairFor !== repairTarget) changeOpen(false)
  })
  const commit = (index: number) => {
    preview.set(null)
    state.commitEffort(index)
  }
  // Reserve padding and border, the back row and (on the model page) the search field.
  const listHeight = () =>
    Math.max(1, Math.min(page() === "models" ? 240 : 320, available() - 18 - 36 - (page() === "models" ? 40 : 0)))
  const modelKey = (provider: string, name: string) => JSON.stringify([provider, name])
  function moveFocus(key: string, from?: ViewRef) {
    if (key !== "ArrowDown" && key !== "ArrowUp") return
    const items =
      page() === "levels"
        ? levels
        : rows().flatMap((group) => group.models.map((name) => models.get(modelKey(group.provider, name))))
    const index = from ? items.indexOf(from) : -1
    const next = key === "ArrowDown" ? index + 1 : index === -1 ? items.length - 1 : index - 1
    if (next < 0 && page() === "models") search?.focus()
    else {
      items[next]?.focus()
      items[next]?.reveal({ vertical: "nearest", animated: false })
    }
  }
  return (
    <Floating
      open={open()}
      onOpenChange={changeOpen}
      placement={props.menuPlacement === "down" ? "bottom" : "top"}
      align={props.menuAlign === "left" ? "start" : "end"}
      width={256}
      padding={8}
      onRoom={(height) => available.set(height)}
      trigger={
        <View
          ref={(node) => {
            trigger = node
          }}
          testID="model-effort-picker"
          role="button"
          focusable
          accessibilityLabel={t("model_and_reasoning_effort") + " · " + selected()}
          accessibilityDescription={state.providerLabel()}
          tooltip={hint(selected(), open())}
          disabled={state.triggerDisabled()}
          class="h-8 min-w-0 shrink flex-row items-center gap-1 rounded-md px-1 hover:bg-accent disabled:opacity-50"
          style={{ maxWidth: Math.min(200, windowSize().width * 0.45) }}
        >
          <Text
            class="min-w-0 shrink truncate text-muted-foreground"
            style={{ fontSize: Math.min(14, Math.max(12, windowSize().width * 0.031)) }}
          >
            {shortName()}
          </Text>
          <Text class="shrink-0 truncate text-xs text-muted-foreground">{currentLabel()}</Text>
          <Icon name="down" size={12} />
        </View>
      }
    >
      <If when={open()}>
        <If
          when={page() === "effort"}
          else={
            <View class="gap-2">
              <View class="h-7 flex-row items-center gap-1">
                <View
                  testID="picker-back"
                  role="button"
                  focusable
                  accessibilityLabel={t("back_2d1d8c1e")}
                  onPress={() => changePage("effort")}
                  class="size-7 items-center justify-center rounded-full hover:bg-accent"
                >
                  <Icon name="back" />
                </View>
                <Text class="text-sm text-muted-foreground">
                  {page() === "models" ? t("select_a_model_1afed6a8") : t("reasoning_level_c8c14507")}
                </Text>
              </View>
              <If
                when={page() === "models"}
                else={
                  <Scroll testID="effort-list" style={{ maxHeight: listHeight() }}>
                    <Each of={state.efforts()} key={(level) => level}>
                      {(level, i) => (
                        <View
                          testID={"effort-option-" + level()}
                          ref={(node) => {
                            levels[i()] = node
                          }}
                          focusable
                          role="button"
                          accessibilityLabel={t(effortLabels[level()])}
                          accessibilityDescription={description(level())}
                          accessibilityState={{
                            selected: !state.unconfirmed() && state.selected() === level(),
                            disabled: state.effortDisabled(),
                          }}
                          captureKeys={["up", "down"]}
                          onKeyDown={(e) => moveFocus(e.key, levels[i()])}
                          onLayout={() => {
                            if (i() === state.index()) {
                              levels[i()]?.focus()
                              levels[i()]?.reveal({ vertical: "nearest", animated: false })
                            }
                          }}
                          onPress={() => {
                            if (!state.effortDisabled()) {
                              commit(i())
                              changePage("effort")
                            }
                          }}
                          class="min-h-11 flex-row items-center gap-2 rounded-lg px-2 py-1 hover:bg-accent focus:bg-accent"
                          classList={{ "bg-accent": !state.unconfirmed() && state.selected() === level() }}
                        >
                          <View class="min-w-0 flex-1">
                            <Text class="text-sm font-medium text-foreground">{t(effortLabels[level()])}</Text>
                            <Text class="text-xs text-muted-foreground">{description(level())}</Text>
                          </View>
                          <If when={!state.unconfirmed() && state.selected() === level()}>
                            <Icon name="check" />
                          </If>
                        </View>
                      )}
                    </Each>
                  </Scroll>
                }
              >
                <View
                  focusWithinStyle={focusRing()}
                  class="h-8 flex-row items-center gap-2 rounded-[10px] border border-input px-2"
                >
                  <Icon name="search" size={14} />
                  <TextField
                    ref={(node) => {
                      search = node
                    }}
                    autoFocus
                    testID="model-search"
                    accessibilityLabel={t("search_models_93a8734c")}
                    placeholder={t("search_models_8ec7b052")}
                    variant="plain"
                    class="min-w-0 flex-1 text-xs"
                    value={query()}
                    onChange={(e) => query.set(e.value)}
                    onFocus={() => {
                      searchFocused = true
                      watchSearch()
                    }}
                    onBlur={() => {
                      searchFocused = false
                      release()
                    }}
                    onCompositionChange={(e) => watchSearch(e.composing)}
                  />
                  <If when={Boolean(query())}>
                    <View
                      role="button"
                      focusable
                      accessibilityLabel={t("clear_model_search_ff2b5895")}
                      onPress={() => {
                        query.set("")
                        search?.focus()
                      }}
                      class="size-6 items-center justify-center"
                    >
                      <Icon name="clear" size={14} />
                    </View>
                  </If>
                </View>
                <Scroll
                  accessibilityLabel={t("model_list_ea4bf042")}
                  testID="model-list"
                  style={{ maxHeight: listHeight() }}
                >
                  <If when={!rows().length}>
                    <Text class="px-3 py-6 text-center text-xs text-muted-foreground">
                      {t("no_matching_models_4b5e0ae1")}
                    </Text>
                  </If>
                  <Each of={rows()} key={(g) => g.provider}>
                    {(group) => (
                      <View>
                        <Text class="truncate px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">
                          {group().label}
                        </Text>
                        <Each of={group().models} key={(name) => name}>
                          {(name) => (
                            <View
                              role="button"
                              focusable
                              ref={(node) => {
                                models.set(modelKey(group().provider, name()), node)
                              }}
                              captureKeys={["up", "down"]}
                              onKeyDown={(e) => moveFocus(e.key, models.get(modelKey(group().provider, name())))}
                              accessibilityLabel={name()}
                              accessibilityDescription={group().label}
                              accessibilityState={{
                                selected: props.modelProvider === group().provider && props.model === name(),
                              }}
                              disabled={state.unavailableModels()}
                              testID={"model-option-" + group().provider + "-" + name()}
                              class="w-full flex-row items-center gap-2 rounded-xl px-3 py-2 hover:bg-accent focus:bg-accent disabled:opacity-50"
                              onPress={() => {
                                if (state.chooseModel(group().provider, name())) {
                                  changeOpen(false)
                                  trigger?.focus()
                                }
                              }}
                            >
                              <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{name()}</Text>
                              <If when={props.modelProvider === group().provider && props.model === name()}>
                                <Icon name="check" />
                              </If>
                            </View>
                          )}
                        </Each>
                      </View>
                    )}
                  </Each>
                </Scroll>
              </If>
            </View>
          }
        >
          <View class="gap-1">
            <View class="min-h-8 flex-row items-center gap-2" accessibilityLiveRegion="polite">
              <View class="flex-row items-center gap-1">
                <If when={!state.unconfirmed() && displayed() === "ultra"}>
                  <Icon name="ultra" color={token("foreground")} />
                </If>
                <Text testID="effort-label" class="text-xs font-semibold text-foreground">
                  {displayLabel()}
                </Text>
              </View>
              <If when={!state.unconfirmed()}>
                <Text class="min-w-0 flex-1 text-xs text-muted-foreground">{description(displayed())}</Text>
              </If>
            </View>
            <EffortSlider
              value={displayedIndex()}
              last={state.efforts().length - 1}
              sliderRef={(ref) => {
                slider = ref
              }}
              label={t("reasoning_level_c8c14507")}
              description={state.unconfirmed() ? undefined : description(displayed())}
              valueLabel={displayLabel()}
              accent={effortAccents[displayed()] ?? token("muted-foreground")}
              ultra={displayed() === "ultra"}
              disabled={state.effortDisabled()}
              onPreview={(value) => preview.set(value)}
              onCommit={commit}
            />
            <View class="flex-row items-center gap-1">
              <View
                ref={(node) => {
                  modelButton = node
                }}
                role="button"
                focusable
                testID="model-picker-model"
                accessibilityLabel={model()}
                disabled={state.unavailableModels()}
                onLayout={() => {
                  if (state.effortDisabled() && !state.unavailableModels()) modelButton?.focus()
                }}
                class="h-8 min-w-0 flex-1 flex-row items-center gap-0.5 rounded-md px-1 hover:bg-accent disabled:opacity-50"
                onPress={() => {
                  if (!state.unavailableModels()) changePage("models")
                }}
              >
                <View class="min-w-0 shrink">
                  <Text class="truncate text-xs text-muted-foreground">{model()}</Text>
                  <If when={Boolean(props.model && state.providerLabel())}>
                    <Text class="truncate text-[10px] text-muted-foreground">{state.providerLabel()}</Text>
                  </If>
                </View>
                <Icon name="next" size={12} />
              </View>
              <View
                role="button"
                focusable
                accessibilityLabel={t("restore_auto_reasoning")}
                disabled={state.effortDisabled() || state.selected() === "auto"}
                onPress={() => {
                  slider?.focus()
                  commit(0)
                }}
                class="h-8 flex-row items-center gap-1 rounded-md px-1 hover:bg-accent disabled:opacity-40"
              >
                <Icon name="reset" size={14} />
                <Text class="text-xs text-muted-foreground">{t("auto_7eb336e4")}</Text>
              </View>
              <View
                role="button"
                testID="effort-levels"
                focusable
                accessibilityLabel={t("effort_levels")}
                onPress={() => changePage("levels")}
                class="h-8 flex-row items-center rounded-md px-1 hover:bg-accent"
              >
                <Text class="text-xs font-medium text-foreground">{t("effort_levels")}</Text>
                <Icon name="next" size={12} />
              </View>
            </View>
          </View>
        </If>
      </If>
    </Floating>
  )
}
