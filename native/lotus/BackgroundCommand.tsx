import { Scroll, View, Text, cleanup, signal } from "nsh"
import { text as tr, localize as l } from "./preferences"
import { Button, Card, DialogFrame, Icon, IconButton } from "../lotus-kit"
import type { Conversation } from "./conversation"
import type { TranscriptRow } from "./messageProjection"
import { panelMessage, workbenchTime as time } from "./WorkbenchLabels"
import { commandNotice, commandSnapshot } from "./CommandObservation"
import {
  validBackgroundCommandIdentity,
  type BackgroundCommandRef,
  type BackgroundCommandSnapshot,
} from "../../src/services/chat/backgroundCommandProtocol"
import { compareRfc3339Instants } from "../../src/shared/utils/compareRfc3339Instants"

const labels = {
  running: "background_command_observation_running",
  finishing: "background_command_observation_finishing",
  completed: "background_command_observation_completed",
  failed: "background_command_observation_failed",
  stopped: "background_command_observation_stopped",
  unconfirmed: "background_command_observation_unconfirmed",
} as const
function CommandDetail(p: { base: string; target: BackgroundCommandRef; onClose: () => void }) {
  const busy = signal(false),
    issue = panelMessage(),
    item = signal<BackgroundCommandSnapshot | null>(null)
  const controller = new AbortController()
  let next: ReturnType<typeof setTimeout> | undefined
  cleanup(() => {
    controller.abort()
    clearTimeout(next)
  })
  async function refresh() {
    if (busy() || controller.signal.aborted) return
    busy.set(true)
    clearTimeout(next)
    try {
      const data = await commandSnapshot(p.base, p.target, controller.signal)
      if (controller.signal.aborted) return
      const previous = item()
      if (previous && compareRfc3339Instants(data.observedAt, previous.observedAt) < 0) throw Error()
      item.set({ ...data, invocation: data.invocation ?? previous?.invocation ?? null })
      issue.set("")
      if (data.status === "running" || data.status === "finishing") next = setTimeout(() => void refresh(), 2500)
    } catch {
      if (!controller.signal.aborted)
        issue.set(() =>
          item()
            ? tr("background_command_observation_cached")
            : l(
                "无法确认这条命令的详情，请刷新重试",
                "Couldn’t verify the command details. Refresh to try again.",
                "無法核實命令詳情，請重新整理後再試。",
                "コマンドの詳細を確認できません。更新して再試行してください。",
                "Impossible de vérifier les détails de la commande. Actualisez pour réessayer.",
                "कमांड का विवरण सत्यापित नहीं हो सका। रीफ़्रेश करके फिर कोशिश करें।",
              ),
        )
    } finally {
      if (!controller.signal.aborted) busy.set(false)
    }
  }
  void refresh()
  const title = () => tr("background_command_observation_title")
  return (
    <DialogFrame
      title={title()}
      description={tr("background_command_observation_description")}
      width={512}
      onDismiss={p.onClose}
    >
      <View class="shrink rounded-2xl border border-border bg-card shadow-xl">
        <View class="flex-row items-center gap-3 border-b border-border px-5 py-3">
          <View class="size-9 items-center justify-center rounded-2xl bg-muted">
            <Icon name="terminal" />
          </View>
          <Text class="flex-1 text-base font-semibold text-foreground">{title()}</Text>
          <IconButton
            id="command-refresh"
            icon="refresh"
            label={tr("refresh_aee88743")}
            disabled={busy()}
            onPress={() => void refresh()}
          />
          <IconButton id="command-close" icon="close" label={tr("close_3fd47edc")} onPress={p.onClose} />
        </View>
        <Scroll class="shrink">
          <View selectable class="gap-4 px-5 py-4">
            <If when={!!issue()}>
              <Text class="text-xs text-destructive">{issue()}</Text>
            </If>
            <If
              when={!!item()}
              else={
                <If when={busy()}>
                  <Text class="text-sm text-muted-foreground">{tr("background_command_observation_loading")}</Text>
                </If>
              }
            >
              <Text
                testID="command-summary"
                class="rounded-2xl border border-border bg-muted px-3 py-2.5 text-sm font-medium text-foreground"
              >
                {tr(labels[item()!.status]) +
                  (item()?.exitCode != null
                    ? " · " + tr("background_command_observation_exit").replace("{{code}}", String(item()?.exitCode))
                    : "")}
              </Text>
              <If when={!!item()?.invocation}>
                <View class="gap-2">
                  <Text class="text-xs text-muted-foreground">{tr("background_command_invocation")}</Text>
                  <Text class="rounded-xl border border-border bg-muted p-3 font-mono text-xs leading-5 text-foreground">
                    {item()?.invocation?.command}
                  </Text>
                </View>
              </If>
              <If when={!!item()?.invocation?.script}>
                <View class="gap-2">
                  <Text class="text-xs text-muted-foreground">
                    {item()?.invocation?.script?.path ?? tr("background_command_script_source")}
                  </Text>
                  <Text class="rounded-xl border border-border bg-muted p-3 font-mono text-xs leading-5 text-foreground">
                    {item()?.invocation?.script?.content}
                  </Text>
                  <If when={!!item()?.invocation?.script?.truncated}>
                    <Text class="text-xs text-muted-foreground">{tr("background_command_script_truncated")}</Text>
                  </If>
                </View>
              </If>
              <View class="gap-2">
                <Text class="text-xs text-muted-foreground">{tr("background_command_observation_output")}</Text>
                <Text
                  testID="command-output"
                  class="rounded-xl border border-border bg-muted p-3 font-mono text-xs leading-5 text-foreground"
                >
                  {item()?.output || tr("background_command_observation_no_output")}
                </Text>
                <If when={!!item()?.outputTruncated}>
                  <Text class="text-xs text-muted-foreground">{tr("background_command_observation_truncated")}</Text>
                </If>
              </View>
              <If when={!!item()?.error}>
                <Text class="text-sm text-destructive">{item()?.error}</Text>
              </If>
              <View class="gap-1.5 border-t border-border pt-3">
                <View class="flex-row flex-wrap justify-between gap-1">
                  <Text class="text-xs text-muted-foreground">{tr("background_command_observation_confirmed_at")}</Text>
                  <Text class="text-xs text-muted-foreground">{time(item()!.observedAt)}</Text>
                </View>
                <If when={!!item()?.lastOutputAt}>
                  <View class="flex-row flex-wrap justify-between gap-1">
                    <Text class="text-xs text-muted-foreground">{tr("background_command_observation_output_at")}</Text>
                    <Text class="text-xs text-muted-foreground">{time(item()!.lastOutputAt!)}</Text>
                  </View>
                </If>
                <If when={!!item()?.finishedAt}>
                  <View class="flex-row flex-wrap justify-between gap-1">
                    <Text class="text-xs text-muted-foreground">
                      {tr("background_command_observation_finished_at")}
                    </Text>
                    <Text class="text-xs text-muted-foreground">{time(item()!.finishedAt!)}</Text>
                  </View>
                </If>
              </View>
            </If>
          </View>
        </Scroll>
      </View>
    </DialogFrame>
  )
}
export function BackgroundCommand(p: { chat: Conversation; row: TranscriptRow }) {
  const c = p.chat,
    open = signal<BackgroundCommandRef | null>(null)
  const notice = () => commandNotice(p.row)
  const target = () => {
    const n = notice(),
      createdAt = c.info()?.created
    if (
      !createdAt ||
      !n?.runId ||
      !n.execSessionId ||
      n.runId === "." ||
      n.runId === ".." ||
      !validBackgroundCommandIdentity(n.execSessionId, n.runId)
    )
      return null
    return { sessionId: c.selected(), createdAt, runId: n.runId, commandId: n.execSessionId }
  }
  const label = () => {
    const summary = notice()?.summary
    return (
      (summary?.kind === "test"
        ? l("后台测试", "Background test", "背景測試", "バックグラウンドテスト", "Test en arrière-plan", "बैकग्राउंड टेस्ट")
        : summary?.kind === "script"
          ? l(
              "后台脚本",
              "Background script",
              "背景指令碼",
              "バックグラウンドスクリプト",
              "Script en arrière-plan",
              "बैकग्राउंड स्क्रिप्ट",
            )
          : tr("runtime_notice_background_exec_title_1b8a7ef0")) + (summary?.name ? " · " + summary.name : "")
    )
  }
  return (
    <Card gap={2}>
      <View class="flex-row items-center gap-2">
        <Icon name="terminal" size={15} />
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">{label()}</Text>
        <If when={!!target()}>
          <Button
            id={"command-details-" + p.row.id}
            label={tr("background_command_inspect")}
            compact
            variant="outline"
            onPress={() => open.set(target())}
          />
        </If>
      </View>
      <Text class="text-xs text-muted-foreground">
        {notice()?.execSessionId ||
          l(
            "命令已转到后台",
            "Command moved to the background",
            "命令已轉至背景執行",
            "コマンドをバックグラウンドに移しました",
            "Commande passée en arrière-plan",
            "कमांड अब बैकग्राउंड में चल रही है",
          )}
      </Text>
      <If when={!!open() && JSON.stringify(target()) === JSON.stringify(open())}>
        <CommandDetail target={open()!} base={c.base()} onClose={() => open.set(null)} />
      </If>
    </Card>
  )
}
