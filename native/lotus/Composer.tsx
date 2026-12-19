import { loopback } from "./LocalChat"
import { ContextChips, DraftOptions } from "./DraftContext"
import { createComposerSuggestions, ComposerSuggestions } from "./ComposerSuggestions"
import { ContextRing } from "./ContextRing"
import { AttachmentStrip } from "./AttachmentStrip"
import { fileLimit } from "./attachments"
import { createDraftCompletion } from "./draftCompletion"
import { text as tr } from "./preferences"
import { Text, View, effect, signal, windowSize } from "nsh"
import { Input } from "nsh/base"
import { permissionModes } from "../../src/shared/i18n/permissionModes"
import { Icon, IconButton } from "./Icons"
import { Menu, Modal, hint } from "./ui"
import type { Conversation } from "./conversation"
import { ModelEffortPicker } from "./ModelEffortPicker"

const options = () => permissionModes.map((m) => ({ id: m.value, label: tr(m.label), description: tr(m.hint) }))
function Permission(props: { chat: Conversation; locked: boolean }) {
  const c = props.chat,
    open = signal(false)
  const pending = signal<string | null>(null)
  const revision = () => JSON.stringify([c.base(), c.selected(), c.info()?.etag])
  const disabled = () => props.locked || !c.permission()
  const label = () => options().find((o) => o.id === c.permission())?.label ?? "权限模式"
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
        label={c.selected() ? tr("permission_scope_session") : tr("permission_scope_next")}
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
        options={options()}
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
            (c.info()?.title || tr("new_session_c57c30bc")) +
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

export function Composer(props: { chat: Conversation; secondary?: boolean; compact?: boolean; welcome?: boolean }) {
  const c = props.chat,
    history = signal(false)
  const mode = () => !!c.localText?.()
  const readOnly = () => mode() && !loopback(c.base())
  const completion = createDraftCompletion(c)
  const suggestions = createComposerSuggestions(c, completion)
  const locked = () =>
    !c.base() || c.busy() || c.connecting() || c.running() || Boolean(c.selected() && !c.info()?.editable)
  const messages = () =>
    c
      .rows()
      .filter((m) => m.role === "user" && m.content)
      .slice(-15)
      .reverse()
  return (
    <View
      class={
        props.welcome ? "mx-auto w-full max-w-[664px] px-3 pb-3 pt-1.5" : "mx-auto w-full max-w-[856px] px-3 pb-3 pt-2"
      }
    >
      <If when={c.routingStale()}>
        <Text testID="pending-import" class="p-2 text-sm text-muted-foreground">
          模型配置待核实，发送和补全已暂停。请在配置分享中查询进度。若无待确认的导入，请重新连接。
        </Text>
      </If>
      <View
        testID="composer"
        class={
          props.welcome
            ? "rounded-[22px] border border-input bg-background p-2.5 shadow-sm"
            : "rounded-2xl border border-input bg-card p-1.5 shadow-sm"
        }
      >
        <If when={mode()}>
          <Text testID="local-chat" class="px-2 pt-1 text-xs text-muted-foreground">
            {readOnly()
              ? "本机快速对话 · 远程连接仅可查看"
              : c.selected()
                ? "本机快速对话 · 仅支持纯文字"
                : "本机快速对话 · 仅支持纯文字，服务不可用时将使用普通会话"}
          </Text>
        </If>
        <AttachmentStrip chat={c} />
        <ContextChips chat={c} />
        <If when={c.contextOpen()}>
          <DraftOptions chat={c} close={() => c.contextOpen.set(false)} />
        </If>
        <ComposerSuggestions model={suggestions} />
        <Input
          testID="message-input"
          pasteMaxSize={fileLimit}
          onPaste={(e) => {
            if (mode() && (e.tooLarge.length || e.files.length)) c.notice.set("快速对话仅支持纯文字")
            else if (e.tooLarge.length) c.notice.set("图片不能超过 10 MB")
            else if (e.files.length) void c.images.add(e.files)
          }}
          ref={suggestions.ref}
          onFocus={() => completion.focused.set(true)}
          onBlur={() => completion.focused.set(false)}
          onCompositionChange={(e) => completion.composing.set(e.composing)}
          onSelectionChange={suggestions.selection}
          accessibilityLabel="消息"
          multiline
          submitBehavior="submit"
          value={c.draft()}
          placeholder={
            props.welcome
              ? "描述任务，或粘贴内容..."
              : c.base()
                ? tr("send_a_message_ae2f86f0")
                : "连接 Bamboo 后开始对话"
          }
          disabled={readOnly() || !c.base() || c.busy() || c.connecting()}
          onChange={(e) => c.draft.set(e.value)}
          onSubmit={suggestions.submit}
          class={
            props.welcome
              ? "h-[59px] w-full px-2 pt-2 text-base text-foreground"
              : "h-11 w-full px-2 pt-2 text-base text-foreground"
          }
        />
        <If when={!!completion.suffix() && !suggestions.open()}>
          <View
            testID="draft-suggestion"
            role="button"
            accessible
            focusable={false}
            accessibilityLabel={tr("chat_draft_completion_announcement").replace("{{suffix}}", completion.suffix())}
            class="mx-1 mb-1 h-8 flex-row items-center gap-2 rounded-lg bg-accent px-2"
            onPress={completion.accept}
          >
            <Text class="flex-1 truncate text-sm text-muted-foreground">{completion.suffix()}</Text>
            <Text class="text-xs font-medium text-muted-foreground">→ Tab</Text>
          </View>
        </If>
        <View class="flex-row items-center gap-1">
          <If when={props.welcome && !mode()}>
            <View
              class="size-8 items-center justify-center rounded-full bg-muted hover:bg-accent"
              testID="attach-photo"
              role="button"
              accessible
              focusable
              accessibilityLabel="添加图片"
              tooltip={hint("添加图片", false, "top")}
              disabled={!c.base() || c.connecting() || c.busy() || c.images.loading()}
              onPress={() => void c.images.add()}
            >
              <Icon name="plus" />
            </View>
          </If>
          <If when={!mode()}>
            <Permission chat={c} locked={locked()} />
          </If>
          <If when={!props.welcome && windowSize().width > 440}>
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
                  accessibilityLabel={tr("composer_sent_text_history")}
                  class="size-8 items-center justify-center rounded-lg hover:bg-accent"
                  tooltip={hint(tr("composer_sent_text_history"), history())}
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
          </If>
          <If when={!props.welcome && !mode()}>
            <IconButton
              id="attach-photo"
              icon="clip"
              label="添加图片"
              disabled={!c.base() || c.connecting() || c.busy() || c.images.loading()}
              onPress={() => void c.images.add()}
            />
          </If>
          <If when={!props.welcome && !mode() && windowSize().width > 500}>
            <IconButton
              id="tasks"
              label="目标与循环"
              icon="target"
              disabled={!c.automation() || c.connecting()}
              onPress={() => {
                const visible = c.panel() === "session" && c.inspectorTab() === "details" && c.showAutomation()
                c.showAutomation.set(!visible)
                if (!visible) c.inspect("details")
              }}
            />
          </If>
          <View class="flex-1" />
          <If when={!props.compact && !props.secondary && windowSize().width >= 940}>
            <ContextRing chat={c} />
          </If>
          <ModelEffortPicker
            modelGroups={c.groups()}
            model={c.selected() ? (c.info()?.model ?? "") : (c.draftModel()?.model ?? "")}
            modelProvider={c.selected() ? c.info()?.provider : c.draftModel()?.provider}
            value={c.selected() ? (c.info()?.effort ?? "auto") : c.draftEffort()}
            onModelChange={c.chooseModel}
            onChange={c.chooseEffort}
            allowUltra={!mode() && (!c.selected() || !!c.info()?.rootMode || c.info()?.mode === "ultra")}
            thinkingMode={
              mode() ? "standard" : c.selected() ? (c.info()?.mode ?? null) : c.draftUltra() ? "ultra" : "standard"
            }
            disabled={locked()}
            modelDisabled={locked()}
            allowReadOnly={Boolean(c.base())}
          />
          <IconButton
            id={c.running() ? "stop" : "send"}
            primary
            label={c.running() ? tr("stop_generation_9ad0aac3") : tr("message_action_send")}
            icon={c.running() ? "stop" : "send"}
            disabled={readOnly() || (c.running() ? c.busy() || c.connecting() : !c.canSend())}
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
