import { focusRing, hint, Icon, Menu, Modal, TextField, type Glyph } from "../lotus-kit"
import { isLocalTextChatId } from "./LocalChat"
import { originOf, type Origin } from "./SessionPlacement"
import { canDream, dreamRunning, runProjectDream } from "./ProjectDream"
import { PlacementDialog } from "./PlacementDialog"
import { QuickTaskDialog } from "./QuickTaskDialog"
import { text } from "./preferences"
import { shell } from "./locales/shell"
import { Clipboard, Text, View, cleanup, effect, signal, token, untracked } from "nsh"
import type { SessionItem } from "./BambooChat"
import { failedSchedule } from "./SessionInbox"
import { changeHistory, historyOwner, historyTarget, sameTarget, type BatchItem } from "./SessionBatch"
import { request, sessionURL } from "./BambooSession"
import type { Conversation } from "./conversation"

type Operation = "clear" | "delete" | "generate"

type Pending = { target: BatchItem | null; kind: Operation; base: string; sid: string; title: string; current(): boolean }

async function apply(c: Conversation, task: Pending) {
  const { base, sid: id, kind: action, target } = task
  if (c.sidebarChecks?.has(id)) return
  if (c.busy() || c.connecting() || c.peerLocked?.() || base !== c.base() || !c.list().some((s) => s.id === id)) return
  const account = c.captureAccount()
  const active = () => task.current() && account() && base === c.base()
  if (!active()) return
  const url = sessionURL({ base, session: id })
  c.busy.set(true)
  c.notice.set("")
  try {
    if (action !== "generate") {
      const stillCurrent = () => {
        if (!target || !active() || c.sidebarChecks?.has(id) || c.connecting() || c.peerLocked?.()) return false
        if (action === "delete" && c.hasDetachedDraft?.(id)) return false
        const rows = c.list().filter((s) => s.id === id)
        if (rows.length !== 1 || rows[0].is_running || rows[0].thinking_mode === "ultra") return false
        const selected = c.selected() === id
        if (selected && c.info()?.created && c.info()?.created !== target.created) return false
        if (selected && (c.running() || c.info()?.mode === "ultra")) return false
        const latest = historyTarget(base, rows[0], selected ? c.info()?.birth : undefined, c.historyLifetimes?.(id))
        return sameTarget(latest, target)
      }
      const result = target ? await changeHistory(target, action, stillCurrent) : "changed"
      if (!active()) return
      if (result === "changed") throw Error(shell("sessionChanged"))
      if (!stillCurrent()) throw Error(shell("unconfirmed"))
      if (action === "delete" && typeof result === "object") c.forgetSession(id, result.deleted)
      else if (action === "clear" && result === "saved") c.reloadSession(id, true)
      else throw Error(shell("unconfirmed"))
    } else {
      const receipt = await (await request(url + "/regenerate-title?wait=true", { method: "POST" }, 35000)).json()
      if (!active()) return
      c.reloadSession(id)
      if (receipt?.status !== "updated" || (receipt.session_id && receipt.session_id !== id)) {
        c.notice.set(shell("titlePending"))
      }
    }
    if (active()) await c.refreshList()
  } catch (error) {
    if (active()) c.notice.set(error instanceof Error ? error.message : shell("unconfirmed"))
  } finally {
    c.busy.set(false)
  }
}

export function SessionRow(props: {
  session: SessionItem; chat: Conversation; close: () => void
  groupSize?: number; expanded?: boolean; toggleHistory?: () => void
  hold?: (id: string) => () => void
}) {
  const c = props.chat
  const id = () => props.session.id
  const title = () => props.session.title || shell("untitled")
  const active = () => id() === c.selected()
  const open = signal(false),
    editing = signal<ReturnType<Conversation["beginRename"]> | null>(null),
    name = signal("")
  const placement = signal<{ origin: Origin; title: string; kind: "section" | "category" } | null>(null)
  const quick = signal("")
  const origin = () => originOf(c.base(), props.session)
  const supported = () =>
    !!origin() &&
    (c as Conversation & { features?: () => string[] }).features?.().includes("sessions.project_category_list.v1")
  const local = () => props.session.chat_transport === "local-jsonl" || isLocalTextChatId(id())
  const history = () => historyTarget(c.base(), props.session, active() ? c.info()?.birth : undefined, c.historyLifetimes?.(id()))
  const pending = signal<Pending | null>(null)
  const hold = props.hold
  if (hold) effect(() => {
    // Holding a row changes the list projection. Only observe the editor's own lifecycle.
    if (open() || editing() || placement() || quick() || pending())
      untracked(() => { if (props.session.created_by_schedule_id) cleanup(hold(id())) })
  })
  const remove = () => pending()?.kind === "delete"
  const generate = () => pending()?.kind === "generate"
  const locked = () => c.busy() || c.connecting() || !!c.peerLocked?.()
  const ongoing = () => props.session.is_running || (active() && c.running())
  const restricted = () =>
    !history() || ongoing() || props.session.thinking_mode === "ultra" || (active() && c.info()?.mode === "ultra")
  // Keep navigation and copying available while an edit is unresolved.
  const awaitingEdit = () => !!c.sidebarChecks?.has(id())
  const blocked = (key: string) => restricted() || (key === "delete" && c.hasDetachedDraft?.(id()))
  function canConfirm(task: Pending | null) {
    return (
      !!task &&
      task.current() &&
      !locked() && !awaitingEdit() &&
      task.base === c.base() &&
      task.sid === id() &&
      task.title === title() &&
      (task.kind === "generate" || (!blocked(task.kind) && sameTarget(task.target, history())))
    )
  }
  const action = (key: string, label: string, icon: Glyph, danger = false) => ({
    id: key,
    label,
    danger,
    disabled: (danger && blocked(key)) || (key !== "copy" && awaitingEdit()),
    glyph: <Icon name={icon} color={token(danger ? "destructive" : "muted-foreground")} />,
  })
  function choose(key: string) {
    if (locked() || (key !== "copy" && awaitingEdit()) || (local() && key !== "copy" && !(key === "delete" && history()))) return
    if (key === "category" || key === "section") {
      const selected = origin()
      if (selected && (key === "category" ? supported() : selected.project))
        placement.set({ origin: selected, title: title(), kind: key })
    }
    if (key === "dream" && active()) void runProjectDream(c)
    if (key === "quick" && supported()) quick.set(origin()?.project ?? "")
    if (key === "pin") void c.pin(id(), !props.session.pinned)
    if (key === "rename") {
      name.set(title())
      editing.set(c.beginRename(id()))
    }
    if (key === "copy")
      void Clipboard.writeText(id())
        .then((status) => {
          if (status === "failed") c.notice.set(shell("copyFailed"))
        })
        .catch(() => c.notice.set(shell("copyFailed")))
    if (key === "clear" || key === "delete" || key === "generate") {
      pending.set({
        kind: key,
        base: c.base(),
        sid: id(),
        title: title(),
        target: history(),
        current: historyOwner(c.base()),
      })
    }
  }
  return (
    <View
      class={
        active()
          ? "h-9 flex-row items-center rounded-[10px] bg-accent pl-1.5 pr-1"
          : "h-9 flex-row items-center rounded-[10px] pl-1.5 pr-1 hover:bg-accent"
      }
      style={{ borderLeftWidth: 2, borderColor: active() ? token("foreground") : "transparent" }}
    >
      <If
        when={!!editing()}
        else={
          <>
            <View
              testID={"session-" + id()}
              role="button"
              accessible
              focusable
              accessibilityLabel={title()}
              disabled={locked()}
              onPress={() => {
                c.select(id())
                props.close()
              }}
              class="h-full min-w-0 flex-1 flex-row items-center gap-2"
            >
              <Icon
                name={
                  props.session.pinned
                    ? "pin"
                    : props.session.has_pending_question
                      ? "help"
                      : props.session.is_running
                        ? "bolt"
                          : props.session.last_run_status === "error" || failedSchedule(props.session)
                          ? "alert"
                          : "chat"
                }
                size={14}
                color={
                  (props.session.last_run_status === "error" || failedSchedule(props.session)) && !props.session.pinned
                    ? token("destructive") : undefined
                }
              />
              <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{title()}</Text>
            </View>
            <If when={(props.groupSize ?? 0) > 1}>
              <View testID={"schedule-group-" + id()} accessibilityLabel={text("schedule_history") + " " + props.groupSize}
                accessible focusable role="button" accessibilityState={{ expanded: props.expanded }}
                onPress={props.toggleHistory} focusVisibleStyle={focusRing()}
                class="h-7 flex-row items-center gap-1 rounded-lg px-1 hover:bg-card">
                <Icon name={props.expanded ? "down" : "next"} size={12} />
                <Text class="text-xs text-muted-foreground">{props.groupSize}</Text>
              </View>
            </If>
            <Menu
              id={"actions-" + id()}
              open={open()}
              setOpen={open.set}
              width={Math.max(
                origin()?.project || supported() ? 174 : 134,
                58 + text("conversation_clear_action").length * 8,
              )}
              align="center"
              trigger={
                <View
                  testID={"more-" + id()}
                  role="button"
                  focusable
                  accessible
                  accessibilityLabel={text("session_actions_e6f6d875")}
                  disabled={locked()}
                  class={
                    active() || open()
                      ? "size-6 items-center justify-center rounded-md hover:bg-card"
                      : "size-6 items-center justify-center rounded-md opacity-0 hover:opacity-100 focus:opacity-100"
                  }
                  tooltip={hint(text("session_actions_e6f6d875"), open())}
                >
                  <Icon name="more" />
                </View>
              }
              options={
                local()
                  ? [
                      action("copy", text("copy_session_id_7df96a6b"), "copy"),
                      ...(history() ? [action("delete", text("delete_2f9daa82"), "trash", true)] : []),
                    ]
                  : id() === "bamboo-default-supervisor"
                    ? [action("copy", text("copy_session_id_7df96a6b"), "copy")]
                    : [
                        action("pin", props.session.pinned ? text("unpin_c92179b7") : text("pin_173f88d2"), "pin"),
                        action("rename", text("rename_0d0cbac2"), "edit"),
                        action("generate", text("generate_title_with_ai_f327dbdd"), "stars"),
                        ...(active() && typeof c.owner === "function" && canDream(c)
                          ? [
                              {
                                ...action(
                                  "dream",
                                  dreamRunning(c) ? text("project_dream_running") : text("project_dream_run"),
                                  "stars",
                                ),
                                disabled: awaitingEdit() || dreamRunning(c),
                              },
                            ]
                          : []),
                        ...(supported() ? [action("category", shell("moveCategory"), "blocks")] : []),
                        ...(origin()?.project ? [action("section", shell("moveGroup"), "book")] : []),
                        ...(origin()?.project && supported() ? [action("quick", shell("projectTask"), "new")] : []),
                        action("copy", text("copy_session_id_7df96a6b"), "copy"),
                        action("clear", text("conversation_clear_action"), "refresh", true),
                        action("delete", text("delete_2f9daa82"), "trash", true),
                      ]
              }
              choose={choose}
            />
          </>
        }
      >
        <TextField
          testID="rename"
          autoFocus
          accessibilityLabel={text("rename_0d0cbac2")}
          value={name()}
          onChange={(e) => name.set(e.value)}
          variant="compact"
          class="h-8 flex-1 px-2"
          onKeyDown={(e) => {
            if (e.key === "Escape") editing.set(null)
          }}
          onBlur={() => editing.set(null)}
          onSubmit={() => {
            const save = editing()
            if (save && name().trim())
              void save(name()).then((ok) => {
                if (ok && editing() === save) editing.set(null)
              })
          }}
        />
      </If>
      <If when={!!placement()}>
        <PlacementDialog
          chat={c}
          origin={placement()!.origin}
          title={placement()!.title}
          kind={placement()!.kind}
          close={() => placement.set(null)}
        />
      </If>
      <If when={!!quick()}>
        <QuickTaskDialog chat={c} project={quick()} close={() => quick.set("")} />
      </If>
      <If when={Boolean(pending())}>
        <Modal
          title={
            remove()
              ? text("delete_session_d51250d1")
              : generate()
                ? text("generate_title_with_ai_f327dbdd")
                : text("conversation_clear_title")
          }
          action={
            remove() ? text("delete_2f9daa82") : generate() ? shell("generate") : text("conversation_clear_action")
          }
          compact
          subject={pending()?.kind === "clear" ? pending()?.title + " · " + pending()?.sid : undefined}
          detail={pending()?.kind === "clear" ? text("conversation_clear_limits") : undefined}
          danger={!generate()}
          disabled={!canConfirm(pending())}
          width={remove() ? 384 : 512}
          description={
            remove()
              ? text("delete_session_description").replace("{{title}}", () => pending()?.title ?? "")
              : generate()
                ? shell("generateHint").replace("{{title}}", title)
                : text("conversation_clear_impact")
          }
          cancel={() => pending.set(null)}
          confirm={() => {
            const task = pending()
            if (!task || !canConfirm(task)) return
            pending.set(null)
            void apply(c, task)
          }}
        />
      </If>
    </View>
  )
}
