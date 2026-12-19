import { deadlineInstant } from "../../src/lib/project-work/workDeadline"
import { ensure, hostPath, type ProjectClient, type ProjectManifest } from "./ProjectService"
import type { BoardPage, Ticket } from "./ProjectTickets"

export const validDeadline = (input: string) => !input.trim() || deadlineInstant(input.trim()) !== null
export const outputPaths = (input: string) =>
  input
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)

export function validOutputs(files: string[]) {
  return (
    files.length > 0 &&
    files.length <= 16 &&
    new Set(files.map((path) => path.normalize("NFC").toUpperCase().normalize("NFC"))).size === files.length &&
    files.every(
      (path) =>
        new TextEncoder().encode(path).length <= 256 &&
        !/[\\:]/.test(path) &&
        !Array.from(path).some((c) => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) < 160)) &&
        path.split("/").every((part) => !["", ".", "..", ".git", ".bamboo"].includes(part.toLowerCase())),
    )
  )
}

function idle(ticket: Ticket) {
  return (
    ticket.kind === "work" &&
    ticket.archived === false &&
    !ticket.paused &&
    !ticket.blocked &&
    !ticket.active_assignment &&
    !ticket.current_submission &&
    ["draft", "ready"].includes(ticket.state)
  )
}

export function canSetOutputs(ticket: Ticket) {
  return (
    idle(ticket) &&
    Array.isArray(ticket.contract.allowed_tools) &&
    ticket.contract.allowed_tools.every((tool) => ["Task", "Read", "Write"].includes(tool))
  )
}

export function deliveryOperations(ticket: Ticket, paths: string[]) {
  ensure(canSetOutputs(ticket) && validOutputs(paths))
  return [
    {
      op: "set_artifact_verification",
      work_id: ticket.id,
      expected_sha256: ticket.expected_artifact_sha256 ?? null,
      required_new_files: paths,
    },
    {
      op: "update_contract",
      work_id: ticket.id,
      contract: { ...ticket.contract, allowed_tools: ["Task", "Read", "Write"], user_acceptance_required: true },
    },
  ]
}

// The claim includes a one-use offer. Never request one for a remote host,
// execute a command, or carry it over to a different project or snapshot.
export function localClaim(origin: string) {
  try {
    const url = new URL(origin)
    if (
      url.origin === origin &&
      ["http:", "https:"].includes(url.protocol) &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
      return new URL("/api/v1/tickets/codex-handoff/claim", origin)
  } catch {}
  return null
}

export type ProjectContext = {
  project_id: string
  project_revision: number
  resource_revision: number
  workspace_binding: { path: string; label?: string | null; git_common_dir?: string | null }
  contract_revision: number
}

export function registeredPaths(p: ProjectManifest) {
  return [
    ...new Set(
      [
        ...(p.project_path_status === "configured" ? [p.project_path] : []),
        ...p.workspace_bindings.map((entry) => entry.path),
      ].filter(hostPath),
    ),
  ]
}

export function association(p: ProjectManifest, ticket: Ticket, path: string) {
  ensure(
    p.status === "active" &&
      registeredPaths(p).includes(path) &&
      idle(ticket) &&
      Number.isSafeInteger(p.resource_revision) &&
      p.resource_revision >= 0,
  )
  const binding = p.workspace_bindings.find((entry) => entry.path === path)
  return {
    op: "set_project_context",
    work_id: ticket.id,
    context: {
      project_id: p.id,
      project_revision: p.revision,
      resource_revision: p.resource_revision,
      workspace_binding: { path, label: binding?.label, git_common_dir: binding?.git_common_dir },
      contract_revision: ticket.contract_revision,
      contract: ticket.contract,
      sources: {},
    },
  }
}

export function canHandoff(page: BoardPage, ticket: Ticket, actions?: string[]) {
  const legacy = page.scoped_actions_v2 === undefined && !page.owner_actions
  return page.codex_handoff_available === true && idle(ticket) && (legacy || actions?.includes("start") === true)
}

export async function prepareHandoff(api: ProjectClient, origin: string, page: BoardPage, ticket: Ticket) {
  const url = localClaim(origin)
  ensure(url && Number.isSafeInteger(ticket.generation) && ticket.generation >= 0)
  const offer = await api.call<{ offer_id: string; cwd: string }>("tickets/codex-handoff", "POST", {
    project_id: page.data.project_id,
    work_id: ticket.id,
    generation: ticket.generation,
    record_revision: ticket.record_revision,
    authority_epoch: page.snapshot.authority_epoch,
  })
  ensure(
    typeof offer?.offer_id === "string" &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(offer.offer_id) &&
      hostPath(offer.cwd) &&
      offer.cwd.startsWith("/") &&
      !/\p{Cc}/u.test(offer.cwd),
  )
  const payload = JSON.stringify({ offer_id: offer.offer_id })
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
  const workspace = quote(offer.cwd)
  return `(
  command -v codex >/dev/null || { printf '%s\\n' 'Codex CLI is required.' >&2; exit 127; }
  (cd -- ${workspace}) >/dev/null 2>&1 || { printf '%s\\n' 'The Work checkout is unavailable.' >&2; exit 1; }
  bamboo_handoff_prompt=$(curl -q -fsS --noproxy '*' --max-time 15 -H 'Content-Type: application/json' --data ${quote(payload)} ${quote(url.href)}) &&
    codex --cd ${workspace} -- "$bamboo_handoff_prompt"
)`
}
