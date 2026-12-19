import type { TicketInitialization } from "../../src/services/tickets/types"
import { ensure, supervisorId, type ProjectClient } from "./ProjectService"
import { workUnavailable, type TicketScope } from "./ProjectTickets"

export function initialization(s: TicketScope) {
  const c = s.initialization
  if (
    s.available !== false ||
    s.readable !== false ||
    s.can_initialize !== true ||
    s.mutation_enabled !== true ||
    typeof s.dispatch_enabled !== "boolean" ||
    s.availability?.kind !== "uninitialized" ||
    s.availability.reason_code !== "scope_uninitialized" ||
    s.capabilities?.scope_initialize_v1 !== true ||
    s.capabilities.ticket_scope_v1 !== true ||
    c?.supervisor_session_id !== supervisorId ||
    typeof c.incarnation_id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c.incarnation_id) ||
    !Number.isSafeInteger(c.binding_revision) ||
    c.binding_revision < 1
  )
    return null
  return {
    supervisor_session_id: c.supervisor_session_id,
    incarnation_id: c.incarnation_id,
    binding_revision: c.binding_revision,
  }
}
export async function initializeScope(api: ProjectClient, proof: TicketInitialization) {
  await api.owner()
  const command = initialization(await api.call<TicketScope>("tickets/scope"))
  if (
    !command ||
    command.incarnation_id !== proof.incarnation_id ||
    command.binding_revision !== proof.binding_revision ||
    command.supervisor_session_id !== proof.supervisor_session_id
  )
    throw Error("conflict")
  const result = await api.call<{ created: boolean; scope: TicketScope }>("tickets/initialize", "POST", command)
  const validate = (s: TicketScope) =>
    ensure(
      !workUnavailable(s) &&
        s.availability?.kind === "ready" &&
        s.binding?.scope_id === "supervisor/" + command.incarnation_id &&
        s.binding.binding_revision === command.binding_revision &&
        !!s.overview?.snapshot?.commit &&
        s.overview.index_seq >= s.overview.snapshot.seq &&
        !s.overview.truncated &&
        !s.overview.omitted_count &&
        ["complete", "authoritative_scope"].includes(s.overview.coverage),
    )
  ensure(typeof result.created === "boolean")
  validate(result.scope)
  const current = await api.call<TicketScope>("tickets/scope")
  validate(current)
  return current
}
