import { ChevronRight, X } from "@lucide/solid"
import { createEffect, createMemo, createSignal, onSettled, Show } from "solid-js"
import { Dynamic } from "@solidjs/web"
import { isVdiSafeModeEnabled, onVdiSafeModeChange } from "@shared/utils/vdiSafeMode"
import { CATEGORY_LABELS, TASK_TEMPLATES, type TaskTemplate } from "@/lib/taskTemplates"
import { createUiLocale, createUiText } from "../../shell/uiText"

const suggestions = TASK_TEMPLATES.filter((template) => template.id !== "blank")
const hiddenKey = "lotus.home.hide-suggestions.v1"

export function createSuggestionPreference() {
  let hidden = false
  try { hidden = localStorage.getItem(hiddenKey) === "1" } catch { /* Private browsing. */ }
  const [dismissed, setDismissed] = createSignal(hidden)
  return { dismissed, set(value: boolean) {
    setDismissed(value)
    try {
      if (value) localStorage.setItem(hiddenKey, "1")
      else localStorage.removeItem(hiddenKey)
    } catch { /* Keep the in-memory choice. */ }
  } }
}

export function TaskSuggestion(props: {
  icon: (template: TaskTemplate) => typeof X
  paused: boolean
  onPick: (template: TaskTemplate) => void
  onDismiss: () => void
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const [index, setIndex] = createSignal(0)
  const current = createMemo(() => {
    locale()
    const template = suggestions[index()]!
    return { template, title: template.title, description: template.description, category: CATEGORY_LABELS[template.category] }
  })
  const advance = () => setIndex((position) => (position + 1) % suggestions.length)
  const [hovered, setHovered] = createSignal(false)
  const [focused, setFocused] = createSignal(false)
  const [manual, setManual] = createSignal(false)
  const [idle, setIdle] = createSignal(false)
  onSettled(() => {
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    const sync = () => setIdle(!document.hidden && !motion?.matches && !isVdiSafeModeEnabled())
    const unsubscribe = onVdiSafeModeChange(sync)
    motion?.addEventListener("change", sync)
    document.addEventListener("visibilitychange", sync)
    sync()
    return () => {
      unsubscribe()
      motion?.removeEventListener("change", sync)
      document.removeEventListener("visibilitychange", sync)
    }
  })
  createEffect(() => idle() && !props.paused && !hovered() && !focused() && !manual(), (rotate) => {
    if (!rotate) return
    const timer = window.setInterval(advance, 12000)
    return () => window.clearInterval(timer)
  })

  return <div class="home-suggestion" data-home-suggestion="" aria-live="off"
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocusIn={() => setFocused(true)}
    onFocusOut={(event) => setFocused(event.currentTarget.contains(event.relatedTarget as Node | null))}>
    <button type="button" class="home-suggestion-pick" title={current().description} onClick={() => props.onPick(current().template)}>
      <Show when={current()} keyed>{(item) =>
        <span class="home-suggestion-copy">
          <Dynamic component={props.icon(item.template)} aria-hidden="true" class="size-5 shrink-0 text-primary" />
          <span class="truncate text-sm font-medium">{item.title}</span>
          <span aria-hidden="true" class="home-suggestion-kind">{item.category}</span>
        </span>
      }</Show>
    </button>
    <button type="button" class="home-icon" aria-label={text("home_next_tip")} title={text("home_next_tip")}
      onClick={() => { setManual(true); advance() }}><ChevronRight aria-hidden="true" /></button>
    <button type="button" class="home-icon" aria-label={text("home_hide_tips")} title={text("home_hide_tips")}
      onClick={() => props.onDismiss()}><X aria-hidden="true" /></button>
  </div>
}
