import { For, Show } from "solid-js"
import {
  ArrowLeft,
  ArrowUpRight,
  Bell,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  Flag,
  Folder,
  MessageSquare,
  Pencil,
  Plus,
  RotateCw,
  X,
} from "@lucide/solid"
import { createUiText } from "../shell/uiText"
import { local, priorities, reminderTimes, tabOf } from "../../lib/ledger/model"
import type { Ledger } from "./controller"
import type { Priority } from "@services/ledger"

export function LedgerEditor(props: {
  c: Ledger
  format: (date?: string) => string
  projectName: (key?: string) => string
  projects: string[]
  sessionTitle: (id: string) => string | undefined
  onSession: (id: string) => Promise<void>
}) {
  const c = props.c,
    text = createUiText()
  const d = () => c.draft()!,
    r = () => c.selected()?.record
  const state = () => (r() ? tabOf(r()!) : "active")
  const locked = () => state() === "done" || state() === "ignored"
  const close = () => c.guard(() => c.pick())
  const step = (offset: number) => c.guard(() => c.reveal(c.ordered()[c.index() + offset]))
  function mode(value: string) {
    c.update({ mode: value, dates: value === "custom" ? (d().dates.length ? d().dates : [""]) : [] })
  }
  function openSource(id: string) {
    c.guard(() => {
      void props.onSession(id).catch(() => c.setError(text("session_content_search_message_unavailable")))
    })
  }
  let title!: HTMLTextAreaElement
  return (
    <section class="ledger-detail">
      <div class="flex h-16 shrink-0 items-center gap-1">
        <button class="back" aria-label={text("ledger_close")} onClick={close}>
          <ArrowLeft />
        </button>
        <span class={"badge mr-auto " + state()}>
          <i class="ledger-dot" />
          {!r() ? text("ledger_new") : text(`ledger_${state()}`)}
        </span>
        <Show when={r()?.status === "blocked" || r()?.status === "in_progress" || r()?.status === "expired"}>
          <span class="text-xs text-muted-foreground">
            {text(
              r()?.status === "blocked"
                ? "ledger_blocked"
                : r()?.status === "expired"
                  ? "ledger_expired"
                  : "ledger_in_progress",
            )}
          </span>
        </Show>
        <Show when={r()}>
          <button disabled={c.index() <= 0} aria-label={text("ledger_prev")} onClick={() => step(-1)}>
            <ChevronUp />
          </button>
          <button
            disabled={c.index() < 0 || c.index() >= c.ordered().length - 1}
            aria-label={text("ledger_next")}
            onClick={() => step(1)}
          >
            <ChevronDown />
          </button>
        </Show>
        <button class="wide-close" aria-label={text("ledger_close")} onClick={close}>
          <X />
        </button>
      </div>
      <div class="min-h-0 flex-1 overflow-auto pb-6">
        <div class="flex items-start gap-2">
          <textarea
            rows={1}
            ref={(el) => {
              title = el
            }}
            class="ledger-title min-w-0 flex-1 resize-none text-xl font-semibold"
            maxlength={200}
            aria-label={text("ledger_title")}
            placeholder={text("ledger_title")}
            readonly={locked()}
            value={d().title}
            onInput={(e) => c.update({ title: e.currentTarget.value })}
          />
          <Show when={!locked()}>
            <button
              aria-label={text("ledger_edit")}
              onClick={() => {
                title.focus()
                title.select()
              }}
            >
              <Pencil />
            </button>
          </Show>
        </div>
        <textarea
          class="mt-3 min-h-14 w-full resize-y leading-relaxed text-muted-foreground"
          aria-label={text("ledger_body")}
          placeholder={locked() ? "" : text("ledger_body")}
          readonly={locked()}
          value={d().body}
          onInput={(e) => c.update({ body: e.currentTarget.value })}
        />
        <div class="mt-4 border-y py-3">
          <label>
            <span>
              <Folder />
              {text("ledger_scope")}
            </span>
            <Show when={!r()} fallback={<span class="truncate">{props.projectName(d().project)}</span>}>
              <select value={d().project} onChange={(e) => c.update({ project: e.currentTarget.value })}>
                <option value="">{props.projectName()}</option>
                <For each={props.projects} keyed={false}>
                  {(id) => <option value={id()}>{props.projectName(id())}</option>}
                </For>
              </select>
            </Show>
          </label>
          <label>
            <span>
              <Flag />
              {text("ledger_priority")}
            </span>
            <select
              disabled={locked()}
              value={d().priority}
              onChange={(e) => c.update({ priority: e.currentTarget.value as Priority })}
            >
              <For each={priorities} keyed={false}>
                {(p) => <option value={p()}>{text(`ledger_${p()}`)}</option>}
              </For>
            </select>
          </label>
          <label>
            <span>
              <CalendarDays />
              {text("ledger_due")}
            </span>
            <input
              aria-label={text("ledger_due")}
              type="datetime-local"
              disabled={locked()}
              value={d().due}
              onChange={(e) => {
                const due = e.currentTarget.value
                c.update({ due, ...(!due && d().mode !== "custom" ? { mode: "none" } : {}) })
              }}
            />
          </label>
          <Show when={d().due && !locked()}>
            <button class="hint" onClick={() => c.update({ due: "", mode: d().mode === "custom" ? "custom" : "none" })}>
              {text("ledger_clear")}
            </button>
          </Show>
          <Show when={!locked()}>
            <label>
              <span>
                <Bell />
                {text("ledger_rem")}
              </span>
              <select value={d().mode} onChange={(e) => mode(e.currentTarget.value)}>
                <option value="none">{text("ledger_none")}</option>
                <option value="0" disabled={!d().due}>
                  {text("ledger_at")}
                </option>
                <For each={[10, 30, 60, 1440]} keyed={false}>
                  {(n) => (
                    <option value={String(n())} disabled={!d().due}>
                      {n() === 1440
                        ? text("ledger_day")
                        : n() === 60
                          ? text("ledger_hour")
                          : text("ledger_before", { n: n() })}
                    </option>
                  )}
                </For>
                <option value="custom">{text("ledger_custom")}</option>
              </select>
            </label>
            <Show when={d().mode === "custom"}>
              <For each={d().dates} keyed={false}>
                {(date, index) => (
                  <div class="flex items-center justify-end gap-2 py-1">
                    <input
                      aria-label={text("ledger_custom")}
                      type="datetime-local"
                      value={local(date())}
                      onChange={(e) => {
                        const value = e.currentTarget.value
                        c.update({ dates: d().dates.with(index, value) })
                      }}
                    />
                    <button
                      aria-label={text("ledger_remove")}
                      onClick={() => {
                        const dates = d().dates.filter((_, i) => i !== index)
                        c.update({ dates, ...(!dates.length ? { mode: "none" } : {}) })
                      }}
                    >
                      <X />
                    </button>
                  </div>
                )}
              </For>
              <button class="hint" onClick={() => c.update({ dates: [...d().dates, ""] })}>
                <Plus />
                {text("ledger_add")}
              </button>
            </Show>
            <Show when={d().mode !== "none" && c.selected()?.synced !== false}>
              <For each={reminderTimes(d()).filter(Number.isFinite)} keyed={false}>
                {(time) => (
                  <div class="hint">
                    {props.format(new Date(time()).toISOString())} ·{" "}
                    {text(
                      state() === "pending"
                        ? "ledger_after_confirm"
                        : c.dirty()
                          ? "ledger_after_save"
                          : time() <= c.now()
                            ? "ledger_recent"
                            : "ledger_synced",
                    )}
                  </div>
                )}
              </For>
            </Show>
            <Show when={r()?.time?.recurrence}>
              <div class="text-xs text-muted-foreground">{text("ledger_repeating")}</div>
            </Show>
          </Show>
          <Show when={c.selected()?.synced === false}>
            <div role="alert" class="mt-3 flex flex-wrap items-center gap-2 text-destructive">
              {text("ledger_not_synced")}
              <button disabled={c.dirty()} class="border" onClick={() => void c.commit(c.selected(), {})}>
                <RotateCw />
                {text("ledger_retry")}
              </button>
            </div>
          </Show>
          <Show when={locked() && c.selected()?.synced}>
            <div class="mt-3 text-sm text-muted-foreground">{text("ledger_stopped")}</div>
          </Show>
        </div>
        <Show when={r()?.source}>
          {(source) => (
            <Show when={source().excerpt || source().session_id}>
              <h3 class="mt-6 mb-3 flex items-center gap-2 text-[13px] text-muted-foreground">
                <MessageSquare />
                {text("ledger_source")}
              </h3>
              <div class="rounded-xl bg-muted/60 p-4 text-[13px] leading-relaxed wrap-anywhere">
                <Show when={source().excerpt}>{(excerpt) => <blockquote>{excerpt()}</blockquote>}</Show>
                <Show when={source().session_id}>
                  {(id) => (
                    <button class="mt-2 max-w-full px-0! text-xs" onClick={() => openSource(id())}>
                      <span class="truncate">{props.sessionTitle(id()) || text("ledger_open_source")}</span>
                      <ArrowUpRight />
                    </button>
                  )}
                </Show>
              </div>
            </Show>
          )}
        </Show>
      </div>
      <footer class="flex shrink-0 flex-wrap items-center gap-2 border-t py-4">
        <Show
          when={locked()}
          fallback={
            <>
              <Show
                when={r()}
                fallback={
                  <button class="border" onClick={close}>
                    {text("ledger_cancel")}
                  </button>
                }
              >
                <button class="border" onClick={() => c.ignore(c.selected()!)}>
                  <X />
                  {text("ledger_ignore")}
                </button>
              </Show>
              <Show
                when={state() === "active" && !!r()}
                fallback={
                  <button class="primary ml-auto" onClick={() => c.save()}>
                    <Check />
                    {text(r() ? "ledger_confirm" : "ledger_create")}
                  </button>
                }
              >
                <button class="ml-auto border" disabled={!c.dirty()} onClick={() => c.save()}>
                  {text("ledger_save")}
                </button>
                <button class="primary" onClick={() => c.save(true)}>
                  <Check />
                  {text("ledger_finish")}
                </button>
              </Show>
            </>
          }
        >
          <button class="primary ml-auto" onClick={() => void c.commit(c.selected(), { status: "open" })}>
            {text(state() === "done" ? "ledger_reopen" : "ledger_restore")}
          </button>
        </Show>
      </footer>
    </section>
  )
}
