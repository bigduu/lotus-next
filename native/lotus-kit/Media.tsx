import { Image, effect, signal, View, Text } from "nsh"
import { labels } from "./labels"
import { ImageViewer, ImageDialog } from "./ImageViewer"
import { Button, IconButton } from "./Button"
import { typography } from "./tokens"

type Render<T> = (input: T, done: (result: string) => void) => () => void
export interface MediaRenderer {
  document: (data: Uint8Array) => Render<number>
  diagram: Render<string>
}
// Optional native adapters. The Kit itself never requests process or filesystem privileges.
let renderer: MediaRenderer | undefined
export function setMediaRenderer(next?: MediaRenderer) {
  renderer = next
}
export function PDFViewer(p: { id: string; data: Uint8Array; label: string; height?: number }) {
  const page = signal(0),
    count = signal(0),
    src = signal(""),
    busy = signal(false)
  const render = renderer?.document(p.data)
  effect(() => {
    const index = page()
    src.set("")
    busy.set(true)
    try {
      if (!render) {
        busy.set(false)
        return
      }
      return render(index, (result) => {
        busy.set(false)
        const i = result.indexOf(":"),
          n = Number(result.slice(0, i))
        if (i < 1 || !Number.isSafeInteger(n) || n <= index || !result.startsWith("/9j/", i + 1)) return
        count.set(n)
        src.set("data:image/jpeg;base64," + result.slice(i + 1))
      })
    } catch {
      busy.set(false)
    }
  })
  return (
    <View class="gap-2" testID={p.id}>
      <View class="flex-row items-center justify-center gap-3">
        <IconButton
          icon="back"
          id={p.id + "-prev"}
          label={labels().previousPage}
          disabled={page() <= 0 || busy()}
          onPress={() => page.update((n) => n - 1)}
        />
        <Text class={typography.body}>{page() + 1 + " / " + (count() || "…")}</Text>
        <IconButton
          icon="next"
          id={p.id + "-next"}
          label={labels().nextPage}
          disabled={page() + 1 >= count() || busy()}
          onPress={() => page.update((n) => n + 1)}
        />
      </View>
      <If
        when={!!src()}
        else={<Text class={typography.muted}>{busy() ? labels().openingPdf : labels().pdfFailed}</Text>}
      >
        <ImageViewer src={src()} id={p.id + "-image"} label={p.label} height={p.height ?? 420} />
      </If>
    </View>
  )
}
export function Diagram(p: { code: string; streaming?: boolean; fallback: () => import("nsh").JSX.Element }) {
  const src = signal(""),
    source = signal(false),
    preview = signal(false)
  effect(() => {
    const value = p.code
    src.set("")
    if (!value || value.length > 32768 || p.streaming) return
    try {
      return renderer?.diagram(value, (result) => {
        if (result.startsWith("iVBORw0KGgo")) src.set("data:image/png;base64," + result)
      })
    } catch {
      return
    }
  })
  return (
    <View class="gap-2">
      <If when={!!src()}>
        <View class="flex-row items-center justify-between">
          <Text class={typography.muted}>Mermaid</Text>
          <Button
            compact
            id="diagram-mode"
            label={source() ? labels().diagram : labels().source}
            onPress={() => source.update((v) => !v)}
          />
        </View>
      </If>
      <If when={!!src() && !source()} else={p.fallback()}>
        <View
          testID="diagram-preview"
          role="button"
          focusable
          accessibilityLabel="Mermaid"
          onPress={() => preview.set(true)}
        >
          <Image class="h-[260px] w-full rounded-xl bg-white object-contain" src={src()} />
        </View>
      </If>
      <If when={preview() && !!src()}>
        <ImageDialog title="Mermaid" src={src()} close={() => preview.set(false)} />
      </If>
    </View>
  )
}

export function safeImageURL(raw: string) {
  if (
    !/^https?:\/\//i.test(raw) ||
    raw.length > 4096 ||
    Array.from(raw).some((ch) => ch === "\\" || ch.charCodeAt(0) <= 32)
  )
    return null
  try {
    const value = new URL(raw)
    if (!value.hostname || value.username || value.password) return null
    return { url: value.href, host: value.host }
  } catch {
    return null
  }
}
// No fetch of an assistant-selected host until the user chooses that particular image.
export function InlineImage(p: { src: string; alt?: string }) {
  const allowed = signal(""),
    preview = signal(false),
    failed = signal(false)
  const target = () => safeImageURL(p.src)
  const active = () => !!allowed() && allowed() === target()?.url
  return (
    <View class="gap-1">
      <If
        when={active() && !failed()}
        else={
          <If
            when={!!target() && !failed()}
            else={<Text class={typography.muted}>{p.alt || labels().imageFailed}</Text>}
          >
            <Button
              compact
              id="load-inline-image"
              label={labels().viewImage + " · " + target()?.host}
              onPress={() => allowed.set(target()?.url || "")}
            />
          </If>
        }
      >
        <View
          role="button"
          focusable
          accessibilityLabel={p.alt || labels().viewImage}
          onPress={() => preview.set(true)}
        >
          <Image class="h-[180px] w-full rounded-lg object-contain" src={allowed()} onError={() => failed.set(true)} />
        </View>
        <If when={preview()}>
          <ImageDialog
            src={allowed()}
            title={p.alt || target()?.host || labels().image}
            close={() => preview.set(false)}
          />
        </If>
      </If>
    </View>
  )
}
