import type { Job } from "./types"

// A single serial queue bounds concurrent interpreter allocation across history rows.
// The watchdog also covers JSX parsing, startup and uninterruptible guest builtins.
let worker: Worker | undefined
let tail = Promise.resolve()
let pending = 0
let idle: ReturnType<typeof setTimeout> | undefined

function stop() {
  worker?.terminate()
  worker = undefined
}

function dispatch(job: Job) {
  clearTimeout(idle)
  const cold = !worker
  const active = worker ??= new Worker(new URL("./sandbox.worker.ts", import.meta.url), { type: "module" })
  return new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(fail, cold ? 6500 : 1200)
    function fail() {
      clearTimeout(timeout)
      active.onerror = active.onmessage = active.onmessageerror = null
      if (worker === active) stop()
      reject(Error("worker"))
    }
    active.onerror = active.onmessageerror = fail
    active.onmessage = ({ data }) => {
      clearTimeout(timeout)
      active.onerror = active.onmessage = active.onmessageerror = null
      idle = setTimeout(stop, 30000)
      if (typeof data === "string") resolve(data)
      else reject(Error("guest"))
    }
    try { active.postMessage(job) } catch { fail() }
  })
}

export function submit(job: Job, current: () => boolean) {
  if (pending >= 32) throw Error("busy")
  pending++
  const run = tail.then(() => current() ? dispatch(job) : undefined)
  tail = run.then(() => { pending-- }, () => { pending-- })
  return run
}
