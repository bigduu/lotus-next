import { createMemo, createSignal, type Accessor } from "solid-js"
import { appStore } from "@shared/store/appStore/state"
import type { Attachment } from "@shared/store/appStore/slices/inputStateSlice"
import { chatLimitBytes, smallerCopy } from "@/lib/chatImageAdmission"

export function createImageReview(key: Accessor<string>, images: Accessor<Attachment[] | undefined>, revision: Accessor<number | undefined>) {
  const originals = new WeakMap<Attachment, Attachment>()
  const [working, setWorking] = createSignal<Attachment[]>()
  const [failed, setFailed] = createSignal<Attachment[]>()
  const [oversized, setOversized] = createSignal<{ images: Attachment[]; revision: number }>()
  const large = createMemo(() => (images()?.reduce((sum, file) => sum + file.base64.length, 0) ?? 0) > chatLimitBytes)
  const compressed = createMemo(() => images()?.some(file => originals.has(file)))
  const update = async () => {
    const source = images()
    const owner = key()
    if (!source?.length || working()) return
    setWorking(source)
    setFailed(undefined)
    try {
      const restore = compressed()
      const result: Attachment[] = []
      for (const file of source) {
        if (key() !== owner || source !== images()) return
        const next = restore ? originals.get(file) ?? file : await smallerCopy(file)
        if (!restore && next !== file) originals.set(next, file)
        result.push(next)
      }
      const state = appStore.getState()
      if (key() !== owner || state.getInputState(owner).attachments !== source) return
      if (result.every((file, index) => file === source[index])) setFailed(source)
      else state.setAttachments(owner, result)
    } catch {
      setFailed(source)
    } finally {
      setWorking(undefined)
    }
  }
  return {
    large, compressed, update, setOversized,
    busy: () => Boolean(working()),
    failed: () => Boolean(images()?.length && failed() === images()),
    refused: () => Boolean(images()?.length && oversized()?.images === images() && oversized()?.revision === revision()),
  }
}
