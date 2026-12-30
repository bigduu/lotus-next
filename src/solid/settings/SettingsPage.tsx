import { Bell, Blocks, BookOpen, ChevronRight, ChevronsDownUp, ChevronsUpDown, CalendarClock, ChartNoAxesCombined, Cpu, Database, FileText, Gauge, Globe, Monitor, Network, Plug, RotateCw, Search, Settings2, Share2, ShieldCheck, X } from "@lucide/solid"
import { revealPanel } from "../ui/panelMotion"
import { createEffect, createMemo, createSignal, createUniqueId, For, lazy, Loading, Show, useContext } from "solid-js"
import { Dynamic, type JSX } from "@solidjs/web"
import { ADVANCED_ONLY_SETTINGS_TABS, experienceModeStore } from "@shared/store/experienceModeState"
import { settingsSearchTerms } from "@shared/i18n/settingsSearch"
import { canOpenSettingsTab, settingsScopes, type SettingsTab } from "../shell/settingsSections"
import { createStoreSelector } from "../state/createStoreSelector"
import { isCommandComposing } from "@/lib/commandComposition"
import { SettingsLeaveContext } from "../shell/settingsLeave"
import { ConfirmActionDialog } from "../ui/confirm-action-dialog"
import { createUiText } from "../shell/uiText"
import { focusTask, SettingsTasks, TaskLink, taskTabs, type SettingsTask } from "./SettingsTasks"
import { SettingsGeneral } from "./SettingsGeneral"
import "@/shared/theme/settings.css"

const SettingsProviders = lazy(() => import("./SettingsProviders"), { export: "SettingsProviders" })
const SettingsRetry = lazy(() => import("./retry/SettingsRetry"), { export: "SettingsRetry" })
const SettingsSkills = lazy(() => import("./skills/SettingsSkills"), { export: "SettingsSkills" })
const SettingsMcp = lazy(() => import("./mcp/SettingsMcp"), { export: "SettingsMcp" })
const SettingsModelLimits = lazy(() => import("./model-limits/SettingsModelLimits"), { export: "SettingsModelLimits" })
const SettingsPermissions = lazy(() => import("./permissions/SettingsPermissions"), { export: "SettingsPermissions" })
const SettingsEnv = lazy(() => import("./env/SettingsEnv"), { export: "SettingsEnv" })
const SettingsMasking = lazy(() => import("./masking/SettingsMasking"), { export: "SettingsMasking" })
const SettingsSchedules = lazy(() => import("./schedules/SettingsSchedules"), { export: "SettingsSchedules" })
const SettingsPrompts = lazy(() => import("./prompts/SettingsPrompts"), { export: "SettingsPrompts" })
const SettingsNotifications = lazy(() => import("./notifications/SettingsNotifications"), { export: "SettingsNotifications" })
const SettingsJiandu = lazy(() => import("./jiandu/SettingsJiandu"), { export: "SettingsJiandu" })
const SettingsConfigShare = lazy(() => import("./config-share/SettingsConfigShare"), { export: "SettingsConfigShare" })
const SettingsSystem = lazy(() => import("./system/SettingsSystem"), { export: "SettingsSystem" })
const SettingsPlugins = lazy(() => import("./plugins/SettingsPlugins"), { export: "SettingsPlugins" })
const SettingsMetrics = lazy(() => import("./metrics/SettingsMetrics"), { export: "SettingsMetrics" })
const SettingsClusters = lazy(() => import("./clusters/SettingsClusters"), { export: "SettingsClusters" })

const groups = [
  { label: "settings_group_appearance", tabs: [
    { id: "general", label: "general_835b700e", icon: Settings2 },
    { id: "notifications", label: "notifications_4b6ded8a", icon: Bell },
  ] },
  { label: "settings_group_connections", tabs: [
    { id: "providers", label: "provider_9e218722", icon: Cpu },
    { id: "model-limits", label: "model_limits_05ff605e", icon: Gauge },
    { id: "retry", label: "retry_settings_1a7c4e91", icon: RotateCw },
  ] },
  { label: "settings_group_capabilities", tabs: [
    { id: "mcp", label: "MCP", icon: Plug },
    { id: "plugins", label: "plugins_e806fbbe", icon: Blocks },
    { id: "skills", label: "skills_99aea2f9", icon: BookOpen },
    { id: "prompts", label: "prompts_4b47dbae", icon: FileText },
    { id: "schedules", label: "scheduled_tasks_3c39e9bd", icon: CalendarClock },
  ] },
  { label: "settings_group_tasks", tabs: [
    { id: "jiandu", label: "jiandu_memory_6567932c", icon: Database },
  ] },
  { label: "settings_group_safety", tabs: [
    { id: "permissions", label: "permission_978cbca6", icon: ShieldCheck },
    { id: "masking", label: "keyword_masking_62e701d9", icon: ShieldCheck },
  ] },
  { label: "settings_group_runtime", tabs: [
    { id: "env", label: "environment_variables_ae27b474", icon: Globe },
    { id: "clusters", label: "clusters_5318ca46", icon: Network },
    { id: "system", label: "system_5b50d7c4", icon: Monitor },
  ] },
  { label: "settings_group_data", tabs: [
    { id: "config-share", label: "share_title", icon: Share2 },
    { id: "metrics", label: "metrics_b87e67c7", icon: ChartNoAxesCombined },
  ] },
] as const

type Tab = (typeof groups)[number]["tabs"][number]
const foldedKey = "lotus.settings.folded-groups.v1"
function foldedGroups() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(foldedKey) ?? "[]")
    if (Array.isArray(saved)) return new Set(groups.map((group) => group.label).filter((key) => saved.includes(key)))
  } catch { /* Local preferences are optional. */ }
  return new Set<(typeof groups)[number]["label"]>()
}
const normalize = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, "")

const renderTab: Record<SettingsTab, (owner: boolean, onModelReady: (() => void) | undefined, choose: (tab: SettingsTab) => void, headingId: string) => JSX.Element> = {
  general: (owner, _onModelReady, choose) => <SettingsGeneral ownerAccess={owner} onProviders={() => choose("providers")} />,
  providers: (_owner, onModelReady, choose) => <SettingsProviders onModelReady={onModelReady} onOpenLimits={() => choose("model-limits")} />,
  "model-limits": () => <SettingsModelLimits />,
  retry: () => <SettingsRetry />,
  mcp: (_owner, _onModelReady, _choose, headingId) => <SettingsMcp headingId={headingId} />,
  skills: (_owner, _onModelReady, choose, headingId) => <SettingsSkills headingId={headingId} onMcp={() => choose("mcp")} />,
  permissions: (owner) => <SettingsPermissions ownerAccess={owner} />,
  env: () => <SettingsEnv />,
  masking: () => <SettingsMasking />,
  schedules: () => <SettingsSchedules />,
  prompts: () => <SettingsPrompts />,
  notifications: (owner) => <SettingsNotifications ownerAccess={owner} />,
  jiandu: () => <SettingsJiandu />,
  "config-share": () => <SettingsConfigShare />,
  system: (owner) => <SettingsSystem ownerAccess={owner} />,
  plugins: () => <SettingsPlugins />,
  metrics: () => <SettingsMetrics />,
  clusters: () => <SettingsClusters />,
}

export function SettingsPage(props: {
  ownerAccess: boolean
  tab: SettingsTab
  onTabChange: (tab: SettingsTab) => void
  onModelReady?: () => void
}) {
  const text = createUiText()
  const leave = useContext(SettingsLeaveContext)
  const categoryId = "settings-category"
  const headingId = createUniqueId()
  const advanced = createStoreSelector(experienceModeStore, (state) => state.isAdvanced)
  const label = (tab: Tab) => tab.label === "MCP" ? tab.label : text(tab.label)
  // The web masking page has an owner-only summary in Simple mode. Its editor stays advanced.
  const gated = (tab: Tab) => tab.id !== "masking" && !advanced() && ADVANCED_ONLY_SETTINGS_TABS.has(tab.id)
  const authorized = createMemo(() => groups.map((group) => ({
    label: group.label,
    tabs: Array.from<Tab>(group.tabs).filter((tab) => canOpenSettingsTab(tab.id, props.ownerAccess)),
  })).filter((group) => group.tabs.length > 0))
  const visible = createMemo(() => authorized().map((group) => ({
    ...group, tabs: group.tabs.filter((tab) => !gated(tab) && tab.id !== "model-limits"),
  })).filter((group) => group.tabs.length))
  const [folded, setFolded] = createSignal(foldedGroups())
  const allFolded = () => visible().every((group) => folded().has(group.label))
  const foldLabel = () => text(allFolded() ? "settings_unfold_groups" : "settings_fold_groups")
  const saveFolded = (next: ReturnType<typeof foldedGroups>) => {
    setFolded(next)
    try { localStorage.setItem(foldedKey, JSON.stringify([...next])) } catch { /* Keep the view state. */ }
  }
  const reveal = (id: SettingsTab) => {
    const group = authorized().find((group) => group.tabs.some((tab) => tab.id === id))
    if (!group || !folded().has(group.label)) return
    const next = new Set(folded())
    next.delete(group.label)
    saveFolded(next)
  }
  const tabs = createMemo(() => authorized().flatMap((group) => group.tabs))
  const current = () => tabs().find((entry) => entry.id === props.tab) ?? groups[0].tabs[0]
  const scope = (tab: Tab) => text(`settings_scope_${props.ownerAccess ? settingsScopes[tab.id] : "device"}`)
  // Filtering changes only the navigation. Keep the active editor and any unsaved form mounted.
  const [query, setQuery] = createSignal("")
  const normalized = () => normalize(query())
  const matchesTab = (tab: Tab, group: typeof groups[number]["label"]) => {
    const term = normalized()
    const names = [label(tab), text(group), text(`settings_hint_${tab.id}`), tab.id]
    if (tab.id === "general") names.push(text("accent_color"), text("bubble_colors"),
      text("chat_draft_completion"), text("experience_mode_94057abe"))
    if (tab.id === "providers" || tab.id === "model-limits") names.push(text("provider_flow_catalog"))
    if (tab.id === "providers") names.push(text("default_model_1e2933c6"))
    if (tab.id === "clusters") names.push(text("pairing_title"), text("pairing_link"), text("pairing_search"), text("pairing_advertise"))
    return names.some((name) => normalize(name).includes(term))
      || settingsSearchTerms[tab.id].some((word) => normalize(word).includes(term))
  }
  // System is shared with guests, but its context controls require an owner in Advanced mode.
  const contextMatch = (tab: Tab) => tab.id === "system" && props.ownerAccess && !!normalized()
    && settingsSearchTerms.advancedSystem.some((word) => normalize(word).includes(normalized()))
  const needsAdvanced = (tab: Tab) => gated(tab) || (!advanced() && contextMatch(tab) && !matchesTab(tab, "settings_group_runtime"))
  const action = (tab: Tab) => needsAdvanced(tab) ? text("settings_reveal_advanced", { section: label(tab) }) : label(tab)
  const matches = createMemo(() => {
    if (!normalized()) return visible()
    return authorized().map((group) => ({
      ...group,
      tabs: group.tabs.filter((tab) => matchesTab(tab, group.label) || contextMatch(tab)),
    })).filter((group) => group.tabs.length)
  })
  let search!: HTMLInputElement
  let navigation!: HTMLElement
  let content!: HTMLDivElement
  const clear = () => {
    setQuery("")
    search.focus({ preventScroll: true })
  }
  // Keep task jumps local to this page. Lazy editors can mount after the category changes.
  let destination: SettingsTask | undefined
  const tasks = {
    advanced,
    destination: () => destination,
    open: (task: SettingsTask) => choose(taskTabs[task], undefined, task),
    arrive: (task: SettingsTask, node: HTMLElement) => {
      if (destination !== task) return
      requestAnimationFrame(() => {
        if (destination !== task || !node.isConnected || current().id !== taskTabs[task]) return
        destination = undefined
        focusTask(node)
      })
    },
  }
  const choose = (value: string, picker?: HTMLSelectElement, task?: SettingsTask) => {
    const next = tabs().find((tab) => tab.id === value)
    if (!next) return
    if (next.id !== current().id && leave?.defer(() => activate(next, task))) {
      if (picker) picker.value = current().id
      return
    }
    activate(next, task)
  }
  // Scroll only the restored navigation list. The editor owns focus and its own scroll position.
  const revealSelection = (id: SettingsTab) => requestAnimationFrame(() => {
    if (current().id !== id || normalized() || !navigation?.isConnected || !navigation.clientHeight) return
    const item = navigation.querySelector<HTMLElement>('.settings-nav-item[aria-current="page"]')
    if (!item) return
    const viewport = navigation.getBoundingClientRect()
    const bounds = item.getBoundingClientRect()
    if (bounds.top < viewport.top) navigation.scrollTop += bounds.top - viewport.top
    else if (bounds.bottom > viewport.bottom) navigation.scrollTop += bounds.bottom - viewport.bottom
  })
  const activate = (next: Tab, task?: SettingsTask) => {
    destination = task
    const filtered = Boolean(query()) || gated(next)
    if (needsAdvanced(next)) experienceModeStore.getState().setMode("advanced")
    reveal(next.id)
    // Re-selecting the current search result restores the list without changing the tab.
    if (filtered && current().id === next.id) revealSelection(next.id)
    setQuery("")
    props.onTabChange(next.id)
    if (filtered && !task) requestAnimationFrame(() => {
      if (content.isConnected && current().id === next.id && !query()) {
        content.scrollTop = 0
        content.querySelector<HTMLElement>(".settings-title")?.focus({ preventScroll: true })
      }
    })
  }
  createEffect(() => current().id, (id) => {
    if (destination && taskTabs[destination] !== id) destination = undefined
    content.scrollTop = 0
    reveal(id)
    revealSelection(id)
    return revealPanel(content.querySelector<HTMLElement>(".settings-panel"), "rise")
  })

  return (
    <div class="settings-layout" onFocusIn={(event) => {
      // Discarding a provider draft restores the page heading. Other focus moves supersede the jump.
      if (event.target.id === headingId) return
      // Retrying the System configuration continues the pending task.
      if ((destination === "images" || destination === "dream")
        && current().id === "system" && event.target.closest("[data-settings-task-recovery]")) return
      destination = undefined
    }}>
      <Show when={leave?.pending()}>
        <ConfirmActionDialog open showCloseButton={false} title={text(current().id === "masking" ? "mask_discard" : "provider_discard_title")}
          description={text(current().id === "masking" ? "mask_discard_hint" : "provider_discard_hint")} cancelLabel={text("continue_editing_fd4b9e3b")}
          confirmLabel={text("provider_discard_confirm")} onCloseAutoFocus={(event) => event.preventDefault()}
          onClose={() => leave?.stay()} onConfirm={() => leave?.discard()} />
      </Show>
      <div class="settings-navigation" data-filtering={normalized() ? "" : undefined}>
        <div class="settings-search">
          <Search aria-hidden="true" class="size-4 shrink-0" />
          <input ref={(node) => { search = node }} value={query()} aria-label={text("settings_search")}
            placeholder={text("settings_search")} onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.defaultPrevented || isCommandComposing(event)) return
              if (event.key === "Escape" && query()) {
                event.preventDefault()
                event.stopPropagation()
                clear()
              } else if (event.key === "Enter" && normalized()) {
                event.preventDefault()
                const first = matches()[0]?.tabs[0]
                if (first && needsAdvanced(first)) search.closest(".settings-navigation")?.querySelector<HTMLButtonElement>(".settings-nav-item")?.focus()
                else if (first) choose(first.id)
              }
            }} />
          <Show when={query()} fallback={
            <button type="button" class="hidden size-7 shrink-0 items-center justify-center rounded-md hover:bg-accent md:flex"
              title={foldLabel()} aria-label={foldLabel()}
              onClick={() => saveFolded(allFolded() ? new Set() : new Set(visible().map((group) => group.label)))}>
              <Show when={allFolded()} fallback={<ChevronsDownUp aria-hidden="true" class="size-4" />}>
                <ChevronsUpDown aria-hidden="true" class="size-4" />
              </Show>
            </button>
          }>
            <button type="button" class="flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-accent"
              aria-label={text("clear_search_b6f00afa")} onClick={clear}><X class="size-4" aria-hidden="true" /></button>
          </Show>
        </div>
        <div class="settings-mobile-nav">
          <label for={categoryId} class="sr-only">{text("system_settings_68ea5dd4")}</label>
          <select id={categoryId} value={current().id} onChange={(event) => choose(event.currentTarget.value, event.currentTarget)} class="settings-select">
            <Show when={gated(current()) || current().id === "model-limits"}><option value={current().id} disabled hidden>{label(current())}</option></Show>
            <For each={visible()}>{(group) => <optgroup label={text(group.label)}>
              <For each={group.tabs}>{(tab) => <option value={tab.id}>{label(tab)}</option>}</For>
            </optgroup>}</For>
          </select>
        </div>
        <nav ref={(node) => { navigation = node }} aria-label={text("system_settings_68ea5dd4")} class="settings-nav">
          <Show when={!matches().length}><p role="status" class="p-3 text-sm text-muted-foreground">{text("no_matching_options_e4a57cc0")}</p></Show>
          <For each={matches()}>{(group) => <details open={!!normalized() || !folded().has(group.label)} class="settings-nav-group">
            <summary onClick={(event) => {
              if (normalized()) return
              event.preventDefault()
              const next = new Set(folded())
              if (next.has(group.label)) next.delete(group.label)
              else next.add(group.label)
              saveFolded(next)
            }}>
              <h3 class="settings-nav-heading">
                {text(group.label)}<ChevronRight class="size-4 shrink-0" aria-hidden="true" />
              </h3>
            </summary>
            <div class="settings-nav-links">
              <For each={group.tabs}>{(tab) => (
                <button type="button" aria-current={(current().id === "model-limits" && !normalized() ? "providers" : current().id) === tab.id ? "page" : undefined} class="settings-nav-item"
                  aria-label={action(tab)} aria-describedby={normalized() ? headingId + "-" + tab.id : undefined}
                  onClick={() => choose(tab.id)}>
                  <Dynamic component={tab.icon} class="size-4 shrink-0" aria-hidden="true" />
                  <span class="min-w-0 [overflow-wrap:anywhere]">{action(tab)}
                    <Show when={normalized()}><span class="block text-xs text-muted-foreground" id={headingId + "-" + tab.id}>{scope(tab)}</span></Show>
                  </span>
                </button>
              )}</For>
            </div>
          </details>}</For>
        </nav>
      </div>
      <div class="settings-scroll" ref={(node) => { content = node }}>
        <SettingsTasks value={props.ownerAccess ? tasks : null}>
          <Show when={current()} keyed>{(tab) => <div role="region" aria-labelledby={headingId} class={`settings-panel${tab.id === "model-limits" || tab.id === "metrics" ? " settings-panel-wide" : ""}`}>
            <Show when={(tab.id !== "mcp" && tab.id !== "skills") || gated(tab)}><div class="settings-panel-heading">
              <Show when={tab.id === "model-limits"}>
                <button class="mb-3 flex min-h-8 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
                  type="button" onClick={() => choose("providers")}>
                  <ChevronRight class="size-4 rotate-180" />{text("provider_9e218722")}
                </button>
              </Show>
              <h2 ref={(node) => { if (tab.id === "jiandu") tasks.arrive("memory", node) }} id={headingId} tabindex={-1} class="settings-title">{label(tab)}</h2>
              <p class="settings-panel-hint">{tab.id === "system" && !props.ownerAccess ? text("settings_scope_device") : text(`settings_hint_${tab.id}`)}</p>
              <Show when={tab.id === "permissions"}><TaskLink task="access" /></Show>
            </div></Show>
            <Show when={!gated(tab)} fallback={
              <button type="button" class="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
                onClick={() => choose(tab.id)}>{action(tab)}</button>
            }>
              <Loading fallback={<p role="status">{text("loading_4927a53b")}</p>}>
                {renderTab[tab.id](props.ownerAccess, props.onModelReady, choose, headingId)}
              </Loading>
            </Show>
          </div>}</Show>
        </SettingsTasks>
      </div>
    </div>
  )
}
