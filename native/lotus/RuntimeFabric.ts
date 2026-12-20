import { nativeText } from "./locales/native"
import type { Snapshot, Line } from "./RuntimeService"
import { text } from "./preferences"
import { bool, numberIn, post, required, str, type Action, type Field, type Values } from "./CatalogActions"
import { pathId } from "./CatalogService"
import { ensure, object, unconfirmed } from "./ProviderAPI"
import { credentialChange, isMaskedSecret } from "../../src/lib/maskedSettingsValue"

type Secret = "password" | "private_key" | "passphrase"
type Host = {
  host?: string
  username?: string
  port?: number
  host_key_fingerprint?: string
  type: string
  auth?: { method: string; private_key_path?: string }
}
type Deployment = {
  artifact_path?: string
  artifact_sha256?: string
  remote_dir?: string
  default_role?: string
  workspace?: string
  model?: string
  auto_recover?: boolean
}
type Node = {
  id: string
  label: string
  enabled: boolean
  trust_level: string
  placement: Host
  deploy?: Deployment
  state?: { status: string }
}
type Team = { name: string; description?: string; node_ids?: string[] }
export type Fabric = {
  nodes: Node[]
  clusters?: Team[]
  credential_status?: Record<string, Record<Secret, { state: string }>>
}
export type RuntimeCommand = Omit<Action, "apply"> & {
  notice?: string
  apply: (v: Values) => Promise<(snapshot: Snapshot) => boolean>
}
const secrets: Secret[] = ["password", "private_key", "passphrase"]
const root = "bamboo/settings/"

// Project only known deployment metadata. Do not retain inline SSH values, logs or error details.
export function readFabric(raw: Fabric): Fabric {
  const credential_status: NonNullable<Fabric["credential_status"]> = Object.create(null)
  const nodes = raw.nodes.map(({ id, label, enabled, trust_level, placement: p, deploy: d, state }) => {
    const ssh = p.type === "ssh"
    const auth =
      ssh && p.auth
        ? {
            method: p.auth.method,
            private_key_path: p.auth.method === "private_key" ? p.auth.private_key_path : undefined,
          }
        : undefined
    const status = raw.credential_status?.[id]
    if (ssh && status && secrets.every((k) => status[k]?.state))
      credential_status[id] = {
        password: { state: status.password.state },
        passphrase: { state: status.passphrase.state },
        private_key: { state: status.private_key.state },
      }
    return {
      id,
      label,
      enabled,
      trust_level,
      placement: ssh
        ? {
            type: p.type,
            host: p.host,
            port: p.port,
            username: p.username,
            host_key_fingerprint: p.host_key_fingerprint,
            auth,
          }
        : { type: p.type },
      deploy: d
        ? {
            artifact_path: d.artifact_path,
            artifact_sha256: d.artifact_sha256,
            remote_dir: d.remote_dir,
            default_role: d.default_role,
            model: d.model,
            workspace: d.workspace,
            auto_recover: d.auto_recover,
          }
        : undefined,
      state: state ? { status: state.status } : undefined,
    }
  })
  const clusters = (raw.clusters || []).map(({ name, description, node_ids }) => ({
    name,
    description,
    node_ids: node_ids || [],
  }))
  ensure(
    new Set(nodes.map((n) => n.id)).size === nodes.length &&
      new Set(clusters.map((c) => c.name)).size === clusters.length,
  )
  return { nodes, clusters, credential_status }
}
const choices = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }))
const ssh = (v: Values) => v.placement === "ssh"
const keyAuth = (v: Values) => ssh(v) && v.auth === "private_key"
function nodeEditor(base: string, source: Snapshot, node?: Node): RuntimeCommand {
  const fabric = source.fabric!,
    prior = node?.placement,
    revision = source.revision!,
    deploy = node?.deploy
  const credentials = node ? fabric.credential_status?.[node.id] : undefined
  const configured = (k: Secret) => ["configured", "from_env"].includes(credentials?.[k].state || "")
  const hint = (k: Secret) => (configured(k) ? "已配置，目标不变时留空保留" : "尚未配置")
  const fields: Field[] = [
    { key: "label", label: "节点名称", value: node?.label },
    {
      key: "placement",
      label: "运行位置",
      value: prior?.type ?? "local",
      options: choices({ local: "本机", ssh: "远程 SSH" }),
    },
    { key: "host", label: "主机名", value: prior?.host, show: ssh },
    { key: "port", label: "端口", value: String(prior?.port ?? 22), show: ssh },
    { key: "username", label: "用户名", value: prior?.username, show: ssh },
    {
      key: "auth",
      label: "登录方式",
      options: choices({ password: "密码", private_key: "私钥", system_ssh_config: "系统 SSH 配置" }),
      value: prior?.auth?.method ?? "password",
      show: ssh,
    },
    {
      key: "password",
      label: "密码",
      show: (v) => ssh(v) && v.auth === "password",
      masked: true,
      hint: hint("password"),
    },
    { key: "path", label: "私钥文件路径", value: prior?.auth?.private_key_path, show: keyAuth },
    {
      key: "private_key",
      label: "私钥内容",
      masked: true,
      hint: hint("private_key") + "。使用内联私钥时请清空路径，可用 \\n 表示换行。",
      show: (v) => keyAuth(v) && !v.path.trim(),
    },
    { key: "passphrase", label: "私钥口令", show: keyAuth, masked: true, hint: hint("passphrase") },
    ...(configured("passphrase") ? [{ ...bool("clear", "清除已保存的私钥口令"), show: keyAuth }] : []),
    {
      key: "trust",
      label: "信任等级",
      value: node?.trust_level ?? "untrusted",
      options: choices({ trusted: "可信", untrusted: "未信任" }),
    },
    bool("enabled", "启用节点", node?.enabled ?? true),
    { key: "artifact", label: "可执行文件路径", value: deploy?.artifact_path },
    { key: "hash", label: "文件 SHA-256（可选）", value: deploy?.artifact_sha256 },
    { key: "directory", label: "部署目录", value: deploy?.remote_dir },
    { key: "role", label: "默认角色", value: deploy?.default_role },
    { key: "model", label: "模型", value: deploy?.model },
    { key: "workspace", label: "工作目录", value: deploy?.workspace },
    bool("recover", "自动恢复", !!deploy?.auto_recover),
  ]
  function request(v: Values) {
    const label = required(v.label, "节点名称"),
      remote = ssh(v)
    const host = remote ? required(v.host, "主机名") : "",
      port = remote ? numberIn(v.port, 1, 65535, "端口") : 22,
      username = remote ? required(v.username, "用户名") : ""
    const sameTarget =
      remote && prior?.type === "ssh" && host === prior.host && port === prior.port && username === prior.username
    const change = (k: Secret, used: boolean) => {
      const value = used ? (k === "private_key" ? v[k].replace(/\\n/g, "\n") : v[k]) : ""
      ensure(!value || (value.trim() && !isMaskedSecret(value)), "请填写有效的凭据。")
      ensure(!used || !configured(k) || sameTarget || value, "更改 SSH 目标后需要重新填写凭据或清除口令。")
      return credentialChange(value, used && configured(k))
    }
    const method = remote ? v.auth : ""
    ensure(!remote || ["password", "private_key", "system_ssh_config"].includes(method))
    const inline = method === "private_key" && !v.path.trim()
    const credential_changes = {
      password: change("password", method === "password"),
      private_key: change("private_key", inline),
      passphrase: change("passphrase", method === "private_key" && v.clear !== "yes"),
    }
    ensure(method !== "password" || credential_changes.password.action !== "clear", "请填写密码。")
    ensure(!inline || credential_changes.private_key.action !== "clear", "请填写私钥或文件路径。")
    ensure(!v.hash.trim() || /^[0-9a-fA-F]{64}$/.test(v.hash.trim()), "文件摘要必须是 64 位十六进制数。")
    const placement = remote
      ? {
          type: "ssh",
          host,
          port,
          username,
          auth: { method, private_key_path: method === "private_key" ? v.path.trim() || undefined : undefined },
          host_key_fingerprint: sameTarget ? prior?.host_key_fingerprint : undefined,
        }
      : { type: "local" }
    return {
      expected_revision: revision,
      label,
      placement,
      credential_changes,
      trust_level: v.trust,
      enabled: v.enabled === "yes",
      deploy: {
        artifact_path: v.artifact.trim() || undefined,
        artifact_sha256: v.hash.trim() || undefined,
        remote_dir: v.directory.trim() || undefined,
        default_role: v.role.trim() || undefined,
        model: v.model.trim() || undefined,
        workspace: v.workspace.trim() || undefined,
        auto_recover: v.recover === "yes",
      },
    }
  }
  return {
    id: node ? "edit" : "new-node",
    title: node ? text("edit_node_eca9fae8") : nativeText("createNode"),
    fields,
    danger: true,
    review(v) {
      const body = request(v),
        target = body.placement
      const clear = secrets.some((k) => configured(k) && body.credential_changes[k].action === "clear")
      return (
        "保存节点「" +
        body.label +
        "」，运行位置为 " +
        (target.type === "local" ? "本机" : target.username + "@" + target.host + ":" + target.port) +
        "。" +
        (clear ? "未使用的已存凭据将被清除。" : "") +
        (body.trust_level === "trusted" ? "此节点将被标记为可信。" : "") +
        (body.deploy.auto_recover ? "允许自动重新部署。" : "")
      )
    },
    async apply(v) {
      const body = request(v)
      const result = await post(base, root + "nodes" + (node ? "/" + pathId(node.id) : ""), node ? "PUT" : "POST", body)
      const id = result.node_id
      ensure(
        typeof id === "string" && id && (node ? id === node.id : !fabric.nodes.some((n) => n.id === id)),
        unconfirmed,
      )
      return (next) => {
        const saved = next.fabric?.nodes.find((n) => n.id === id)
        if (
          !saved ||
          next.revision === undefined ||
          next.revision < revision ||
          saved.label !== body.label ||
          saved.enabled !== body.enabled ||
          saved.trust_level !== body.trust_level
        )
          return false
        const p = saved.placement,
          t = body.placement
        if (
          p.type !== t.type ||
          (p.type === "ssh" &&
            (p.host !== t.host ||
              p.port !== t.port ||
              p.username !== t.username ||
              p.auth?.method !== t.auth?.method ||
              str(p.auth?.private_key_path) !== str(t.auth?.private_key_path)))
        )
          return false
        if (
          !Object.entries(body.deploy).every(
            ([k, value]) => (saved.deploy?.[k as keyof Deployment] ?? undefined) === value,
          )
        )
          return false
        return secrets.every(
          (k) =>
            body.credential_changes[k].action !== "replace" ||
            next.fabric?.credential_status?.[id]?.[k].state === "configured",
        )
      }
    },
  }
}
function clusterEditor(base: string, source: Snapshot, team?: Team): RuntimeCommand {
  const nodes = source.fabric!.nodes,
    revision = source.revision!
  const fields: Field[] = [
    { key: "name", label: "集群名称", value: team?.name },
    { key: "description", label: "描述", value: team?.description },
    ...nodes.map((n, i) => bool("member-" + i, "加入 " + n.label + " · " + n.id, team?.node_ids?.includes(n.id))),
  ]
  function payload(v: Values) {
    const name = required(v.name, "集群名称")
    ensure(
      name !== "." && name !== ".." && !/[\\/]/.test(name) && !Array.from(name).some((c) => c.charCodeAt(0) < 32),
      "名称中不能有路径分隔符或控制字符。",
    )
    ensure(!source.fabric!.clusters?.some((r) => r.name !== team?.name && r.name === name), "集群名称已存在。")
    const node_ids = nodes.filter((_, i) => v["member-" + i] === "yes").map((n) => n.id)
    ensure(!team?.node_ids?.some((id) => !nodes.some((n) => n.id === id)), "集群包含未知节点，请刷新后核对。")
    return { name, expected_revision: revision, description: v.description.trim() || undefined, node_ids }
  }
  return {
    id: team ? "edit" : "new-cluster",
    title: team ? text("edit_cluster_28890c2b") : nativeText("createCluster"),
    fields,
    review(v) {
      const body = payload(v)
      return "保存集群「" + body.name + "」，包含 " + body.node_ids.length + " 个节点。"
    },
    async apply(v) {
      const body = payload(v)
      await post(base, root + "clusters" + (team ? "/" + pathId(team.name) : ""), team ? "PUT" : "POST", body)
      return (next) => {
        const saved = next.fabric?.clusters?.find((c) => c.name === body.name)
        return (
          !!saved &&
          next.revision !== undefined &&
          next.revision >= revision &&
          str(saved.description) === str(body.description) &&
          saved.node_ids?.length === body.node_ids.length &&
          body.node_ids.every((id) => saved.node_ids?.includes(id))
        )
      }
    },
  }
}
export function fabricCommands(base: string, source: Snapshot, row?: Line): RuntimeCommand[] {
  const { fabric, revision } = source
  if (!fabric || revision === undefined) return []
  if (!row) return [clusterEditor(base, source), nodeEditor(base, source)]
  const node = fabric.nodes.find((n) => row.id === n.id)
  const team = fabric.clusters?.find((t) => row.id === "cluster:" + t.name)
  if (!node && !team) return []
  const id = node?.id ?? team!.name
  const path = () => root + (node ? "nodes/" : "clusters/") + pathId(id)
  const query = "?expected_revision=" + revision
  const list: RuntimeCommand[] = []
  if (team) list.push(clusterEditor(base, source, team))
  if (node) {
    const states = fabric.credential_status?.[node.id]
    if (
      node.placement.type === "local" ||
      (node.placement.type === "ssh" &&
        node.placement.auth &&
        states &&
        secrets.every((k) => ["configured", "missing", "from_env"].includes(states[k].state)))
    )
      list.push(nodeEditor(base, source, node))
    for (const [action, title] of [
      ["test", nativeText("testConnection")],
      ["deploy", text("deploy_3ca77185")],
      ["stop", text("stop_ca4d973c")],
    ]) {
      if (action === "deploy" && !node.enabled) continue
      list.push({
        id: action,
        title,
        fields: [],
        danger: action !== "test",
        action: title,
        review: () =>
          title +
          "「" +
          row.name +
          "」？" +
          (action === "deploy"
            ? "将在目标节点启动工作进程。"
            : action === "stop"
              ? "正在运行的任务可能被中断。"
              : "将由 Bamboo 检查目标连接。"),
        async apply() {
          const result = await post(base, path() + "/" + action + query, "POST", {}, 120000)
          ensure(
            result.id === id &&
              (action === "test"
                ? result.ok === true
                : object(result.state) && result.state.status === (action === "stop" ? "stopped" : "running")),
            unconfirmed,
          )
          return (next) =>
            !!next.fabric?.nodes.some(
              (n) =>
                n.id === id && (action === "test" || n.state?.status === (action === "stop" ? "stopped" : "running")),
            )
        },
      })
    }
  }
  list.push({
    id: "delete",
    title: text("delete_2f9daa82"),
    fields: [],
    action: "删除",
    danger: true,
    review: () =>
      "删除" +
      (node ? "节点" : "集群") +
      "「" +
      row.name +
      "」？" +
      (node ? "相关连接凭据和集群成员关系将被移除。" : "集群中的节点会保留。"),
    async apply() {
      await post(base, path() + query, "DELETE")
      return (next) =>
        !!next.fabric &&
        next.revision !== undefined &&
        next.revision > revision &&
        !next.rows.some((r) => r.id === row.id) &&
        (!node || !next.fabric.clusters?.some((c) => c.node_ids?.includes(id)))
    },
  })
  return list
}
