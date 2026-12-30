import { Bell, CalendarDays, ChevronDown, ChevronRight, FolderClosed, MessagesSquare, NotebookTabs, Sunrise } from "@lucide/solid"
import { Dynamic } from "@solidjs/web"
import { createSignal, For, Show } from "solid-js"
import { createUiText } from "../../shell/uiText"
import type { FollowupLauncher } from "../../followups/model"
import type { ReportLauncher } from "../../project-goals/launcher"
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover"
import { PERSONAL_STARTERS } from "@/lib/supervisor"
import "./personal-bot.css"

const icons = { today: CalendarDays, reminder: Bell, follow_up: MessagesSquare, project: FolderClosed }
const starters = PERSONAL_STARTERS.map(id => ({ id, icon: icons[id] }))

export type PersonalBotActions = {
  blocked: "busy" | "draft" | null
  onDraft?: (content: string) => boolean
  onLedger?: () => void
  followups?: FollowupLauncher
  reports?: ReportLauncher
}

function Starters(props: { actions: PersonalBotActions; close?: () => void }) {
  const text = createUiText()
  const status = () => props.actions.followups?.status
  const summary = () => {
    const s = status()
    if (s?.paused) return text("followups_paused")
    if (s?.proposed) return text("followups_pending", { count: s.proposed })
    if (s?.unread) return text("followups_unread", { count: s.unread })
    if (s?.active) return text("followups_watching", { count: s.active })
    return text("followups_hint")
  }
  return <>
    <Show when={props.actions.onDraft}>
      <p role="status" class="text-pretty text-center text-sm text-muted-foreground">
        {text(props.actions.blocked === "busy" ? "personal_bot_busy"
          : props.actions.blocked === "draft" ? "personal_bot_keep_draft" : "personal_bot_hint")}
      </p>
      <div class="personal-bot-starters grid grid-cols-2 gap-2">
        <For each={starters}>{starter => {
          const title = () => text(`personal_bot_${starter.id}`)
          const draft = () => text(`personal_bot_${starter.id}_draft`)
          return <button type="button" class="flex min-w-0 flex-col gap-1 rounded-2xl border bg-card p-3 text-start text-card-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={!!props.actions.blocked} aria-label={title()} title={draft()}
            onClick={() => { if (props.actions.onDraft?.(draft())) props.close?.() }}>
            <Dynamic component={starter.icon} aria-hidden="true" class="mb-1 size-5" />
            <span class="text-sm font-semibold">{title()}</span>
            <span class="text-xs leading-relaxed text-muted-foreground">{text(`personal_bot_${starter.id}_detail`)}</span>
          </button>
        }}</For>
      </div>
    </Show>
    <Show when={props.actions.followups}>{launcher => (
      <button type="button" class="personal-followup-entry" aria-haspopup="dialog"
        onClick={event => { launcher().open(event.currentTarget); props.close?.() }}>
        <Bell class="size-4 shrink-0" aria-hidden="true" />
        <span class="min-w-0 flex-1"><strong class="block text-sm">{text("followups_title")}</strong>
          <span class="text-xs text-muted-foreground">{summary()}</span>
        </span>
        <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
      </button>
    )}</Show>
    <Show when={props.actions.reports}>{reports =>
      <button type="button" class="personal-followup-entry" aria-haspopup="dialog"
        onClick={event => { reports().open(event.currentTarget); props.close?.() }}>
        <FolderClosed class="size-4 shrink-0" aria-hidden="true" />
        <span class="min-w-0 flex-1"><strong class="block text-sm">{text("goals_reports")}</strong>
          <span class="text-xs text-muted-foreground">{reports().unread
            ? text("followups_unread", { count: reports().unread }) : text("goals_reports_hint")}</span>
        </span>
        <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
      </button>
    }</Show>
    <Show when={props.actions.onLedger}>{open => (
      <button type="button" class="mx-auto flex min-h-10 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => { props.close?.(); open()() }}>
        <NotebookTabs class="size-4" aria-hidden="true" />{text("personal_bot_ledger")}<ChevronRight class="size-3.5" aria-hidden="true" />
      </button>
    )}</Show>
  </>
}

export function PersonalBotHome(props: { actions: PersonalBotActions }) {
  const text = createUiText()
  return <section data-personal-bot-home="" aria-label={text("personal_bot_title")}
    class="mx-auto grid w-full max-w-lg gap-4 [overflow-wrap:anywhere]">
    <div class="flex flex-col items-center gap-3 text-center">
      <span class="grid size-12 place-items-center rounded-2xl bg-(--workspace-tint) text-(--workspace-accent)">
        <Sunrise class="size-7" aria-hidden="true" />
      </span>
      <h2 class="text-balance text-xl font-semibold tracking-tight">{text("personal_bot_welcome")}</h2>
    </div>
    <Starters actions={props.actions} />
  </section>
}

// The same choices remain available without scrolling past prior messages.
export function PersonalBotMenu(props: { name: string; actions: PersonalBotActions }) {
  const text = createUiText()
  const [open, setOpen] = createSignal(false)
  let navigating = false
  const close = () => { navigating = true; setOpen(false) }
  return <Popover open={open()} onOpenChange={next => { if (next) navigating = false; setOpen(next) }}
    placement="bottom-start" gutter={8} overflowPadding={12}>
    <PopoverTrigger type="button" data-personal-bot-menu="" aria-label={text("personal_bot_actions", { name: props.name })}
      class="flex max-w-full cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
      <span class="truncate">{props.name}</span>
      <Show when={props.actions.reports?.unread}>{count =>
        <span class="rounded-full bg-primary px-1.5 text-xs text-primary-foreground"
          title={text("goals_reports") + " · " + text("followups_unread", { count: count() })}>{count()}</span>
      }</Show>
      <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent clipToViewport aria-label={text("personal_bot_actions", { name: props.name })}
      style={{ "max-height": "min(32rem, var(--kb-popper-content-available-height, calc(100dvh - 1.5rem)))", width: "min(25rem, calc(100vw - 1.5rem))" }}
      class="grid gap-3 overflow-y-auto rounded-2xl p-4 [overflow-wrap:anywhere]"
      onCloseAutoFocus={event => { if (navigating) event.preventDefault() }}>
      <Starters actions={props.actions} close={close} />
    </PopoverContent>
  </Popover>
}
