import { spawn } from "process"
import { setMediaRenderer } from "../lotus-kit"

export function installRenderers() {
  setMediaRenderer({
    document: (data) => {
      const input = globalThis.Buffer.from(data).toString("base64")
      return (page, finish) => runRenderer("pdf", [String(page)], input, finish)
    },
    diagram: (input, finish) => runRenderer("diagram", [], input, finish),
  })
}

// "process" and "buffer" are NSH built-ins. Only these two signed, bundled assets can render content.
// Input goes over stdin and never becomes an argument, path or command.
function runRenderer(kind: "diagram" | "pdf", args: string[], input: string, finish: (result: string) => void) {
  let ended = false,
    output = "",
    offset = 0,
    timer: ReturnType<typeof setTimeout> | undefined
  const child = spawn(kind === "diagram" ? "asset:/@lotus/diagram" : "asset:/@lotus/pdf", args, {
    stdin: "pipe",
    timeoutMs: 15000,
  })
  child.on("stdout", (part) => {
    output += part
    if (output.length > 7_000_000) child.kill()
  })
  child.on("exit", ({ code }) => {
    if (!ended) {
      ended = true
      clearTimeout(timer)
      finish(code === 0 ? output.trim() : "")
    }
  })
  function write() {
    if (ended) return
    try {
      // Base64 blocks are ASCII. Send diagram UTF-8 in one piece so surrogate pairs stay intact.
      const part = kind === "pdf" ? input.slice(offset, offset + 131072) : input
      child.write(part)
      offset += part.length
      if (offset >= input.length) {
        child.end()
        return
      }
    } catch (error) {
      if ((error as { code?: string }).code !== "ERR_NSH_QUOTA_EXCEEDED") {
        child.kill()
        return
      }
    }
    timer = setTimeout(write, 4)
  }
  write()
  return () => {
    clearTimeout(timer)
    if (!ended) child.kill()
    ended = true
  }
}
