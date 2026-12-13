import {
  ArrowLeft, BarChart3, BookOpen, Bug, Clock, Code, FileSearch, FileText, GitCompare, HelpCircle,
  History, LayoutGrid, Lightbulb, Loader2, MessageSquare, Network, Pin, Plus, Search, SquarePen, Wrench, X,
} from "@lucide/solid"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { Dynamic } from "@solidjs/web"
import { uiText } from "@shared/i18n/text"
import type { ChatItem } from "@shared/types/chatMessages"
import { surfaceMotion } from "@shared/theme/motion"
import { CATEGORY_LABELS, CATEGORY_ORDER, setPendingTemplatePrompt, TASK_TEMPLATES, type TaskTemplate } from "@/lib/taskTemplates"
import { cn } from "@/lib/utils"
import { createUiLocale } from "../../shell/uiText"
import { BrandMark } from "../../ui/brand-mark"
import { isCommandComposing } from "@/lib/commandComposition"
import { ConfirmActionDialog } from "../../ui/confirm-action-dialog"
import { TaskSuggestion, createSuggestionPreference } from "./TaskSuggestion"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import "./home.css"

const cardInteraction = "button-interaction outline-none focus-visible:ring-2"
const icons: Record<string, typeof Plus> = {
  plus: Plus, code: Code, wrench: Wrench, gitCompare: GitCompare, bug: Bug, helpCircle: HelpCircle,
  barChart: BarChart3, network: Network, fileSearch: FileSearch, fileText: FileText, bookOpen: BookOpen,
  clock: Clock, search: Search,
}

function relativeTime(timestamp: string | number | undefined, locale: string, text: typeof uiText) {
  if (!timestamp) return ""
  const ms = typeof timestamp === "number" ? timestamp : Date.parse(timestamp)
  if (!Number.isFinite(ms)) return ""
  const elapsed = Date.now() - ms
  if (elapsed < 60_000) return text("just_now_de6785d9")
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "always" })
  if (elapsed < 3_600_000) return format.format(-Math.floor(elapsed / 60_000), "minute")
  if (elapsed < 86_400_000) return format.format(-Math.floor(elapsed / 3_600_000), "hour")
  return format.format(-Math.floor(elapsed / 86_400_000), "day")
}

function SessionShortcut(props: {
  chat: ChatItem
  locale: string
  text: typeof uiText
  onOpen: () => void
}) {
  return <button type="button" title={props.chat.title} onClick={props.onOpen}
    class={cn(cardInteraction, "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-accent")}>
    <Switch fallback={<MessageSquare class="size-3.5 shrink-0 text-muted-foreground" />}>
      <Match when={props.chat.isRunning}><Loader2 class="size-3.5 shrink-0 animate-spin text-primary" /></Match>
      <Match when={props.chat.pinned}><Pin class="size-3.5 shrink-0 text-muted-foreground" /></Match>
    </Switch>
    <span class="min-w-0 flex-1 truncate">{props.chat.title || props.text("new_session_c57c30bc")}</span>
    <span class="shrink-0 text-[11px] text-muted-foreground">
      {relativeTime(props.chat.lastActivityAt ?? props.chat.updatedAt, props.locale, props.text)}
    </span>
  </button>
}

/** Session shortcuts and editable quick-start suggestions for the empty main pane. */
export function HomeDashboard(props: {
  chats: readonly ChatItem[]
  hasDraft?: boolean
  pauseSuggestions?: boolean
  onOpenSession: (id: string) => void
  onPickTemplate: (prefill: string) => void
  onDescribeTask: () => void
}) {
  const locale = createUiLocale()
  const text: typeof uiText = (key, values) => uiText(key, { ...values, lng: locale() })
  const [query, setQuery] = createSignal("")
  const [view, setView] = createSignal<"start" | "templates" | "history">("start")
  const [replace, setReplace] = createSignal<TaskTemplate | null>(null)
  const tips = createSuggestionPreference()
  let home!: HTMLDivElement
  let search!: HTMLInputElement
  let accepted = false

  function switchView(next: ReturnType<typeof view>) {
    const previous = view()
    setView(next)
    if (next === "start") setQuery("")
    queueMicrotask(() => {
      if (!home.isConnected || view() !== next) return
      home.scrollTop = 0
      const target = next === "start" ? '[data-home-open="' + previous + '"]'
        : next === "templates" ? "input" : ".home-history button"
      home.querySelector<HTMLElement>(target)?.focus({ preventScroll: true })
    })
  }

  function toggleTips(hide: boolean) {
    tips.set(hide)
    queueMicrotask(() => home.querySelector<HTMLElement>(hide ? "[data-show-tips]" : ".home-suggestion-pick")?.focus({ preventScroll: true }))
  }

  function clearSearch() {
    setQuery("")
    search.focus()
  }

  function pick(template: TaskTemplate) {
    if (props.hasDraft) { setReplace(template); return }
    applyTemplate(template)
  }

  function applyTemplate(template: TaskTemplate) {
    setView("start")
    setQuery("")
    setPendingTemplatePrompt(template.taskPrompt ?? null)
    props.onPickTemplate(template.prefill)
  }

  const sections = createMemo(() => {
    const chats = props.chats
    return [
      { key: "running", label: text("running_1f0eb99b"), items: chats.filter((chat) => chat.isRunning).slice(0, 5) },
      { key: "pinned", label: text("pinned_section"), items: chats.filter((chat) => chat.pinned && !chat.isRunning).slice(0, 5) },
      { key: "recent", label: text("recent_997a5e6e"), items: chats.filter((chat) => !chat.isRunning && !chat.pinned && !chat.parentSessionId).slice(0, 5) },
    ].filter((section) => section.items.length)
  })
  const catalog = createMemo(() => {
    locale()
    return TASK_TEMPLATES.map((template) => ({ template, title: template.title, description: template.description }))
  })
  const groups = createMemo(() => {
    const needle = query().trim().toLowerCase()
    const choices = catalog().filter((item) => !needle || item.title.toLowerCase().includes(needle) || item.description.toLowerCase().includes(needle))
    return CATEGORY_ORDER.map((category) => ({
      category, label: CATEGORY_LABELS[category], items: choices.filter((item) => item.template.category === category),
    })).filter((group) => group.items.length)
  })

  const showHistory = () => sections().length > 0
  return <div ref={(element) => { home = element }} data-testid="home-dashboard" data-home-view={view()}
    class="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]"
    onKeyDown={(event) => {
      if (event.key !== "Escape" || view() === "start" || replace() || event.defaultPrevented || isCommandComposing(event)) return
      event.preventDefault()
      event.stopPropagation()
      switchView("start")
    }}>
    <div class="home chat-column px-4">
      <Show when={view() === "start"} fallback={
        <div class="home-browser">
          <div class="home-browser-nav">
            <button type="button" class="home-icon" onClick={() => switchView("start")}
              aria-label={text("back_2d1d8c1e")} title={text("back_2d1d8c1e")}><ArrowLeft aria-hidden="true" /></button>
            <h1 class="min-w-0 flex-1 text-base font-semibold">
              {text(view() === "templates" ? "home_templates" : "home_history")}
            </h1>
            <Show when={showHistory()}>
              <button type="button" class="home-icon" title={text(view() === "templates" ? "home_history" : "home_templates")}
                aria-label={text(view() === "templates" ? "home_history" : "home_templates")}
                onClick={() => switchView(view() === "templates" ? "history" : "templates")}>
                <Show when={view() === "templates"} fallback={<LayoutGrid aria-hidden="true" />}><History aria-hidden="true" /></Show>
              </button>
            </Show>
          </div>
          <Show when={view() === "history"} fallback={
            <>
              <div class="relative mb-5">
                <Search aria-hidden="true" class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input ref={(element) => { search = element }} aria-label={text("search_templates_28062b4d")}
                  value={query()} placeholder={text("search_templates_28062b4d")} class="h-10 rounded-xl bg-muted/50 px-10 shadow-none"
                  onInput={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape" || !query() || event.isComposing || event.keyCode === 229) return
                    event.preventDefault()
                    event.stopPropagation()
                    clearSearch()
                  }} />
                <Show when={query() && groups().length}>
                  <Button type="button" size="icon" variant="ghost" class="absolute right-1 top-1/2 size-8 -translate-y-1/2"
                    aria-label={text("clear_search_b6f00afa")} onClick={clearSearch}><X aria-hidden="true" /></Button>
                </Show>
              </div>

              <For each={groups()} keyed={(group) => group.category}>{(group) =>
                <section class="mb-4">
                  <h2 class="mb-2 text-sm font-semibold">{group().label}</h2>
                  <div class="home-grid gap-2">
                    <For each={group().items} keyed={(item) => item.template.id}>{(item) =>
                      <button type="button" onClick={() => pick(item().template)}
                        class={cn(cardInteraction, "home-template flex items-start gap-3 rounded-xl p-3 text-left")}>
                        <span aria-hidden="true" class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-primary shadow-xs">
                          <Dynamic component={icons[item().template.icon] ?? Plus} class="size-4" />
                        </span>
                        <span class="min-w-0">
                          <span class="block text-sm font-medium">{item().title}</span>
                          <span class="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{item().description}</span>
                        </span>
                      </button>
                    }</For>
                  </div>
                </section>
              }</For>

              <Show when={groups().length === 0}>
                <div role="status" class={cn(surfaceMotion, "surface-fade rounded-xl border bg-card px-4 py-8 text-center")}>
                  <Search class="mx-auto mb-3 size-5 text-primary" aria-hidden="true" />
                  <p class="text-sm text-muted-foreground">{text("no_matching_templates_0f5e1c5f")}</p>
                  <div class="mt-4 flex flex-wrap justify-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={clearSearch}>{text("clear_search_b6f00afa")}</Button>
                    <Button type="button" size="sm" onClick={() => props.onDescribeTask()}>{text("home_describe_task")}</Button>
                  </div>
                </div>
              </Show>
            </>
          }>
            <Show when={sections().length}>
              <div class="home-history">
                <For each={sections()} keyed={(section) => section.key}>{(section) =>
                  <section>
                    <h2 class="text-xs font-medium text-muted-foreground">{section().label}</h2>
                    <div class="home-grid">
                      <For each={section().items} keyed={(chat) => chat.id}>{(chat) =>
                        <SessionShortcut chat={chat()} locale={locale()} text={text} onOpen={() => props.onOpenSession(chat().id)} />
                      }</For>
                    </div>
                  </section>
                }</For>
              </div>
            </Show>
            <Show when={!showHistory()}><button type="button" class="home-link" onClick={() => switchView("start")}>
              <SquarePen aria-hidden="true" />{text("home_describe_task")}
            </button></Show>
          </Show>
        </div>
      }>
        <div class="home-welcome">
          <BrandMark class="home-mark" />
          <h1 class="text-center text-2xl font-semibold tracking-tight">{text("start_a_new_task_625aa91a")}</h1>
          <div class="home-links">
            <button type="button" class="home-link" data-home-open="templates" onClick={() => switchView("templates")}>
              <LayoutGrid aria-hidden="true" />{text("home_templates")}
            </button>
            <Show when={showHistory()}>
              <button type="button" class="home-link" data-home-open="history" onClick={() => switchView("history")}>
                <History aria-hidden="true" />{text("home_history")}
              </button>
            </Show>
            <Show when={tips.dismissed() && !props.hasDraft}>
              <button type="button" class="home-icon" data-show-tips="" title={text("home_show_tips")}
                aria-label={text("home_show_tips")} onClick={() => toggleTips(false)}><Lightbulb aria-hidden="true" /></button>
            </Show>
          </div>
          <Show when={!tips.dismissed()}>
            <div class="home-suggestion-slot" inert={props.hasDraft} aria-hidden={props.hasDraft ? "true" : undefined}>
              <TaskSuggestion icon={(template) => icons[template.icon] ?? Plus} paused={!!props.hasDraft || !!props.pauseSuggestions}
                onPick={pick} onDismiss={() => toggleTips(true)} />
            </div>
          </Show>
        </div>
      </Show>
      <ConfirmActionDialog open={!!replace()} title={text("home_replace_title")}
        description={text("home_replace_description", { v0: replace()?.title ?? "" })}
        confirmLabel={text("home_replace_action")} onClose={() => setReplace(null)}
        onCloseAutoFocus={(event) => {
          if (!accepted) return
          accepted = false
          event.preventDefault()
          props.onDescribeTask()
        }}
        onConfirm={() => {
          const template = replace()
          if (!template) return
          accepted = true
          setReplace(null)
          applyTemplate(template)
        }} />
    </div>
  </div>
}
