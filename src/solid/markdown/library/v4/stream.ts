// Stream only the canonical v4 envelope. The ordinary decoder still validates
// every published prefix, including its full node, binding and depth budgets.
const header = /^\s*\{\s*"version"\s*:\s*4\s*,\s*"blocks"\s*:\s*\[/

/** Return a complete JSON candidate, "" while waiting for the first object,
 * or null to fall back to code. Never synthesize a value or a partial block.
 */
export function streamingLayout(source: string): string | null {
  if (source.length > 32_768) return null
  const start = header.exec(source)
  if (!start) return null
  let end = 0
  let depth = 0
  let quoted = false
  let expectObject = true
  for (let i = start[0].length; i < source.length; i++) {
    const c = source[i]
    if (quoted) {
      if (c === "\\") i++
      else if (c === '"') quoted = false
    } else if (depth === 0) {
      if (/\s/.test(c)) continue
      if (c === "{" && expectObject) depth++
      else if (c === "," && !expectObject) expectObject = true
      else if (c === "]" && !expectObject && /^\]\s*(?:\}\s*(?:`+|~+)?)?$/.test(source.slice(i).trimEnd())) break
      else return null
    } else if (c === '"') quoted = true
    else if (c === "{" || c === "[") depth++
    else if ((c === "}" || c === "]") && --depth === 0) {
      if (c !== "}") return null
      end = i + 1
      expectObject = false
    }
  }
  return end ? source.slice(0, end) + "]}" : ""
}
