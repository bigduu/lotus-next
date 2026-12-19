import { sensitive, safeTool, excerpt } from "./ConversationHistory"
import { isRecord, type ToolActivity, type ServerFrame } from "./messageProjection"
import type { ChildRequest } from "./SessionActions"

export type Activity = {
  run?: string
  tools: ToolActivity[]
  reasoning: string
  children: ChildRequest[]
  revision: number
}
export function blankActivity(revision = 0): Activity {
  return { tools: [], reasoning: "", children: [], revision }
}
const key = (v: unknown): v is string => typeof v === "string" && !!v.trim()
/** Activity is advisory. The durable history and pending endpoints own all action state. */
export function projectActivity(sid: string, previous: Activity, frame: ServerFrame): Activity {
  if (frame.ch !== "agent." + sid || !Number.isSafeInteger(frame.seq) || !frame.seq || frame.seq < 1) return previous
  if (frame.control?.type === "gap" || frame.control?.type === "terminal") return blankActivity(previous.revision + 1)
  const e = frame.event
  if (frame.control || !isRecord(e) || (e.session_id != null && e.session_id !== sid)) return previous
  if (e.type === "execution_started" && e.session_id === sid && key(e.run_id)) {
    return e.run_id === previous.run ? previous : { ...blankActivity(previous.revision + 1), run: e.run_id }
  }
  if (previous.run && e.run_id && previous.run !== e.run_id) return previous
  switch (e.type) {
    case "plan_mode_entered":
    case "plan_mode_exited":
    case "need_clarification":
    case "message_appended":
      return { ...previous, revision: previous.revision + 1 }
    case "reasoning_token":
      return typeof e.content === "string" && previous.reasoning.length < 64000
        ? { ...previous, reasoning: (previous.reasoning + e.content).slice(0, 64000) }
        : previous
    case "local_chat_snapshot":
      return key(e.reasoning) ? { ...previous, reasoning: e.reasoning.slice(0, 64000) } : previous
    case "child_approval_requested": {
      if (!key(e.child_session_id) || !key(e.request_id) || !key(e.tool_name) || !key(e.permission) || !key(e.resource))
        return previous
      const child = {
        session: e.child_session_id,
        id: e.request_id,
        tool: e.tool_name,
        permission: e.permission,
        resource: e.resource,
      }
      if (sensitive.test([child.tool, child.permission, child.resource].join(" "))) return previous
      return { ...previous, children: [...previous.children.filter((x) => x.session !== child.session), child] }
    }
    case "sub_agent_completed":
      return { ...previous, children: previous.children.filter((x) => x.session !== e.child_session_id) }
    case "tool_start": {
      if (!key(e.tool_call_id) || !key(e.tool_name) || previous.tools.some((t) => t.id === e.tool_call_id))
        return previous
      const call = safeTool({
        id: e.tool_call_id,
        function: { name: e.tool_name, arguments: JSON.stringify(e.arguments ?? {}) },
      })
      return { ...previous, tools: [...previous.tools.slice(-99), call] }
    }
    case "tool_error":
    case "tool_complete": {
      const result = isRecord(e.result) ? e.result : null
      const value = e.type === "tool_error" ? e.error : result?.result
      if (typeof value !== "string") return previous
      return {
        ...previous,
        tools: previous.tools.map((tool) => {
          if (tool.id !== e.tool_call_id) return tool
          const hidden = tool.hidden || sensitive.test(value)
          return {
            ...tool,
            arguments: hidden ? undefined : tool.arguments,
            hidden,
            result: hidden ? "" : excerpt(value),
            failed: e.type === "tool_error" || result?.success === false,
          }
        }),
      }
    }
    default:
      return previous
  }
}
