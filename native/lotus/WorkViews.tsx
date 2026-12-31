import { PDFViewer, ImageViewer } from "../lotus-kit"
import { tokenUnit } from "./WorkbenchLabels"
import { localize as l, text as tr } from "./preferences"
import { Button, IconButton, PaneHeading, TextField, typography } from "../lotus-kit"
import { getUsageDenominator, getUsagePercentage } from "../../src/shared/types/tokenUsage"
import { cleanup, signal, Text, View } from "nsh"
import type { Conversation } from "./conversation"
import type { WorkspaceFileEntry } from "../../src/services/workspace/types"
import { saveFile } from "./nativeExport"
import { request } from "./BambooSession"
import { PanelError, withPanel, jsonBody, requireRecord } from "./WorkbenchParts"

export { Actors } from "./ActorInspector"

export function Stats(p: { chat: Conversation }) {
  const usage = () => p.chat.info()?.usage
  const tokens = () => p.chat.info()?.tokenUsage
  const ratio = () => {
    const u = tokens()
    return u ? Math.round(getUsagePercentage(u) * 10) / 10 : 0
  }
  return (
    <If when={!!usage()}>
      <View class="gap-2 border-t border-border pt-3">
        <View class="flex-row justify-between">
          <Text class={typography.subtitle}>{tr("usage_window")}</Text>
          <Text class={typography.muted}>
            {tokens() && getUsageDenominator(tokens()!)
              ? tr("usage_estimate").replace("{{percent}}", ratio() + "%")
              : ""}
          </Text>
        </View>
        <If when={!!usage()?.limit}>
          <View class="h-1.5 overflow-hidden rounded-full bg-muted">
            <View
              class="h-full rounded-full bg-primary"
              style={{ width: `${Math.min(100, Math.max(0, ratio()))}%` as const }}
            />
          </View>
        </If>
        <Text class={typography.muted}>
          {String(tokens()?.contextPressure?.estimatedInputTokens ?? usage()?.total) +
            (tokens() ? " / " + getUsageDenominator(tokens()!) : "") +
            " " +
            tokenUnit()}
        </Text>
        <Text class={typography.muted}>
          {l("系统", "System", "系統", "システム", "Système", "सिस्टम") +
            " " +
            usage()?.system +
            "   ·   " +
            l("摘要", "Summary", "摘要", "要約", "Résumé", "सारांश") +
            " " +
            usage()?.summary +
            "   ·   " +
            l("窗口", "Window", "視窗", "ウィンドウ", "Fenêtre", "विंडो") +
            " " +
            usage()?.window}
        </Text>
        <Text class={typography.muted}>
          {l("推理", "Reasoning", "推理", "推論", "Raisonnement", "तर्क") +
            " " +
            usage()?.thinking +
            "   ·   " +
            tr("cache_diag_read") +
            " " +
            usage()?.cached}
        </Text>
      </View>
    </If>
  )
}

type Preview = { name: string; image?: string; text?: string; pdf?: Uint8Array }
export function Files(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    files = signal<WorkspaceFileEntry[]>([]),
    filter = signal(""),
    preview = signal<Preview | null>(null),
    loaded = signal(false)
  const workspace = () => p.chat.info()?.workspace ?? ""
  const show = () => files().filter((f) => f.path.toLowerCase().includes(filter().trim().toLowerCase()))
  const clear = () => {
    const current = preview()
    if (current?.image) URL.revokeObjectURL(current.image)
    preview.set(null)
  }
  cleanup(clear)
  const load = () =>
    io.run(async () => {
      if (!workspace() || !p.chat.owner())
        throw new PanelError(() =>
          l(
            "请先选择有工作目录的会话，并确认访问权限",
            "Select a session with an accessible workspace.",
            "請選擇設有工作目錄的會話，並確認存取權限。",
            "作業ディレクトリがあるセッションを選び、アクセス権を確認してください。",
            "Choisissez une session avec un répertoire de travail accessible.",
            "कार्य निर्देशिका वाला सत्र चुनें और उसकी ऐक्सेस जाँचें।",
          ),
        )
      const rows = await io.read<WorkspaceFileEntry[]>(
        io.root + "workspace/files",
        jsonBody({ path: workspace(), max_depth: 3, max_entries: 500, include_hidden: false }),
      )
      requireRecord(
        Array.isArray(rows) &&
          rows.every(
            (r) => r && typeof r.path === "string" && typeof r.name === "string" && typeof r.is_directory === "boolean",
          ),
      )
      clear()
      files.set(rows)
      loaded.set(true)
    })
  const view = (item: WorkspaceFileEntry) =>
    io.run(async () => {
      const info = p.chat.info()
      if (
        !info?.workspace ||
        !info.created ||
        !p.chat.owner() ||
        !p.chat.capabilities().includes("sessions.file_preview.v1")
      )
        throw new PanelError(() =>
          l(
            "服务没有提供文件预览权限",
            "The host did not grant preview access.",
            "伺服器未授予檔案預覽權限。",
            "サーバーがファイルのプレビューを許可していません。",
            "Le serveur n’a pas autorisé l’aperçu des fichiers.",
            "सर्वर ने फ़ाइल के पूर्वावलोकन की अनुमति नहीं दी।",
          ),
        )
      const result = await request(
        io.url + "/file-preview",
        jsonBody({
          expected_created_at: info.created,
          expected_workspace: info.workspace,
          expected_project_id: info.projectId || null,
          path: item.path,
        }),
      )
      const mime = result.headers.get("content-type")?.split(";")[0]
      const blob = await result.blob()
      if (!io.alive() || info.workspace !== workspace()) return
      requireRecord(blob.size <= 24 * 1024 * 1024)
      clear()
      if (mime === "text/plain") preview.set({ name: item.name, text: await blob.text() })
      else if (mime && /^image\/(png|jpeg|gif|webp)$/.test(mime))
        preview.set({ name: item.name, image: URL.createObjectURL(blob) })
      else if (mime === "application/pdf")
        preview.set({ name: item.name, pdf: new Uint8Array(await blob.arrayBuffer()) })
      else
        throw new PanelError(() =>
          l(
            "暂不支持此格式",
            "Unsupported format",
            "暫不支援此格式",
            "未対応の形式です",
            "Format non pris en charge",
            "यह प्रारूप समर्थित नहीं है",
          ),
        )
    })
  if (workspace() && p.chat.owner()) void load()
  return (
    <View class="gap-2">
      <PaneHeading
        label={preview()?.name || tr("workspace_files_c0c1e416")}
        pending={io.pending()}
        error={io.error()}
        refresh={load}
      />
      <Text class={typography.muted}>
        {workspace() ||
          l(
            "此会话没有工作目录",
            "No workspace for this session",
            "此會話沒有工作目錄",
            "このセッションに作業ディレクトリはありません",
            "Aucun répertoire de travail pour cette session",
            "इस सत्र में कोई कार्य निर्देशिका नहीं है",
          )}
      </Text>
      <If
        when={!!preview()}
        else={
          <View class="gap-2">
            <View class="flex-row">
              <TextField
                testID="file-filter"
                placeholder={l(
                  "筛选文件",
                  "Filter files",
                  "篩選檔案",
                  "ファイルを絞り込む",
                  "Filtrer les fichiers",
                  "फ़ाइलें फ़िल्टर करें",
                )}
                variant="inline"
                value={filter()}
                onChange={(e) => filter.set(e.value)}
              />
            </View>
            <If when={loaded() && !show().length}>
              <Text class={typography.muted}>
                {l(
                  "没有匹配的文件",
                  "No matching files",
                  "找不到相符的檔案",
                  "一致するファイルはありません",
                  "Aucun fichier correspondant",
                  "कोई मेल खाती फ़ाइल नहीं है",
                )}
              </Text>
            </If>
            <Each of={show()} key={(f) => f.path}>
              {(f) => (
                <View class="flex-row items-center gap-1 rounded-lg px-1 hover:bg-accent">
                  <View
                    class="min-w-0 flex-1 gap-0.5 py-2"
                    role="button"
                    focusable
                    testID={"file-" + f().path}
                    disabled={io.pending()}
                    onPress={() => {
                      if (f().is_directory) filter.set(f().path.replace(/\/$/, "") + "/")
                      else void view(f())
                    }}
                  >
                    <Text class={typography.body}>{(f().is_directory ? "▸  " : "") + f().name}</Text>
                    <Text class="truncate text-xs text-muted-foreground">{f().path}</Text>
                  </View>
                  <IconButton
                    id={"cite-" + f().path}
                    icon="plus"
                    label={l("引用路径", "Quote path", "引用路徑", "パスを引用", "Citer le chemin", "पथ का संदर्भ दें")}
                    disabled={p.chat.busy()}
                    onPress={() => p.chat.draft.update((d) => d + (d ? " " : "") + "@" + f().path + " ")}
                  />
                </View>
              )}
            </Each>
          </View>
        }
      >
        <Button
          compact
          id="files-back"
          label={l(
            "返回文件列表",
            "Back to files",
            "返回檔案清單",
            "ファイル一覧に戻る",
            "Revenir aux fichiers",
            "फ़ाइलों पर लौटें",
          )}
          onPress={clear}
        />
        <If when={!!preview()?.image}>
          <ImageViewer id="file-image" src={preview()?.image ?? ""} height={360} label={preview()?.name ?? ""} />
        </If>
        <If when={!!preview()?.pdf}>
          <PDFViewer id="document" label={preview()?.name ?? "PDF"} data={preview()!.pdf!} />
          <Button
            id="save-pdf-file"
            label={l("保存 PDF", "Save PDF", "儲存 PDF", "PDF を保存", "Enregistrer le PDF", "PDF सहेजें")}
            onPress={() =>
              void io.run(async () => {
                const data = preview()
                const source = p.chat.info()
                const valid = () =>
                  io.alive() && p.chat.owner() && !p.chat.loading() && !!source &&
                  preview() === data && source.workspace === workspace() &&
                  source.created === p.chat.info()?.created && source.birth === p.chat.info()?.birth &&
                  source.projectId === p.chat.info()?.projectId
                if (data?.pdf && valid()) await saveFile(data.name, "pdf", data.pdf, valid)
              })
            }
          />
        </If>
        <If when={preview()?.text !== undefined}>
          <Text testID="file-preview" class="rounded-lg bg-muted p-3 font-mono text-xs text-foreground">
            {preview()?.text}
          </Text>
        </If>
      </If>
    </View>
  )
}
