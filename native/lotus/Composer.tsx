import { Text, View, effect, signal, windowSize } from "nsh"
import { Input } from "nsh/base"
import { permissionModes } from "../../src/shared/i18n/permissionModes"
import { uiZhCn } from "../../src/shared/i18n/resources/ui-zh-CN"
import { Icon, IconButton } from "./Icons"
import { Menu, Modal, hint } from "./ui"
import type { Conversation } from "./conversation"
import { ModelEffortPicker } from "./ModelEffortPicker"

const options = permissionModes.map((m) => ({ id: m.value, label: uiZhCn[m.label], description: uiZhCn[m.hint] }))
function Permission(props: { chat: Conversation; locked: boolean }) {
  const c = props.chat,
    open = signal(false)
  const pending = signal<string | null>(null)
  const revision = () => JSON.stringify([c.base(), c.selected(), c.info()?.etag])
  const disabled = () => props.locked || !c.permission()
  const label = () => options.find((o) => o.id === c.permission())?.label ?? "权限模式"
  effect(() => {
    if (disabled() || (pending() && pending() !== revision())) {
      pending.set(null)
      open.set(false)
    }
  })
  return (
    <View>
      <Menu
        id="permissions"
        open={open()}
        setOpen={open.set}
        selected={c.permission() ?? undefined}
        label={c.selected() ? uiZhCn.permission_scope_session : uiZhCn.permission_scope_next}
        placement="top"
        width={320}
        trigger={
          <View
            testID="permission"
            role="button"
            focusable
            accessible
            accessibilityLabel={"权限模式 · " + label()}
            disabled={disabled()}
            tooltip={hint(label(), open() || Boolean(pending()))}
            class="h-8 flex-row items-center gap-1.5 rounded-md px-2 hover:bg-accent disabled:opacity-60"
          >
            <Icon name="shield" />
            <Text class="text-sm text-muted-foreground">{label()}</Text>
            <Icon name="down" size={12} />
          </View>
        }
        options={options}
        choose={(key) => {
          if (disabled() || key === c.permission()) return
          if (key === "auto") pending.set(revision())
          if (key === "default" || key === "bypass") void c.choosePermission(key)
        }}
      />
      <If when={Boolean(pending())}>
        <Modal
          title="允许这个会话跳过所有确认？"
          alertIcon
          danger
          action="跳过所有确认"
          description={
            "开启「不再询问」（Auto）后，「" +
            (c.info()?.title || "新会话") +
            "」运行工具时会跳过所有审批，包括高风险操作和强制确认规则。明确禁止规则、Plan/Guardian 只读边界、认证和操作系统 / 沙箱限制仍然生效。"
          }
          cancel={() => pending.set(null)}
          disabled={disabled() || pending() !== revision()}
          confirm={() => {
            const valid = !disabled() && pending() === revision()
            pending.set(null)
            if (valid) void c.choosePermission("auto")
          }}
        />
      </If>
    </View>
  )
}

export function Composer(props: { chat: Conversation }) {
  const c = props.chat,
    history = signal(false)
  const locked = () =>
    !c.base() || c.busy() || c.connecting() || c.running() || Boolean(c.selected() && !c.info()?.editable)
  const messages = () =>
    c
      .rows()
      .filter((m) => m.role === "user" && m.content)
      .slice(-15)
      .reverse()
  return (
    <View class="mx-auto w-full max-w-[856px] px-3 pb-3 pt-2">
      <View testID="composer" class="rounded-2xl border border-input bg-card p-1.5 shadow-sm">
        <Input
          testID="message-input"
          accessibilityLabel="消息"
          multiline
          submitBehavior="submit"
          value={c.draft()}
          placeholder={c.base() ? "发送消息…" : "连接 Bamboo 后开始对话"}
          disabled={!c.base() || c.busy() || c.connecting()}
          onChange={(e) => c.draft.set(e.value)}
          onSubmit={() => void c.send()}
          class="h-11 w-full px-2 pt-2 text-base text-foreground"
        />
        <View class="flex-row items-center gap-1">
          <Permission chat={c} locked={locked()} />
          <If when={windowSize().width > 440}>
            <Menu
              id="history"
              open={history()}
              setOpen={history.set}
              placement="top"
              width={320}
              trigger={
                <View
                  testID="sent"
                  disabled={c.busy() || c.connecting()}
                  role="button"
                  focusable
                  accessible
                  accessibilityLabel="已发送文本历史"
                  class="size-8 items-center justify-center rounded-lg hover:bg-accent"
                  tooltip={hint("已发送文本历史", history())}
                >
                  <Icon name="history" />
                </View>
              }
              options={
                messages().length
                  ? messages().map((m) => ({ id: m.id, label: m.content.slice(0, 70) }))
                  : [{ id: "empty", label: "暂无已发送文本", disabled: true }]
              }
              choose={(id) => {
                const text = messages().find((m) => m.id === id)?.content
                if (text && !c.busy() && !c.connecting()) c.draft.set(c.draft() + text)
              }}
            />
            <IconButton id="tasks" label="会话待办" icon="target" onPress={() => c.openPanel("session")} />
          </If>
          <View class="flex-1" />
          <ModelEffortPicker
            modelGroups={c.groups()}
            model={c.selected() ? (c.info()?.model ?? "") : (c.draftModel()?.model ?? "")}
            modelProvider={c.selected() ? c.info()?.provider : c.draftModel()?.provider}
            value={c.selected() ? (c.info()?.effort ?? "auto") : c.draftEffort()}
            onModelChange={c.chooseModel}
            onChange={c.chooseEffort}
            allowUltra={!c.selected() || c.info()?.mode === "ultra"}
            thinkingMode={c.selected() ? (c.info()?.mode ?? null) : c.draftUltra() ? "ultra" : "standard"}
            disabled={locked()}
            modelDisabled={locked()}
            allowReadOnly={Boolean(c.base())}
          />
          <IconButton
            id={c.running() ? "stop" : "send"}
            primary
            label={c.running() ? "停止生成" : "发送消息"}
            icon={c.running() ? "stop" : "send"}
            disabled={c.running() ? c.busy() || c.connecting() : !c.canSend()}
            onPress={() => {
              if (c.running()) void c.stop()
              else void c.send()
            }}
          />
        </View>
      </View>
    </View>
  )
}
