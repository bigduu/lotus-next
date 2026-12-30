import { Clipboard, Scroll, signal, Text, View, windowSize } from "nsh"
import { Button, Card, Checkbox, Icon } from "../lotus-kit"
import type { Conversation } from "./conversation"
import type { startDesktop } from "./DesktopEngine"
import type { ProfileHandoff } from "./HandoffController"
import { handoffText as t } from "./locales/handoff"
import { partial, requiredBytes, type Preview } from "./ProfileHandoff"
import { nativeProfileScope } from "./ProfileIdentity"
import { modelPending } from "./ModelVerification"
import { returnDraftReview, ReturnDraftReview } from "./ReturnDraftReview"

export const returnCommand =
  'BAMBOO_DATA_DIR="$HOME/Library/Application Support/com.bamboo.desktop/BodhiReturn" "/Applications/Bodhi AI.app/Contents/MacOS/bodhi"'

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B"
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + " KiB"
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + " MiB"
  return (bytes / 1024 ** 3).toFixed(2) + " GiB"
}

function counts(p: Preview, omitted = false) {
  return [
    t("sessions") + " " + (omitted ? p.excludedSessions : p.sessions),
    t("projects") + " " + (omitted ? p.excludedProjects : p.projects),
    t("attachments") + " " + (omitted ? p.excludedAttachments : p.attachments),
  ].join("   ·   ")
}

function TransferReview(props: { plan: Preview; flow: ProfileHandoff }) {
  const f = props.flow, p = props.plan
  return (
    <View class="gap-4">
      <Text class="text-sm leading-5 text-muted-foreground">{t(p.direction === "import" ? "importHint" : "returnHint")}</Text>
      <Card>
        <View class="gap-2 p-4">
          <Text class="font-semibold text-foreground">{"Bamboo " + p.version}</Text>
          <Text testID="transfer-counts" class="text-sm text-foreground">{counts(p)}</Text>
          <If when={p.sideChats !== undefined}>
            <Text testID="transfer-side-chats" class="text-sm text-foreground">{t("sideChats") + " " + p.sideChats}</Text>
          </If>
          <Text testID="transfer-space" class="text-sm text-foreground">
            {t("space") + " " + size(requiredBytes(p))}
          </Text>
          <If when={p.componentBytes > 0}>
            <Text testID="transfer-components" class="text-xs text-muted-foreground">
              {t("components") + " " + size(p.componentBytes)}
            </Text>
          </If>
        </View>
      </Card>
      <If when={p.sideChats === undefined || !!p.sideChats}>
        <Text class="text-sm leading-5 text-muted-foreground">
          {t(p.sideChats === undefined ? "sideUnlisted" : "sideModel")}
        </Text>
      </If>
      <Text class="text-sm leading-5 text-muted-foreground">{t("separate")}</Text>
      <If when={p.direction === "import"}>
        <Text class="text-sm leading-5 text-foreground">{t("pinned")}</Text>
      </If>
      <Checkbox id="transfer-saved" label={t("saved")} checked={f.saved()} onChange={f.saved.set} />
      <If when={partial(p)}>
        <View class="gap-1">
          <Text class="text-sm font-semibold text-destructive">{t("omitted")}</Text>
          <Text testID="transfer-excluded" class="text-sm text-foreground">{counts(p, true)}</Text>
          <If when={!!p.excludedSideChats}>
            <Text testID="transfer-side-excluded" class="text-sm text-foreground">
              {t("sideChats") + " " + p.excludedSideChats}
            </Text>
            <Text class="text-sm leading-5 text-muted-foreground">{t("sideExcluded")}</Text>
          </If>
          <Checkbox id="transfer-partial" label={t("partial")} checked={f.accepted()} onChange={f.accepted.set} />
        </View>
      </If>
      <View class="flex-row flex-wrap items-center gap-3">
        <Button id="transfer-cancel" label={t("cancel")} onPress={f.cancel} />
        <Button
          id="transfer-commit"
          variant="primary"
          disabled={!f.confirmable()}
          label={t(p.direction === "import" ? "importCopy" : "returnCopy")}
          onPress={() => void f.confirm()}
        />
      </View>
    </View>
  )
}

function Returned() {
  const copyLabel = signal<"copy" | "copied" | "copyFailed">("copy")
  async function copy() {
    const result = await Clipboard.writeText(returnCommand).catch(() => "failed")
    copyLabel.set(result === "failed" ? "copyFailed" : "copied")
  }
  return (
    <View class="items-start gap-4">
      <Text class="text-sm leading-5 text-foreground">{t("returnedHint")}</Text>
      <View selectable class="rounded-lg bg-muted p-4">
        <Text testID="transfer-command" class="font-mono text-xs text-foreground">{returnCommand}</Text>
      </View>
      <Button id="transfer-copy-command" variant="primary" label={t(copyLabel())} onPress={() => void copy()} />
    </View>
  )
}

export function HandoffScreen(props: { flow: ProfileHandoff }) {
  const f = props.flow, page = f.page
  return (
    <Scroll class="flex-1 bg-background">
      <View
        testID="transfer-screen"
        class="mx-auto w-full max-w-[636px] gap-5 px-6 pb-12"
        style={{ paddingTop: Math.max(36, (windowSize().height - (page() === "review" ? 600 : 300)) * 0.32) }}
      >
        <View class="flex-row items-center gap-2">
          <Icon name="brand" size={24} />
          <Text class="text-sm font-semibold text-muted-foreground">Bamboo</Text>
        </View>
        <Text testID="transfer-title" class="text-2xl font-semibold text-foreground">{t(page() ?? "reading")}</Text>
        <If when={page() === "choose"}>
          <Text class="text-sm leading-5 text-muted-foreground">{t("welcome")}</Text>
          <View class="flex-row flex-wrap items-center gap-3">
            <Button id="transfer-inspect" variant="primary" label={t("source")} onPress={() => void f.inspect()} />
            <Button id="transfer-new" label={t("new")} onPress={f.chooseNew} />
          </View>
        </If>
        <If when={page() === "new" || page() === "legacy" || page() === "resume"}>
          <If when={page() === "new"}>
            <Text class="text-sm leading-5 text-muted-foreground">{t("newHint")}</Text>
          </If>
          <View class="flex-row flex-wrap items-center gap-3">
            <If when={page() === "new"}>
              <Button id="transfer-cancel" label={t("cancel")} onPress={f.cancel} />
            </If>
            <Button id="transfer-local" variant="primary" label={t("continueLocal")} onPress={() => void f.useLocal()} />
          </View>
        </If>
        <If when={page() === "stop"}>
          <Text class="text-sm leading-5 text-muted-foreground">{t("stopHint")}</Text>
          <View class="flex-row flex-wrap items-center gap-3">
            <Button id="transfer-cancel" label={t("cancel")} onPress={f.cancel} />
            <Button id="transfer-stop" variant="primary" label={t("inspectReturn")} onPress={() => void f.inspect()} />
          </View>
        </If>
        <If when={page() === "review" && !!f.plan()}>
          <TransferReview flow={f} plan={f.plan()!} />
        </If>
        <If when={page() === "returned"}>
          <Returned />
        </If>
        <If when={page() === "error"}>
          <Text testID="transfer-error" class="text-sm leading-5 text-destructive">{t(f.problem())}</Text>
          <View class="items-start">
            <Button id="transfer-retry" label={t("retry")} onPress={f.retry} />
            <If when={f.stopped()}>
              <Button id="transfer-resume" label={t("resume")} onPress={f.cancel} />
            </If>
          </View>
        </If>
      </View>
    </Scroll>
  )
}

export function SwitchBack(props: {
  desktop: ReturnType<typeof startDesktop>
  chat: Conversation
  peer?: Conversation
  locked: () => boolean
}) {
  const d = props.desktop
  const idle = (c: Conversation) =>
    !c.connecting() && !c.busy() && !c.running() && !c.routingStale() && !modelPending(c.base()) && !c.unsavedForHandoff()
  const scope = () => {
    const current = d.handoff.profile()
    if (current?.state === "imported" && current.profileId === nativeProfileScope(props.chat.base()) &&
        props.chat.owner() && d.control()) return current.profileId
  }
  const review = returnDraftReview(props.chat, scope)
  const locked = () => props.locked() || props.chat.busy() || props.chat.connecting()
  const idleHere = () => !!scope() && !props.locked() && idle(props.chat) && (!props.peer || idle(props.peer))
  const allowed = () => idleHere() && review.ready()
  function request() {
    const verify = review.verification()
    if (allowed() && verify) d.handoff.requestReturn(idleHere, verify)
  }
  return (
    <Card>
      <View class="items-start gap-2 p-4">
        <Text class="text-sm font-semibold text-foreground">{t("stop")}</Text>
        <Text class="text-sm leading-5 text-muted-foreground">{t("pinned")}</Text>
        <Text class="text-sm leading-5 text-muted-foreground">{t("stopHint")}</Text>
        <If when={!!scope()}>
          <ReturnDraftReview chat={props.chat} review={review} locked={locked} />
        </If>
        <If when={!idleHere()}>
          <Text testID="transfer-blocked" class="text-sm text-destructive">{t("pending")}</Text>
        </If>
        <Button id="transfer-return" disabled={!allowed()} label={t("returnCopy")}
          onPress={request} />
      </View>
    </Card>
  )
}
