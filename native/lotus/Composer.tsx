import { Button, hint, Icon, IconButton, Menu, Modal, TextField } from "../lotus-kit"
import { ComposerHistory } from "./ComposerHistory"
import { DetachedNotice } from "./DetachedDraft"
import { loopback } from "./LocalChat"
import { ContextChips, DraftOptions } from "./DraftContext"
import { createComposerSuggestions, ComposerSuggestions } from "./ComposerSuggestions"
import { ContextRing } from "./ContextRing"
import { AttachmentStrip } from "./AttachmentStrip"
import { FileStrip } from "./FileReview"
import { DraftRetention } from "./DraftRetention"
import { DraftExchange } from "./DraftExchange"
import { fileLimit } from "./attachments"
import { dropHint } from "./DropImages"
import { createDraftCompletion } from "./draftCompletion"
import { SupervisorReview } from "./SupervisorDelivery"
import { text as tr, localize as l } from "./preferences"
import { Scroll, Text, View, cleanup, effect, signal, windowSize } from "nsh"
import { permissionScope } from "./ComposerPermission"
import { PathReview } from "./PathReview"
import { PhotoMove, QuickPhotoPicker } from "./PhotoMove"
import { permissionModes } from "../../src/shared/i18n/permissionModes"
import type { Conversation } from "./conversation"
import { ModelEffortPicker } from "./ModelEffortPicker"

const permissionLabel = () =>
  l("权限模式", "Permission mode", "權限模式", "権限モード", "Mode d’autorisation", "अनुमति मोड")
const options = () => permissionModes.map((m) => ({ id: m.value, label: tr(m.label), description: tr(m.hint) }))
function Permission(props: { chat: Conversation; locked: boolean }) {
  const c = props.chat,
    open = signal(false)
  const pending = signal<string | null>(null)
  const revision = () =>
    JSON.stringify([c.base(), c.selected(), c.info()?.etag, c.info()?.created, c.info()?.dispatchInherits === true])
  const disabled = () =>
    props.locked ||
    !c.permission() ||
    ((c.selected() === "bamboo-default-supervisor" || c.info()?.dispatchInherits === true) && !c.owner?.())
  const label = () => options().find((o) => o.id === c.permission())?.label ?? permissionLabel()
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
        label={permissionScope(c)}
        placement="top"
        width={320}
        trigger={
          <View
            testID="permission"
            role="button"
            focusable
            accessible
            accessibilityLabel={permissionLabel() + " · " + label()}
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
          title={l(
            "允许这个会话跳过所有确认？",
            "Skip all approvals for this session?",
            "允許此工作階段略過所有確認？",
            "このセッションですべての承認を省略しますか？",
            "Ignorer toutes les confirmations pour cette session ?",
            "इस सत्र में सभी मंज़ूरियाँ छोड़ें?",
          )}
          alertIcon
          danger
          action={l(
            "跳过所有确认",
            "Skip all approvals",
            "略過所有確認",
            "すべての承認を省略",
            "Ignorer les confirmations",
            "सभी मंज़ूरियाँ छोड़ें",
          )}
          description={
            l(
              "开启「不再询问」（Auto）后，「%s」运行工具时会跳过所有审批，包括高风险操作和强制确认规则。明确禁止规则、Plan/Guardian 只读边界、认证和操作系统 / 沙箱限制仍然生效。",
              "In Auto mode, “%s” skips all tool approvals, including high-risk actions and mandatory confirmations. Explicit denials, Plan/Guardian read-only limits, authentication, and OS or sandbox restrictions still apply.",
              "啟用「不再詢問」（Auto）後，「%s」使用工具時會略過所有審批，包括高風險操作與強制確認。明確禁止規則、Plan/Guardian 唯讀限制、驗證及作業系統或沙箱限制仍然有效。",
              "自動モードでは「%s」のツール実行時に、高リスク操作や必須確認を含むすべての承認を省略します。明示的な禁止、Plan/Guardian の読み取り専用制限、認証、OS とサンドボックスの制約は引き続き適用されます。",
              "En mode Auto, « %s » ignore toutes les approbations d’outils, même pour les opérations à risque ou les confirmations obligatoires. Les interdictions explicites, la lecture seule de Plan/Guardian, l’authentification et les restrictions du système ou du bac à sable restent en vigueur.",
              "ऑटो मोड में “%s” टूल चलाते समय सभी मंज़ूरियाँ छोड़ देगा, जिनमें अधिक जोखिम वाले काम और अनिवार्य पुष्टियाँ भी शामिल हैं। स्पष्ट प्रतिबंध, Plan/Guardian की रीड-ओनली सीमाएँ, प्रमाणीकरण और सिस्टम या सैंडबॉक्स की पाबंदियाँ लागू रहेंगी।",
            ).replace("%s", () => c.info()?.title || tr("new_session_c57c30bc")) +
            (c.info()?.dispatchInherits === true
              ? " " +
                l(
                  "后续派发的任务会继承此权限模式。",
                  "Newly dispatched tasks will inherit this permission mode.",
                  "後續派發的任務會繼承此權限模式。",
                  "今後割り当てるタスクにもこの権限モードが適用されます。",
                  "Les prochaines tâches déléguées hériteront de ces autorisations.",
                  "आगे सौंपे गए कामों पर भी यही अनुमति मोड लागू होगा।",
                )
              : "")
          }
          cancel={() => pending.set(null)}
          disabled={disabled() || pending() !== revision()}
          confirm={() => {
            const valid = !disabled() && pending() === revision()
            pending.set(null)
            if (valid) void c.choosePermission("auto", c.info()?.dispatchInherits === true)
          }}
        />
      </If>
    </View>
  )
}

type ComposerProps = { chat: Conversation; secondary?: boolean; compact?: boolean; welcome?: boolean }

export function Composer(props: ComposerProps) {
  const c = props.chat
  const completion = createDraftCompletion(c)
  const suggestions = createComposerSuggestions(c, completion)
  // AppKit delivers promised files to the original drop node, sometimes
  // well after drag leave. Retire that node with the native undo stack.
  return (
    <Each of={[c.editor?.visit() ?? 0]} key={value => value}>
      {() => editorSurface(props, completion, suggestions)}
    </Each>
  )
}

function editorSurface(
  props: ComposerProps,
  completion: ReturnType<typeof createDraftCompletion>,
  suggestions: ReturnType<typeof createComposerSuggestions>,
) {
  const c = props.chat
  const mode = () => !!c.localText?.()
  const readOnly = () => mode() && !loopback(c.base())
  const recovering = () => c.retention?.editingBlocked()
  const placeholder = () => {
    if (c.priorText?.review()) return l("请先核对自动备份", "Review the text backup first", "請先核對自動備份", "下書きを確認してください", "Vérifiez la sauvegarde", "पहले बैकअप जाँचें")
    if (recovering() && !c.retention.unavailable()) return l("正在读取本机草稿…", "Reading local draft…", "正在讀取本機草稿…", "下書きを読み込み中…", "Lecture du brouillon…", "ड्राफ़्ट पढ़ा जा रहा है…")
    if (props.welcome) return tr("home_draft_hint")
    if (c.base()) return tr("send_a_message_ae2f86f0")
    return l(
      "连接 Bamboo 后开始对话",
      "Connect to Bamboo to start chatting",
      "連線至 Bamboo 後開始對話",
      "Bamboo に接続して会話を開始",
      "Connectez-vous à Bamboo pour discuter",
      "चैट शुरू करने के लिए Bamboo से जुड़ें",
    )
  }
  const visit = c.editor?.visit()
  let live = true
  const current = () => live && visit === c.editor?.visit()
  cleanup(() => { live = false })
  suggestions.startEditor()
  const field = { focus: suggestions.focus, composing: completion.composing }
  c.editor?.bind(field)
  const hovering = signal("")
  // Only shrink the attachment and context area. A bare editor must keep its field
  // and toolbar visible, even when a model repair notice takes another row.
  const canShrink = () =>
    Boolean(c.images.items().length || c.files.items().length || c.pathReview?.pending() || c.contextOpen())
  const locked = () =>
    !c.base() || c.busy() || c.connecting() || c.running() || Boolean(c.selected() && !c.info()?.editable)
  const waitingCommand = () => !!c.monitoredCommand?.()
  return (
    <View
      onFileDragEnter={e => hovering.set(!completion.composing() && !mode() && c.owner?.() &&
        loopback(c.base()) && !c.images.loading() ? dropHint(e) : "")}
      onFileDragLeave={() => hovering.set("")}
      onFileDrop={e => {
        hovering.set("")
        if (current() && !completion.composing()) void c.dropFiles?.(e, suggestions.selectionEnd(), field)
      }}
      style={{ flexShrink: canShrink() ? 1 : 0 }}
      class={
        props.welcome ? "mx-auto w-full max-w-[664px] px-3 pb-3 pt-1.5" : "mx-auto w-full max-w-[856px] px-3 pb-3 pt-2"
      }
    >
      <If when={!!c.modelRepair?.()}>
        <View class="flex-row flex-wrap items-center gap-2 px-2 pb-2">
          <Text testID="imported-model-hint" class="min-w-0 flex-1 text-sm text-foreground">
            {c.modelRepair() === "setup"
              ? l(
                  "导入的会话需要在本机重新配置并验证模型。",
                  "Set up and verify a local model for this imported chat.",
                  "匯入的對話需要在本機重新設定並驗證模型。",
                  "取り込んだ会話用のモデルをこの端末で設定し確認してください。",
                  "Configurez et vérifiez un modèle local pour cette conversation importée.",
                  "इस आयातित चैट के लिए स्थानीय मॉडल सेट करें और सत्यापित करें।",
                )
              : l(
                  "原提供方或模型不可用。请在下方选择模型，确认后再发送。",
                  "The earlier provider or model is unavailable. Choose a model below before sending.",
                  "原提供方或模型無法使用。請在下方選擇模型，確認後再傳送。",
                  "以前のプロバイダーまたはモデルは利用できません。下でモデルを選択してください。",
                  "Le fournisseur ou le modèle précédent est indisponible. Choisissez un modèle avant l’envoi.",
                  "पहले का प्रदाता या मॉडल उपलब्ध नहीं है। भेजने से पहले नीचे मॉडल चुनें।",
                )}
          </Text>
          <If when={!props.secondary && c.owner()}>
            <Button id="imported-model-setup" compact label={tr("model_setup_open")}
              disabled={c.busy() || c.connecting() || c.running()} onPress={() => c.panel.set("providers")} />
          </If>
        </View>
      </If>
      <If when={c.routingStale()}>
        <Text testID="pending-import" class="p-2 text-sm text-muted-foreground">
          模型配置待核实，发送和补全已暂停。请在配置分享中查询进度。若无待确认的导入，请重新连接。
        </Text>
      </If>
      <View
        testID="composer"
        class={
          props.welcome
            ? "shrink rounded-[22px] border border-input bg-background p-2.5 shadow-sm"
            : "shrink rounded-2xl border border-input bg-card p-1.5 shadow-sm"
        }
      >
        <If when={mode()}>
          <Text testID="local-chat" class="px-2 pt-1 text-xs text-muted-foreground">
            {readOnly()
              ? l(
                  "本机快速对话 · 远程连接仅可查看",
                  "Local quick chat · Remote access is read-only",
                  "本機快速對話 · 遠端僅可檢視",
                  "ローカルチャット · リモートでは閲覧のみ",
                  "Discussion locale · Lecture seule à distance",
                  "लोकल चैट · दूर से केवल पढ़ सकते हैं",
                )
              : c.selected()
                ? l(
                    "本机快速对话 · 仅支持纯文字",
                    "Local quick chat · Text only",
                    "本機快速對話 · 僅限純文字",
                    "ローカルチャット · テキストのみ",
                    "Discussion locale · Texte uniquement",
                    "लोकल चैट · केवल टेक्स्ट",
                  )
                : l(
                    "本机快速对话 · 仅支持纯文字，服务不可用时将使用普通会话",
                    "Local quick chat · Text only. If unavailable, a regular session will be used.",
                    "本機快速對話 · 僅限純文字，服務不可用時將使用一般工作階段。",
                    "ローカルチャット · テキストのみ。利用できない場合は通常のセッションを使用します。",
                    "Discussion locale · Texte uniquement. Si le service est indisponible, une session normale sera utilisée.",
                    "लोकल चैट · केवल टेक्स्ट। सेवा उपलब्ध न होने पर सामान्य सत्र का उपयोग होगा।",
                  )}
          </Text>
        </If>
        <If when={!!c.detachedDraft?.()}>
          <DetachedNotice chat={c} />
        </If>
        <If when={!!c.supervisor}>
          <SupervisorReview outbox={c.supervisor} canSend={c.canSendWork} send={c.sendWork} />
        </If>
        <If when={!!c.workReference?.()}>
          <View class="flex-row items-center gap-2 px-2 py-1">
            <Text testID="ticket-reference" class="min-w-0 flex-1 truncate text-sm text-foreground">
              {l(
                "回复工单",
                "Reply to work item",
                "回覆工單",
                "チケットに返信",
                "Répondre au ticket",
                "वर्क आइटम का जवाब दें",
              ) +
                " · " +
                c.workReference()?.title}
            </Text>
            <IconButton
              id="clear-ticket-reference"
              icon="close"
              label={l("取消引用", "Remove reference", "取消引用", "参照を外す", "Retirer la référence", "संदर्भ हटाएँ")}
              disabled={c.busy()}
              onPress={() => c.workReference.set(undefined)}
            />
          </View>
        </If>
        {/* Long attachment and draft notices scroll independently of file confirmation and the editor. */}
        <Scroll testID="composer-details" class="min-h-0 shrink">
          <PhotoMove chat={c} />
          <AttachmentStrip chat={c} />
          <FileStrip chat={c} />
          <DraftRetention chat={c} />
          <ContextChips chat={c} />
          <If when={c.contextOpen()}>
            <DraftOptions chat={c} close={() => c.contextOpen.set(false)} />
          </If>
        </Scroll>
        <If when={!!hovering()}>
          <Text class="px-2 text-xs text-muted-foreground">{hovering()}</Text>
        </If>
        <PathReview chat={c} editor={suggestions} />
        <ComposerSuggestions model={suggestions} />
        <TextField
          testID="message-input"
          pasteMaxSize={fileLimit}
          onPaste={(e) => {
            if (!current() || recovering()) return
            if (mode() && !c.canStagePhotos?.() && (e.tooLarge.length || e.files.length))
              c.notice.set(
                l(
                  "快速对话仅支持纯文字",
                  "Quick chat supports text only",
                  "快速對話僅限純文字",
                  "クイックチャットではテキストのみ使用できます",
                  "La discussion rapide accepte uniquement du texte",
                  "त्वरित चैट में केवल टेक्स्ट भेज सकते हैं",
                ),
              )
            else if (e.tooLarge.length)
              c.notice.set(
                l(
                  "图片不能超过 10 MB",
                  "Images must be 10 MB or smaller",
                  "圖片不得超過 10 MB",
                  "画像は 10 MB 以下にしてください",
                  "Taille maximale des images : 10 Mo",
                  "इमेज 10 MB से बड़ी नहीं हो सकती",
                ),
              )
            else if (e.files.length) void c.images.add(e.files)
          }}
          ref={node => { if (current()) suggestions.ref(node) }}
          onFocus={() => { if (current()) completion.focused.set(true) }}
          onBlur={() => { if (current()) completion.focused.set(false) }}
          onCompositionChange={e => { if (current()) completion.composing.set(e.composing) }}
          onSelectionChange={e => { if (current()) suggestions.selection(e) }}
          accessibilityLabel={tr("discussion_guest_message")}
          multiline
          submitBehavior="submit"
          value={c.draft()}
          placeholder={placeholder()}
          disabled={readOnly() || recovering() || !c.base() || c.busy() || c.connecting()}
          onChange={(e) => { if (current() && !recovering()) c.draft.set(e.value) }}
          onSubmit={() => { if (current() && !recovering()) suggestions.submit() }}
          variant="plain"
          class={props.welcome ? "h-[59px] w-full px-2 pt-2 text-base" : "h-11 w-full px-2 pt-2 text-base"}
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
        <View class="flex-row flex-wrap items-center gap-1">
          <If when={props.welcome && !mode()}>
            <View
              class="size-8 items-center justify-center rounded-full bg-muted hover:bg-accent"
              testID="attach-photo"
              role="button"
              accessible
              focusable
              accessibilityLabel={tr("add_images_9f0d4e46")}
              tooltip={hint(tr("add_images_9f0d4e46"), false, "top")}
              disabled={!c.base() || c.connecting() || c.busy() || c.images.loading()}
              onPress={() => void c.images.add()}
            >
              <Icon name="image" />
            </View>
          </If>
          <QuickPhotoPicker chat={c} />
          <If when={!mode() && !c.photoReview?.()}>
            <Permission chat={c} locked={locked()} />
          </If>
          <If when={!props.welcome}>
            <ComposerHistory chat={c} focus={suggestions.focus} />
          </If>
          <If when={!props.welcome && !mode()}>
            <IconButton
              id="attach-photo"
              icon="image"
              label={tr("add_images_9f0d4e46")}
              disabled={recovering() || !c.base() || c.connecting() || c.busy() || c.images.loading()}
              onPress={() => void c.images.add()}
            />
          </If>
          <If when={!mode() && !c.photoReview?.()}>
            <IconButton
              id="attach-file"
              icon="clip"
              label={tr("analysis_choose")}
              disabled={c.files.locked() || c.files.pending() || !!c.workReference()}
              onPress={c.pickFile}
            />
            <DraftExchange chat={c} />
          </If>
          <If when={!props.welcome && !mode() && windowSize().width > 500}>
            <IconButton
              id="tasks"
              placement="top"
              label={tr("plans_title")}
              icon="target"
              disabled={!c.automation() || c.connecting()}
              onPress={() => {
                const visible = c.panel() === "session" && c.inspectorTab() === "details" && c.showAutomation()
                c.showAutomation.set(!visible)
                if (!visible) c.inspect("details")
              }}
            />
          </If>
          {/* Keep the model and send controls together when the tools take another row. */}
          <View class="min-w-0 grow shrink flex-row items-center justify-end gap-1" style={{ flexBasis: 152 }}>
            <If when={!props.compact && !props.secondary && windowSize().width >= 940}>
              <ContextRing chat={c} />
            </If>
            <ModelEffortPicker
              repairFor={c.modelRepair?.() === "select"
                ? JSON.stringify([c.base(), c.selected(), c.info()?.birth, c.info()?.created, c.info()?.etag])
                : undefined}
              modelGroups={c.groups()}
              model={c.selected() ? (c.info()?.model ?? "") : (c.draftModel()?.model ?? "")}
              modelProvider={c.selected() ? c.info()?.provider : c.draftModel()?.provider}
              value={c.selected() ? (c.info()?.effort ?? "auto") : c.draftEffort()}
              onModelChange={c.chooseModel}
              onChange={c.chooseEffort}
              allowUltra={!mode() && !c.photoReview?.() && (!c.selected() || !!c.info()?.rootMode || c.info()?.mode === "ultra")}
              thinkingMode={
                mode() ? "standard" : c.selected() ? (c.info()?.mode ?? null) : c.draftUltra() ? "ultra" : "standard"
              }
              disabled={locked()}
              modelDisabled={locked()}
              allowReadOnly={Boolean(c.base())}
            />
            <IconButton
              id={waitingCommand() ? "stop-background-command" : c.running() ? "stop" : "send"}
              primary
              label={
                waitingCommand()
                  ? tr("stop_background_command")
                  : c.running()
                    ? tr("stop_generation_9ad0aac3")
                    : tr("message_action_send")
              }
              icon={waitingCommand() || c.running() ? "stop" : "send"}
              disabled={
                waitingCommand()
                  ? !c.canCancelWait()
                  : readOnly() || (c.running() ? c.busy() || c.connecting() : !c.canSend())
              }
              onPress={() => {
                if (waitingCommand()) void c.stopBackgroundCommand()
                else if (c.running()) void c.stop()
                else void c.send()
              }}
            />
          </View>
        </View>
      </View>
    </View>
  )
}
