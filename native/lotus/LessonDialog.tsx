import { cleanup, effect, Scroll, signal, Text, View, windowSize } from "nsh"
import { Button, DialogFrame, IconButton } from "../lotus-kit"
import { eligible, lessonService, type Choice, type LessonRow, type LessonVisit } from "./LessonCorrections"
import { text as t, type LabelKey } from "./preferences"

const scopes = { section: "lesson_section", project: "lesson_project", global: "lesson_global" } as const
const pending = (row: LessonRow) => row.result === "pending" || (!row.result && row.item.pending)
const withdraw = (row: LessonRow) => t(pending(row) ? "lesson_retry" : "lesson_withdraw")
function status(row: LessonRow) {
  if (row.result === "withdrawn") return t("lesson_withdrawn")
  if (row.result === "once") return t("lesson_skipped")
  if (pending(row)) return t("lesson_pending")
  if (!row.item.can_withdraw) return t(row.item.can_skip ? "lesson_temporary" : "lesson_historical")
  return ""
}

export function LessonDialog(props: { visit: LessonVisit; current: () => boolean; close: () => void }) {
  const rows = signal<LessonRow[]>([]), selection = signal<Choice | null>(null)
  const notice = signal<LabelKey | null>("lesson_loading"), busy = signal(false)
  const abort = new AbortController()
  const active = () => !abort.signal.aborted && props.current()
  const service = lessonService(props.visit, active)
  cleanup(() => abort.abort())
  effect(() => {
    if (!active()) props.close()
  })
  function close() {
    if (!busy()) props.close()
  }
  async function load() {
    try {
      const items = await service.read(abort.signal)
      if (!active()) return
      rows.set(items.map((item, index) => ({ item, index })))
      notice.set(items.length ? null : "lesson_empty")
    } catch {
      if (active()) notice.set("lesson_read_error")
    }
  }
  void load()

  function choose(row: LessonRow, action: Choice["action"]) {
    if (!active() || busy() || notice() || selection() || !rows().includes(row) || !eligible(row, action)) return
    selection.set({ row, action })
  }

  async function confirm() {
    const choice = selection()
    if (!choice || !active() || busy() || notice() || !rows().includes(choice.row)) return
    let posted = false
    busy.set(true)
    try {
      const result = await service.apply(choice, abort.signal, () => { posted = true })
      if (active()) rows.set(rows().map((row) => row === choice.row ? { ...row, result } : row))
    } catch {
      if (active()) {
        // An unconfirmed POST may have committed. Require a fresh read and choice.
        notice.set(posted ? "lesson_write_error" : "lesson_read_error")
        rows.set([])
      }
    } finally {
      if (active()) {
        selection.set(null)
        busy.set(false)
      }
    }
  }

  return (
    <DialogFrame
      title={t("lesson_review")}
      description={t("lesson_explain")}
      width={560}
      backdropId="lesson-backdrop"
      guardDismiss
      onDismiss={close}
    >
      <View testID="lesson-dialog" class="shrink gap-3 rounded-2xl border border-border bg-background p-4 shadow-xl">
        <View class="flex-row items-center gap-2">
          <Text class="min-w-0 flex-1 text-base font-semibold text-foreground">{t("lesson_review")}</Text>
          <IconButton id="lesson-close" icon="close" label={t("lesson_close")} disabled={busy()} onPress={close} />
        </View>
        <Scroll class="shrink" style={{ maxHeight: Math.max(80, windowSize().height - 155) }}>
          <View class="gap-3">
            <Text class="text-sm leading-5 text-muted-foreground">{t("lesson_explain")}</Text>
            <If when={!!notice()}>
              <Text class="text-sm leading-5 text-foreground">{t(notice()!)}</Text>
            </If>
            <Each of={selection() ? [selection()!.row] : rows()} key={(row) => row.index}>
              {(row) => (
                <View class="gap-2 rounded-xl border border-border p-3">
                  <View class="flex-row items-center gap-2">
                    <Text class="rounded bg-muted px-2 py-1 text-xs text-foreground">{t(scopes[row().item.scope])}</Text>
                    <Text class="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                      {row().item.id}
                    </Text>
                  </View>
                  <Text class="text-sm font-medium leading-5 text-foreground">
                    {row().item.title || t("lesson_pending_source")}
                  </Text>
                  <If when={!selection()}>
                    <If when={!!status(row())}>
                      <Text class="text-sm leading-5 text-muted-foreground">{status(row())}</Text>
                    </If>
                    <View class="flex-row flex-wrap gap-2">
                      <If when={eligible(row(), "once")}>
                        <Button compact id={"lesson-once-" + row().index} label={t("lesson_once")}
                          onPress={() => choose(row(), "once")} />
                      </If>
                      <If when={eligible(row(), "withdraw")}>
                        <Button compact id={"lesson-withdraw-" + row().index} label={withdraw(row())}
                          onPress={() => choose(row(), "withdraw")} />
                      </If>
                    </View>
                  </If>
                  <If when={!!selection()}>
                    <Text class="text-sm leading-5 text-foreground">
                      {t(selection()?.action === "once" ? "lesson_once_confirm" : "lesson_withdraw_confirm")}
                    </Text>
                    <View class="flex-row flex-wrap justify-end gap-2">
                      <Button compact id="lesson-back" label={t("lesson_back")} disabled={busy()}
                        onPress={() => { if (!busy()) selection.set(null) }} focusRef={(ref) => ref.focus()} />
                      <Button compact id="lesson-confirm" disabled={busy()} onPress={() => void confirm()}
                        variant={selection()?.action === "once" ? "primary" : "danger"}
                        label={busy() ? t("lesson_saving") : selection()?.action === "once" ? t("lesson_once") : withdraw(row())} />
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </View>
    </DialogFrame>
  )
}
