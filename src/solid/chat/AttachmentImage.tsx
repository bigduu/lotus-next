import { createEffect, createMemo, createSignal, omit } from "solid-js"
import type { ComponentProps } from "@solidjs/web"
import { apiClient } from "@services/api"
import { paired, pairingEnded } from "@services/api/pairedDevice"

// Native image requests cannot carry device headers. Resolve only Host
// attachments through the client. Raw data and cookie-mode URLs stay intact.
export function AttachmentImage(props: ComponentProps<"img">) {
  if (!paired() && !pairingEnded()) return <img {...props} />
  const path = createMemo(() => {
    const src = props.src
    if (!src || src.startsWith("data:") || src.startsWith("blob:")) return
    const match = /\/(sessions\/[^/?#]+\/attachments\/[^/?#]+)$/.exec(src)
    // History may retain a root-relative path instead of a resolved URL.
    const absolute = src.startsWith("/") ? window.location.origin + src : src
    if (match && apiClient.resolveUrl(match[1]) === absolute) return match[1]
  })
  const [image, setImage] = createSignal<{ path: string; url: string }>()
  createEffect(path, (attachment) => {
    if (!attachment) return
    const controller = new AbortController()
    let url: string | undefined
    void apiClient.fetchRaw(attachment, { signal: controller.signal })
      .then(response => response.blob())
      .then(blob => {
        if (controller.signal.aborted || !/^image\/(png|jpeg|gif|webp|avif)$/i.test(blob.type)) return
        url = URL.createObjectURL(blob)
        setImage({ path: attachment, url })
      })
      .catch(() => { /* Keep the alt text. Never fall back to a cookie request. */ })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  })
  const source = () => path() ? (image()?.path === path() ? image()?.url : undefined) : props.src
  return <img {...omit(props, "src")} src={source()} />
}
