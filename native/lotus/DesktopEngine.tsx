import { appInfo, effect, signal, Text, View, untracked } from "nsh"
import { spawn } from "process"
import { Button } from "../lotus-kit"
import type { Conversation } from "./conversation"
import { localize as l } from "./preferences"

import { admitEngine, revokeEngine, managedOrigin as origin } from "./Transport"
export const managed = () => appInfo().id === "com.bamboo.bodhi.native"
export function readyVersion(line: string) {
  const match = /^lotus-ready-v1 (\d+\.\d+\.\d+)$/.exec(line)
  return match?.[1]
}

export function startDesktop(c: Conversation) {
  const attempt = signal(0),
    status = signal<"starting" | "failed" | "ready" | "disconnected">("starting")
  const problem = signal("")
  if (managed())
    effect(() => {
      attempt()
      revokeEngine()
      let alive = true,
        reported = false
      const fail = (message: string) => {
        if (!alive) return
        revokeEngine()
        problem.set(message)
        status.set("failed")
      }
      status.set("starting")
      problem.set("")
      const child = (() => {
        try {
          return spawn("asset:/@bodhi/host", ["serve"], { lines: true })
        } catch {
          fail(l("本地组件缺失，请检查安装包。", "Local engine missing. Check the installation."))
        }
      })()
      if (!child) return
      const timeout = setTimeout(() => {
        if (alive && !reported) child.kill()
      }, 45000)
      child.on("exit", (result) => {
        clearTimeout(timeout)
        if (!alive) return
        fail(
          result.code === 75
            ? l("此数据目录已在使用中。", "This profile is in use.")
            : result.code === 76
              ? l("本地端口 49562 正在使用，未接管其他服务。", "Port 49562 is in use. No service was adopted.")
              : result.code === 65
                ? l("本地引擎校验失败。", "Local engine verification failed.")
                : l("本地引擎已停止。", "The local engine stopped."),
        )
        alive = false
      })
      child.on("stdout", (line) => {
        const version = readyVersion(line)
        if (!version || !alive || reported) return
        reported = true
        clearTimeout(timeout)
        void (async () => {
          for (let retry = 0; retry < 25 && alive; retry++) {
            try {
              const result = await fetch(origin + "/readyz", {
                redirect: "error",
                signal: AbortSignal.timeout(1400),
                cache: "no-store",
              })
              const body = await result.json()
              if (!alive) return
              if (result.ok && body.status === "ok" && body.version === version) {
                admitEngine()
                if (!c.base() || c.base() === origin) {
                  c.address.set(origin)
                  await c.connect(origin, c.selected() || undefined)
                }
                if (alive) status.set(c.base() ? "ready" : "disconnected")
                return
              }
            } catch {
              /* A bind notice may precede readiness. */
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 250))
          }
          if (alive) child.kill()
        })()
      })
      return () => {
        alive = false
        revokeEngine()
        clearTimeout(timeout)
        child.kill()
      }
    })
  return { status, problem, restart: () => untracked(() => attempt.update((n) => n + 1)) }
}

export function EngineNotice(p: { chat: Conversation; service: ReturnType<typeof startDesktop> }) {
  const s = p.service,
    c = p.chat
  const retry = () => (s.status() === "failed" ? s.restart() : void c.connect(origin))
  return (
    <If when={managed() && (!c.base() || (c.base() === origin && s.status() === "failed"))}>
      <View class="flex-row items-center justify-center gap-3 border-b border-border bg-card px-4 py-2">
        <Text class="shrink text-sm text-muted-foreground">
          {s.problem() ||
            (s.status() === "starting"
              ? l("正在启动本地 Bamboo…", "Starting local Bamboo…")
              : l("本地服务已启动", "Local service ready"))}
        </Text>
        <If when={s.status() !== "starting"}>
          <Button
            compact
            id="local-service-retry"
            label={s.status() === "failed" ? l("重试启动", "Restart") : l("连接", "Connect")}
            disabled={c.busy() || c.connecting() || c.peerLocked()}
            onPress={retry}
          />
        </If>
      </View>
    </If>
  )
}
