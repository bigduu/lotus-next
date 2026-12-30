import { cleanup, computed, Image, Picker, Scroll, signal, Text, View, windowSize } from "nsh"
import { Button, DialogFrame, IconButton } from "../lotus-kit"
import {
  confirmedDraft, exchangeLimit, exchangeName, exportDraft, imageSource, previewDraftFile, type DraftPreview,
} from "../../src/shared/utils/draftExchange"
import { fileMessage } from "../../src/shared/utils/draftFiles"
import type { Conversation } from "./conversation"
import { hasContent } from "./DraftStorage"
import { saveFile } from "./nativeExport"
import { type LabelKey, text as tr } from "./preferences"

type Retention = Conversation["retention"]
type Target = NonNullable<ReturnType<Retention["exchange"]>>
const decode = (url: string) => Image.getSize(url)

function Panel(props: { retention: Retention; target: Target; close(): void }) {
  const r = props.retention, target = props.target
  const exporting = hasContent(target.content), retained = !!r.current()
  const preview = signal<DraftPreview | null>(null), message = signal<LabelKey | null>(null)
  const busy = signal(false), page = signal(0)
  let closed = false
  cleanup(() => { closed = true })
  const current = () => {
    if (closed) return false
    const live = r.exchange()
    return live?.identity === target.identity && live.uncertain === target.uncertain && !!r.current() === retained
  }
  const canChoose = !exporting && !retained && !target.uncertain
  const content = () => preview() ?? target.content
  const body = computed(() => fileMessage(content().text, content().files))
  // Do not force AppKit to lay out the whole file for every preview frame.
  const boundary = (index: number) => {
    const offset = index * 4096
    return /[\udc00-\udfff]/.test(body().charAt(offset)) ? offset - 1 : offset
  }
  const pages = () => Math.ceil(body().length / 4096)
  async function run(action: () => Promise<void>) {
    if (!current() || busy()) return
    busy.set(true)
    message.set(null)
    try { await action() }
    catch { if (current()) message.set(exporting ? "exchange_failed" : "exchange_invalid") }
    finally { if (!closed) busy.set(false) }
  }
  const save = () => run(async () => {
    const json = await exportDraft(target.content, target.uncertain, decode)
    if (current() && await saveFile(exchangeName, "json", json, current) && current()) message.set("exchange_saved")
  })
  const choose = () => run(async () => {
    if (!canChoose) return
    const picked = await Picker.pickFiles({
      multiple: false, filters: [{ name: "JSON", extensions: ["json"] }], maxSize: exchangeLimit,
    })
    if (!picked.length || !current()) return
    preview.set(null)
    page.set(0)
    const { status, file, name, size } = picked[0]
    if (picked.length !== 1 || status !== "read" || !file || file.size !== size || file.name !== name) throw Error()
    const draft = await previewDraftFile(file, decode, current)
    if (draft && current()) preview.set(draft)
  })
  function confirm() {
    const file = preview()
    if (!file || !canChoose || busy() || !current()) return
    const draft = confirmedDraft(file)
    if (draft && r.importContent(draft, target.identity)) props.close()
    else message.set("exchange_changed")
  }
  return (
    <DialogFrame title={tr("exchange_title")} width={560} onDismiss={props.close}>
      <View testID="exchange-dialog" class="shrink gap-3 rounded-xl bg-background p-4">
        <Text class="text-base font-semibold text-foreground">{tr("exchange_title")}</Text>
        <If when={!current()}><Text class="text-sm text-destructive">{tr("exchange_changed")}</Text></If>
        <If when={current()}>
          <Scroll class="shrink" style={{ maxHeight: Math.max(100, windowSize().height - 240) }}>
            <View class="gap-3">
              <Text class="text-sm text-foreground">{tr("exchange_help")}</Text>
              <Text class="text-xs text-muted-foreground">{tr("exchange_limits")}</Text>
              <If when={target.uncertain || preview()?.status === "unconfirmed"}>
                <Text testID="exchange-read-only" class="text-sm text-foreground">{tr("exchange_read_only")}</Text>
              </If>
              <If when={retained && !exporting && !target.uncertain}>
                <Text class="text-sm text-foreground">{tr("exchange_held")}</Text>
              </If>
              <If when={!!body()}>
                <Text testID="exchange-text" class="font-mono text-sm text-foreground">
                  {body().slice(boundary(page()), boundary(page() + 1))}
                </Text>
              </If>
              <Each of={content().images}>{(image) => (
                <View class="flex-row items-center gap-2">
                  <Image src={imageSource(image())} class="size-12 rounded-lg" style={{ objectFit: "contain" }} />
                  <Text class="flex-1 text-sm text-foreground">{image().name}</Text>
                </View>
              )}</Each>
            </View>
          </Scroll>
          <If when={pages() > 1}>
            <View class="flex-row items-center justify-center gap-2">
              <IconButton id="exchange-prev" label={tr("subagent_previous_page")} icon="back" disabled={page() === 0}
                onPress={() => page.update((n) => n - 1)} />
              <Text class="text-sm text-foreground">{page() + 1 + " / " + pages()}</Text>
              <IconButton id="exchange-next" label={tr("subagent_next_page")} icon="next" disabled={page() + 1 >= pages()}
                onPress={() => page.update((n) => n + 1)} />
            </View>
          </If>
          <If when={!!message()}>
            <Text testID="exchange-status" class="text-sm text-foreground">{tr(message()!)}</Text>
          </If>
        </If>
        <View class="flex-row flex-wrap items-center justify-end gap-2">
          <Button compact id="exchange-close" label={tr("close_3fd47edc")} onPress={props.close} />
          <If when={current() && exporting}>
            <Button compact id="exchange-export" label={tr("exchange_export")} disabled={busy()} onPress={() => void save()} />
          </If>
          <If when={current() && canChoose}>
            <Button compact id="exchange-choose" label={tr("exchange_choose")} disabled={busy()} onPress={() => void choose()} />
            <If when={preview()?.status === "draft"}>
              <Button compact variant="primary" id="exchange-fill" label={tr("exchange_fill")} disabled={busy()} onPress={confirm} />
            </If>
          </If>
        </View>
      </View>
    </DialogFrame>
  )
}

export function DraftExchange(props: { chat: Conversation }) {
  const r = props.chat.retention
  const target = signal<Target | undefined>(undefined)
  return (
    <If when={!!r.scope() && !r.unavailable()}>
      <IconButton id="draft-exchange" label={tr("exchange_title")} placement="top" icon="exchange"
        disabled={!r.canExchange()} onPress={() => target.set(r.exchange())} />
      <If when={!!target()}>
        <Panel retention={r} target={target()!} close={() => target.set(undefined)} />
      </If>
    </If>
  )
}
