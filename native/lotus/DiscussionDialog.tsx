import { Clipboard, Scroll, Text, View, signal, cleanup, untracked } from "nsh"
import { Input, Switch } from "nsh/base"
import { SelectField } from "./SelectField"
import { Button, Modal } from "./ui"
import { settingsField } from "./settingsStyle"
import {
  type DiscussionClient,
  type Binding,
  type Member,
  type Guest,
  type Permissions,
  fits,
  roomError,
} from "./DiscussionService"
import { ensure, type ProjectSession, type ProjectSummary } from "./ProjectService"
import { text } from "./preferences"

const names = {
  create: "创建讨论组",
  add: "添加成员",
  edit: "编辑成员",
  remove: "移出成员",
  invite: "邀请来宾",
  guest: "修改来宾权限",
  revoke: "撤销来宾权限",
  rename: "重命名讨论组",
  archive: "归档讨论组",
  restore: "恢复讨论组",
  delete: "删除讨论组",
  move: "移动讨论组",
}
export type DialogChoice = { action: keyof typeof names; room?: Binding; member?: Member; guest?: Guest }
export function ToggleRow(props: {
  id: string
  title: string
  value: boolean
  set: (v: boolean) => void
  disabled: boolean
}) {
  return (
    <View class="flex-row items-center gap-3 py-1">
      <Text class="min-w-0 flex-1 text-sm text-foreground">{props.title}</Text>
      <Switch
        testID={props.id}
        accessibilityLabel={props.title}
        checked={props.value}
        disabled={props.disabled}
        onChange={(e) => props.set(e.checked)}
        trackClass="h-5 w-9 justify-center rounded-full bg-input p-0.5 checked:bg-primary disabled:opacity-50"
        thumbClass="size-4 rounded-full bg-background checked:translate-x-4"
      />
    </View>
  )
}
export function DiscussionDialog(props: {
  choice: DialogChoice
  api: DiscussionClient
  current: string
  close: () => void
  finish: (room: Binding | null, note?: string) => void
}) {
  const { action, room, member, guest } = props.choice,
    api = props.api
  const adding = action === "create" || action === "add",
    managing = action === "edit" || action === "guest"
  const link = room?.local_members.find((l) => l.member_id === member?.id)
  const role = signal(member?.role ?? ""),
    name = signal(""),
    title = signal(action === "rename" ? room!.title : ""),
    session = signal("")
  const projects = signal<ProjectSummary[]>([]),
    project = signal(""),
    section = signal("")
  const participation = api.has("participation"),
    wake = signal(participation),
    auto = signal(link?.auto_participate ?? false)
  const permissions = signal<Permissions>(guest?.permissions ?? { read: true, post: true, invite: false })
  const sessions = signal<ProjectSession[]>([]),
    next = signal<number | null>(null),
    busy = signal(false),
    error = signal("")
  const destructive = ["remove", "delete", "archive", "revoke"].includes(action)
  const projectRow = () => projects().find((p) => p.id === project())
  const suitable = () => sessions().find((s) => s.id === session())
  const allowed = () => {
    if (busy()) return false
    if (
      (action === "create" || action === "rename") &&
      (!title().trim() || !fits(title().trim(), 160) || title().trim() === room?.title)
    )
      return false
    if (adding && (!name().trim() || !fits(name().trim(), 96) || (!suitable() && session() !== "@new"))) return false
    if ((adding || action === "edit") && (!role().trim() || !fits(role().trim(), 512))) return false
    if ((action === "invite" || action === "guest") && !(permissions().read || permissions().post)) return false
    if (action === "guest" && !fits(role().trim(), 160)) return false
    if (action === "move" && !projectRow()) return false
    if (action === "delete" && title() !== room?.title) return false
    return true
  }
  let live = true,
    attempt: { key: string; id: string } | undefined,
    created: { name: string; operation: string; id?: string } | undefined
  cleanup(() => {
    live = false
  })
  async function prepare(offset = 0) {
    if (busy()) return
    busy.set(true)
    error.set("")
    try {
      if (adding) {
        const response = await api.sessions(offset)
        if (!live) return
        const known = new Set([...sessions().map((s) => s.id), ...(room?.local_members.map((m) => m.session_id) ?? [])])
        const items = response.items.filter((row) => !known.has(row.id))
        sessions.set([...sessions(), ...items])
        next.set(response.next)
        if (!offset && items.some((s) => s.id === props.current)) session.set(props.current)
      } else if (action === "move") {
        const options = await api.projects()
        if (live) projects.set(options)
      }
    } catch (e) {
      if (live) error.set(roomError(e))
    } finally {
      if (live) busy.set(false)
    }
  }
  if (adding || action === "move") untracked(() => void prepare())
  const done = (result: Binding | null, note?: string) => {
    if (live) props.finish(result, note)
  }
  let inviteUrl: string | undefined
  async function submit() {
    if (!allowed()) return
    busy.set(true)
    error.set("")
    try {
      await api.verify()
      if (!live) return
      if (adding) {
        const display = name().trim()
        let id = session()
        if (id === "@new") {
          if (!created) created = { name: display, operation: crypto.randomUUID() }
          if (!created.id) created.id = await api.createSession(created.name, created.operation)
          id = created.id
        } else await api.checkSession(id, suitable()!.created_at)
        if (!live) return
        const settings = {
          session_id: id,
          name: display,
          role: role().trim(),
          wake_on_mention: wake(),
          auto_participate: participation ? auto() : undefined,
        }
        const key = JSON.stringify([title().trim(), settings])
        if (attempt?.key !== key) attempt = { key, id: crypto.randomUUID() }
        done(await api.save(title().trim(), settings, attempt.id, room))
        return
      }
      if (!room) return
      switch (action) {
        case "invite": {
          inviteUrl ??= await api.invite(room, permissions())
          if (!live) return
          const copied = await Clipboard.writeText(inviteUrl)
          if (copied === "failed") {
            error.set("无法复制，请重试。")
            return
          }
          done(room, copied === "written" ? "一次性邀请链接已复制" : "已请求复制邀请链接")
          return
        }
        case "guest":
        case "revoke":
          await api.guest(
            room,
            member!.id,
            action === "guest" ? { role: role().trim(), permissions: permissions() } : undefined,
          )
          done(room)
          return
        case "remove":
        case "edit":
          done(
            await api.role(
              room,
              member!.id,
              action === "edit"
                ? {
                    role: role().trim(),
                    auto_participate: participation && auto() !== !!link?.auto_participate ? auto() : undefined,
                  }
                : undefined,
            ),
          )
          return
        case "rename":
          done(await api.manage(room, { action, title: title().trim() }))
          return
        case "archive":
        case "restore":
          done(await api.manage(room, { action }))
          return
        case "delete":
          done(await api.manage(room, { action, confirm_title: title() }))
          return
        case "move": {
          const row = projectRow()!
          ensure(!section() || row.sidebar?.sections.some((s) => s.id === section()))
          done(
            await api.manage(room, {
              action,
              project_revision: row.revision,
              placement: { project_id: row.id, section_id: section() || null },
            }),
          )
          return
        }
      }
    } catch (e) {
      if (live) error.set(roomError(e, true))
    } finally {
      if (live) busy.set(false)
    }
  }
  return (
    <Modal
      compact
      width={500}
      title={names[action]}
      danger={destructive}
      cancel={() => {
        if (!busy()) props.close()
      }}
      confirm={() => void submit()}
      disabled={!allowed()}
      action={
        busy()
          ? "请稍候…"
          : action === "invite"
            ? "创建并复制链接"
            : destructive
              ? names[action]
              : action === "create"
                ? "创建"
                : "保存"
      }
    >
      <Scroll class="min-h-0 shrink">
        <View class="gap-3 py-2">
          <If when={!!room}>
            <Text class="text-sm font-medium text-foreground">
              {"# " + room?.title + (member ? " · " + member.name : "")}
            </Text>
          </If>
          <If when={destructive}>
            <Text class="text-sm text-muted-foreground">
              {action === "remove"
                ? "该成员将不再收到讨论组的消息。"
                : action === "archive"
                  ? "归档后可在已归档列表中恢复。"
                  : action === "delete"
                    ? "此操作会永久删除讨论组及消息。请输入完整组名确认。"
                    : "来宾将失去此讨论组的访问权限。"}
            </Text>
          </If>
          <If when={action === "create" || action === "rename" || action === "delete"}>
            <Input
              testID="room-title"
              accessibilityLabel="讨论组名称"
              placeholder="讨论组名称"
              value={title()}
              onChange={(e) => title.set(e.value)}
              readonly={busy()}
              class={settingsField}
            />
          </If>
          <If when={adding}>
            <Text class="text-xs text-muted-foreground">关联会话</Text>
            <SelectField
              id="room-session"
              label="关联会话"
              placeholder="选择会话"
              searchable
              value={session()}
              disabled={busy() || !!created}
              onChange={session.set}
              options={[
                { value: "@new", label: "创建独立会话" },
                ...sessions().map((s) => ({ value: s.id, label: s.title || s.id })),
              ]}
            />
            <If when={next() !== null}>
              <Button
                id="room-session-more"
                label="加载更多会话"
                disabled={busy()}
                compact
                onPress={() => void prepare(next()!)}
              />
            </If>
            <If when={session() === "@new"}>
              <Text class="text-xs text-muted-foreground">
                保存时会先创建一个独立会话。若后续步骤失败，此会话仍会保留。
              </Text>
            </If>
            <Input
              testID="room-name"
              accessibilityLabel="显示名"
              placeholder="成员显示名"
              readonly={busy() || !!created}
              value={name()}
              onChange={(e) => name.set(e.value)}
              class={settingsField}
            />
          </If>
          <If when={adding || managing}>
            <Text class="text-xs text-muted-foreground">成员职责</Text>
            <If when={action !== "guest"}>
              <SelectField
                id="room-presets"
                label="角色预设"
                placeholder="选择预设职责（可选）"
                value=""
                disabled={busy()}
                onChange={role.set}
                options={[
                  { value: text("discussion_preset_implementer_role"), label: text("discussion_preset_implementer") },
                  { value: text("discussion_preset_reviewer_role"), label: text("discussion_preset_reviewer") },
                  { value: text("discussion_preset_researcher_role"), label: text("discussion_preset_researcher") },
                ]}
              />
            </If>
            <Input
              testID="room-role"
              multiline
              accessibilityLabel="职责"
              placeholder="描述成员职责"
              readonly={busy()}
              value={role()}
              onChange={(e) => role.set(e.value)}
              class="h-20 rounded-lg border border-input p-3 text-sm text-foreground"
            />
          </If>
          <If when={adding}>
            <ToggleRow id="room-wake" title="被 @ 时唤醒" value={wake()} set={wake.set} disabled={busy()} />
          </If>
          <If when={(adding || action === "edit") && participation}>
            <ToggleRow id="room-auto" title="自动参与讨论" value={auto()} set={auto.set} disabled={busy()} />
            <If when={auto()}>
              <Text class="text-xs text-muted-foreground">成员可主动响应新消息，可能消耗模型额度。</Text>
            </If>
          </If>
          <If when={action === "move"}>
            <SelectField
              id="room-project"
              label="项目"
              searchable
              placeholder="选择目标项目"
              disabled={busy()}
              value={project()}
              onChange={(v) => {
                project.set(v)
                section.set("")
              }}
              options={projects().map((p) => ({ value: p.id, label: p.name }))}
            />
            <If when={!!projectRow()}>
              <SelectField
                id="room-section"
                label="分组"
                value={section()}
                disabled={busy()}
                onChange={section.set}
                options={[
                  { value: "", label: "未分组" },
                  ...(projectRow()?.sidebar?.sections ?? []).map((s) => ({ value: s.id, label: s.name })),
                ]}
              />
            </If>
          </If>
          <If when={action === "invite" || action === "guest"}>
            <If when={action === "invite"}>
              <Text class="text-sm text-muted-foreground">
                将一次性邀请链接复制到剪贴板，持有链接的来宾可按以下权限加入。请只交给指定来宾。
              </Text>
            </If>
            <Each of={["read", "post", "invite"] as const} key={(k) => k}>
              {(k) => (
                <ToggleRow
                  id={"guest-" + k()}
                  title={{ read: "查看历史消息和成员", post: "发送消息", invite: "邀请他人" }[k()]}
                  value={permissions()[k()]}
                  set={(v) => permissions.set({ ...permissions(), [k()]: v })}
                  disabled={busy() || !!inviteUrl}
                />
              )}
            </Each>
          </If>
          <If when={!!error()}>
            <Text testID="room-editor-error" class="text-sm text-destructive">
              {error()}
            </Text>
          </If>
        </View>
      </Scroll>
    </Modal>
  )
}
