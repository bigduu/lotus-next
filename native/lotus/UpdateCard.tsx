import { appInfo, effect, signal, Text, View } from "nsh"
import { Button, Card, Icon, IconButton, Modal, ProgressBar, typography } from "../lotus-kit"
import { text } from "./preferences"
import { desktopText as t } from "./locales/desktopText"
import { draftWarning } from "./DesktopExitDialog"
import type { DesktopUpdates, Installation } from "./DesktopUpdates"

export function UpdateNotice(props: { updates: DesktopUpdates; review: () => void }) {
  const u = props.updates
  const dismissed = signal("")
  return (
    <If when={u.canDownload() && u.offer()?.version !== dismissed()}>
      <View class="flex-row items-center gap-3 border-b border-border bg-card px-4 py-2">
        <Icon name="download" />
        <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
          {t("available") + " · Bamboo " + u.offer()?.version}
        </Text>
        <Button compact id="review-update" label={t("review")} onPress={props.review} />
        <IconButton
          id="hide-update"
          label={text("close_3fd47edc")}
          icon="close"
          onPress={() => dismissed.set(u.offer()?.version ?? "")}
        />
      </View>
    </If>
  )
}

export function UpdateCard(props: { updates: DesktopUpdates }) {
  const app = appInfo(),
    u = props.updates
  effect(() => { if (u.canInstall()) void u.reviewDrafts() })
  type Choice = Installation | "download"
  const selected = signal<{ type: Choice; version: string; current: () => boolean } | null>(null)
  const action = (type?: Choice) =>
    t(type === "quit" ? "quitInstall" : type === "restart" ? "restartInstall" : "download")
  function ask(type: Choice) {
    const version = u.offer()?.version
    if (version && !selected()) selected.set({ type, version, current: u.capture() })
  }
  const confirm = () => {
    const choice = selected()
    selected.set(null)
    if (!choice || u.offer()?.version !== choice.version) return
    if (choice.type === "download") void u.download()
    else void u.install(choice.type, choice.current)
  }
  return (
    <Card gap={3}>
      <View class="flex-row items-center gap-2">
        <Icon name="download" />
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">{t("updates")}</Text>
        <Text class={typography.muted}>{"Bamboo " + app.version + " (" + app.build + ")"}</Text>
      </View>
      <View class="gap-2">
        <Text testID="update-status" class={typography.body}>
          {t(u.phase()) + (u.offer() ? " · v" + u.offer()?.version : "")}
        </Text>
        <If when={u.canInstall() && u.blocked()}>
          <Text class={typography.muted}>
            {u.reviewing() ? text("loading_4927a53b") : u.unsaved() ? draftWarning() : t("blocked")}
          </Text>
        </If>
        <If when={u.phase() === "downloading" && u.progress() !== null}>
          <ProgressBar id="update-progress" label={t("downloading")} fraction={u.progress() ?? 0} />
        </If>
      </View>
      <View class="flex-row flex-wrap items-center justify-end gap-2">
        <If when={u.canCheck()}>
          <Button compact id="check-update" label={t("check")} onPress={() => void u.check()} />
        </If>
        <If when={u.canDownload()}>
          <Button
            compact
            variant="primary"
            id="download-update"
            label={action("download")}
            onPress={() => ask("download")}
          />
        </If>
        <If when={u.phase() === "downloading"}>
          <Button compact id="cancel-update" label={text("cancel_2cd0f3be")} onPress={u.cancel} />
        </If>
        <If when={u.canInstall()}>
          <If when={u.canRecheck()}>
            <Button compact id="recheck-drafts" label={text("retry_b8784c8d")} onPress={() => void u.reviewDrafts()} />
          </If>
          <Button compact id="quit-update" disabled={u.blocked()} label={action("quit")} onPress={() => ask("quit")} />
          <Button
            compact
            variant="primary"
            id="restart-update"
            disabled={u.blocked()}
            label={action("restart")}
            onPress={() => ask("restart")}
          />
        </If>
      </View>
      <If when={!!selected()}>
        <Modal
          title={action(selected()?.type)}
          subject={"Bamboo " + selected()?.version}
          description={selected()?.type === "download" ? t("confirmDownload") : t("confirmInstall")}
          detail={u.offer()?.notes?.trim().slice(0, 1800)}
          action={action(selected()?.type)}
          cancel={() => selected.set(null)}
          confirm={confirm}
          disabled={selected()?.type === "download" ? !u.canDownload() : !u.canInstall() || u.blocked() || !selected()?.current()}
        />
      </If>
    </Card>
  )
}
