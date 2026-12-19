import { localize as l, text as tr } from "./preferences"
import { cleanup, signal, Text, View } from "nsh"
import { Button, Card, Modal } from "../lotus-kit"
import {
  decodeSessionVersionMigrationAssessment as decodeAssessment,
  decodeSessionVersionMigrationReceipt as decodeReceipt,
  freezeSessionVersionMigrationIntent as freezeIntent,
  type SessionVersionMigrationAssessment,
  type SessionVersionMigrationIntent,
} from "../../src/services/chat/sessionVersionMigrationProtocol"
import { sendRequest } from "./BambooSession"
import type { Conversation } from "./conversation"
import { jsonBody, withPanel } from "./WorkbenchParts"

export function SessionMigration(p: { chat: Conversation }) {
  const c = p.chat,
    io = withPanel(c),
    url = io.url + "/version-migration"
  const reading = signal(false),
    submitting = signal(false),
    error = signal(""),
    confirm = signal(false)
  const assessment = signal<SessionVersionMigrationAssessment | null>(null),
    pending = signal<SessionVersionMigrationIntent | null>(null)
  const birth = c.info()?.birth,
    created = c.info()?.created
  const same = () => io.alive() && birth === c.info()?.birth && created === c.info()?.created
  const legacy = () => c.info()?.compatibility === "legacy_compatible" && c.info()?.executionAllowed === true
  const ready = () =>
    same() && !c.connecting() && !c.busy() && !c.running() && !c.info()?.waiting && !reading() && !submitting()
  const permitted = () => ready() && (!!pending() || (legacy() && assessment()?.eligible === true && !error()))
  const controller = new AbortController()
  cleanup(() => {
    controller.abort()
    if (submitting()) c.busy.set(false)
  })

  async function readAssessment() {
    const data = decodeAssessment(await io.read(url, { cache: "no-store" }), io.ref.session)
    if (birth && data.birth_token !== birth) throw Error()
    return data
  }
  async function assess() {
    if (!same() || reading() || submitting()) return
    reading.set(true)
    error.set("")
    assessment.set(null)
    try {
      const result = await readAssessment()
      if (!same()) return
      if (!pending() && result.pending_operation) pending.set(freezeIntent(result, true))
      assessment.set(result)
    } catch {
      if (same()) error.set(tr("session_migration_read_error"))
    } finally {
      reading.set(false)
    }
  }

  async function migrate() {
    if (!confirm() || !permitted()) return
    confirm.set(false)
    const intent = pending() ?? freezeIntent(assessment()!)
    pending.set(intent)
    submitting.set(true)
    c.busy.set(true)
    error.set("")
    try {
      const response = await sendRequest(url, {
        ...jsonBody(intent.request),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
      })
      if (!same()) return
      if ([400, 401, 403, 404, 409, 412].includes(response.status)) {
        pending.set(null)
        assessment.set(null)
        error.set(tr("session_migration_rejected"))
        return
      }
      if (!response.ok) throw Error()
      const receipt = decodeReceipt(await response.json(), intent)
      if (!same()) return
      // A receipt identifies a committed operation. Re-read the current
      // lifetime and compatibility before re-enabling the composer.
      const { session } = await io.read<{
        session: {
          id: string
          created_at?: string
          root_mode_birth_token?: string
          execution_compatibility?: { execution_allowed: boolean; session_version: number }
        }
      }>(io.url, { cache: "no-store" })
      if (
        session?.id !== intent.sessionId ||
        (created && session.created_at !== created) ||
        session.execution_compatibility?.execution_allowed !== true ||
        session.execution_compatibility.session_version !== receipt.target_version
      )
        throw Error()
      let witness = session.root_mode_birth_token
      if (witness == null) {
        const observed = await readAssessment()
        if (observed.session_version !== receipt.target_version) throw Error()
        witness = observed.birth_token
      }
      if (witness !== intent.request.birth_token) throw Error()
      if (!same()) return
      pending.set(null)
      assessment.set(null)
      c.notice.set(
        l(
          "会话已迁移到版本 %s",
          "Session migrated to version %s",
          "工作階段已遷移至版本 %s",
          "セッションをバージョン %s に移行しました",
          "Session migrée vers la version %s",
          "सत्र को संस्करण %s पर माइग्रेट किया गया",
        ).replace("%s", String(receipt.target_version)),
      )
      c.refreshCurrent()
    } catch {
      if (same()) error.set(tr("session_migration_unconfirmed"))
    } finally {
      if (submitting() && !controller.signal.aborted) c.busy.set(false)
      submitting.set(false)
    }
  }
  if (legacy()) void assess()
  return (
    <Card gap={2}>
      <Text class="text-sm font-semibold text-foreground">
        {legacy()
          ? l(
              "旧版会话",
              "Legacy session",
              "舊版工作階段",
              "旧バージョンのセッション",
              "Session d’une version antérieure",
              "पुराने संस्करण का सत्र",
            )
          : l(
              "此会话的执行受到限制",
              "Execution is restricted in this session",
              "此工作階段的執行受到限制",
              "このセッションでは実行が制限されています",
              "Exécution restreinte dans cette session",
              "इस सत्र में निष्पादन सीमित है",
            )}
      </Text>
      <If when={!!assessment()}>
        <Text class="text-xs text-muted-foreground">
          {l("版本 ", "Version ", "版本 ", "バージョン ", "Version ", "संस्करण ") +
            (assessment()?.session_version ?? tr("assignment_health_unknown")) +
            " → " +
            assessment()?.current_session_version}
        </Text>
      </If>
      <If when={!!assessment()?.blockers.length}>
        <Text class="text-xs text-muted-foreground">
          {assessment()
            ?.blockers.map((item) => item.message || item.code)
            .join("\n")}
        </Text>
      </If>
      <If when={!!error()}>
        <Text class="text-xs text-destructive">{error()}</Text>
      </If>
      <View class="flex-row flex-wrap gap-2">
        <Button
          compact
          id="migration-check"
          label={
            reading()
              ? l("正在检查…", "Checking…", "正在檢查…", "確認中…", "Vérification…", "जाँच जारी है…")
              : l(
                  "检查迁移条件",
                  "Check eligibility",
                  "檢查遷移條件",
                  "移行条件を確認",
                  "Vérifier les conditions",
                  "माइग्रेशन की शर्तें जाँचें",
                )
          }
          disabled={!ready()}
          onPress={() => void assess()}
        />
        <If when={!!pending() || (legacy() && assessment()?.eligible === true)}>
          <Button
            compact
            id="migration-start"
            variant="outline"
            label={
              submitting()
                ? tr("session_migration_in_progress")
                : pending()
                  ? l(
                      "核实迁移结果",
                      "Verify migration",
                      "核實遷移結果",
                      "移行結果を確認",
                      "Vérifier la migration",
                      "माइग्रेशन की पुष्टि करें",
                    )
                  : tr("session_migration_action")
            }
            disabled={!permitted()}
            onPress={() => confirm.set(true)}
          />
        </If>
      </View>
      <If when={confirm()}>
        <Modal
          title={
            pending()
              ? l(
                  "继续核实上次迁移？",
                  "Check the last migration again?",
                  "繼續核實上次遷移？",
                  "前回の移行結果を再確認しますか？",
                  "Revérifier la dernière migration ?",
                  "पिछले माइग्रेशन की फिर से जाँच करें?",
                )
              : l(
                  "迁移旧版会话？",
                  "Migrate this legacy session?",
                  "遷移舊版工作階段？",
                  "旧バージョンのセッションを移行しますか？",
                  "Migrer cette ancienne session ?",
                  "पुराने संस्करण के इस सत्र को माइग्रेट करें?",
                )
          }
          subject={c.info()?.title}
          description={
            pending()
              ? l(
                  "沿用上一次操作编号，重新读取迁移结果。",
                  "The service will check the result using the same operation ID.",
                  "沿用上次操作編號，重新讀取遷移結果。",
                  "前回と同じ操作 ID で移行結果を再確認します。",
                  "Le service vérifiera le résultat avec le même identifiant d’opération.",
                  "उसी ऑपरेशन आईडी से माइग्रेशन का नतीजा फिर से जाँचा जाएगा।",
                )
              : l(
                  "服务将更新此会话到当前版本。确认前请确保没有其他客户端在修改这个会话。",
                  "The service will update this session to the current version. Make sure no other client is editing it before you continue.",
                  "服務將更新此工作階段至目前版本。請先確認沒有其他用戶端正在修改此工作階段。",
                  "このセッションを現行バージョンに更新します。他のクライアントで編集中でないことを確認してください。",
                  "Cette session sera mise à jour vers la version actuelle. Vérifiez qu’aucun autre client ne la modifie avant de continuer.",
                  "इस सत्र को मौजूदा संस्करण पर अपडेट किया जाएगा। आगे बढ़ने से पहले जाँच लें कि कोई और क्लाइंट इसे संपादित नहीं कर रहा है।",
                )
          }
          detail={pending()?.request.operation_id}
          disabled={!permitted()}
          cancel={() => confirm.set(false)}
          confirm={() => void migrate()}
          action={
            pending()
              ? l("核实", "Verify", "核實", "確認", "Vérifier", "पुष्टि करें")
              : l("迁移", "Migrate", "遷移", "移行", "Migrer", "माइग्रेट करें")
          }
        />
      </If>
    </Card>
  )
}
