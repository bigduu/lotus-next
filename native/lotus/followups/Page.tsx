import { Scroll, Text, View } from "nsh"
import { Button, Icon, IconButton, Modal, focusRing } from "../../lotus-kit"
import { snapshotStatus } from "../../../src/lib/followups/model"
import { nativeText } from "../locales/native"
import { localize, text as t } from "../preferences"
import type { Followups } from "./Controller"
import { Briefs } from "./Forms"
import { date, Reports, Watches } from "./Items"

export function FollowupLink(p: { state: Followups; close: () => void }) {
  const c = p.state
  const label = () => {
    const s = c.status()
    return !s ? t("followups_title") : [
      t("followups_title"), s.paused && t("followups_paused"),
      s.proposed && t("followups_pending").replace("{{count}}", String(s.proposed)),
      s.unread && t("followups_unread").replace("{{count}}", String(s.unread)),
    ].filter(Boolean).join(", ")
  }
  const count = () => (c.status()?.proposed ?? 0) + (c.status()?.unread ?? 0)
  return (
    <If when={c.enabled()}>
      <View testID="open-followups" role="button" focusable accessible accessibilityLabel={label()}
        focusStyle={focusRing()} class="h-8 flex-row items-center gap-2 rounded-lg px-3 hover:bg-accent"
        onPress={() => { p.close(); c.open() }}>
        <Icon name="calendar" />
        <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{t("followups_title")}</Text>
        <If when={!!c.status()?.paused}>
          <Text class="text-xs font-semibold text-muted-foreground">{t("followups_status_paused")}</Text>
        </If>
        <If when={!!count()}>
          <View class="rounded-full bg-muted px-2 py-0.5">
            <Text testID="follow-count" class="text-xs font-semibold text-foreground">{String(count())}</Text>
          </View>
        </If>
      </View>
    </If>
  )
}

function Overview(p: { state: Followups }) {
  const c = p.state
  const summary = () => snapshotStatus(c.snapshot()!)
  const paused = () => summary().paused
  const briefs = () => !!c.snapshot()?.settings?.morning || !!c.snapshot()?.settings?.evening
  const header = () => paused() ? t("followups_paused") : summary().active
    ? t("followups_watching").replace("{{count}}", String(summary().active))
    : briefs() ? t("followups_scheduled") : t("followups_hint")
  const tabs = ["watches", "briefs", "reports"] as const
  const count = (tab: string) => tab === "watches" ? summary().proposed : tab === "reports" ? summary().unread : 0
  return (
    <View class="gap-4">
      <View class="gap-2 rounded-2xl bg-muted p-4">
        <View class="flex-row flex-wrap items-center justify-between gap-3">
          <Text class="min-w-0 flex-1 text-base font-semibold text-foreground">{header()}</Text>
          <If when={paused() || !!summary().active || briefs()}>
            <Button id="follow-pause-all" label={t(paused() ? "followups_resume_all" : "followups_pause_all")}
              disabled={c.blocked()} compact onPress={() => c.command({ action: paused() ? "resume_all" : "pause_all" })} />
          </If>
        </View>
        <If when={paused()}>
          <Text class="text-sm text-muted-foreground">{t("followups_resume_hint")}</Text>
        </If>
        <If when={!!c.snapshot()?.next_brief_at}>
          <Text class="text-sm text-muted-foreground">
            {t("followups_next_brief").replace("{{time}}", date(c.snapshot()?.next_brief_at))}
          </Text>
        </If>
      </View>
      <View class="flex-row flex-wrap gap-1">
        <Each of={tabs}>
          {(tab) => (
            <View testID={"follow-tab-" + tab()} role="button" focusable focusStyle={focusRing()}
              disabled={c.blocked()} accessibilityState={{ selected: c.view() === tab() }}
              onPress={() => c.change(tab())} class={c.view() === tab()
                ? "h-9 flex-row items-center rounded-xl bg-foreground px-4"
                : "h-9 flex-row items-center rounded-xl px-4 hover:bg-muted"}>
              <Text class={c.view() === tab() ? "text-sm font-semibold text-background" : "text-sm text-foreground"}>
                {t(`followups_${tab()}`) + (count(tab()) ? " · " + count(tab()) : "")}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </View>
  )
}

export function FollowupPage(p: { state: Followups }) {
  const c = p.state
  const message = () => {
    const notice = c.notice()
    if (c.interrupted() === "checking") return t("ledger_loading")
    if (notice === "followups_uncertain") return t(notice)
    if (c.interrupted()) return localize(
      "暂时无法确认个人助手。请点刷新重新核实，刷新不会提交输入。",
      "Couldn’t verify the Personal Bot. Refresh to check again without submitting your edits.",
      "暫時無法確認個人助理。請點重新整理再次確認，不會提交輸入內容。",
      "パーソナルアシスタントを確認できませんでした。更新すると、入力を送信せずに再確認します。",
      "Impossible de vérifier l’assistant personnel. Actualisez pour réessayer sans envoyer vos modifications.",
      "निजी सहायक की पुष्टि नहीं हो सकी। अपने बदलाव भेजे बिना फिर से जाँचने के लिए रीफ़्रेश करें।",
    )
    if (c.saving()) return t("followups_saving")
    if (notice === "ownerCheckUnavailable") return nativeText(notice)
    return c.outdated() ? t("followups_refresh") : notice ? t(notice) : ""
  }
  const warning = () => c.interrupted() === "retry" || (!c.saving() && !!c.notice() && c.notice() !== "followups_updated")
  const lifetime = () => localize(
    "检查在 Bamboo 运行时进行。关闭客户端不会停止独立运行的服务。重启 Bamboo 后请手动恢复检查。",
    "Checks run while Bamboo is running. Closing the client leaves a separate server running. Resume checks here after restarting Bamboo.",
    "檢查在 Bamboo 執行時進行。關閉用戶端不會停止獨立運作的服務。重新啟動 Bamboo 後請手動恢復檢查。",
    "確認は Bamboo の実行中に行われます。クライアントを閉じても独立したサーバーは停止しません。再起動後はここで確認を再開してください。",
    "Les vérifications dépendent de Bamboo. Fermer le client laisse le serveur autonome actif. Réactivez les vérifications ici après le redémarrage de Bamboo.",
    "जाँच Bamboo के चलने तक जारी रहती है। ऐप बंद करने से अलग सर्वर नहीं रुकता। Bamboo फिर शुरू होने पर यहाँ जाँच फिर से चालू करें।",
  )
  return (
    <View testID="follow-page" class="flex-1 bg-background">
      <View class="h-[56px] flex-row items-center gap-2 border-b border-border px-4">
        <IconButton id="follow-close" icon="close" label={t("ledger_close")} disabled={c.saving()} onPress={c.leave} />
        <Text class="min-w-0 flex-1 truncate text-lg font-semibold text-foreground">{t("followups_title")}</Text>
        <IconButton id="follow-reload" icon="refresh" label={t("followups_reload")}
          disabled={c.busy() || c.discarding() || c.interrupted() === "checking"} onPress={c.refresh} />
      </View>
      <If when={!!message() || c.loading()}>
        <View class="border-b border-border bg-muted px-5 py-2" accessibilityLiveRegion="polite">
          <Text testID="follow-notice" class={warning() ? "text-sm text-destructive" : "text-sm text-foreground"}>
            {c.loading() ? t("ledger_loading") : message()}
          </Text>
        </View>
      </If>
      <Scroll testID="follow-scroll" class="min-h-0 flex-1">
        <View class="mx-auto w-full max-w-[760px] gap-4 px-4 pb-10 pt-5">
          <If when={!!c.snapshot()} else={
            <If when={!c.busy()}>
              <View class="items-center pt-8">
                <Button id="follow-retry" label={t("followups_reload")} onPress={c.refresh} />
              </View>
            </If>
          }>
            <Overview state={c} />
            <If when={c.view() === "watches"}><Watches state={c} /></If>
            <If when={c.view() === "briefs" && !!c.settings()}><Briefs state={c} /></If>
            <If when={c.view() === "reports"}><Reports state={c} /></If>
            <Text class="text-xs text-muted-foreground">{lifetime()}</Text>
          </If>
        </View>
      </Scroll>
      <If when={!!c.removing()}>
        <Modal danger title={t("followups_remove_hint")} detail={c.removing()?.goal ?? ""} action={t("followups_remove_now")}
          cancel={() => c.removing.set(undefined)} confirm={() => {
            const item = c.removing()
            c.removing.set(undefined)
            if (item) c.command({ action: "remove", id: item.id })
          }} />
      </If>
      <If when={c.discarding()}>
        <Modal title={t("ledger_discard")} detail={t("ledger_discard_detail")} action={t("ledger_discard_action")}
          danger cancel={c.cancelDiscard} confirm={c.acceptDiscard} />
      </If>
    </View>
  )
}
