import { isLocalTextChatId, loopback } from "./LocalChat"
import { originOf, type Origin } from "./SessionPlacement"
import { PlacementDialog } from "./PlacementDialog"
import { QuickTaskDialog } from "./QuickTaskDialog"
import { uiZhCn } from "../../src/shared/i18n/resources/ui-zh-CN"
import { Clipboard, Text, View, signal, token } from "nsh"
import { Input } from "nsh/base"
import type { SessionItem } from "./BambooChat"
import { clearMessages, readSession, request, sessionURL } from "./BambooSession"
import type { Conversation } from "./conversation"
import { Menu, Modal, hint } from "./ui"
import { Icon, type Glyph } from "./Icons"

type Operation = "clear" | "delete" | "generate"

async function apply(
  c: Conversation,
  base: string,
  id: string,
  action: Operation,
  title: string,
  localCreated?: string,
) {
  if (c.busy() || c.connecting() || c.peerLocked?.() || base !== c.base() || !c.list().some((s) => s.id === id)) return
  const url = sessionURL({ base, session: id })
  c.busy.set(true)
  c.notice.set("")
  try {
    if (action !== "generate") {
      const current = await readSession({ base, session: id })
      const allowed = localCreated
        ? action === "delete" &&
          loopback(base) &&
          isLocalTextChatId(id) &&
          current.localText &&
          current.canSend &&
          current.created === localCreated
        : current.editable
      if (!allowed || (current.title || "未命名会话") !== title || id === "bamboo-default-supervisor") {
        throw Error("会话已变更或不可编辑，请刷新后重试")
      }
    }
    if (action === "delete") {
      const response = await request(url, { method: "DELETE" })
      if (localCreated && response.status !== 200) throw Error("未确认删除本机快速对话")
      c.forgetSession(id)
    } else if (action === "clear") {
      await clearMessages({ base, session: id })
      c.reloadSession(id, true)
    } else {
      const receipt = await (await request(url + "/regenerate-title?wait=true", { method: "POST" }, 35000)).json()
      c.reloadSession(id)
      if (receipt?.status !== "updated" || (receipt.session_id && receipt.session_id !== id)) {
        c.notice.set("标题尚未更新，请稍后刷新会话")
      }
    }
    await c.refreshList()
  } catch (error) {
    c.notice.set(error instanceof Error ? error.message : "操作未确认，请刷新会话")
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
  const canDeleteLocal = () =>
    loopback(c.base()) &&
    isLocalTextChatId(id()) &&
    !!props.session.created_at &&
    Number.isFinite(Date.parse(props.session.created_at))
  const pending = signal<{ localCreated?: string; kind: Operation; base: string; sid: string; title: string } | null>(
    null,
  )
  const remove = () => pending()?.kind === "delete"
  const generate = () => pending()?.kind === "generate"
  const locked = () => c.busy() || c.connecting() || !!c.peerLocked?.()
  const ongoing = () => props.session.is_running || (active() && c.running())
  const restricted = () =>
    ongoing() || props.session.thinking_mode === "ultra" || (active() && c.info()?.mode === "ultra")
  const action = (key: string, label: string, icon: Glyph, danger = false) => ({
    id: key,
    label,
    danger,
    disabled: danger && restricted(),
    glyph: <Icon name={icon} color={token(danger ? "destructive" : "muted-foreground")} />,
  })
  function choose(key: string) {
    if (locked() || (local() && key !== "copy" && !(key === "delete" && canDeleteLocal()))) return
    if (key === "category" || key === "section") {
      const selected = origin()
      if (selected && (key === "category" ? supported() : selected.project))
        placement.set({ origin: selected, title: title(), kind: key })
    }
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
        localCreated: local() ? props.session.created_at : undefined,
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
                      ...(canDeleteLocal() ? [action("delete", "删除", "trash", true)] : []),
                    ]
                  : id() === "bamboo-default-supervisor"
                    ? [action("copy", "复制会话 ID", "copy")]
                    : [
                        action("pin", props.session.pinned ? "取消置顶" : "置顶", "pin"),
                        action("rename", "重命名", "edit"),
                        action("generate", "AI 生成标题", "stars"),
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
        <Input
          testID="rename"
          autoFocus
          accessibilityLabel="重命名"
          value={name()}
          onChange={(e) => name.set(e.value)}
          class="h-8 flex-1 rounded-md border border-input bg-background px-2 text-sm text-foreground"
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
          subject={pending()?.kind === "clear" ? title() + " · " + id() : undefined}
          detail={pending()?.kind === "clear" ? uiZhCn.conversation_clear_limits : undefined}
          danger={!generate()}
          disabled={locked() || pending()?.title !== title() || (!generate() && restricted())}
          width={remove() ? 384 : 512}
          description={
            remove()
              ? uiZhCn.delete_session_description.replace("{{title}}", () => title())
              : generate()
                ? "使用已配置的模型为「" + title() + "」生成新标题，可能产生模型费用。"
                : uiZhCn.conversation_clear_impact
          }
          cancel={() => pending.set(null)}
          confirm={() => {
            const task = pending()
            pending.set(null)
            if (task && task.sid === id() && task.title === title() && (task.kind === "generate" || !restricted()))
              void apply(c, task.base, task.sid, task.kind, task.title, task.localCreated)
          }}
        />
      </If>
    </View>
  )
}
