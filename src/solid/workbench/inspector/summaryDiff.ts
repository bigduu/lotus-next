type Block = { kind: "added" | "removed" | "same"; text: string }

// Compare on demand. Bound both LCS memory and the number of rendered blocks
// even for a 64 KiB summary made up of thousands of very short lines.
export function summaryDiff(previous: string, current: string) {
  const a = previous.split("\n")
  const b = current.split("\n")
  let start = 0
  while (start < a.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const blocks: Block[] = []
  function add(kind: Block["kind"], lines: string[]) {
    if (!lines.length) return
    const last = blocks.at(-1)
    if (last?.kind === kind) last.text += "\n" + lines.join("\n")
    else blocks.push({ kind, text: lines.join("\n") })
  }
  add("same", a.slice(0, start))
  const rows = endA - start
  const cols = endB - start
  const coarse = rows * cols > 40000
  if (coarse || !rows || !cols) {
    add("removed", a.slice(start, endA))
    add("added", b.slice(start, endB))
  } else {
    const lengths = new Uint16Array((rows + 1) * (cols + 1))
    const index = (x: number, y: number) => (x - start) * (cols + 1) + y - start
    for (let x = endA - 1; x >= start; x--) {
      for (let y = endB - 1; y >= start; y--) {
        lengths[index(x, y)] = a[x] === b[y] ? 1 + lengths[index(x + 1, y + 1)]
          : Math.max(lengths[index(x + 1, y)], lengths[index(x, y + 1)])
      }
    }
    let x = start
    let y = start
    while (x < endA && y < endB) {
      if (a[x] === b[y]) { add("same", [a[x++]]); y++ }
      else if (lengths[index(x + 1, y)] >= lengths[index(x, y + 1)]) add("removed", [a[x++]])
      else add("added", [b[y++]])
    }
    add("removed", a.slice(x, endA))
    add("added", b.slice(y, endB))
  }
  add("same", a.slice(endA))
  return { blocks, coarse }
}
