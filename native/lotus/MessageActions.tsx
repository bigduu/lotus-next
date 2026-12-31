import { Button, hint, Icon, Menu, Modal, TextField, type Choice } from "../lotus-kit"
import { Clipboard, cleanup, signal, View } from "nsh"
import { validRevision, type SessionSnapshot } from "./BambooSession"
import type { TranscriptRow } from "./messageProjection"
import type { InteractiveConversation } from "./ChatView"
import { messageOperations, type Source, type Selection } from "./MessageOperations"
import type { CheckpointPreview } from "./MessageOperations"
import { sensitive } from "./ConversationHistory"
import { sideReference } from "./SideReference"
import { lessonVisit, sameVisit, type LessonVisit } from "./LessonCorrections"
import { LessonDialog } from "./LessonDialog"
import { text as label } from "./preferences"

type Details = SessionSnapshot & { birth?: string; lastRunStatus?: string; resumeInterrupted?: boolean }
function source(c: InteractiveConversation): Source | null {
  const info = c.info() as Details | null
  if (
    c.executionBlocked?.() ||
    c.busy() ||
    c.connecting() ||
    c.running() ||
    c.loading() ||
    !c.selected() ||
    c.selected() === "bamboo-default-supervisor" ||
    !info?.canSend ||
    !validRevision(info.etag)
  )
    return null
  return { base: c.base(), session: c.selected(), birth: info.birth, etag: info.etag }
}
function same(c: InteractiveConversation, origin: Source) {
  const value = c.info() as Details | null
  return (
    !c.executionBlocked?.() &&
    c.base() === origin.base &&
    c.selected() === origin.session &&
    origin.birth === value?.birth &&
    origin.etag === value?.etag &&
    !!value.canSend &&
    !c.running()
  )
}
function selection(c: InteractiveConversation, row: TranscriptRow): Selection | undefined {
  const state = c.lines()
  if (
    !row.id ||
    row.historyIndex === undefined ||
    !state.window ||
    !row.content.trim() ||
    state.window.ids.indexOf(row.id) !== state.window.ids.lastIndexOf(row.id)
  )
    return
  const i = state.history.findIndex(
    (m) => m.historyIndex === row.historyIndex && m.id === row.id && m.content === row.content,
  )
  if (i < 0) return
  const previous = state.history[i - 1]
  const user = state.history
    .slice(0, i)
    .reverse()
    .find((m) => m.role === "user")
  const unique = (m: TranscriptRow | undefined) =>
    m && m.id && state.window!.ids.indexOf(m.id) === state.window!.ids.lastIndexOf(m.id) ? m : undefined
  return {
    row,
    previous: unique(previous),
    first: i === 0 && !state.window.before,
    latest: i === state.history.length - 1,
    question: unique(user),
  }
}
const actions = { edit: "编辑到新会话", fork: "从这里分叉", regenerate: "在分支中重新生成", restore: "恢复检查点" }
const fileActions = {
  restore_modified: "恢复已修改文件",
  restore_deleted: "还原已删除文件",
  remove_created: "删除新建文件",
}
type Action = keyof typeof actions
type Dialog = { action: Action; target: Selection; origin: Source; preview?: CheckpointPreview }
function previewText(value: CheckpointPreview) {
  const files = value.files.map((f) => fileActions[f.action] + "  " + f.path)
  const messages = value.later_messages.map(
    (m) => (m.role === "user" ? "你" : "助手") + " · " + (sensitive.test(m.excerpt) ? "已隐藏敏感内容" : m.excerpt),
  )
  return [
    "将移除此消息之后的 " + value.messages_removed + " 条记录，涉及 " + files.length + " 个文件。此操作无法撤销。",
    ...files,
    ...messages,
  ].join("\n\n")
}
export function MessageActions(props: { chat: InteractiveConversation; row: TranscriptRow }) {
  const c = props.chat,
    menu = signal(false),
    lesson = signal<LessonVisit | null>(null),
    dialog = signal<Dialog | null>(null),
    draft = signal("")
  let alive = true
  cleanup(() => {
    alive = false
  })
  const current = (d: Dialog) =>
    alive && same(c, d.origin) && JSON.stringify(selection(c, props.row)) === JSON.stringify(d.target)
  const visit = () => lessonVisit(c, source(c), props.row)
  const reviewing = () => alive && !!lesson() && sameVisit(lesson()!, visit())
  function options(): Choice[] {
    const items: Choice[] = [{ id: "copy", label: "复制消息", glyph: <Icon name="copy" /> }]
    const target = selection(c, props.row)
    if (target && c.sideTarget?.() && !c.loading() && !c.busy() && !c.executionBlocked() &&
        !c.sideIntent() && sideReference(props.row, c.lines().window?.ids))
      items.push({ id: "side", label: label("side_chat_ask_selection"), glyph: <Icon name="chat" /> })
    if (!target || !source(c)) return items
    const add = (id: Action, danger = false) => items.push({ id, label: actions[id], danger })
    add("fork")
    if (
      target.row.role === "user" &&
      !target.row.images?.length &&
      !target.row.delivered &&
      (target.first || (target.previous?.role === "assistant" && !!target.previous.content))
    )
      add("edit")
    if (target.row.role === "assistant" && target.latest && target.question && !target.question.delivered)
      add("regenerate")
    if (visit()) items.push({ id: "correction", label: label("lesson_review") })
    if (!target.latest) add("restore", true)
    return items
  }
  async function choose(id: string) {
    if (id === "side") {
      if (alive && selection(c, props.row)) c.askInSide(props.row)
      return
    }
    if (id === "copy") {
      try {
        if ((await Clipboard.writeText(props.row.content)) === "failed") throw Error()
      } catch {
        if (alive) c.notice.set("复制消息失败")
      }
      return
    }
    const origin = source(c),
      target = selection(c, props.row)
    if (!origin || !target || !options().some((v) => v.id === id)) return
    if (id === "correction") {
      if (!lesson()) lesson.set(visit() ?? null)
      return
    }
    const d: Dialog = { action: id as Action, target, origin }
    if (id === "restore") {
      c.busy.set(true)
      try {
        const ops = messageOperations(origin, () => current(d))
        d.preview = await ops.preview(target.row.id)
      } catch {
        if (alive) c.notice.set("无法核实检查点，未提交恢复请求。")
        return
      } finally {
        c.busy.set(false)
      }
    }
    if (current(d)) {
      draft.set(target.row.content)
      dialog.set(d)
    }
  }
  function detail() {
    const d = dialog()
    if (!d) return ""
    switch (d.action) {
      case "edit":
        return (
          (d.target.first ? "将创建空白会话，使用默认权限。" : "将保留上一个回答及之前的记录。") +
          "编辑内容会放入新会话的输入框，等待你发送。"
        )
      case "regenerate":
        return "从上一条提问创建分支，并重新运行。可能再次调用工具并产生费用。原会话将保持不变。"
      case "fork":
        return "保留此消息及之前的历史，在新会话中继续。"
      case "restore":
        return d.preview ? previewText(d.preview) : ""
    }
  }
  async function submit() {
    const d = dialog()
    if (!d || !source(c) || !current(d)) return
    const text = draft().trim()
    if (d.action === "edit" && !text) return
    const api = messageOperations(d.origin, () => current(d))
    dialog.set(null)
    c.busy.set(true)
    let destination = "",
      failed = false
    try {
      if (d.action === "restore") {
        if (!d.preview) throw Error()
        await api.restore(d.preview)
      } else {
        const message =
          d.action === "edit"
            ? d.target.previous?.id
            : d.action === "regenerate"
              ? d.target.question?.id
              : d.target.row.id
        destination = await api.fork(message)
        if (d.action === "regenerate") await api.resume(destination, "branch")
      }
    } catch {
      failed = true
    } finally {
      c.busy.set(false)
      void c.refreshList()
    }
    if (!current(d)) return
    if (destination) {
      c.select(destination)
      if (c.selected() !== destination) return
      if (d.action === "edit" && !c.draft()) c.draft.set(text)
      if (failed) c.notice.set("已创建分支，未确认重新生成。请核对新会话的权限和运行状态。")
    } else {
      if (d.action === "restore") c.reloadSession(d.origin.session, true)
      if (failed) c.notice.set("操作未确认，请核对最新会话和工作区。")
    }
  }
  return (
    <View class={props.row.role === "user" ? "mr-1 self-center" : "absolute -left-3 top-0"}>
      <Menu
        id={"message-menu-" + props.row.id}
        open={menu()}
        setOpen={menu.set}
        options={menu() ? options() : []}
        width={194}
        align={props.row.role === "user" ? "end" : "start"}
        choose={(id) => void choose(id)}
        trigger={
          <View
            role="button"
            focusable
            accessible
            testID={"message-actions-" + props.row.id}
            accessibilityLabel="消息操作"
            tooltip={hint("消息操作", menu())}
            class="size-6 items-center justify-center rounded-lg opacity-0 hover:bg-accent hover:opacity-100 focus:opacity-100"
          >
            <Icon name="more" size={14} />
          </View>
        }
      />
      <If when={!!lesson()}>
        <LessonDialog visit={lesson()!} current={reviewing} close={() => lesson.set(null)} />
      </If>
      <If when={!!dialog()}>
        <Modal
          title={actions[dialog()!.action]}
          action={
            dialog()?.action === "edit"
              ? "创建并编辑"
              : dialog()?.action === "restore"
                ? "确认恢复"
                : dialog()?.action === "fork"
                  ? "创建分支"
                  : "重新生成"
          }
          cancel={() => dialog.set(null)}
          description={detail()}
          danger={dialog()?.action === "restore"}
          disabled={!source(c) || !dialog() || !current(dialog()!) || (dialog()?.action === "edit" && !draft().trim())}
          confirm={() => void submit()}
        >
          <If when={dialog()?.action === "edit"}>
            <TextField
              testID="edit-message"
              variant="textarea"
              class="h-28 w-full p-2"
              value={draft()}
              accessibilityLabel="编辑提问"
              onChange={(e) => draft.set(e.value)}
            />
          </If>
        </Modal>
      </If>
    </View>
  )
}

export function ResumeTurn(props: { chat: InteractiveConversation }) {
  const c = props.chat
  const open = signal<{ target: Source; kind: "interrupted" | "retry" } | null>(null)
  const kind = () => {
    const details = c.info() as Details | null
    return details?.resumeInterrupted ? "interrupted" : details?.lastRunStatus === "error" ? "retry" : null
  }
  const label = () => (kind() === "retry" ? "重试失败的运行" : "继续中断的运行")
  let alive = true
  cleanup(() => {
    alive = false
  })
  async function resume() {
    const d = open()
    open.set(null)
    if (!d || !same(c, d.target) || !source(c) || d.kind !== kind()) return
    c.busy.set(true)
    let failed = false
    try {
      await messageOperations(d.target, () => alive && same(c, d.target)).resume(d.target.session, d.kind)
    } catch {
      failed = true
    } finally {
      c.busy.set(false)
    }
    if (alive && same(c, d.target)) {
      c.reloadSession(d.target.session)
      if (failed) c.notice.set("未确认恢复运行，请核对当前会话。")
    }
  }
  return (
    <If when={!!kind() && !!source(c)}>
      <View class="items-center">
        <Button
          id="resume-turn"
          compact
          label={label()}
          onPress={() => open.set({ target: source(c)!, kind: kind()! })}
        />
        <If when={!!open()}>
          <Modal
            title={label()}
            action="确认继续"
            description={
              open()?.kind === "retry"
                ? "Bamboo 会修复未配对的工具调用，可能移除相关的不完整消息。继续运行可能再次调用工具并产生费用。"
                : "将从此会话的已有上下文继续运行，可能再次调用工具并产生费用。"
            }
            cancel={() => open.set(null)}
            confirm={() => void resume()}
          />
        </If>
      </View>
    </If>
  )
}
