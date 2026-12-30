import { createMemo, For, Show } from "solid-js"
import {
  ArrowDownWideNarrow,
  Bell,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  Flag,
  Folders,
  Inbox,
  MessageSquare,
  PanelLeftOpen,
  Plus,
  RotateCw,
  Search,
  X,
} from "@lucide/solid"
import type { ProjectManifest } from "@services/project"
import { createUiLocale, createUiText } from "../shell/uiText"
import { ConfirmActionDialog } from "../ui/confirm-action-dialog"
import { createLedger } from "./controller"
import { keyOf, tabs, tabOf } from "../../lib/ledger/model"
import { LedgerEditor } from "./LedgerEditor"
import "./ledger.css"

export function LedgerPage(props: {
  open: boolean
  menu: boolean
  menuRef: (button: HTMLButtonElement) => void
  projects: Record<string, ProjectManifest>
  onMenu: () => void
  onPending: (n: number) => void
  onOpen: () => void
  onClose: () => void
  sessionTitle: (id: string) => string | undefined
  onSession: (id: string) => Promise<void>
}) {
  let panel: HTMLElement | undefined
  const c = createLedger(props, () => (panel?.clientWidth ?? 0) <= 760)
  const text = createUiText(),
    locale = createUiLocale()
  const name = (key?: string) => (key ? props.projects[key]?.name || key : text("ledger_global"))
  const projects = createMemo(() =>
    Array.from(
      new Set([
        ...Object.keys(props.projects),
        ...(c
          .items()
          .map((i) => i.record.project_key)
          .filter(Boolean) as string[]),
      ]),
    ),
  )
  const activeProjects = () => projects().filter((k) => props.projects[k]?.status === "active")
  const format = (date?: string) => {
    if (!date) return text("ledger_undated")
    const at = new Date(date),
      today = new Date(c.now())
    const day =
      at.toDateString() === today.toDateString()
        ? text("ledger_today")
        : at.toLocaleDateString(locale(), {
            year: at.getFullYear() === today.getFullYear() ? undefined : "numeric",
            month: "short",
            day: "numeric",
          })
    return day + " " + at.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false })
  }
  const groupName = (key: string) => {
    if (c.tab() !== "active") return name(key)
    switch (key) {
      case "overdue":
        return text("ledger_overdue")
      case "today":
        return text("ledger_today")
      case "upcoming":
        return text("ledger_upcoming")
      default:
        return text("ledger_undated")
    }
  }
  return (
    <>
      <Show when={props.open}>
        <section
          ref={(el) => {
            panel = el
          }}
          aria-label="Ledger"
          class="ledger flex min-h-0 min-w-0 flex-1 flex-col bg-background text-sm"
        >
          <header class="flex h-14 shrink-0 items-center gap-2 border-b px-3 md:px-5">
            <Show when={props.menu}>
              <button ref={props.menuRef} aria-label={text("ledger_menu")} onClick={props.onMenu}>
                <PanelLeftOpen />
              </button>
            </Show>
            <h1 class="mr-auto text-lg font-semibold tracking-tight">Ledger</h1>
            <button aria-label={text("ledger_refresh")} disabled={c.loading() || c.busy()} onClick={c.refresh}>
              <RotateCw class={c.loading() ? "animate-spin" : ""} />
            </button>
            <button class="primary" disabled={c.busy()} onClick={() => c.add(activeProjects())}>
              <Plus />
              {text("ledger_new")}
            </button>
            <button aria-label={text("ledger_close")} onClick={() => c.guard(props.onClose)}>
              <X />
            </button>
          </header>
          <Show when={c.error()}>
            <div role="alert" class="border-b bg-destructive/5 px-5 py-3 text-destructive">
              {c.error()}
            </div>
          </Show>
          <div class="ledger-stack flex min-h-0 flex-1" inert={c.busy()}>
            <section class="ledger-list flex min-w-0 flex-1 flex-col">
              <nav class="flex h-16 shrink-0 items-stretch border-b">
                <For each={tabs} keyed={false}>
                  {(t) => (
                    <button class="tab" aria-pressed={c.tab() === t() ? "true" : "false"} onClick={() => c.changeTab(t())}>
                      {text(`ledger_${t()}`)}
                      <span>{c.items().filter((x) => c.inScope(x) && tabOf(x.record) === t()).length}</span>
                    </button>
                  )}
                </For>
              </nav>
              <div class="flex items-center gap-2 pt-4 pb-1">
                <label class="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border px-3 text-muted-foreground focus-within:border-primary">
                  <Search />
                  <input
                    type="search"
                    class="min-w-0 flex-1 text-foreground"
                    placeholder={text("ledger_search")}
                    aria-label={text("ledger_search")}
                    value={c.query()}
                    onInput={(e) => c.search(e.currentTarget.value)}
                  />
                </label>
                <label class="flex h-9 max-w-2/5 items-center gap-2 rounded-lg border px-2">
                  <Folders />
                  <select
                    class="min-w-0 truncate"
                    aria-label={text("ledger_scope")}
                    value={c.scope()}
                    onChange={(e) => c.filter(e.currentTarget.value)}
                  >
                    <option value="*">{text("ledger_all")}</option>
                    <option value="">{text("ledger_global")}</option>
                    <For each={projects()} keyed={false}>
                      {(id) => <option value={id()}>{name(id())}</option>}
                    </For>
                  </select>
                </label>
                <button
                  aria-label={text("ledger_sort")}
                  aria-pressed={c.sorted() ? "true" : "false"}
                  class={c.sorted() ? "chosen" : ""}
                  onClick={c.toggleSort}
                >
                  <ArrowDownWideNarrow />
                </button>
              </div>
              <div class="-mx-2 min-h-0 flex-1 overflow-auto pb-6">
                <For each={c.groups()} keyed={(g) => g.name}>
                  {(group) => {
                    const expanded = () => !c.folded().includes(group().name)
                    return (
                      <>
                        <button
                          class="group-heading"
                          aria-expanded={expanded() ? "true" : "false"}
                          onClick={() => c.fold(group().name)}
                        >
                          <ChevronDown class={expanded() ? "" : "-rotate-90"} />
                          <Show when={c.tab() !== "active"}>
                            <i class="ledger-dot" />
                          </Show>
                          <span class="truncate">{groupName(group().name)}</span>
                          {group().list.length}
                        </button>
                        <Show when={expanded()}>
                          <For each={group().list} keyed={(item) => keyOf(item.record)}>
                            {(item) => {
                              const r = () => item().record,
                                source = () => props.sessionTitle(r().source?.session_id ?? "")
                              const chosen = () => c.selected() === item()
                              return (
                                <div class={chosen() ? "ledger-item chosen" : "ledger-item"}>
                                  <Show when={c.tab() === "active"}>
                                    <button
                                      class="tick"
                                      aria-label={text("ledger_finish") + " " + r().title}
                                      onClick={() => c.finish(item())}
                                    >
                                      <Circle />
                                      <Check />
                                    </button>
                                  </Show>
                                  <Show when={c.tab() === "done"}>
                                    <CircleCheck class="ml-3 text-muted-foreground" />
                                  </Show>
                                  <button
                                    aria-current={chosen() ? "true" : undefined}
                                    class="pick"
                                    onClick={() => {
                                      if (!chosen()) c.guard(() => c.pick(item()))
                                    }}
                                  >
                                    <span class="min-w-0 flex-1">
                                      <span
                                        class={
                                          "block truncate text-[15px] font-medium " +
                                          (c.tab() === "done" ? "line-through" : "")
                                        }
                                      >
                                        {r().title}
                                      </span>
                                      <span class="meta">
                                        <span
                                          class={
                                            c.tab() === "active" && Date.parse(r().time?.due_at ?? "") < c.now()
                                              ? "text-destructive"
                                              : ""
                                          }
                                        >
                                          <CalendarDays />
                                          {format(r().time?.due_at)}
                                        </span>
                                        <Show
                                          when={c.tab() === "active"}
                                          fallback={
                                            <Show when={source()}>
                                              <span>
                                                <MessageSquare />
                                                <span class="truncate">{source()}</span>
                                              </span>
                                            </Show>
                                          }
                                        >
                                          <span>
                                            <i class="ledger-dot" />
                                            <span class="truncate">{name(r().project_key)}</span>
                                          </span>
                                        </Show>
                                        <Show when={item().synced && c.tab() === "active" && r().time?.remind_at?.length}>
                                          <span>
                                            <Bell />
                                            {format(
                                              r().time?.remind_at?.find((t) => Date.parse(t) > c.now()) ??
                                                r().time?.remind_at?.[0],
                                            )}
                                          </span>
                                        </Show>
                                        <Show when={!item().synced}>
                                          <span class="text-destructive">
                                            <Bell />
                                            {text("ledger_retry")}
                                          </span>
                                        </Show>
                                      </span>
                                    </span>
                                    <Show when={["high", "critical"].includes(r().priority)}>
                                      <Flag class="text-destructive" />
                                    </Show>
                                    <ChevronRight class="text-muted-foreground" />
                                  </button>
                                </div>
                              )
                            }}
                          </For>
                        </Show>
                      </>
                    )
                  }}
                </For>
                <Show when={!c.groups().length}>
                  <div class="mt-20 flex flex-col items-center gap-3 text-muted-foreground">
                    <Inbox class="size-7!" />
                    {text(
                      c.loading()
                        ? "ledger_loading"
                        : c.tab() === "pending" && !c.query() && c.scope() === "*"
                          ? "ledger_empty_inbox"
                          : "ledger_empty",
                    )}
                    <Show
                      when={c.query() || c.scope() !== "*"}
                      fallback={
                        <Show when={c.tab() === "pending"}>
                          <button class="border" onClick={() => c.changeTab("active")}>
                            {text("ledger_view")}
                          </button>
                        </Show>
                      }
                    >
                      <button class="border" onClick={c.clear}>
                        {text("ledger_clear_filter")}
                      </button>
                    </Show>
                  </div>
                </Show>
              </div>
            </section>
            <Show when={c.draft()}>
              <LedgerEditor
                c={c}
                format={format}
                projectName={name}
                projects={activeProjects()}
                onSession={props.onSession}
                sessionTitle={props.sessionTitle}
              />
            </Show>
          </div>
          <Show when={c.message()}>
            {(m) => (
              <div role="status" class="ledger-toast">
                {m().label}
                <Show when={m().undo}>
                  <button onClick={() => m().undo?.()}>{text("ledger_undo")}</button>
                </Show>
                <Show when={m().next}>
                  {(n) => <button onClick={() => c.guard(() => c.reveal(n()))}>{text("ledger_next")}</button>}
                </Show>
              </div>
            )}
          </Show>
        </section>
      </Show>
      <Show when={c.alerts()[0]}>
        {(a) => (
          <section class="ledger ledger-alert" role="status">
            <div class="flex items-center gap-2 text-muted-foreground">
              <Bell />
              {text("ledger_scheduled")}
              <button class="ml-auto" aria-label={text("ledger_close")} onClick={() => c.dismiss(a())}>
                <X />
              </button>
            </div>
            <h2 class="my-2 text-lg font-semibold wrap-anywhere">{a().title}</h2>
            <span>{format(a().due_at)}</span>
            <div class="mt-4 flex flex-wrap justify-end gap-2" inert={c.busy()}>
              <button onClick={() => c.action(a(), "view")}>{text("ledger_view")}</button>
              <button class="border" onClick={() => c.action(a(), "snooze")}>
                {text("ledger_snooze")}
              </button>
              <button class="primary" onClick={() => c.action(a(), "done")}>
                {text("ledger_finish")}
              </button>
            </div>
          </section>
        )}
      </Show>
      <ConfirmActionDialog
        open={c.discard()}
        title={text("ledger_discard")}
        description={text("ledger_discard_detail")}
        confirmLabel={text("ledger_discard_action")}
        onClose={c.closeDiscard}
        onConfirm={c.acceptDiscard}
      />
    </>
  )
}
