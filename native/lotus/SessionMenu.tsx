import { hint, Icon, Menu, Modal, TextField, type Glyph } from "../lotus-kit"
import { isLocalTextChatId } from "./LocalChat"
import { originOf, type Origin } from "./SessionPlacement"
import { canDream, dreamRunning, runProjectDream } from "./ProjectDream"
import { PlacementDialog } from "./PlacementDialog"
import { QuickTaskDialog } from "./QuickTaskDialog"
import { uiZhCn } from "../../src/shared/i18n/resources/ui-zh-CN"
import { Clipboard, Text, View, signal, token } from "nsh"
import type { SessionItem } from "./BambooChat"
import { changeHistory, historyTarget, sameTarget, type BatchItem } from "./SessionBatch"
import { request, sessionURL } from "./BambooSession"
import type { Conversation } from "./conversation"

type Operation = "clear" | "delete" | "generate"

type Pending = { target: BatchItem | null; kind: Operation; base: string; sid: string; title: string }

async function apply(c: Conversation, task: Pending) {
  const { base, sid: id, kind: action, target } = task
  if (c.busy() || c.connecting() || c.peerLocked?.() || base !== c.base() || !c.list().some((s) => s.id === id)) return
  const url = sessionURL({ base, session: id })
  c.busy.set(true)
  c.notice.set("")
  try {
    if (action !== "generate") {
      const stillCurrent = () => {
        if (!target || c.base() !== base || c.connecting() || c.peerLocked?.()) return false
        const rows = c.list().filter((s) => s.id === id)
        if (rows.length !== 1 || rows[0].is_running || rows[0].thinking_mode === "ultra") return false
        const selected = c.selected() === id
        if (selected && (c.running() || c.info()?.mode === "ultra")) return false
        const latest = historyTarget(base, rows[0], selected ? c.info()?.birth : undefined)
        return sameTarget(latest, target)
      }
      const result = target ? await changeHistory(target, action, stillCurrent) : "changed"
      if (base !== c.base()) return
      if (result === "changed") throw Error("会话已变更或不可编辑，请刷新后重试")
      if (result !== "saved" || !stillCurrent()) throw Error("操作未确认，请刷新会话")
      if (action === "delete") c.forgetSession(id)
      else c.reloadSession(id, true)
    } else {
      const receipt = await (await request(url + "/regenerate-title?wait=true", { method: "POST" }, 35000)).json()
      c.reloadSession(id)
      if (receipt?.status !== "updated" || (receipt.session_id && receipt.session_id !== id)) {
        c.notice.set("标题尚未更新，请稍后刷新会话")
      }
    }
    await c.refreshList()
  } catch (error) {
    if (base === c.base()) c.notice.set(error instanceof Error ? error.message : "操作未确认，请刷新会话")
  } finally {
    c.busy.set(false)
  }
}

export function SessionRow(props: { session: SessionItem; chat: Conversation; close: () => void }) {
  const c = props.chat
  const id = () => props.session.id
  const title = () => props.session.title || "未命名会话"
  const active = () => id() === c.selected()
  const open = signal(false),
    editing = signal(false),
    name = signal("")
  const placement = signal<{ origin: Origin; title: string; kind: "section" | "category" } | null>(null)
  const quick = signal("")
  const origin = () => originOf(c.base(), props.session)
  const supported = () =>
    !!origin() &&
    (c as Conversation & { features?: () => string[] }).features?.().includes("sessions.project_category_list.v1")
  const local = () => props.session.chat_transport === "local-jsonl" || isLocalTextChatId(id())
  const history = () => historyTarget(c.base(), props.session, active() ? c.info()?.birth : undefined)
  const pending = signal<Pending | null>(null)
  const remove = () => pending()?.kind === "delete"
  const generate = () => pending()?.kind === "generate"
  const locked = () => c.busy() || c.connecting() || !!c.peerLocked?.()
  const ongoing = () => props.session.is_running || (active() && c.running())
  const restricted = () =>
    !history() || ongoing() || props.session.thinking_mode === "ultra" || (active() && c.info()?.mode === "ultra")
  function canConfirm(task: Pending | null) {
    return (
      !!task &&
      !locked() &&
      task.base === c.base() &&
      task.sid === id() &&
      task.title === title() &&
      (task.kind === "generate" || (!restricted() && sameTarget(task.target, history())))
    )
  }
  const action = (key: string, label: string, icon: Glyph, danger = false) => ({
    id: key,
    label,
    danger,
    disabled: danger && restricted(),
    glyph: <Icon name={icon} color={token(danger ? "destructive" : "muted-foreground")} />,
  })
  function choose(key: string) {
    if (locked() || (local() && key !== "copy" && !(key === "delete" && history()))) return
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
      editing.set(true)
    }
    if (key === "copy")
      void Clipboard.writeText(id())
        .then((status) => {
          if (status === "failed") c.notice.set("复制失败")
        })
        .catch(() => c.notice.set("复制失败"))
    if (key === "clear" || key === "delete" || key === "generate")
      pending.set({
        kind: key,
        base: c.base(),
        sid: id(),
        title: title(),
        target: history(),
      })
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
        when={editing()}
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
                        : props.session.last_run_status === "error"
                          ? "alert"
                          : "chat"
                }
                size={14}
                color={
                  props.session.last_run_status === "error" && !props.session.pinned ? token("destructive") : undefined
                }
              />
              <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{title()}</Text>
            </View>
            <Menu
              id={"actions-" + id()}
              open={open()}
              setOpen={open.set}
              width={origin()?.project || supported() ? 174 : 134}
              align="center"
              trigger={
                <View
                  testID={"more-" + id()}
                  role="button"
                  focusable
                  accessible
                  accessibilityLabel="会话操作"
                  disabled={locked()}
                  class={
                    active() || open()
                      ? "size-6 items-center justify-center rounded-md hover:bg-card"
                      : "size-6 items-center justify-center rounded-md opacity-0 hover:opacity-100 focus:opacity-100"
                  }
                  tooltip={hint("会话操作", open())}
                >
                  <Icon name="more" />
                </View>
              }
              options={
                local()
                  ? [
                      action("copy", "复制会话 ID", "copy"),
                      ...(history() ? [action("delete", "删除", "trash", true)] : []),
                    ]
                  : id() === "bamboo-default-supervisor"
                    ? [action("copy", "复制会话 ID", "copy")]
                    : [
                        action("pin", props.session.pinned ? "取消置顶" : "置顶", "pin"),
                        action("rename", "重命名", "edit"),
                        action("generate", "AI 生成标题", "stars"),
                        ...(active() && typeof c.owner === "function" && canDream(c)
                          ? [
                              {
                                ...action(
                                  "dream",
                                  dreamRunning(c) ? uiZhCn.project_dream_running : uiZhCn.project_dream_run,
                                  "stars",
                                ),
                                disabled: dreamRunning(c),
                              },
                            ]
                          : []),
                        ...(supported() ? [action("category", "移动到分类", "blocks")] : []),
                        ...(origin()?.project ? [action("section", "移动到项目分组", "book")] : []),
                        ...(origin()?.project && supported() ? [action("quick", "项目快速任务", "new")] : []),
                        action("copy", "复制会话 ID", "copy"),
                        action("clear", uiZhCn.conversation_clear_action, "refresh", true),
                        action("delete", "删除", "trash", true),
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
          accessibilityLabel="重命名"
          value={name()}
          onChange={(e) => name.set(e.value)}
          variant="compact"
          class="h-8 flex-1 px-2"
          onKeyDown={(e) => {
            if (e.key === "Escape") editing.set(false)
          }}
          onBlur={() => editing.set(false)}
          onSubmit={() => {
            if (name().trim())
              void c.rename(id(), name()).then((ok) => {
                if (ok) editing.set(false)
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
          title={remove() ? "删除会话" : generate() ? "AI 生成标题" : uiZhCn.conversation_clear_title}
          action={remove() ? "删除" : generate() ? "生成标题" : uiZhCn.conversation_clear_action}
          compact
          subject={pending()?.kind === "clear" ? pending()?.title + " · " + pending()?.sid : undefined}
          detail={pending()?.kind === "clear" ? uiZhCn.conversation_clear_limits : undefined}
          danger={!generate()}
          disabled={!canConfirm(pending())}
          width={remove() ? 384 : 512}
          description={
            remove()
              ? uiZhCn.delete_session_description.replace("{{title}}", () => pending()?.title ?? "")
              : generate()
                ? "使用已配置的模型为「" + title() + "」生成新标题，可能产生模型费用。"
                : uiZhCn.conversation_clear_impact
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
