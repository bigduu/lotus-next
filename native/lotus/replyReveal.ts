import { REVEAL_CHUNK_SIZE } from "../../src/lib/markdown/proseReveal"

const segmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null
// In runtimes without a segmenter, split only between unambiguous ASCII or Han characters.
// Other scripts, combining marks, emoji and joined sequences travel together.
const ordinary = /^[\x20-\x7e\u3400-\u9fff]$/u
export function nextPrefix(source: string, start: number): number {
  const remaining = source.length - start
  if (remaining <= REVEAL_CHUNK_SIZE) return source.length
  const wanted = Math.ceil(remaining / 7)
  const tail = source.slice(start)
  if (segmenter) {
    let graphemes = 0
    for (const part of segmenter.segment(tail)) {
      const end = part.index + part.segment.length
      if (++graphemes >= REVEAL_CHUNK_SIZE && end >= wanted) return start + end
    }
  } else {
    for (let i = Math.max(REVEAL_CHUNK_SIZE, wanted); i < tail.length; i++) {
      if (ordinary.test(tail[i - 1]) && ordinary.test(tail[i])) return start + i
    }
  }
  return source.length
}

export function createReplyReveal(
  publish: (text: string) => void,
  request = requestAnimationFrame,
  cancel = cancelAnimationFrame,
) {
  let target = ""
  let shown = 0
  let frame: number | undefined
  let last = 0

  function stop() {
    if (frame !== undefined) cancel(frame)
    frame = undefined
    last = 0
  }

  function paint(end: number) {
    shown = end
    publish(target.slice(0, end))
  }

  function schedule() {
    const id = request((now) => {
      if (frame !== id) return
      frame = undefined
      if (now - last >= 25) {
        last = now
        paint(nextPrefix(target, shown))
      }
      if (shown < target.length) schedule()
    })
    frame = id
  }

  function update(text: string, animate: boolean) {
    // A rewrite can share the displayed prefix but replace the entire queued suffix.
    const replaced = !text.startsWith(target)
    target = text
    if (!animate || replaced || text.length - shown <= REVEAL_CHUNK_SIZE) {
      stop()
      paint(text.length)
      return
    }
    if (frame !== undefined) return
    const end = nextPrefix(text, shown)
    if (!shown || end === text.length) paint(end)
    if (shown < text.length) schedule()
  }

  return { update, stop }
}
