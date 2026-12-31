import { cleanup, computed, signal } from "nsh"
import { Button, Modal } from "../lotus-kit"
import { canRunNode, nodeActionPath, nodeReceipt, type NodeAction } from "../../src/services/config/nodeAction"
import { BambooResponseError, request } from "./BambooSession"
import { readFabric, type Fabric } from "./RuntimeFabric"
import type { Snapshot } from "./RuntimeService"
import { localize as l, text as t } from "./preferences"
import { ownerGuard } from "./settingsCatalog"

const labels = { test: "node_preflight", echo: "node_check", deploy: "deploy_3ca77185", stop: "stop_ca4d973c" } as const
const success = { test: "node_connected", echo: "node_verified", deploy: "node_deployed", stop: "node_stopped" } as const
const actions: NodeAction[] = ["test", "echo", "deploy", "stop"]
const name = (value: string) => value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "�")

function hint(action: NodeAction) {
  switch (action) {
    case "echo": return t("node_check_hint")
    case "deploy": return l("将在目标节点启动工作进程。", "Start a worker on this node.", "將在目標節點啟動工作程序。",
      "このノードでワーカーを起動します。", "Démarrer un worker sur ce nœud.", "इस नोड पर वर्कर शुरू होगा।")
    case "stop": return l("正在运行的任务可能被中断。", "Running tasks may be interrupted.", "執行中的任務可能會中斷。",
      "実行中のタスクが中断されることがあります。", "Les tâches en cours peuvent être interrompues.", "चल रहे कार्य बाधित हो सकते हैं।")
    case "test": return l("仅检查目标连接。", "Only test the connection.", "僅檢查目標連線。",
      "接続のみを確認します。", "Tester la connexion uniquement.", "केवल कनेक्शन की जाँच करें।")
  }
}

function target(fabric: Fabric | undefined, id: string) {
  const node = fabric?.nodes.find(n => n.id === id)
  if (!node || typeof id !== "string" || !id.trim() || (node.label != null && typeof node.label !== "string")) return
  const { state, placement, ...settings } = node
  const { host_key_fingerprint, ...endpoint } = placement
  // Bamboo DeployProfile.worker_role() uses this pool when no override exists.
  const pool = node.deploy?.default_role ?? "general-purpose"
  if (typeof pool !== "string") return
  const groups = fabric?.clusters?.filter(c => c.node_ids?.includes(id)).map(c => c.name).sort() ?? []
  const label = [node.label && node.label !== id ? node.label : "", id, pool].filter(Boolean).map(name).join(" · ")
  return {
    node, state, label, pin: host_key_fingerprint ?? undefined, identity: JSON.stringify([settings, endpoint, groups]),
    launchable: /^[a-zA-Z0-9_.-]{1,128}$/.test(pool) &&
      (node.placement.type === "local" || (node.placement.type === "ssh" && !!node.placement.host)),
  }
}

type Selection = NonNullable<ReturnType<typeof target>> & {
  action: NodeAction; revision: number; base: string
}
type Result = { snapshot?: Snapshot; message: string; failed: boolean }

async function run(s: Selection, current: () => boolean, load: () => Promise<Snapshot>): Promise<Result> {
  const { action, revision, node: { id }, base } = s
  const failure = (snapshot?: Snapshot, changed = false): Result => ({
    failed: true, snapshot, message: t(changed ? "node_changed" : "node_unconfirmed"),
  })
  const authorized = ownerGuard(base, current)
  let pin = s.pin
  function matches(fabric: Fabric | undefined, worker?: string, committed = false) {
    const next = target(fabric, id)
    if (next?.identity !== s.identity) return false
    // Bamboo may record the first observed host key during a deployment.
    // Require the same value in both the commit and the inventory readback.
    if (committed && pin === undefined && s.node.placement.type === "ssh" &&
        (action === "echo" || action === "deploy") && typeof next.pin === "string" && next.pin.trim())
      pin = next.pin
    if (next.pin !== pin) return false
    if (action === "test") return true
    if (action === "stop") return next.state?.status === "stopped"
    return next.state?.status === "running" && next.state.worker_id === worker
  }
  try {
    if (!await authorized()) return failure()
    const latest = await load(), fresh = target(latest.fabric, id)
    if (!await authorized() || !current()) return failure()
    if (latest.revision !== revision || fresh?.identity !== s.identity || fresh.pin !== s.pin ||
        JSON.stringify(fresh.state) !== JSON.stringify(s.state) || !canRunNode(fresh.node, action))
      return failure(latest, true)

    // Test, echo, deploy and stop are always single-shot. A missing response
    // can still mean that the Host started a worker. Re-read before enabling a retry.
    let receipt: ReturnType<typeof nodeReceipt>, conflict = false
    try {
      const path = nodeActionPath(id, action, revision)
      const response = await request(base + "/api/v1" + path, {
        method: "POST", body: "{}", headers: { "Content-Type": "application/json" },
      }, 120000)
      const raw = await response.json()
      const parsed = nodeReceipt(raw, id, action, revision)
      if (parsed && (raw.data === undefined || matches(readFabric(raw.data), parsed.worker, true)))
        receipt = parsed
    } catch (error) {
      if (error instanceof BambooResponseError) {
        if (error.status === 401 || error.status === 403) return failure()
        conflict = error.status === 409 || error.status === 412
      }
    }
    if (!current()) return failure()
    const snapshot = await load()
    if (!await authorized() || !current()) return failure()
    if (snapshot.revision === undefined || snapshot.revision < (receipt?.revision ?? revision)) return failure()
    if (!receipt || !matches(snapshot.fabric, receipt.worker)) return failure(snapshot, conflict)
    return { snapshot, failed: false, message: s.label + " · " + t(success[action]) }
  } catch {
    return failure()
  }
}

export function RuntimeNodeActions(p: {
  base: string; id: string; snapshot: Snapshot; disabled: boolean
  load(): Promise<Snapshot>; writing(active: boolean): void; finish(result: Result): void
}) {
  const selected = signal<Selection | undefined>(undefined)
  const node = computed(() => target(p.snapshot.fabric, p.id))
  let live = true, writing = false
  cleanup(() => {
    live = false
    if (writing) p.writing(false)
  })
  function available(action: NodeAction) {
    const item = node()
    return !!item && canRunNode(item.node, action) &&
      (item.launchable || action === "stop" || action === "test")
  }
  function review(action: NodeAction) {
    const item = node(), revision = p.snapshot.revision
    if (!live || p.disabled || !item || selected() || revision === undefined || !available(action)) return
    selected.set({ ...item, action, revision, base: p.base })
  }
  async function confirm() {
    const s = selected()
    if (!s || p.disabled || writing || !live) return
    const current = () => live && selected() === s && p.base === s.base && p.id === s.node.id
    writing = true
    p.writing(true)
    const result = await run(s, current, p.load)
    if (!live) return
    writing = false
    p.writing(false)
    const valid = current()
    selected.set(undefined)
    if (valid) p.finish(result)
  }
  return (
    <>
      <Each of={actions.filter(available)} key={action => action}>
        {action => (
          <Button compact id={"runtime-" + action() + "-" + p.id} label={t(labels[action()])}
            disabled={p.disabled} onPress={() => review(action())} />
        )}
      </Each>
      <If when={!!selected()}>
        <Modal guardDismiss disabled={p.disabled} danger={selected()!.action !== "test"}
          title={t(labels[selected()!.action])} subject={selected()!.label} description={hint(selected()!.action)}
          action={t(selected()!.action === "echo" ? "node_check_start" : labels[selected()!.action])}
          cancel={() => { if (!writing) selected.set(undefined) }} confirm={() => void confirm()} />
      </If>
    </>
  )
}
