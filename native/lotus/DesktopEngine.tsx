import { cleanup, signal, Text, View } from "nsh"
import { spawn } from "process"
import { Button } from "../lotus-kit"
import { handoffController } from "./HandoffController"
import { profileProtocol, serveArgs } from "./ProfileHandoff"
import { bindLegacyHost, bindProfile, stopManagedProfile } from "./ProfileIdentity"
import type { Conversation } from "./conversation"
import { desktopText as t, type DesktopTextKey } from "./locales/desktopText"
import { browserBridge } from "./BrowserBridge"
import { isBamboo, managed } from "./Product"
import { admitEngine, revokeEngine, managedOrigin as origin } from "./Transport"

export { managed }

function ready(line: string) {
  const legacy = /^lotus-ready-v1 (\d+\.\d+\.\d+)$/.exec(line)
  if (legacy) return { version: legacy[1], browser: undefined }
  const next = /^lotus-ready-v2 (\d+\.\d+\.\d+) ([0-9a-f]{64}) (\/tmp\/bamboo-[0-9a-f]{32}\/browser\.sock)$/.exec(line)
  if (next) return { version: next[1], browser: browserBridge(next[2], next[3]) }
}
export function readyVersion(line: string) {
  return ready(line)?.version
}

type ShutdownPipe = {
  write: (command: string) => void
  onExit: (listener: (code: number | null) => void) => void
}
// A process-group kill can interrupt the engine's final writes. Only the host's
// positive acknowledgement after its child exits authorizes an app replacement.
// The engine allows up to 35 s for Chromium to checkpoint and release
// the mounted profile. Wait through that window plus supervisor cleanup.
export function shutdownHost(child: ShutdownPipe, timeout = 45000) {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeout)
    const done = (ok: boolean) => {
      clearTimeout(timer)
      resolve(ok)
    }
    try {
      let sent = false
      child.onExit((code) => done(sent && code === 0))
      child.write("shutdown\n")
      sent = true
    } catch {
      done(false)
    }
  })
}

export function startDesktop(c: Conversation) {
  const status = signal<"starting" | "failed" | "ready" | "disconnected" | "stopping">("starting")
  const problem = signal<DesktopTextKey | null>(null)
  const control = signal(false)
  let child: ReturnType<typeof spawn> | undefined
  let stopped = false,
    disposed = false,
    locked = false,
    stopping = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const handoff = handoffController(profileProtocol(), { launch: serve, stop, release })
  function revoke(reason?: "shutdown") {
    if (reason === "shutdown") stopManagedProfile()
    else bindProfile()
    revokeEngine()
  }
  function fail(key: DesktopTextKey) {
    revoke()
    problem.set(key)
    status.set("failed")
  }
  function start() {
    if (disposed || child || locked || stopping || handoff.page()) return
    revoke()
    if (isBamboo()) void handoff.startup()
    else serve()
  }
  function serve() {
    if (disposed || child || locked || stopping) return
    revoke()
    stopped = false
    status.set("starting")
    problem.set(null)
    let host: ReturnType<typeof spawn>
    const bamboo = isBamboo()
    try {
      const args = bamboo ? serveArgs(handoff.profile()) : ["serve"]
      host = spawn("asset:/@bodhi/host", args, bamboo ? { lines: true, stdin: "pipe" } : { lines: true })
      child = host
    } catch {
      fail("engineMissing")
      return
    }
    let reported = false,
      rejected = false
    const active = () => !disposed && child === host && !stopping && !rejected
    const reject = () => {
      if (!active()) return
      rejected = true
      control.set(false)
      revoke()
      host.kill()
    }
    timer = setTimeout(reject, 45000)
    host.on("exit", ({ code }) => {
      if (child !== host) return
      clearTimeout(timer)
      child = undefined
      control.set(false)
      revoke()
      if (disposed) return
      if (stopping) {
        stopped = code === 0
        stopping = false
        if (locked) return
      }
      fail(
        code === 75
          ? "engineBusy"
          : code === 76
            ? "portBusy"
            : code === 65 || rejected
              ? "verificationFailed"
              : "engineStopped",
      )
    })
    host.on("stdout", (line) => {
      if (!active()) return
      const hello = ready(line)
      if (!hello || reported) {
        reject()
        return
      }
      reported = true
      const browser = bamboo ? hello.browser : undefined
      void (async () => {
        for (let retry = 0; retry < 25 && active(); retry++) {
          let healthy = false
          try {
            const result = await fetch(origin + "/readyz", {
              redirect: "error",
              credentials: "omit",
              signal: AbortSignal.timeout(1400),
              cache: "no-store",
            })
            const body = await result.json()
            healthy = result.ok && body.status === "ok" && body.version === hello.version
          } catch {
            // A bind notice may precede readiness.
          }
          if (!active()) return
          if (healthy) {
            let profileId: string | undefined
            try {
              if (bamboo) profileId = await handoff.bind()
            } catch {
              reject()
              return
            }
            if (!active()) return
            clearTimeout(timer)
            admitEngine(browser)
            if (profileId) bindProfile(profileId, handoff.profile()?.state === "imported")
            else bindLegacyHost()
            control.set(!!browser)
            if (!c.base() || c.base() === origin) {
              c.address.set(origin)
              try {
                await c.connect(origin, c.selected() || undefined)
              } catch {
                if (active()) status.set("disconnected")
                return
              }
            }
            if (active()) status.set(c.base() ? "ready" : "disconnected")
            return
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 250))
        }
        reject()
      })()
    })
  }

  async function stop() {
    if (locked || stopping) return false
    if (stopped && !child) {
      locked = true
      return true
    }
    if (!child || !control()) return false
    locked = true
    stopping = true
    control.set(false)
    status.set("stopping")
    revoke("shutdown")
    const host = child
    return (
      (await shutdownHost({
        write: (command) => host.write(command),
        onExit: (done) => host.on("exit", (result) => done(result.code ?? null)),
      })) &&
      !disposed &&
      stopped &&
      !child
    )
  }
  // After a failed installation the old app is still running. Reconnecting
  // requires a new, explicitly launched host and a fresh readiness handshake.
  function release() {
    locked = false
    if (!child && !disposed) fail("engineStopped")
  }
  if (managed()) {
    start()
    cleanup(() => {
      disposed = true
      clearTimeout(timer)
      handoff.dispose()
      revoke()
      if (!stopping) child?.kill()
    })
  }
  return { status, problem, restart: start, stop, release, control, handoff }
}

export function EngineNotice(p: { chat: Conversation; service: ReturnType<typeof startDesktop> }) {
  const s = p.service,
    c = p.chat
  const retry = () => (s.status() === "failed" ? s.restart() : void c.connect(origin))
  return (
    <If
      when={managed() && (!c.base() || (c.base() === origin && (s.status() === "failed" || s.status() === "stopping")))}
    >
      <View class="flex-row items-center justify-center gap-3 border-b border-border bg-card px-4 py-2">
        <Text class="shrink text-sm text-muted-foreground">
          {t(
            s.problem() ?? (s.status() === "starting" ? "starting" : s.status() === "stopping" ? "stopping" : "ready"),
          )}
        </Text>
        <If when={s.status() !== "starting" && s.status() !== "stopping"}>
          <Button
            compact
            id="local-service-retry"
            label={t(s.status() === "failed" ? "restart" : "connect")}
            disabled={c.busy() || c.connecting() || c.peerLocked()}
            onPress={retry}
          />
        </If>
      </View>
    </If>
  )
}
