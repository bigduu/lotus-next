import type { ReasoningEffort } from "../../shared/types/providerModelRef";
import { isRetryRunId, type UpstreamRetrySelection } from "./upstreamRetry";
import type { PublicRunDiagnostic } from "./runDiagnostic"
import { uiText } from "@shared/i18n/text"
import { setBackendFeatures } from "@/lib/backendFeatures"
import { DEFAULT_SUPERVISOR_SESSION_ID } from "@/lib/supervisor"
import { debugLog } from "@shared/utils/debugFlags";
/**
 * Agent Client Service
 *
 * HTTP client for communicating with local copilot-agent endpoints
 * Handles SSE streaming and AgentEvent processing
 */
import { apiClient } from "../api";
import { isApiError } from "../api/errors";
import { readSessionLoopStatus, type SessionLoopCommand, type SessionLoopStatus } from "./sessionLoop";
import { isGoalResumeCommand } from "./goalCommand";
import * as v2Stream from "./v2Stream";
import type { FeedSubscription } from "./v2Stream";
import type { UserMessage } from "@shared/types/chatMessages";

export type { FeedSubscription } from "./v2Stream";

const MODEL_MAINTENANCE_TIMEOUT_MS = 310_000;

// Agent Event Types (matching Rust backend)
export type AgentEventType =
  | "config.changed"
  | "config.invalid"
  | "config.recovered"
  | "token"
  | "reasoning_token"
  | "local_chat_snapshot"
  | "tool_token"
  | "tool_start"
  | "tool_complete"
  | "bash_completed"
  | "tool_error"
  | "task_list_updated"
  | "task_list_item_progress"
  | "task_list_completed"
  | "task_evaluation_started"
  | "task_evaluation_completed"
  | "token_budget_updated"
  | "context_compression_status"
  | "context_summarized"
  | "context_pressure_notification"
  | "tool_lifecycle"
  | "sub_agent_started"
  | "sub_agent_event"
  | "sub_agent_heartbeat"
  | "sub_agent_completed"
  | "child_approval_requested"
  | "session_title_updated"
  | "session_category_updated"
  | "session_pinned_updated"
  | "session_created"
  | "session_deleted"
  | "session_cleared"
  | "project_created"
  | "project_updated"
  | "project_archived"
  | "message_appended"
  | "session_history_committed"
  | "plan_mode_entered"
  | "plan_mode_exited"
  | "plan_file_updated"
  | "need_clarification"
  | "notification"
  | "execution_started"
  | "runner_progress"
  | "upstream_retry_scheduled"
  | "upstream_connection_retry"
  | "goal_status_changed"
  | "complete"
  | "cancelled"
  | "error";

export type { ReasoningEffort } from "../../shared/types/providerModelRef";

/** Root product mode, independent of per-call provider reasoning effort. */
export type ThinkingMode = "standard" | "ultra";
export const isThinkingMode = (value: unknown): value is ThinkingMode =>
  value === "standard" || value === "ultra";

export type SessionPermissionMode = "default" | "bypass" | "auto";

export const parseSessionPermissionMode = (value: unknown): SessionPermissionMode | null =>
  value === "default" || value === "bypass" || value === "auto" ? value : null;

/** Only inspect the numeric revision for ordering; keep the exact ETag for CAS. */
export const sessionPermissionRevision = (etag: unknown): bigint | null => {
  if (typeof etag !== "string" || !/^"\d{1,20}"$/.test(etag)) return null;
  const revision = BigInt(etag.slice(1, -1));
  return revision <= 18446744073709551615n ? revision : null;
};

export interface SessionPermissionSnapshot {
  sessionId: string;
  mode: SessionPermissionMode;
  etag: string;
  supervisorDispatchInheritsPermissionMode?: true;
}

export interface PatchSessionPermissionRequest {
  permission_mode: SessionPermissionMode;
  expected_supervisor_dispatch_inheritance?: boolean;
}

export class SessionPermissionContractError extends Error {
  constructor() {
    super("The backend did not confirm a supported, revisioned session permission mode.");
    this.name = "SessionPermissionContractError";
  }
}

const readSessionPermissionSnapshot = async (
  sessionId: string,
  response: Response,
): Promise<SessionPermissionSnapshot> => {
  const body: unknown = await response.json();
  const session = body && typeof body === "object" && "session" in body ? body.session : null;
  const mode = session && typeof session === "object" && "permission_mode" in session
    ? parseSessionPermissionMode(session.permission_mode)
    : null;
  const etag = response.headers.get("ETag");
  if (
    !session || typeof session !== "object" || !("id" in session) || session.id !== sessionId ||
    !mode || !etag || sessionPermissionRevision(etag) === null
  ) {
    throw new SessionPermissionContractError();
  }
  if ("supervisor_dispatch_inherits_permission_mode" in session &&
    session.supervisor_dispatch_inherits_permission_mode === true) {
    return { sessionId, mode, etag, supervisorDispatchInheritsPermissionMode: true };
  }
  return { sessionId, mode, etag };
};

export interface GoldConfig {
  recovery?: { max_attempts: number; max_elapsed_seconds: number };
  enabled: boolean;
  auto_answer_enabled?: boolean;
  auto_continue_enabled?: boolean;
  resume_after_restart?: boolean;
  model_name?: string | null;
  /** The user's session goal, surfaced to the main agent and the evaluator. */
  goal?: string | null;
  /** Legacy field: tunes the evaluator only. Falls back to the goal when `goal` is unset. */
  evaluation_prompt?: string | null;
  max_output_tokens?: number;
  max_auto_continuations?: number;
  /** Minimum evaluator confidence required to auto-continue/auto-answer ("low" | "medium" | "high"). */
  min_auto_continue_confidence?: "low" | "medium" | "high";
}

/** One persisted side-channel double-check verdict in the goal's eval trail. */
export interface GoalEvalRecord {
  checkpoint: string;
  iteration: number;
  decision: "continue" | "achieved" | "blocked" | "need_input" | "exhausted" | string;
  confidence: "low" | "medium" | "high" | string;
  reasoning: string;
  missing_information?: string[];
  next_action?: string | null;
  recorded_at: string;
}

/**
 * Runtime goal state (Codex-style goal loop). Distinct from {@link GoldConfig}:
 * the config is what the user SET; this is where the goal actually IS — its
 * live status, how many autonomous continuations have fired, and the trail of
 * double-check verdicts.
 */
export interface GoalState {
  objective: string;
  status: "active" | "complete" | "blocked" | "need_input" | "budget_limited" | string;
  stop_reason?: "continuation_budget" | "no_progress" | "verification_unavailable" | string | null;
  declared_status?: "complete" | "blocked" | null;
  declared_at_round?: number | null;
  continuation_count: number;
  eval_history: GoalEvalRecord[];
  created_at: string;
  updated_at: string;
}

export interface TokenBudgetUsage {
  system_tokens: number;
  summary_tokens: number;
  window_tokens: number;
  total_tokens: number;
  max_context_tokens?: number;
  budget_limit: number;
  truncation_occurred: boolean;
  segments_removed: number;
  prompt_cached_tool_outputs?: number;
  prompt_cached_tool_tokens_saved?: number;
  thinking_tokens?: number;
  cache_read_input_tokens?: number;
  provider_prompt_usage?: {
    /** Fresh, non-cached provider input for the completed call. */
    input_tokens: number;
    cache_creation_input_tokens: number;
    cache_read_input_tokens: number;
    retained_from_previous_call?: boolean;
  };
  context_pressure?: {
    estimated_input_tokens: number;
    window_tokens: number;
    usage_percent: number;
    trigger_tokens: number;
  };
}

export type SessionCompactionReceipt =
  | { session_id: string; status: "unchanged" }
  | {
      session_id: string;
      status: "compacted";
      usage_before_percent: number;
      usage_after_percent: number;
      token_usage: TokenBudgetUsage;
    };

const nonnegativeFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export type CompactionStrategy = "summary" | "message_summary" | "retrieval_window" | "state_first";

export type HistoryChange =
  | { action: "edit"; content: string }
  | { action: "pin"; source: string; pinned: boolean }
  | { action: "rebuild"; key: string }
  | { action: "restore"; version: number }
  | { action: "reopen" };

export interface SummaryVersionInfo {
  number: number;
  origin: "generated" | "exact" | "restored" | "edited" | "rebuilt";
  restored_from?: number;
}

export interface SummaryQuality {
  sources: number;
  retained: number;
  recovered: number;
  missing: number;
  redirected: number;
  ambiguous: number;
  notes: number;
  generated_tokens: number;
  examples: Array<{ source: string; code: string; outcome: "retained" | "recovered" | "missing" }>;
}

const reviewKinds = [
  "goal_missing", "constraint_missing", "constraint_conflict", "withdrawn_active", "task_conflict", "completion_unverified",
] as const;

export interface CurrentSummaryReview {
  goals: number;
  constraints: number;
  withdrawn: number;
  tasks: number;
  partial: boolean;
  total: number;
  findings: Array<{
    kind: typeof reviewKinds[number];
    reference: string;
    source: string | null;
    line: number | null;
  }>;
}

const modelKinds = ["goal_missing", "condition_lost", "meaning_changed", "withdrawal_ignored", "completion_overstated"] as const;
export interface ModelReviewState {
  provider: string;
  model: string;
  ticket: string;
  sources: number;
  partial: boolean;
  attempt: string | null;
  status: "idle" | "running" | "cancelled" | "failed" | "complete";
  reason?: "provider" | "invalid" | "incomplete" | "timed_out";
  findings?: Array<{ kind: typeof modelKinds[number]; source: string; original: string; summary: string | null }>;
}

function validModelReview(r: ModelReviewState, content?: string) {
  const string = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  const quote = (v: string) => string(v) && [...v].length >= 2 && [...v].length <= 180;
  if (!content || ![r.provider, r.model, r.ticket].every(string)
    || !Number.isInteger(r.sources) || r.sources < 1 || r.sources > 32 || typeof r.partial !== "boolean"
    || (r.status === "idle" ? r.attempt !== null : !string(r.attempt))) return false;
  if (r.status === "failed" ? !["provider", "invalid", "incomplete", "timed_out"].includes(r.reason ?? "") : r.reason !== undefined) return false;
  if (r.status !== "complete") return ["idle", "running", "cancelled", "failed"].includes(r.status) && r.findings === undefined;
  return Array.isArray(r.findings) && r.findings.length <= 6 && r.findings.every(f =>
    modelKinds.includes(f?.kind) && string(f.source) && quote(f.original)
    && (f.summary === null ? ["goal_missing", "condition_lost"].includes(f.kind) : quote(f.summary) && content.includes(f.summary)));
}

export interface CompactionHistory {
  model_review?: ModelReviewState | null;
  review?: CurrentSummaryReview | null;
  session_id: string;
  revision: string;
  current: { content: string; tokens: number; updated_at: string; info?: SummaryVersionInfo | null } | null;
  capabilities: Partial<Record<HistoryChange["action"], boolean>>;
  versions: Array<{ content: string; updated_at: string; version: number; info?: SummaryVersionInfo | null; tokens?: number }>;
  events: Array<{
    id: string; created_at: string; strategy: CompactionStrategy; messages: number;
    projection?: { before: number; after: number } | null;
    quality?: SummaryQuality | null;
    first: string | null; last: string | null; source_tokens: number; summary_tokens: number; latency_ms: number;
    parts: Array<{ first: string; last: string; key: string; tokens: number; reused: boolean }>;
  }>;
  sources: Array<{
    id: string; role: string; preview: string; truncated: boolean; event: string; pinned: boolean; can_pin: boolean;
  }>;
}

function readHistory(value: unknown, id: string): CompactionHistory {
  const data = value as CompactionHistory;
  const string = (v: unknown) => typeof v === "string" && v.length > 0;
  const date = (v: string) => string(v) && Number.isFinite(Date.parse(v));
  const count = (v: number) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff;
  const version = (v?: SummaryVersionInfo | null) => v == null || (count(v.number) && v.number > 0
    && ["generated", "exact", "restored", "edited", "rebuilt"].includes(v.origin)
    && (v.restored_from === undefined || (v.origin === "restored" && count(v.restored_from) && v.restored_from > 0 && v.restored_from < v.number)));
  const quality = (q?: SummaryQuality | null) => q == null || (
    [q.sources, q.retained, q.recovered, q.missing, q.redirected, q.ambiguous, q.notes, q.generated_tokens].every(count)
    && q.sources > 0 && q.sources <= 128 && q.retained + q.recovered + q.missing <= q.sources * 8
    && Array.isArray(q.examples) && q.examples.length <= 12
    && q.examples.every(x => string(x?.source) && string(x.code) && ["retained", "recovered", "missing"].includes(x.outcome)));
  const review = (r?: CurrentSummaryReview | null) => {
    if (r == null) return true;
    if (!data.current || ![r.goals, r.constraints, r.withdrawn, r.tasks, r.total].every(count)
      || typeof r.partial !== "boolean" || !Array.isArray(r.findings) || r.findings.length !== Math.min(r.total, 12)
      || r.total > r.goals + r.constraints + r.withdrawn + r.tasks) return false;
    const lines = data.current.content.split("\n").length;
    return r.findings.every(f => {
      if (!reviewKinds.includes(f?.kind) || !string(f.reference) || f.reference.length > 322) return false;
      const task = f.kind === "task_conflict" || f.kind === "completion_unverified";
      return (task ? f.source === null : string(f.source))
        && (f.line === null ? f.kind === "goal_missing" || f.kind === "constraint_missing"
          : count(f.line) && f.line > 0 && f.line <= lines);
    });
  };
  if (data?.session_id === id && string(data.revision) && data.capabilities
    && typeof data.capabilities === "object" && Object.values(data.capabilities).every(v => typeof v === "boolean")
    && (data.current === null || (string(data.current?.content) && nonnegativeFinite(data.current.tokens) && date(data.current.updated_at) && version(data.current.info)))
    && review(data.review)
    && Array.isArray(data.versions) && data.versions.every(v => string(v?.content) && date(v.updated_at)
      && Number.isSafeInteger(v.version) && v.version >= 0 && version(v.info) && (v.tokens === undefined || count(v.tokens)))
    && Array.isArray(data.events) && data.events.every(e => string(e?.id) && date(e.created_at) && isCompactionStrategy(e.strategy)
      && (e.projection == null || (count(e.projection.before) && count(e.projection.after))) && quality(e.quality)
      && [e.messages, e.source_tokens, e.summary_tokens, e.latency_ms].every(nonnegativeFinite)
      && [e.first, e.last].every(v => v === null || string(v)) && Array.isArray(e.parts)
      && e.parts.every(p => [p?.key, p?.first, p?.last].every(string) && nonnegativeFinite(p.tokens) && typeof p.reused === "boolean"))
    && Array.isArray(data.sources) && data.sources.every(s => string(s?.id) && string(s.preview) && string(s.event)
      && ["user", "assistant"].includes(s.role) && [s.pinned, s.can_pin, s.truncated].every(v => typeof v === "boolean"))) {
    if (data.model_review != null && !validModelReview(data.model_review, data.current?.content)) {
      return { ...data, model_review: null };
    }
    return data;
  }
  throw new Error("Invalid compaction history");
}

/** Counts only. An ended operation can never authorize a turn decision. */
export interface SummaryRecovery {
  strategy: "summary" | "message_summary";
  phase: string;
  reason: "deadline" | "retained_input" | "above_target";
  dispatch: "checking" | "awaiting_choice" | "continuing" | "cannot_fit" | "unconfirmed";
  estimated_input_tokens: number;
  verified_input_tokens?: number | null;
  trigger_tokens?: number;
  input_limit: number;
  target_tokens: number;
  retained_tokens?: number | null;
  projected_tokens?: number | null;
  elapsed_ms?: number;
  deferred: boolean;
  can_continue: boolean;
  can_compress_less: boolean;
}

function validRecovery(value: SummaryRecovery | undefined, active?: ActiveCompaction): boolean {
  const validCount = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
  if (!value || !["summary", "message_summary"].includes(value.strategy)
    || !["pre-turn", "mid-turn", "background"].includes(value.phase)
    || !["deadline", "retained_input", "above_target"].includes(value.reason)
    || !["checking", "awaiting_choice", "continuing", "cannot_fit", "unconfirmed"].includes(value.dispatch)
    || ![value.estimated_input_tokens, value.input_limit, value.target_tokens].every(validCount)
    || value.target_tokens >= value.input_limit || value.target_tokens === 0
    || ![value.retained_tokens, value.projected_tokens, value.elapsed_ms, value.verified_input_tokens, value.trigger_tokens].every(v => v == null || validCount(v))
    || ![value.deferred, value.can_continue, value.can_compress_less].every(v => typeof v === "boolean")) return false;
  if (value.dispatch !== "awaiting_choice") return !value.can_continue && !value.can_compress_less;
  return active?.phase === "validating" && active.background === false && active.cancellable === false
    && value.strategy === active.strategy && value.phase === "pre-turn" && !value.deferred
    && value.verified_input_tokens != null
    && (!value.can_continue || value.verified_input_tokens <= value.input_limit)
    && (!value.can_compress_less || (value.reason === "above_target" && value.projected_tokens != null
      && value.projected_tokens > value.target_tokens && value.projected_tokens < value.input_limit
      && value.trigger_tokens != null && value.projected_tokens < value.trigger_tokens
      && value.projected_tokens * 10 <= value.verified_input_tokens * 9));
}

export type ActiveCompaction = {
  can_watch_recovery?: boolean;
  recovery?: SummaryRecovery;
  cancellable?: boolean;
  background?: boolean;
  id: string;
  elapsed_ms: number;
  reused_parts?: number;
  strategy: CompactionStrategy | null;
} & (
  | { phase: "preparing" | "validating" | "saving" }
  | { phase: "summarizing" | "merging"; part: number; total: number }
);

export interface SessionCompactionStatus {
  session_id: string;
  configured_strategy: CompactionStrategy;
  active: ActiveCompaction | null;
  last_attempt?: {
    id: string;
    recovery?: SummaryRecovery;
    outcome: "failed" | "failed_checkpoint" | "reasoning_unsupported" | "timed_out" | "skipped" | "cancelled" | "background_failed";
  } | null;
  applied: {
    id: string;
    compressed_less?: boolean;
    strategy: CompactionStrategy;
  } | null;
}

const isCompactionStrategy = (value: unknown): value is CompactionStrategy =>
  value === "summary" || value === "message_summary" || value === "retrieval_window" || value === "state_first";

function readSessionCompactionStatus(value: unknown, sessionId: string): SessionCompactionStatus {
  const status = value as SessionCompactionStatus | null;
  if (!status || status.session_id !== sessionId || !isCompactionStrategy(status.configured_strategy)) {
    throw new Error("Invalid session compaction status");
  }
  const { active, applied } = status;
  if (status.last_attempt != null && (typeof status.last_attempt.id !== "string" || !status.last_attempt.id
    || !["failed", "failed_checkpoint", "reasoning_unsupported", "timed_out", "skipped", "cancelled", "background_failed"].includes(status.last_attempt.outcome))) {
    // Diagnostics are optional. An unknown future outcome must not break active progress.
    delete status.last_attempt;
  }
  if (active !== null) {
    if (!active?.id || typeof active.id !== "string" || !nonnegativeFinite(active.elapsed_ms)
      || (active.cancellable !== undefined && typeof active.cancellable !== "boolean")
      || (active.background !== undefined && typeof active.background !== "boolean")
      || (active.strategy !== null && !isCompactionStrategy(active.strategy))) {
      throw new Error("Invalid active compaction");
    }
    if (active.can_watch_recovery !== true || active.background !== false || active.cancellable !== false) {
      delete active.can_watch_recovery;
    }
    if (!validRecovery(active.recovery, active)) delete active.recovery;
    // Reuse counts are optional diagnostics, never a completion signal.
    if (active.reused_parts !== undefined && (!Number.isSafeInteger(active.reused_parts) || active.reused_parts < 0)) {
      delete active.reused_parts;
    }
    switch (active.phase) {
      case "preparing":
      case "validating":
      case "saving":
        break;
      case "summarizing":
      case "merging":
        if (Number.isSafeInteger(active.part) && Number.isSafeInteger(active.total)
          && active.part >= 1 && active.part <= active.total) break;
        throw new Error("Invalid compaction progress");
      default:
        throw new Error("Invalid compaction phase");
    }
  }
  if (status.last_attempt && !validRecovery(status.last_attempt.recovery)) delete status.last_attempt.recovery;
  if (applied !== null && (!applied?.id || typeof applied.id !== "string"
    || !isCompactionStrategy(applied.strategy))) {
    throw new Error("Invalid applied compaction");
  }
  return status;
}

export interface ContextSummaryInfo {
  summary: string;
  messages_summarized: number;
  tokens_saved: number;
}

const readContextSummaryInfo = (value: unknown): ContextSummaryInfo | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const info = value as Record<string, unknown>;
  if (
    typeof info.summary !== "string" ||
    typeof info.messages_summarized !== "number" ||
    !Number.isSafeInteger(info.messages_summarized) || info.messages_summarized < 0 ||
    typeof info.tokens_saved !== "number" ||
    !Number.isSafeInteger(info.tokens_saved) || info.tokens_saved < 0
  ) {
    return null;
  }
  return {
    summary: info.summary,
    messages_summarized: info.messages_summarized,
    tokens_saved: info.tokens_saved,
  };
};

// TaskList Types
export type TaskItemStatus = "pending" | "in_progress" | "completed" | "blocked";

export interface TaskItem {
  id: string;
  description: string;
  status: TaskItemStatus;
  depends_on: string[];
  parent_id?: string | null;
  notes: string;
}

export interface TaskList {
  session_id: string;
  title: string;
  items: TaskItem[];
  created_at: string;
  updated_at: string;
  version?: number;
}

interface TaskListSnapshotResponse {
  session_id: string;
  title: string | null;
  items: TaskItem[];
  version?: number;
  created_at?: string | null;
  updated_at?: string | null;
  progress: {
    completed: number;
    total: number;
    percentage: number;
  };
}

export interface TaskListDelta {
  session_id: string;
  item_id: string;
  status: TaskItemStatus;
  tool_calls_count: number;
  version: number;
}

export interface AgentEvent {
  type: AgentEventType;
  content?: string;
  tool_call_id?: string;
  tool_name?: string;
  arguments?: Record<string, unknown>;
  result?: {
    success: boolean;
    result: string;
    display_preference?: string;
    // Images returned by image-producing tools (e.g. an MCP `screenshot`),
    // raw base64 + mime — surfaced for inline preview in the tool detail view.
    images?: Array<{ mime_type: string; data: string }>;
  };
  error?: string;
  diagnostic?: unknown;
  message?: string; // For Error events
  // Union type because 'usage' field has different shapes for different events
  usage?:
    | {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
      }
    | TokenBudgetUsage;
  summary_info?: ContextSummaryInfo;
  // Current context_summarized events carry these beside the existing summary field.
  messages_summarized?: number;
  tokens_saved?: number;
  // TaskList events
  task_list?: TaskList;
  // TaskList delta
  session_id?: string;
  project_id?: string;
  revision?: number;
  section?: string;
  // Goal status event: full runtime goal state (status, continuation count, eval trail).
  goal_state?: GoalState | null;
  item_id?: string;
  status?:
    | TaskItemStatus
    | "exploring"
    | "designing"
    | "reviewing"
    | "finalizing"
    | "awaiting_approval"
    | string;
  phase?: string;
  tool_calls_count?: number;
  version?: number;
  completed_at?: string;
  total_rounds?: number;
  total_tool_calls?: number;
  // TaskList evaluation
  items_count?: number;
  updates_count?: number;
  reasoning?: string;
  generation?: number;
  // Tool lifecycle events
  elapsed_ms?: number;
  is_mutating?: boolean;
  auto_approved?: boolean;
  summary?: string;
  // Sub-agent events
  parent_session_id?: string;
  child_session_id?: string;
  title?: string;
  event?: AgentEvent;
  timestamp?: string;
  // ChildApprovalRequested event: an out-of-process child sub-agent hit a gated
  // tool and is blocked awaiting a human approve/deny decision. `tool_name` is
  // reused from the tool-event fields above.
  request_id?: string;
  permission?: string;
  resource?: string;
  // ContextPressureNotification events
  percent?: number;
  level?: string;
  // NeedClarification events
  question?: string;
  options?: string[];
  allow_custom?: boolean;
  // ExecutionStarted event
  run_id?: string;
  started_at?: string;
  // PlanModeEntered event
  entered_at?: string;
  // RunnerProgress event
  round_count?: number;
  http_status?: number;
  retry_delay_ms?: number;
  waiting?: boolean;
  retry_at?: string | null;
  // SessionTitleUpdated event
  title_version?: number;
  title_generated?: boolean;
  source?: "auto" | "manual" | "fallback";
  updated_at?: string;
  // SessionPinnedUpdated event
  pinned?: boolean;
  // MessageAppended / SessionCreated events
  message_id?: string;
  thread_id?: string;
  in_reply_to?: string;
  correlation_id?: string;
  role?: "user" | "assistant" | "tool" | "system";
  created_at?: string;
  kind?: SessionKind;
  // Plan mode events
  pre_permission_mode?: string;
  restored_mode?: string;
  plan?: string | null;
  plan_file_path?: string | null;
  // Notification event (backend-classified, preference-gated, deduped server-side)
  id?: string;
  category?: string | null;
  metadata_version?: number;
  priority?: string;
  body?: string;
  dedup_key?: string;
  // BashCompleted event: a background/async shell (started via a tool_complete
  // whose result JSON carried `status: "running"`) has finished. `exit_code` is
  // absent for signal/killed termination. `status` reuses the shared field above.
  bash_id?: string;
  command?: string;
  exit_code?: number;
}

/**
 * A sequenced change-feed event from the v2 WS `feed` channel: an
 * {@link AgentEvent} stamped with a global monotonic `seq` (the resume cursor)
 * and a routing `session_id`.
 */
export interface ChangeEvent {
  seq: number;
  ts: string;
  session_id?: string;
  event: AgentEvent;
}

export function readTaskListDelta(event: AgentEvent): TaskListDelta | null {
  const { session_id, item_id, status, tool_calls_count, version } = event;
  if (event.type !== "task_list_item_progress" || !session_id || !item_id ||
    typeof tool_calls_count !== "number" || typeof version !== "number" ||
    (status !== "pending" && status !== "in_progress" && status !== "completed" && status !== "blocked")) {
    return null;
  }
  return { session_id, item_id, status, tool_calls_count, version };
}

function readTaskEvaluationGeneration(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Callbacks for {@link AgentClient.subscribeToAccountStream}. */
export interface AccountStreamHandlers {
  onChange: (change: ChangeEvent, delivery?: "live") => void;
  onReset?: () => void;
  onOpen?: () => void;
  onError?: () => void;
}

export interface ChatRequest {
  execution?: ExecuteRequest;
  message: string;
  message_id?: string;
  thread_id?: string;
  in_reply_to?: string;
  correlation_id?: string;
  session_id?: string;
  project_id?: string;
  system_prompt?: string;
  enhance_prompt?: string;
  workspace_path?: string;
  selected_skill_ids?: string[];
  /** Durable Root tool boundary. Omit on follow-up to keep the saved choice. */
  root_orchestration_only?: boolean;
  /** Initial Root product mode. Existing Roots use a separate mode operation. */
  thinking_mode?: ThinkingMode;
  images?: Array<{
    base64: string;
    name?: string;
    size?: number;
    type?: string;
  }>;
  model: string; // Required for chat/create compatibility; backend persists to session
  model_ref?: { provider: string; model: string };
  provider?: string;
  /** Initial reasoning override for a NEW session; omitted means inherit. */
  reasoning_effort?: ReasoningEffort;
  /** Initial permission mode for a NEW session; existing sessions ignore it. */
  permission_mode?: SessionPermissionMode;
}

export interface GoalCommandResponse {
  action: string;
  should_execute: boolean;
  gold_config?: GoldConfig | null;
}

export interface ChatResponse {
  message_id?: string;
  ingress_seq?: number;
  session_id: string;
  status: string;
  stream_url?: string;
  run_id?: string;
  sync?: ExecuteSyncInfo;
  start_error?: { message: string; http_status: number; code?: string };
  /** Present when the message was a /goal control command handled server-side. */
  goal_command?: GoalCommandResponse | null;
}

export interface RootModeOperationInput {
  operationId: string;
  birthToken: string;
  expectedEpoch: number;
  enabled: boolean;
}

export type RootModeOperationResponse =
  | {
    status: "committed" | "fenced" | "rejected_incompatible";
    operation_id: string;
    expected_epoch: number;
    resulting_epoch: number;
    enabled_at_completion: boolean;
    /** Historical receipt value; current authority requires session detail. */
    thinking_mode_at_completion: ThinkingMode;
    root_tool_authority_revision: number;
  }
  | {
    status: "fenced_by_successor";
    operation_id: string;
    expected_epoch: number;
    current_epoch: number;
    current_enabled: boolean;
    current_thinking_mode: ThinkingMode;
    root_tool_authority_revision: number;
  };

export type ExecuteSyncReason =
  | "message_count_mismatch"
  | "last_message_id_mismatch"
  | "pending_question_mismatch";

export interface ExecuteClientSync {
  client_message_count: number;
  client_last_message_id?: string | null;
  client_has_pending_question: boolean;
  client_pending_question_tool_call_id?: string | null;
}

export interface ExecuteSyncInfo {
  need_sync: boolean;
  reason?: ExecuteSyncReason;
  server_message_count: number;
  server_last_message_id?: string | null;
  has_pending_question: boolean;
  pending_question_tool_call_id?: string | null;
  has_pending_user_message: boolean;
}

export interface ExecuteResponse {
  session_id: string;
  status: "started" | "already_running" | "completed" | "error" | "cancelled";
  events_url: string;
  sync?: ExecuteSyncInfo;
  /** Unique run identifier for correlating SSE events across reconnects. */
  run_id?: string;
}

export interface ExecuteRequest {
  upstream_retry?: UpstreamRetrySelection;
  live_bootstrap_resume?: boolean;
  model?: string;
  model_ref?: { provider: string; model: string };
  provider?: string;
  reasoning_effort?: ReasoningEffort;
  client_sync?: ExecuteClientSync;
}

export type PermissionOnceDecision = "allow_once" | "deny_once";
export type PermissionDecisionChoice = PermissionOnceDecision | "allow_session";
export type PermissionRequest = {
  session_id: string;
  request_id: string;
  request_generation: string;
  policy_revision: number;
  tool_name: string;
  permission_type: string;
  resource: string;
  operation_summary: string;
  allowed_decisions: string[];
  suggested_matchers?: { id: string; kind: string }[];
};
type PendingQuestionFields = {
  has_pending_question: true;
  question: string;
  options: string[];
  allow_custom: boolean;
  tool_call_id: string;
};
/** Canonical pending state. An unavailable or malformed read rejects. */
export type PendingQuestionResponse =
  | { has_pending_question: false; tool_call_id?: never }
  | (PendingQuestionFields & { interaction_kind: "clarification"; permission_request?: null })
  | (PendingQuestionFields & { interaction_kind: "permission"; permission_request: PermissionRequest; tool_arguments?: unknown });

export type PermissionDecisionRequest = {
  request_id: string;
  request_generation: string;
  expected_policy_revision: number;
} & ({ decision: PermissionOnceDecision; matcher_id?: never }
  | { decision: "allow_session"; matcher_id: "exact_resource" });
export type SupervisorApprovalCardData = {
  sessionId: string;
  createdAt: string;
  title: string;
  operation: string;
  workingDirectory?: string;
  supervisorHandoffAt?: string;
  request: PermissionRequest;
};
/** A matching receipt confirms the decision independently of continuation. */
export type PermissionDecisionResult = {
  replayed: boolean;
  autoResumeStatus?: string;
  continuationConfirmed: boolean;
};

export class PendingInteractionContractError extends Error {
  constructor() {
    super(uiText("the_current_request_could_not_be_confirmed_refresh_and__015fae5f"));
    this.name = "PendingInteractionContractError";
  }
}
const interactionRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
const nonemptyInteractionString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const safePolicyRevision = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function parsePendingQuestion(sessionId: string, value: unknown): PendingQuestionResponse {
  const data = interactionRecord(value);
  if (!data) throw new PendingInteractionContractError();
  if (data.has_pending_question === false && data.interaction_kind == null && data.permission_request == null) {
    return { has_pending_question: false };
  }
  if (data.has_pending_question !== true || typeof data.question !== "string"
      || !Array.isArray(data.options) || !data.options.every((option) => typeof option === "string")
      || typeof data.allow_custom !== "boolean" || !nonemptyInteractionString(data.tool_call_id)) {
    throw new PendingInteractionContractError();
  }
  if (data.interaction_kind === "clarification" && data.permission_request == null) {
    return data as PendingQuestionResponse;
  }
  const request = interactionRecord(data.permission_request);
  if (data.interaction_kind !== "permission" || !request
      || request.session_id !== sessionId || request.request_id !== data.tool_call_id
      || !nonemptyInteractionString(request.request_generation) || !safePolicyRevision(request.policy_revision)
      || !["tool_name", "permission_type", "resource", "operation_summary"].every((key) => typeof request[key] === "string")
      || !Array.isArray(request.allowed_decisions)
      || !request.allowed_decisions.every((decision) => typeof decision === "string")) {
    throw new PendingInteractionContractError();
  }
  // The resolved permission tool name may differ from its invocation alias.
  return data as PendingQuestionResponse;
}

export interface MessageHistoryItem {
  thread_id?: string;
  in_reply_to?: string;
  correlation_id?: string;
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export interface MessageHistoryResponse {
  session_id: string;
  projection: "messages";
  messages: MessageHistoryItem[];
  is_delta: boolean;
  truncated: boolean;
  total_message_count: number;
}

export class MessageHistoryContractError extends Error {
  constructor() {
    super("The backend returned an invalid message-only history response.");
    this.name = "MessageHistoryContractError";
  }
}

const hasExactMessageHistoryKeys = (
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean => {
  const actual = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
};

const parseMessageHistory = (sessionId: string, value: unknown): MessageHistoryResponse => {
  const response = interactionRecord(value);
  if (
    !response ||
    !hasExactMessageHistoryKeys(response, [
      "session_id",
      "projection",
      "messages",
      "is_delta",
      "truncated",
      "total_message_count",
    ]) ||
    response.session_id !== sessionId ||
    response.projection !== "messages" ||
    !Array.isArray(response.messages) ||
    typeof response.is_delta !== "boolean" ||
    typeof response.truncated !== "boolean" ||
    !safePolicyRevision(response.total_message_count)
  ) {
    throw new MessageHistoryContractError();
  }
  for (const value of response.messages) {
    const message = interactionRecord(value);
    if (
      !message ||
      Object.keys(message).some((key) => !["id", "role", "content", "created_at", "thread_id", "in_reply_to", "correlation_id"].includes(key)) ||
      ["thread_id", "in_reply_to", "correlation_id"].some((key) => message[key] !== undefined && (typeof message[key] !== "string" || (message[key] as string).length > 128)) ||
      typeof message.id !== "string" ||
      (message.role !== "user" && message.role !== "assistant") ||
      typeof message.content !== "string" ||
      typeof message.created_at !== "string"
    ) {
      throw new MessageHistoryContractError();
    }
  }
  return response as unknown as MessageHistoryResponse;
};

export interface HistoryPageRequest {
  limit: number;
  before_message_id?: string;
}

export interface HistoryResponse {
  session_id: string;
  total_message_count?: number;
  history_start_index?: number;
  /** Absolute visible ordinals on pages that defer saved reasoning. */
  reasoning_refs?: Record<number, string>;
  /** Present on an opt-in page. Null means the beginning was reached. */
  next_before_message_id?: string | null;
  /** Present on identity-bound history; null means no persisted token snapshot. */
  bound_token_usage?: TokenBudgetUsage | null;
  /** Requested only for identity-bound clear verification. */
  bound_clear_evidence?: {
    full_message_count: number;
    /** Observation of this Host's startup/runner registry, not cross-process stop proof. */
    execution_active: boolean;
    has_pending_question: boolean;
    has_pending_approval: boolean;
  };
  /** An approximate history snapshot cannot satisfy a required input cursor. */
  cursor_found?: boolean;
  is_delta?: boolean;
  truncated?: boolean;
  compression_events?: Array<{
    id: string;
    created_at: string;
    messages_compressed: number;
    segments_removed: number;
  }>;
  /** Session-level gold config (from session metadata). */
  gold_config?: GoldConfig | null;
  /** Runtime goal state (status + continuation count + double-check eval history). */
  goal_state?: GoalState | null;
  messages: Array<{
    id: string;
    role: "user" | "assistant" | "tool" | "system";
    content: string;
    phase?: string;
    compressed?: boolean;
    compressed_by_event_id?: string;
    content_parts?: Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string; detail?: string } }
    >;
    tool_calls?: Array<{
      id: string;
      type: string;
      function: {
        name: string;
        arguments: string;
      };
    }>;
    tool_call_id?: string;
    tool_success?: boolean;
    reasoning?: string;
    created_at: string;
  }>;
}

export type SessionKind = "root" | "child";

export interface SessionPlanModeState {
  entered_at: string;
  pre_permission_mode: string;
  plan_file_path?: string | null;
  status: "exploring" | "designing" | "reviewing" | "finalizing" | "awaiting_approval";
}

/**
 * What a session is doing right now. Mirrors the backend `SessionActivity`.
 *
 * `is_running` is the runner's own liveness, and a Root yields while it waits on
 * delegated children or a background shell — during those windows no runner
 * executes, so `is_running` reads `false` although real work is in flight. These
 * labels are the server's answer, so the UI never has to guess from a
 * last-tool-call transcript.
 */
export type SessionActivity =
  /** A runner is executing this session right now. */
  | "running"
  /** Yielded while delegated children execute, including the resume gap. */
  | "waiting_children"
  /** Yielded while a background shell executes; its result resumes the run. */
  | "waiting_bash"
  /** Blocked on a pending question. */
  | "waiting_user"
  /** The last run reached a terminal status. */
  | "terminal"
  /** Nothing in flight and no terminal status recorded. */
  | "idle";

/**
 * Which machine a session's agent physically runs on: the deployment kind plus
 * the host. Mirrors the backend `SessionPlacement` DTO. The backend always sends
 * one (un-stamped / local sessions default to the backend's own local host).
 */
export interface SessionPlacement {
  /** Deployment kind: "local" (this backend's host), "docker", or "ssh". */
  kind: string;
  /** Host the agent runs on — backend hostname for local, target host for remote. */
  host: string;
}

export interface SessionSummary {
  id: string;
  chat_transport?: "local-jsonl";
  kind: SessionKind;
  title: string;
  title_version: number;
  /** Canonical behavior version; absence alone never means incompatible. */
  session_version?: number | null;
  /** Authoritative compatibility report on session detail only. */
  execution_compatibility?: import("./sessionExecutionCompatibility").SessionExecutionCompatibility;
  pinned: boolean;
  parent_session_id?: string | null;
  root_session_id: string;
  spawn_depth: number;
  model: string;
  model_ref?: { provider: string; model: string } | null;
  reasoning_effort?: ReasoningEffort | null;
  gold_config?: GoldConfig | null;
  /** Authoritative Project identity mirrored from the session index. */
  project_id?: string | null;
  /** Manual Root category, independent of Project sidebar sections. */
  category?: string | null;
  /** Session working directory mirrored from the session index. */
  workspace_path?: string | null;
  created_by_schedule_id?: string | null;
  token_usage?: TokenBudgetUsage | null;
  created_at: string;
  updated_at: string;
  last_activity_at: string;
  message_count: number;
  has_attachments: boolean;
  is_running: boolean;
  last_run_status?: string;
  last_run_error?: string;
  /** Detail only. The backend has confirmed that this interrupted run can be resumed. */
  resume_interrupted?: boolean;
  /** Detail only; index/list rows omit it. Validate before presentation. */
  last_run_diagnostic?: unknown;
  /** Active plan mode runtime state mirrored from backend session summary. */
  plan_mode?: SessionPlanModeState | null;
  /** Authoritative only on GET /sessions/{id}; list rows omit this field. */
  root_orchestration_only?: boolean | null;
  /** Authoritative only on session detail, paired with the durable Root bool. */
  thinking_mode?: ThinkingMode | null;
  /** Root mode operation CAS fields; authoritative only on session detail. */
  root_mode_transition_epoch?: number | null;
  root_mode_birth_token?: string | null;
  live_model_selection?: boolean;
  /**
   * SubAgent profile id for child sessions (e.g. "general-purpose", "plan").
   * Mirrored from the child session's metadata into the global SessionIndexEntry,
   * so this lightweight list endpoint can surface the role without loading
   * each session.json. Always undefined for root sessions and for legacy
   * children created before subagent profiles were introduced.
   */
  subagent_type?: string | null;
  /** Host-recorded creation origin only. Carries no control privileges. */
  worker_origin?: "supervisor" | "project_manager" | null;
  /**
   * Child lifecycle mirrored from `session.metadata["lifecycle"]`: `"resident"`
   * for a reusable resident agent, else undefined (one-shot child).
   */
  lifecycle?: string | null;
  /** For a resident agent, its stable reuse key (e.g. "essayist"). */
  resident_name?: string | null;
  /** Whether the session currently has a pending question awaiting user response. */
  has_pending_question?: boolean;
  /** Number of child sessions currently running under this session. */
  running_child_count?: number;
  /**
   * What the session is doing right now, derived server-side from the runner
   * status plus the persisted delegation/shell waits. `is_running` alone cannot
   * express a yielded run, so prefer this over inferring liveness locally.
   * Absent from backends that predate the field.
   */
  activity?: SessionActivity;
  /** Total number of child sessions in this root's flattened sub-agent tree. */
  subagent_count?: number;
  /**
   * Which machine this session's agent runs on (deployment kind + host).
   * Always present from the backend; defaults to the backend's own local host
   * for root/local/legacy sessions, or the target node for remote children.
   */
  placement?: SessionPlacement;
  /** Compatibility mirror: true for both Bypass and Auto; never infer Auto from it. */
  bypass_permissions?: boolean;
  /** Missing or unknown typed support must not enable permission-mode writes. */
  permission_mode?: SessionPermissionMode;
  /** An index hint to refresh permission detail. */
  supervisor_permission_etag?: string;
  supervisor_dispatch_inherits_permission_mode?: boolean;
}

export interface RunningSessionEntry {
  session_id: string;
  run_id: string;
  started_at: string;
  round_count: number;
  last_tool_name?: string | null;
  last_tool_phase?: string | null;
  last_event_at?: string | null;
  last_critical_events: AgentEvent[];
  running_child_session_ids: string[];
}

export interface RunningSessionsResponse {
  sessions: RunningSessionEntry[];
}

export interface ListSessionsResponse {
  sessions: SessionSummary[];
  total: number;
  limit: number;
  offset: number;
  next_offset?: number;
  /**
   * Capabilities the backend serves. Absent on older servers, which means "no
   * optional capability": an independently released frontend must gate optional
   * requests on this instead of probing and collecting a 404.
   */
  features?: string[];
}

export interface ListSessionsQuery {
  limit?: number;
  offset?: number;
  kind?: SessionKind;
  root_session_id?: string;
  project_id?: string;
  category?: string;
  uncategorized?: true;
}

export interface CreateSessionRequest {
  title_generated?: boolean;
  category?: string | null;
  workspace_path?: string;
  title?: string;
  project_id?: string;
  system_prompt?: string;
  model?: string;
  model_ref?: { provider: string; model: string };
  provider?: string;
  reasoning_effort?: ReasoningEffort;
  gold_config?: GoldConfig;
  /** Initial permission mode; omitted falls back to the durable policy default. */
  permission_mode?: SessionPermissionMode;
}

export interface CreateSessionResponse {
  session: SessionSummary;
}

export interface GetSessionResponse {
  session: SessionSummary;
}

export interface SessionSystemPromptResponse {
  session_id: string;
  base_system_prompt: string;
  enhancement_prompt?: string;
  workspace_context?: string;
  instruction_context?: string;
  env_context?: string;
  skill_context?: string;
  tool_guide_context?: string;
  dream_notebook?: string;
  session_memory_note?: string;
  project_memory_index?: string;
  relevant_durable_memories?: string;
  project_dream?: string;
  global_dream_fallback?: string;
  prompt_memory_observability?: {
    project_prompt_injection_enabled: boolean;
    relevant_recall_enabled: boolean;
    relevant_recall_rerank_enabled?: boolean;
    project_first_dream_enabled: boolean;
    latest_user_query_present: boolean;
    resolved_project_key?: string;
    session_notes_status: string;
    project_memory_index_status: string;
    relevant_memory_status: string;
    project_dream_status: string;
    global_dream_fallback_status: string;
    dream_source: string;
    session_topic_count?: number;
    truncated_session_topic_count?: number;
    relevant_memory_count?: number;
    session_note_section_chars?: number;
    project_memory_index_section_chars?: number;
    relevant_memory_section_chars?: number;
    project_dream_section_chars?: number;
    global_dream_fallback_section_chars?: number;
    context_pressure_warning_chars?: number;
    external_memory_section_chars?: number;
  };
  external_memory?: string;
  task_list?: string;
  effective_system_prompt: string;
}

export interface PatchSessionRequest {
  title?: string;
  pinned?: boolean;
  model?: string;
  provider?: string;
  model_ref?: { provider: string; model: string } | null;
  reasoning_effort?: ReasoningEffort;
  clear_reasoning_effort?: boolean;
  gold_config?: GoldConfig;
  /** Legacy Bypass only; forced confirmations still apply. Typed writes use
   * patchSessionPermissionMode so they cannot omit the required If-Match. */
  bypass_permissions?: boolean;
}

export interface RunProjectDreamResponse {
  success: boolean;
  session_id: string;
  project_id: string;
  dream_generated: boolean;
  used_model?: string;
  session_count?: number;
  notebook_chars?: number;
  message?: string;
}

/** Response from POST /api/v1/child-approval/{child_session_id}. */
export interface ChildApprovalResponse {
  delivered: boolean;
}

export type TruncateSessionMessagesRequest = {
  mode: "after_last_user" | "error_retry";
};

export interface TruncateSessionMessagesResponse {
  success: boolean;
  session_id: string;
  messages_removed: number;
  message_count: number;
}

export interface RestoreSessionStateRequest {
  target_message_id: string;
  restore_files: boolean;
}

export interface RestoreSessionStateResponse {
  success: boolean;
  session_id: string;
  target_message_id: string;
  restore_files: boolean;
  messages_removed: number;
  message_count: number;
  restored_files?: number;
  deleted_files?: number;
  file_errors?: Array<{
    file_path: string;
    checkpoint_path?: string | null;
    error: string;
  }>;
}

export interface PatchSessionMessageRequest {
  content: string;
}

export interface ScheduleRunConfig {
  system_prompt?: string;
  task_message?: string;
  model?: string;
  reasoning_effort?: ReasoningEffort;
  workspace_path?: string;
  enhance_prompt?: string;
  auto_execute?: boolean;
}

export type ScheduleTrigger =
  | {
      type: "interval";
      every_seconds: number;
      anchor_at?: string | null;
    }
  | {
      type: "daily";
      hour: number;
      minute: number;
      second?: number;
    }
  | {
      type: "weekly";
      weekdays: Array<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun">;
      hour: number;
      minute: number;
      second?: number;
    }
  | {
      type: "monthly";
      days: number[];
      hour: number;
      minute: number;
      second?: number;
    }
  | {
      type: "cron";
      expr: string;
    };

export type MisfirePolicy =
  | { type: "run_once" }
  | { type: "skip" }
  | { type: "catch_up_all" }
  | {
      type: "catch_up_window";
      max_catch_up_runs: number;
      max_lateness_seconds: number;
    };

export type OverlapPolicy = "allow" | "skip" | "queue_one";

export interface ScheduleState {
  next_fire_at?: string | null;
  last_scheduled_at?: string | null;
  last_started_at?: string | null;
  last_finished_at?: string | null;
  last_success_at?: string | null;
  last_failure_at?: string | null;
  queued_run_count: number;
  running_run_count: number;
  consecutive_failures: number;
  total_run_count: number;
  total_success_count: number;
  total_failure_count: number;
  total_missed_count: number;
}

export interface ScheduleEntry {
  id: string;
  name: string;
  enabled: boolean;
  trigger: ScheduleTrigger;
  timezone?: string | null;
  start_at?: string | null;
  end_at?: string | null;
  misfire_policy: MisfirePolicy;
  overlap_policy: OverlapPolicy;
  created_at: string;
  updated_at: string;
  state: ScheduleState;
  run_config: ScheduleRunConfig;
}

export interface ListSchedulesResponse {
  schedules: ScheduleEntry[];
}

export interface ScheduleTimingRequest {
  trigger: ScheduleTrigger;
  timezone?: string | null;
  start_at?: string | null;
  end_at?: string | null;
}

export interface SchedulePreviewResponse {
  next_fire_at: string | null;
  timezone: string;
}

export interface CreateScheduleRequest extends ScheduleTimingRequest {
  name: string;
  misfire_policy?: MisfirePolicy;
  overlap_policy?: OverlapPolicy;
  enabled?: boolean;
  run_config?: ScheduleRunConfig;
}

export interface PatchScheduleRequest {
  name?: string;
  enabled?: boolean;
  trigger?: ScheduleTrigger;
  timezone?: string | null;
  start_at?: string | null;
  end_at?: string | null;
  misfire_policy?: MisfirePolicy;
  overlap_policy?: OverlapPolicy;
  run_config?: ScheduleRunConfig;
}

export interface ScheduleRunRecord {
  run_id: string;
  schedule_id: string;
  scheduled_for: string;
  claimed_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  status: "queued" | "running" | "success" | "failed" | "skipped" | "missed" | "cancelled";
  outcome_reason?: string | null;
  session_id?: string | null;
  dispatch_lag_ms?: number | null;
  execution_duration_ms?: number | null;
  was_catch_up: boolean;
}

export interface ListScheduleSessionsResponse {
  schedule_id: string;
  sessions: SessionSummary[];
}

export interface ListScheduleRunsResponse {
  schedule_id: string;
  runs: ScheduleRunRecord[];
}

// Event handlers type
export interface SessionTitleUpdatedEvent {
  type: "session_title_updated";
  session_id: string;
  title: string;
  title_version: number;
  source: "auto" | "manual" | "fallback";
  updated_at: string;
}

export type SessionTitleGenerationResult =
  | { status: "updated"; title: string; title_version: number }
  | { status: "accepted" | "insufficient_context" | "unavailable" | "unchanged" | "superseded" | "busy" };

export interface SessionPinnedUpdatedEvent {
  type: "session_pinned_updated";
  session_id: string;
  pinned: boolean;
  updated_at: string;
}

export interface AgentEventHandlers {
  onToken?: (content: string) => void;
  onLocalChatSnapshot?: (text: string, reasoning: string) => void;
  onReasoningToken?: (content: string) => void;
  onToolToken?: (toolCallId: string, content: string) => void;
  onToolStart?: (toolCallId: string, toolName: string, args: Record<string, unknown>) => void;
  onToolComplete?: (toolCallId: string, result: AgentEvent["result"]) => void;
  onBashCompleted?: (
    bashId: string,
    command: string,
    exitCode: number | null,
    status: string,
  ) => void;
  onToolError?: (toolCallId: string, error: string) => void;
  onTaskListUpdated?: (taskList: TaskList) => void;
  onTaskListItemProgress?: (delta: TaskListDelta) => void;
  onTaskListCompleted?: (
    sessionId: string,
    totalRounds: number,
    totalToolCalls: number,
    completedAt?: string,
  ) => void;
  onTaskEvaluationStarted?: (sessionId: string, itemsCount: number, generation?: number) => void;
  onTaskEvaluationCompleted?: (
    sessionId: string,
    updatesCount: number,
    reasoning: string,
    generation?: number,
  ) => void;
  onTokenBudgetUpdated?: (usage: TokenBudgetUsage) => void;
  onContextCompressionStatus?: (phase: string, status: string) => void;
  onContextSummarized?: (summaryInfo: ContextSummaryInfo) => void;
  onContextPressureNotification?: (percent: number, level: string, message: string) => void;
  onToolLifecycle?: (
    toolCallId: string,
    toolName: string,
    phase: string,
    elapsedMs?: number,
    isMutating?: boolean,
    autoApproved?: boolean,
    summary?: string,
    error?: string,
  ) => void;
  onMessageAppended?: (sessionId: string, messageId: string | undefined, interjection: boolean, user?: UserMessage) => void;
  onSessionHistoryCommitted?: (sessionId: string) => void;
  onComplete?: (usage: AgentEvent["usage"]) => void;
  onCancelled?: (message?: string) => void;
  onError?: (message: string, diagnostic?: Readonly<PublicRunDiagnostic>) => void;
  onSubAgentStarted?: (parentSessionId: string, childSessionId: string, title?: string) => void;
  onSubAgentEvent?: (parentSessionId: string, childSessionId: string, event: AgentEvent) => void;
  onSubAgentHeartbeat?: (
    parentSessionId: string,
    childSessionId: string,
    timestamp: string,
  ) => void;
  onSubAgentCompleted?: (
    parentSessionId: string,
    childSessionId: string,
    status: string,
    error?: string,
  ) => void;
  onChildApprovalRequested?: (
    childSessionId: string,
    requestId: string,
    request: {
      toolName?: string;
      permission?: string;
      resource?: string;
    },
  ) => void;
  onNeedClarification?: (event: AgentEvent) => void;
  onNotification?: (event: AgentEvent) => void;
  onSessionTitleUpdated?: (event: SessionTitleUpdatedEvent) => void;
  onSessionPinnedUpdated?: (event: SessionPinnedUpdatedEvent) => void;
  onPlanModeEntered?: (event: AgentEvent) => void;
  onPlanModeExited?: (event: AgentEvent) => void;
  onPlanFileUpdated?: (event: AgentEvent) => void;
  onExecutionStarted?: (runId: string, startedAt?: string) => void;
  onRunnerProgress?: (sessionId: string, roundCount: number) => void;
  onAgentObservationGap?: () => void;
  onConnectionRetry?: (runId: string, waiting: boolean, retryAt: string | null) => void;
  onUpstreamRetryScheduled?: (httpStatus: number, delayMs: number) => void;
  onGoalStatusChanged?: (event: AgentEvent) => void;
}

const summarizeClientSync = (clientSync?: ExecuteClientSync): Record<string, unknown> | null => {
  if (!clientSync) return null;
  return {
    client_message_count: clientSync.client_message_count,
    client_last_message_id: clientSync.client_last_message_id ?? null,
    client_has_pending_question: clientSync.client_has_pending_question,
    client_pending_question_tool_call_id: clientSync.client_pending_question_tool_call_id ?? null,
  };
};

const summarizeExecuteSync = (sync?: ExecuteSyncInfo): Record<string, unknown> | null => {
  if (!sync) return null;
  return {
    need_sync: sync.need_sync,
    reason: sync.reason ?? null,
    server_message_count: sync.server_message_count,
    server_last_message_id: sync.server_last_message_id ?? null,
    has_pending_question: sync.has_pending_question,
    pending_question_tool_call_id: sync.pending_question_tool_call_id ?? null,
    has_pending_user_message: sync.has_pending_user_message,
  };
};

const summarizeHistoryResponse = (history: HistoryResponse): Record<string, unknown> => {
  const last = history.messages[history.messages.length - 1];
  return {
    session_id: history.session_id,
    messageCount: history.messages.length,
    lastMessageId: last?.id ?? null,
    lastRole: last?.role ?? null,
    compressionEvents: history.compression_events?.length ?? 0,
  };
};

const summarizeSessionList = (sessions: SessionSummary[]): Record<string, unknown> => ({
  count: sessions.length,
  runningCount: sessions.filter((session) => session.is_running).length,
  sessions: sessions.slice(0, 10).map((session) => ({
    id: session.id,
    is_running: session.is_running,
    last_run_status: session.last_run_status ?? null,
    message_count: session.message_count,
    has_pending_question: session.has_pending_question ?? false,
    running_child_count: session.running_child_count ?? 0,
    updated_at: session.updated_at,
  })),
});

const summarizeRunningSessions = (response: RunningSessionsResponse): Record<string, unknown> => ({
  count: response.sessions.length,
  sessions: response.sessions.map((session) => ({
    session_id: session.session_id,
    run_id: session.run_id,
    round_count: session.round_count,
    last_event_at: session.last_event_at ?? null,
    last_tool_name: session.last_tool_name ?? null,
    last_tool_phase: session.last_tool_phase ?? null,
    criticalEventCount: session.last_critical_events.length,
    runningChildCount: session.running_child_session_ids.length,
  })),
});

const summarizeStreamControlEvent = (event: AgentEvent): Record<string, unknown> => ({
  type: event.type,
  session_id: event.session_id ?? null,
  run_id: event.run_id ?? null,
  round_count: event.round_count ?? null,
  message: event.message ?? null,
  error: event.error ?? null,
  tool_call_id: event.tool_call_id ?? null,
});

/**
 * Agent Client - HTTP client for copilot-agent-server
 */
export class AgentClient {
  private static instance: AgentClient;
  private readonly sessionObservations = new Map<string, Promise<GetSessionResponse>>();

  static getInstance(): AgentClient {
    if (!AgentClient.instance) {
      AgentClient.instance = new AgentClient();
    }
    return AgentClient.instance;
  }

  /**
   * Send a chat message and get session ID
   */
  async sendMessage({ localMessageId, idempotencyKey, ...request }: ChatRequest & { localMessageId?: string; idempotencyKey?: string }): Promise<ChatResponse> {
    if (isGoalResumeCommand(request.message)) {
      throw new Error("Goal resume must use the dedicated session operation.");
    }
    debugLog("[AgentClient]", "chat.request", {
      sessionId: request.session_id ?? null,
      model: request.model,
      modelRef: request.model_ref ?? null,
      provider: request.provider ?? null,
      messageLength: request.message.length,
      hasImages: (request.images?.length ?? 0) > 0,
      imageCount: request.images?.length ?? 0,
      selectedSkillCount: request.selected_skill_ids?.length ?? 0,
      workspacePath: request.workspace_path ?? null,
      projectId: request.project_id ?? null,
    });
    // A Project conflict requires a fresh user choice, including on older
    // Hosts that report only a single workspace owner.
    const headers: Record<string, string> | undefined = localMessageId
      ? { "Bamboo-Chat-Mode": "local-jsonl", "Bamboo-Chat-Message-Id": localMessageId }
      : idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined;
    const response = headers
      ? await apiClient.post<ChatResponse>("chat", request, { headers })
      : await apiClient.post<ChatResponse>("chat", request);
    if (response?.status === "local_started" && (
      !localMessageId || response.message_id !== localMessageId
      || response.session_id !== (request.session_id ?? `local-chat-${localMessageId}`)
    )) {
      throw new Error("The local chat did not acknowledge the submitted turn.");
    }
    debugLog("[AgentClient]", "chat.response", {
      requestedSessionId: request.session_id ?? null,
      sessionId: response.session_id,
      status: response.status,
    });
    return response;
  }

  /**
   * Resume pending work without appending a user message.
   * Returns status: started | already_running | completed | error | cancelled
   */
  async execute(
    sessionId: string,
    model?: string,
    reasoningEffort?: ReasoningEffort,
    clientSync?: ExecuteClientSync,
    modelRef?: { provider: string; model: string },
    upstreamRetry?: UpstreamRetrySelection,
    liveBootstrapResume?: boolean,
  ): Promise<ExecuteResponse> {
    const payload: ExecuteRequest = {};
    if (upstreamRetry) payload.upstream_retry = upstreamRetry;
    if (liveBootstrapResume === true) payload.live_bootstrap_resume = true;
    if (model) {
      payload.model = model;
    }
    if (reasoningEffort) {
      payload.reasoning_effort = reasoningEffort;
    }
    if (clientSync) {
      payload.client_sync = clientSync;
    }
    if (modelRef) {
      payload.model_ref = modelRef;
      payload.provider = modelRef.provider;
    }
    debugLog("[AgentClient]", "execute.request", {
      sessionId,
      model: payload.model ?? null,
      reasoningEffort: payload.reasoning_effort ?? null,
      modelRef: payload.model_ref ?? null,
      provider: payload.provider ?? null,
      clientSync: summarizeClientSync(payload.client_sync),
    });
    const response = await apiClient.post<ExecuteResponse>("chat", { action: "resume", session_id: sessionId, execution: payload });
    debugLog("[AgentClient]", "execute.response", {
      sessionId,
      status: response.status,
      runId: response.run_id ?? null,
      eventsUrl: response.events_url,
      sync: summarizeExecuteSync(response.sync),
    });
    return response;
  }

  /**
   * List backend sessions (V2 index-backed).
   */
  async listSessions(query: ListSessionsQuery = {}, signal?: AbortSignal): Promise<ListSessionsResponse> {
    const params = new URLSearchParams();
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    if (query.offset !== undefined) params.set("offset", String(query.offset));
    if (query.kind !== undefined) params.set("kind", query.kind);
    if (query.root_session_id !== undefined) {
      params.set("root_session_id", query.root_session_id);
    }
    if (query.project_id !== undefined) params.set("project_id", query.project_id);
    if (query.category !== undefined) params.set("category", query.category);
    if (query.uncategorized) params.set("uncategorized", "true");
    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    debugLog("[AgentClient]", "sessions.list.request", query);
    const response = signal
      ? await apiClient.get<ListSessionsResponse>(`sessions${suffix}`, { signal, cache: "no-store" })
      : await apiClient.get<ListSessionsResponse>(`sessions${suffix}`);
    // Remember what this backend can serve. A pre-feature server omits the list,
    // so optional endpoints stay unrequested rather than 404-ing on every load.
    if (query.project_id === undefined) setBackendFeatures(response.features);
    debugLog("[AgentClient]", "sessions.list.response", summarizeSessionList(response.sessions));
    return response;
  }

  /** Get one session summary, including its root tree size. */
  async getSession(sessionId: string, options?: { shareObservation?: boolean }): Promise<GetSessionResponse> {
    const read = () => apiClient.get<GetSessionResponse>(`sessions/${encodeURIComponent(sessionId)}`, { cache: "no-store" });
    if (!options?.shareObservation) {
      this.sessionObservations.delete(sessionId);
      return read();
    }
    const ongoing = this.sessionObservations.get(sessionId);
    if (ongoing) return ongoing;
    const pending = read().finally(() => {
      if (this.sessionObservations.get(sessionId) === pending) this.sessionObservations.delete(sessionId);
    });
    this.sessionObservations.set(sessionId, pending);
    return pending;
  }

  /** Start from this session's saved context without appending a message. */
  async resumeInterruptedSession(sessionId: string): Promise<ExecuteResponse> {
    const response = await apiClient.postOnce<ExecuteResponse>("chat", {
      action: "resume", session_id: sessionId, execution: { resume_interrupted: true },
    });
    if (response?.session_id !== sessionId || !isRetryRunId(response.run_id)
      || (response.status !== "started" && response.status !== "already_running")) {
      throw new Error(uiText("resume_interrupted_chat_not_started"));
    }
    return response;
  }

  /** Open the canonical Supervisor without starting a run or enabling Tickets. */
  async ensureDefaultSupervisor(): Promise<void> {
    const receipt = await apiClient.post<{ session_id: string; incarnation_id: string }>("supervisor/default", {});
    if (receipt?.session_id !== "bamboo-default-supervisor" || typeof receipt.incarnation_id !== "string" || !receipt.incarnation_id) {
      throw new Error("The backend did not confirm the default Supervisor identity.");
    }
  }

  /** Change an existing Root's mode without appending a chat message. */
  async selectRootMode(sessionId: string, input: RootModeOperationInput): Promise<RootModeOperationResponse> {
    return apiClient.post<RootModeOperationResponse>(
      `sessions/${encodeURIComponent(sessionId)}/root-mode-operations/${encodeURIComponent(input.operationId)}`,
      { birth_token: input.birthToken, expected_epoch: input.expectedEpoch, enabled: input.enabled,
        thinking_mode: input.enabled ? "ultra" : "standard" },
    );
  }

  /** Resolve or durably fence the exact operation after an uncertain response. */
  async recoverRootMode(sessionId: string, input: RootModeOperationInput): Promise<RootModeOperationResponse> {
    return apiClient.post<RootModeOperationResponse>(
      `sessions/${encodeURIComponent(sessionId)}/root-mode-operations/${encodeURIComponent(input.operationId)}/recover`,
      { birth_token: input.birthToken, expected_epoch: input.expectedEpoch, enabled: input.enabled,
        thinking_mode: input.enabled ? "ultra" : "standard" },
    );
  }

  /**
   * Get the current shared task list snapshot for a session.
   *
   * The returned Session identity owns the snapshot, including shared Root lists.
   * Returns null when no task list currently exists.
   */
  async getTaskList(sessionId: string): Promise<TaskList | null> {
    const encodedSessionId = encodeURIComponent(sessionId);
    const snapshot = await apiClient.get<TaskListSnapshotResponse>(`task/${encodedSessionId}`, { cache: "no-store" });

    const hasTaskList = typeof snapshot.title === "string" || snapshot.items.length > 0;
    if (!hasTaskList) {
      return null;
    }

    const now = new Date().toISOString();
    return {
      session_id: snapshot.session_id,
      title: snapshot.title ?? "Task List",
      items: snapshot.items,
      created_at: snapshot.created_at ?? now,
      updated_at: snapshot.updated_at ?? now,
      ...(snapshot.version !== undefined ? { version: snapshot.version } : {}),
    };
  }

  /**
   * Fetch the session's current pending question (clarification awaiting a user
   * answer), if any. Used by multi-device reconcile so a clarification answered
   * on another device clears here (and a newly-raised one appears).
   */
  async getPendingQuestion(sessionId: string): Promise<PendingQuestionResponse> {
    const encoded = encodeURIComponent(sessionId);
    const value = await apiClient.get<unknown>(`respond/${encoded}/pending`, { cache: "no-store" });
    return parsePendingQuestion(sessionId, value);
  }

  async listSupervisorApprovals(signal?: AbortSignal): Promise<SupervisorApprovalCardData[]> {
    const value = await apiClient.get<unknown>("supervisor/default/approvals", { cache: "no-store", signal });
    const response = interactionRecord(value);
    if (!Array.isArray(response?.approvals) || response.approvals.length > 8) {
      throw new PendingInteractionContractError();
    }
    return response.approvals.map((value) => {
      const card = interactionRecord(value);
      if (!nonemptyInteractionString(card?.session_id) || !nonemptyInteractionString(card.created_at)
          || !Number.isFinite(Date.parse(card.created_at)) || typeof card.title !== "string") {
        throw new PendingInteractionContractError();
      }
      const pending = parsePendingQuestion(card.session_id, card.pending);
      if (!pending.has_pending_question || pending.interaction_kind !== "permission") {
        throw new PendingInteractionContractError();
      }
      const request = pending.permission_request;
      const args = interactionRecord(interactionRecord(card.pending)?.tool_arguments);
      const command = request.tool_name === "exec_command" && nonemptyInteractionString(args?.cmd) ? args.cmd : null;
      const workdir = args?.workdir ?? card.workspace_path;
      const operation = command ?? request.operation_summary;
      if (!nonemptyInteractionString(operation)) throw new PendingInteractionContractError();
      return {
        sessionId: card.session_id, createdAt: card.created_at, title: card.title,
        operation, request,
        workingDirectory: command && nonemptyInteractionString(workdir) ? workdir : undefined,
        supervisorHandoffAt: typeof card.supervisor_handoff_at === "string"
          && Number.isFinite(Date.parse(card.supervisor_handoff_at)) ? card.supervisor_handoff_at : undefined,
      };
    });
  }

  /** One explicit attempt, without implicit replay or ordinary-text fallback. */
  async submitPermissionDecision(sessionId: string, request: PermissionDecisionRequest): Promise<PermissionDecisionResult> {
    if (!nonemptyInteractionString(request.request_id) || !nonemptyInteractionString(request.request_generation)
        || !safePolicyRevision(request.expected_policy_revision)
        || (request.decision === "allow_session" ? request.matcher_id !== "exact_resource"
          : (request.decision !== "allow_once" && request.decision !== "deny_once") || request.matcher_id != null)) {
      throw new PendingInteractionContractError();
    }
    const data = interactionRecord(await apiClient.post<unknown>(
      `sessions/${encodeURIComponent(sessionId)}/permission-decisions`, request,
    ));
    const receipt = interactionRecord(data?.receipt);
    const recorded = interactionRecord(receipt?.decision);
    if (data?.success !== true || typeof data.replayed !== "boolean" || receipt?.session_id !== sessionId
        || recorded?.request_id !== request.request_id || recorded?.request_generation !== request.request_generation
        || recorded?.decision !== request.decision || (recorded?.matcher_id ?? null) !== (request.matcher_id ?? null)
        || (recorded?.expected_policy_revision != null && !safePolicyRevision(recorded.expected_policy_revision))
        || (recorded?.confirm_global != null && recorded.confirm_global !== false)) {
      throw new PendingInteractionContractError();
    }
    // The receipt may retain an earlier CAS revision. It confirms the effect,
    // even if the continuation response is malformed or could not be confirmed.
    const resume = interactionRecord(data.resume);
    const status = resume?.auto_resume_status;
    const continuationConfirmed = data.replayed && data.resume == null && data.auto_resume_status == null
      || resume?.success === true && typeof status === "string"
        && ["started", "already_running", "completed"].includes(status)
        && data.auto_resume_status === status;
    return { replayed: data.replayed, autoResumeStatus: typeof status === "string" ? status : undefined,
      continuationConfirmed };
  }

  /**
   * Create a new backend session (root).
   */
  async createSession(req: CreateSessionRequest, operationId?: string): Promise<CreateSessionResponse> {
    if (operationId) {
      return apiClient.postOnce<CreateSessionResponse>("sessions", req, { headers: { "Idempotency-Key": operationId } });
    }
    return apiClient.post<CreateSessionResponse>("sessions", req);
  }

  /**
   * Patch a session (title/pinned).
   */
  async patchSession(sessionId: string, req: PatchSessionRequest): Promise<void> {
    const encodedSessionId = encodeURIComponent(sessionId);
    await apiClient.patch(`sessions/${encodedSessionId}`, req);
  }

  /** Read the authoritative typed mode and its exact metadata ETag. */
  async getSessionPermissionMode(sessionId: string): Promise<SessionPermissionSnapshot> {
    const response = await apiClient.fetchRaw(`sessions/${encodeURIComponent(sessionId)}`, {
      cache: "no-store",
    });
    return readSessionPermissionSnapshot(sessionId, response);
  }

  /** A narrow, one-shot CAS write. Never replay an ambiguous PATCH or mix fields. */
  async patchSessionPermissionMode(
    sessionId: string,
    mode: SessionPermissionMode,
    etag: string,
    expectedDispatchInheritance = false,
  ): Promise<SessionPermissionSnapshot> {
    if (!parseSessionPermissionMode(mode) || sessionPermissionRevision(etag) === null) {
      throw new SessionPermissionContractError();
    }
    const request: PatchSessionPermissionRequest = { permission_mode: mode };
    if (expectedDispatchInheritance || sessionId === DEFAULT_SUPERVISOR_SESSION_ID) {
      request.expected_supervisor_dispatch_inheritance = expectedDispatchInheritance;
    }
    const response = await apiClient.fetchRaw(`sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      headers: { "If-Match": etag },
      body: JSON.stringify(request),
      cache: "no-store",
    });
    return readSessionPermissionSnapshot(sessionId, response);
  }

  /**
   * Manually regenerate a session's auto-title.
   */
  async regenerateSessionTitle(sessionId: string): Promise<SessionTitleGenerationResult> {
    const encodedSessionId = encodeURIComponent(sessionId);
    const receipt = await apiClient.postOnce<{
      status?: unknown; session_id?: unknown; title?: unknown; title_version?: unknown;
    } | null>(`sessions/${encodedSessionId}/regenerate-title?wait=true`, undefined, { logicalTimeoutMs: 35_000 });
    if (receipt && (receipt.session_id === undefined || receipt.session_id === sessionId)) {
      const { status, title, title_version } = receipt;
      switch (status) {
        case "accepted": // Older Bamboo returns 202 and still publishes through the feed.
        case "insufficient_context":
        case "unavailable":
        case "unchanged":
        case "superseded":
        case "busy":
          return { status };
        case "updated":
          if (typeof title === "string" && title.trim() && typeof title_version === "number"
            && Number.isSafeInteger(title_version) && title_version > 0) {
            return { status, title, title_version };
          }
      }
    }
    throw new Error(uiText("session_title_generation_unavailable"));
  }

  /**
   * Get a session prompt snapshot (effective system prompt + extracted sections).
   */
  async getSessionSystemPrompt(sessionId: string): Promise<SessionSystemPromptResponse> {
    const encodedSessionId = encodeURIComponent(sessionId);
    return apiClient.get<SessionSystemPromptResponse>(
      `sessions/${encodedSessionId}/system-prompt`,
    );
  }

  /**
   * Clear a session's messages/events (keeps the session).
   */
  async clearSession(sessionId: string): Promise<void> {
    const encodedSessionId = encodeURIComponent(sessionId);
    const receipt = await apiClient.post<{ success: boolean; session_id: string }>(`sessions/${encodedSessionId}/clear`);
    if (receipt?.success !== true || receipt.session_id !== sessionId) {
      throw new Error("Invalid conversation clear receipt");
    }
  }

  async applySessionLoop(sessionId: string, command: SessionLoopCommand, signal?: AbortSignal): Promise<SessionLoopStatus> {
    const path = `sessions/${encodeURIComponent(sessionId)}/loop`;
    const response = command.action === "status"
      ? await apiClient.getOnce<unknown>(path, { cache: "no-store", ...(signal ? { signal } : {}) })
      : await apiClient.postOnce<unknown>(path, command);
    return readSessionLoopStatus(response, sessionId, command);
  }

  async resumeGoal(sessionId: string): Promise<ChatResponse> {
    return apiClient.postOnce<ChatResponse>(`sessions/${encodeURIComponent(sessionId)}/goal/resume`);
  }

  async getCompactionHistory(sessionId: string, signal: AbortSignal): Promise<CompactionHistory> {
    const raw = await apiClient.getOnce<unknown>(`sessions/${encodeURIComponent(sessionId)}/compact/history`, {
      cache: "no-store", signal,
    });
    return readHistory(raw, sessionId);
  }

  async startSummaryReview(sessionId: string, revision: string, review: ModelReviewState): Promise<void> {
    const result = await apiClient.postOnce<{ session_id: string; revision: string; attempt: string }>(
      `sessions/${encodeURIComponent(sessionId)}/compact/review`, { revision, ticket: review.ticket, previous: review.attempt },
    );
    if (result?.session_id !== sessionId || result.revision !== revision || typeof result.attempt !== "string"
      || !result.attempt.trim() || result.attempt === review.attempt) throw new Error("Invalid review receipt");
  }

  async summaryReviewRunning(sessionId: string, attempt: string, signal: AbortSignal): Promise<boolean> {
    const result = await apiClient.getOnce<{ session_id: string; attempt: string; running: boolean }>(
      `sessions/${encodeURIComponent(sessionId)}/compact/review/${encodeURIComponent(attempt)}`, { cache: "no-store", signal },
    );
    if (result?.session_id !== sessionId || result.attempt !== attempt || typeof result.running !== "boolean") {
      throw new Error("Invalid review status");
    }
    return result.running;
  }

  async cancelSummaryReview(sessionId: string, attempt: string): Promise<void> {
    const result = await apiClient.postOnce<{ session_id: string; attempt: string; status: string }>(
      `sessions/${encodeURIComponent(sessionId)}/compact/review/${encodeURIComponent(attempt)}/cancel`, undefined,
    );
    if (result?.session_id !== sessionId || result.attempt !== attempt || result.status !== "cancelled") {
      throw new Error("Invalid review cancellation");
    }
  }

  async changeCompactionHistory(sessionId: string, revision: string, action: HistoryChange): Promise<void> {
    const result = await apiClient.postOnce<{ session_id: string; status: string }>(
      `sessions/${encodeURIComponent(sessionId)}/compact/history`, { ...action, revision },
      { logicalTimeoutMs: MODEL_MAINTENANCE_TIMEOUT_MS },
    );
    if (result?.session_id !== sessionId || result.status !== (action.action === "rebuild" ? "compacted" : "updated")) {
      throw new Error("Invalid compaction history receipt");
    }
  }

  async getSessionCompactionStatus(sessionId: string, signal?: AbortSignal): Promise<SessionCompactionStatus> {
    const value = await apiClient.getOnce<unknown>(`sessions/${encodeURIComponent(sessionId)}/compact`, {
      cache: "no-store", signal,
    });
    return readSessionCompactionStatus(value, sessionId);
  }

  async respondToCompaction(sessionId: string, attemptId: string, action: "watch" | "continue" | "compress_less"): Promise<void> {
    const receipt = await apiClient.postOnce<{ status: string; scope: string }>(
      `sessions/${encodeURIComponent(sessionId)}/compact/${encodeURIComponent(attemptId)}/recovery`, { action },
    );
    if (receipt?.status !== "accepted" || receipt.scope !== "this_turn") throw new Error("Unconfirmed turn decision");
  }

  async cancelSessionCompaction(sessionId: string, attemptId: string): Promise<void> {
    await apiClient.postOnce(
      `sessions/${encodeURIComponent(sessionId)}/compact/${encodeURIComponent(attemptId)}/cancel`,
    );
  }

  /** Compress one idle session without submitting a chat turn. */
  async compactSessionContext(sessionId: string): Promise<SessionCompactionReceipt> {
    const encodedSessionId = encodeURIComponent(sessionId);
    // Bamboo bounds summary preparation to five minutes. Allow time for the commit acknowledgement.
    const receipt = await apiClient.postOnce<SessionCompactionReceipt>(
      `sessions/${encodedSessionId}/compact`, undefined, { logicalTimeoutMs: MODEL_MAINTENANCE_TIMEOUT_MS },
    );
    if (receipt?.session_id === sessionId) {
      if (receipt.status === "unchanged") return receipt;
      if (receipt.status === "compacted" && nonnegativeFinite(receipt.usage_before_percent)
        && nonnegativeFinite(receipt.usage_after_percent)) {
        const usage = receipt.token_usage;
        if (usage && [usage.total_tokens, usage.system_tokens, usage.summary_tokens,
          usage.window_tokens, usage.budget_limit, usage.segments_removed].every(nonnegativeFinite)
          && typeof usage.truncation_occurred === "boolean") return receipt;
      }
    }
    throw new Error("Invalid context compaction receipt");
  }

  /**
   * Manually trigger project-scoped Dream generation for a session.
   */
  async runProjectDream(sessionId: string): Promise<RunProjectDreamResponse> {
    const encodedSessionId = encodeURIComponent(sessionId);
    return apiClient.postOnce<RunProjectDreamResponse>(
      `sessions/${encodedSessionId}/project-dream/run`, undefined, { logicalTimeoutMs: MODEL_MAINTENANCE_TIMEOUT_MS },
    );
  }

  /**
   * Truncate session message history (server-side).
   *
   * - `after_last_user`: keep the last user message, drop assistant/tool tail.
   * - `error_retry`: preserve history and mark session for retry execution.
   */
  async truncateSessionMessages(
    sessionId: string,
    req: TruncateSessionMessagesRequest,
  ): Promise<TruncateSessionMessagesResponse> {
    const encodedSessionId = encodeURIComponent(sessionId);
    return apiClient.post<TruncateSessionMessagesResponse>(
      `sessions/${encodedSessionId}/messages/truncate`,
      req,
    );
  }

  /**
   * Restore session state to a specific message.
   * Optionally reverts file changes using checkpoints from tool results.
   */
  async restoreSessionState(
    sessionId: string,
    req: RestoreSessionStateRequest,
  ): Promise<RestoreSessionStateResponse> {
    const encodedSessionId = encodeURIComponent(sessionId);
    return apiClient.post<RestoreSessionStateResponse>(
      `sessions/${encodedSessionId}/restore`,
      req,
    );
  }

  /**
   * Update a single persisted message content in a session.
   */
  async patchSessionMessage(
    sessionId: string,
    messageId: string,
    req: PatchSessionMessageRequest,
  ): Promise<void> {
    const encodedSessionId = encodeURIComponent(sessionId);
    const encodedMessageId = encodeURIComponent(messageId);
    await apiClient.patch(`sessions/${encodedSessionId}/messages/${encodedMessageId}`, req);
  }

  /**
   * Delete a single persisted message from a session.
   *
   * Note: Some UI messages are local-only placeholders and may not exist on the backend.
   */
  async deleteSessionMessage(sessionId: string, messageId: string): Promise<void> {
    const encodedSessionId = encodeURIComponent(sessionId);
    const encodedMessageId = encodeURIComponent(messageId);
    await apiClient.deleteOnce(`sessions/${encodedSessionId}/messages/${encodedMessageId}`);
  }

  /**
   * Cleanup sessions by mode.
   */
  async cleanupSessions(mode: "all" | "empty" | "children", keepPinned: boolean): Promise<void> {
    await apiClient.post("sessions/cleanup", {
      mode,
      keep_pinned: keepPinned,
    });
  }

  /**
   * Deliver a human approve/deny decision for a blocked out-of-process child
   * sub-agent (surfaced via the `child_approval_requested` SSE event).
   *
   * Returns `{ delivered: true }` on success, or `{ delivered: false }` (HTTP
   * 404) if the child is no longer live.
   */
  async respondToChildApproval(
    childSessionId: string,
    requestId: string,
    approved: boolean,
  ): Promise<ChildApprovalResponse> {
    return apiClient.post<ChildApprovalResponse>(
      `child-approval/${encodeURIComponent(childSessionId)}`,
      { request_id: requestId, approved },
    );
  }

  /**
   * Development-only: reset V2 session storage (deletes sessions/ and resets sessions.json index).
   */
  async devResetSessions(): Promise<void> {
    await apiClient.post("dev/reset");
  }

  /**
   * Get a snapshot of all currently-running sessions.
   * Used by the frontend on boot/reconnect to replay active run state.
   */
  async getRunningSessions(signal?: AbortSignal): Promise<RunningSessionsResponse> {
    debugLog("[AgentClient]", "runs.active.request", {});
    const response = await apiClient.get<RunningSessionsResponse>("runs/active", { cache: "no-store", signal });
    debugLog("[AgentClient]", "runs.active.response", summarizeRunningSessions(response));
    return response;
  }

  async listSchedules(): Promise<ListSchedulesResponse> {
    return apiClient.get<ListSchedulesResponse>("schedules");
  }

  async previewSchedule(req: ScheduleTimingRequest, signal?: AbortSignal): Promise<SchedulePreviewResponse> {
    return apiClient.post<SchedulePreviewResponse>("schedules/preview", req, { signal });
  }

  async createSchedule(req: CreateScheduleRequest): Promise<ScheduleEntry> {
    return apiClient.post<ScheduleEntry>("schedules", req);
  }

  async patchSchedule(scheduleId: string, req: PatchScheduleRequest): Promise<ScheduleEntry> {
    const encoded = encodeURIComponent(scheduleId);
    return apiClient.patch<ScheduleEntry>(`schedules/${encoded}`, req);
  }

  async deleteSchedule(scheduleId: string): Promise<void> {
    const encoded = encodeURIComponent(scheduleId);
    await apiClient.delete(`schedules/${encoded}`);
  }

  async runScheduleNow(scheduleId: string): Promise<void> {
    const encoded = encodeURIComponent(scheduleId);
    await apiClient.post(`schedules/${encoded}/run`);
  }

  async listScheduleSessions(scheduleId: string): Promise<ListScheduleSessionsResponse> {
    const encoded = encodeURIComponent(scheduleId);
    return apiClient.get<ListScheduleSessionsResponse>(`schedules/${encoded}/sessions`);
  }

  async listScheduleRuns(scheduleId: string): Promise<ListScheduleRunsResponse> {
    const encoded = encodeURIComponent(scheduleId);
    return apiClient.get<ListScheduleRunsResponse>(`schedules/${encoded}/runs`);
  }

  /**
   * Subscribe to events only (no execution trigger)
   * Use this for passive observation like TaskList updates
   *
   * Routes the per-session agent stream over the shared `/v2/stream` WebSocket
   * (the only transport — lotus-next is WSS-only). The Promise resolves on the
   * agent `terminal` control or when the abort signal fires; a transient WS
   * disconnect does not reject (the WS client reconnects and re-subscribes
   * internally), so `agentSubscriptionRunner` needs no change.
   */
  async subscribeToEvents(
    sessionId: string,
    handlers: AgentEventHandlers,
    abortController?: AbortController,
    observation?: { beforeAttachment: Promise<string | null>; acceptRunId: (runId: string) => void },
  ): Promise<void> {
    const signal = abortController?.signal;
    debugLog("[AgentClient]", "events.subscribe.request", { sessionId });

    if (signal?.aborted) {
      debugLog("[AgentClient]", "events.subscribe.ws.aborted_before_connect", { sessionId });
      return;
    }

    // Optional diagnostics stay outside the startup graph. Load before subscribing
    // so an error keeps its order relative to the terminal control. Failure to
    // load support details must not prevent ordinary stream observation.
    const decode = await import("./runDiagnostic")
      .then((module) => module.decodeRunDiagnostic).catch(() => undefined);
    const initialRunId = observation && await observation.beforeAttachment;
    if (signal?.aborted) return;
    const { promise, close, fresh } = v2Stream.subscribeAgent(sessionId, handlers, (event, h) =>
      this.handleEvent(event, h, sessionId, decode),
    );
    if (fresh && initialRunId) observation?.acceptRunId(initialRunId);
    const abortListener = () => {
      debugLog("[AgentClient]", "events.subscribe.ws.abort", { sessionId });
      close();
    };
    signal?.addEventListener("abort", abortListener, { once: true });
    try {
      await promise;
    } finally {
      signal?.removeEventListener("abort", abortListener);
    }
  }

  /**
   * Subscribe to the account-wide change feed (the v2 WS `feed` channel).
   *
   * A single long-lived channel on the shared `/v2/stream` WebSocket
   * multiplexing durable change events across all sessions (session
   * created/deleted/cleared, title/pinned, message appended, task updates,
   * terminal status). Replaces the old session-index and health polling: the
   * WS client auto-reconnects and re-subscribes with the latest cursor, so the
   * backend replays only what was missed.
   *
   * Returns a small `{ close() }` handle so the caller can tear it down.
   */
  subscribeToAccountStream(
    handlers: AccountStreamHandlers,
    opts?: { since?: number },
  ): FeedSubscription {
    return v2Stream.subscribeFeed(handlers, opts?.since ?? 0);
  }

  /**
   * Handle a single agent event
   */
  private handleEvent(event: AgentEvent, handlers: AgentEventHandlers, sessionId: string, decode?: typeof import("./runDiagnostic").decodeRunDiagnostic): void {
    switch (event.type) {
      case "token":
        handlers.onToken?.(event.content || "");
        break;
      case "reasoning_token":
        handlers.onReasoningToken?.(event.content || "");
        break;
      case "local_chat_snapshot":
        handlers.onLocalChatSnapshot?.(event.content || "", event.reasoning || "");
        break;
      case "tool_token":
        handlers.onToolToken?.(event.tool_call_id || "", event.content || "");
        break;
      case "tool_start":
        handlers.onToolStart?.(
          event.tool_call_id || "",
          event.tool_name || "",
          event.arguments || {},
        );
        break;
      case "tool_complete":
        if (event.result) {
          handlers.onToolComplete?.(event.tool_call_id || "", event.result);
        }
        break;
      case "bash_completed":
        handlers.onBashCompleted?.(
          event.bash_id ?? "",
          event.command ?? "",
          event.exit_code ?? null,
          typeof event.status === "string" ? event.status : "completed",
        );
        break;
      case "tool_error":
        handlers.onToolError?.(event.tool_call_id || "", event.error || "");
        break;
      case "task_list_updated":
        if (event.task_list) {
          handlers.onTaskListUpdated?.(
            event.version !== undefined ? { ...event.task_list, version: event.version } : event.task_list,
          );
        }
        break;
      case "task_list_item_progress": {
        const delta = readTaskListDelta(event);
        if (delta) handlers.onTaskListItemProgress?.(delta);
        break;
      }
      case "task_list_completed":
        if (
          event.session_id &&
          event.total_rounds !== undefined &&
          event.total_tool_calls !== undefined
        ) {
          handlers.onTaskListCompleted?.(
            event.session_id,
            event.total_rounds,
            event.total_tool_calls,
            event.completed_at,
          );
        }
        break;
      case "task_evaluation_started":
        if (event.session_id && event.items_count !== undefined) {
          handlers.onTaskEvaluationStarted?.(
            event.session_id,
            event.items_count,
            readTaskEvaluationGeneration(event.generation),
          );
        }
        break;
      case "task_evaluation_completed":
        if (event.session_id && event.updates_count !== undefined && typeof event.reasoning === "string") {
          handlers.onTaskEvaluationCompleted?.(
            event.session_id,
            event.updates_count,
            event.reasoning,
            readTaskEvaluationGeneration(event.generation),
          );
        }
        break;
      case "token_budget_updated":
        if (event.usage && "system_tokens" in event.usage) {
          handlers.onTokenBudgetUpdated?.(event.usage);
        }
        break;
      case "context_compression_status":
        if (typeof event.phase === "string" && typeof event.status === "string") {
          handlers.onContextCompressionStatus?.(event.phase, event.status);
        }
        break;
      case "tool_lifecycle":
        handlers.onToolLifecycle?.(
          event.tool_call_id || "",
          event.tool_name || "",
          event.phase || "",
          event.elapsed_ms,
          event.is_mutating,
          event.auto_approved,
          event.summary,
          event.error,
        );
        break;
      case "context_summarized": {
        // Keep the legacy nested payload authoritative when supplied.
        const info = readContextSummaryInfo(
          event.summary_info === undefined ? event : event.summary_info,
        );
        if (info) {
          handlers.onContextSummarized?.(info);
        }
        break;
      }
      case "context_pressure_notification":
        if (typeof event.percent === "number" && typeof event.level === "string") {
          handlers.onContextPressureNotification?.(event.percent, event.level, event.message || "");
        }
        break;
      case "sub_agent_started":
        if (event.parent_session_id && event.child_session_id) {
          handlers.onSubAgentStarted?.(
            event.parent_session_id,
            event.child_session_id,
            event.title,
          );
        }
        break;
      case "sub_agent_event":
        if (event.parent_session_id && event.child_session_id && event.event) {
          handlers.onSubAgentEvent?.(event.parent_session_id, event.child_session_id, event.event);
        }
        break;
      case "sub_agent_heartbeat":
        if (event.parent_session_id && event.child_session_id && event.timestamp) {
          handlers.onSubAgentHeartbeat?.(
            event.parent_session_id,
            event.child_session_id,
            event.timestamp,
          );
        }
        break;
      case "sub_agent_completed":
        if (event.parent_session_id && event.child_session_id) {
          handlers.onSubAgentCompleted?.(
            event.parent_session_id,
            event.child_session_id,
            typeof event.status === "string" ? event.status : "completed",
            event.error,
          );
        }
        break;
      case "child_approval_requested":
        if (event.child_session_id && event.request_id) {
          handlers.onChildApprovalRequested?.(event.child_session_id, event.request_id, {
            toolName: event.tool_name,
            permission: event.permission,
            resource: event.resource,
          });
        }
        break;
      case "execution_started":
        if (event.session_id !== sessionId) break;
        handlers.onExecutionStarted?.(event.run_id || "", event.started_at);
        break;
      case "upstream_connection_retry":
        if (event.run_id && typeof event.waiting === "boolean") {
          handlers.onConnectionRetry?.(event.run_id, event.waiting, event.retry_at ?? null);
        }
        break;
      case "upstream_retry_scheduled":
        if (typeof event.http_status === "number" && Number.isInteger(event.http_status)
          && event.http_status >= 100 && event.http_status <= 599
          && typeof event.retry_delay_ms === "number" && Number.isSafeInteger(event.retry_delay_ms)
          && event.retry_delay_ms >= 0) {
          handlers.onUpstreamRetryScheduled?.(event.http_status, event.retry_delay_ms);
        }
        break;
      case "runner_progress":
        if (event.session_id && typeof event.round_count === "number") {
          handlers.onRunnerProgress?.(event.session_id, event.round_count);
        }
        break;
      case "need_clarification":
        handlers.onNeedClarification?.(event);
        break;
      case "notification":
        handlers.onNotification?.(event);
        break;
      case "session_title_updated":
        if (
          event.session_id &&
          typeof event.title === "string" &&
          typeof event.title_version === "number" &&
          (event.source === "auto" || event.source === "manual" || event.source === "fallback") &&
          typeof event.updated_at === "string"
        ) {
          handlers.onSessionTitleUpdated?.({
            type: "session_title_updated",
            session_id: event.session_id,
            title: event.title,
            title_version: event.title_version,
            source: event.source,
            updated_at: event.updated_at,
          });
        }
        break;
      case "session_pinned_updated":
        if (
          event.session_id &&
          typeof event.pinned === "boolean" &&
          typeof event.updated_at === "string"
        ) {
          handlers.onSessionPinnedUpdated?.({
            type: "session_pinned_updated",
            session_id: event.session_id,
            pinned: event.pinned,
            updated_at: event.updated_at,
          });
        }
        break;
      case "plan_mode_entered":
        handlers.onPlanModeEntered?.(event);
        break;
      case "plan_mode_exited":
        handlers.onPlanModeExited?.(event);
        break;
      case "plan_file_updated":
        handlers.onPlanFileUpdated?.(event);
        break;
      case "goal_status_changed":
        handlers.onGoalStatusChanged?.(event);
        break;
      case "message_appended":
        if (event.session_id) {
          const interjection = event.role === "user" && event.correlation_id === "session-guidance";
          const user: UserMessage | undefined = interjection && event.message_id
            && typeof event.content === "string" && typeof event.created_at === "string"
            ? { id: event.message_id, role: "user", content: event.content, createdAt: event.created_at }
            : undefined;
          handlers.onMessageAppended?.(
            event.session_id,
            event.message_id,
            interjection,
            user,
          );
        }
        break;
      case "session_history_committed":
        if (event.session_id) {
          handlers.onSessionHistoryCommitted?.(event.session_id);
        }
        break;
      case "complete":
        debugLog("[AgentClient]", "events.dispatch.complete", summarizeStreamControlEvent(event));
        handlers.onComplete?.(event.usage);
        break;
      case "cancelled":
        debugLog("[AgentClient]", "events.dispatch.cancelled", summarizeStreamControlEvent(event));
        handlers.onCancelled?.(event.message);
        break;
      case "error":
        debugLog("[AgentClient]", "events.dispatch.error", summarizeStreamControlEvent(event));
        // Error event uses 'message' field, not 'error' field
        if (event.session_id && event.session_id !== sessionId) break;
        {
          const message = event.message || event.error || "Unknown error";
          const diagnostic = decode?.(event.diagnostic, sessionId, message);
          if (diagnostic) handlers.onError?.(message, diagnostic);
          else handlers.onError?.(message);
        }
        break;
      default:
        console.warn("Unknown event type:", event);
    }
  }

  /** Only a missing exact-only route permits negotiation with an older Bamboo. */
  async tryStopRun(sessionId: string, runId: string): Promise<"requested" | "unsupported"> {
    if (!isRetryRunId(runId)) throw new Error("Invalid execution identity");
    try {
      const receipt = await apiClient.postOnce<{ success?: unknown; session_id?: unknown; run_id?: unknown } | null>(
        `sessions/${encodeURIComponent(sessionId)}/runs/stop`, undefined, { headers: { "Bamboo-Run-Id": runId } },
      );
      if (receipt?.success !== true || receipt.session_id !== sessionId || receipt.run_id !== runId) {
        throw new Error("Unconfirmed run Stop");
      }
      return "requested";
    } catch (error) {
      if (isApiError(error) && (error.status === 404 || error.status === 405)) return "unsupported";
      throw error;
    }
  }

  /**
   * Stop generation for a session
   */
  async stopGeneration(sessionId: string, runId?: string): Promise<void> {
    if (runId !== undefined) {
      if (!isRetryRunId(runId)) throw new Error("Invalid execution identity");
      // The realtime Stop is session-scoped; use only the exact-run REST path.
      await apiClient.post(`stop/${encodeURIComponent(sessionId)}`, undefined, { headers: { "Bamboo-Run-Id": runId } });
      return;
    }
    // Send the control frame first: it shares the already-live agent socket and
    // cannot sit behind chat submission work. REST is a fallback only when no
    // protocol-ready socket exists. Sending both could let a late REST request
    // cancel a successor run that starts under the same session id.
    if (v2Stream.stopAgent(sessionId)) return;
    await apiClient.post(`stop/${encodeURIComponent(sessionId)}`);
  }

  async stopBackgroundCommand(sessionId: string, execSessionId: string): Promise<void> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(execSessionId)) {
      throw new Error("Invalid background command identity");
    }
    const receipt = await apiClient.postOnce<{ status?: unknown; exec_session_id?: unknown } | null>(
      `sessions/${encodeURIComponent(sessionId)}/background-command-wait/cancel`,
      { exec_session_id: execSessionId },
    );
    if (receipt?.status !== "cancelled" || receipt.exec_session_id !== execSessionId) {
      throw new Error("Unconfirmed background command Stop");
    }
  }

  /**
   * Delete a persisted backend session
   */
  async deleteSession(sessionId: string): Promise<void> {
    const encodedSessionId = encodeURIComponent(sessionId);
    await apiClient.deleteOnce(`sessions/${encodedSessionId}`);
  }

  /**
   * Get chat history
   */
  async getHistory(sessionId: string, cursor?: string | { requireCursor: string }, signal?: AbortSignal, page?: HistoryPageRequest): Promise<HistoryResponse> {
    const sinceMessageId = typeof cursor === "string" ? cursor : cursor?.requireCursor;
    debugLog("[AgentClient]", "history.request", { sessionId, sinceMessageId });
    // Delta mode: when a cursor is supplied, the backend returns only messages
    // appended after it (`is_delta: true`), so a client that already has most
    // of the history only transfers the tail.
    const path = `history/${encodeURIComponent(sessionId)}`;
    const query = sinceMessageId ? `since_message_id=${encodeURIComponent(sinceMessageId)}${typeof cursor === "object" ? "&require_cursor=true" : ""}`
      : page?.before_message_id ? `limit=${page.limit}&before_message_id=${encodeURIComponent(page.before_message_id)}` : undefined;
    // Keep the initial request on the same route and let older Bamboo versions
    // ignore the new representation preference.
    const headers = page && !sinceMessageId ? {
      Prefer: "bamboo-reasoning=defer",
      ...(!query ? { Accept: `application/json; bamboo-history-limit=${page.limit}` } : {}),
    } : undefined;
    const response = await apiClient.get<HistoryResponse>(query ? `${path}?${query}` : path, {
      cache: "no-store", ...(signal ? { signal } : {}), ...(headers ? { headers } : {}),
    });
    debugLog("[AgentClient]", "history.response", summarizeHistoryResponse(response));
    return response;
  }

  async getHistoryReasoning(sessionId: string, reference: string, signal: AbortSignal): Promise<string> {
    const result = await apiClient.getOnce<{ reference: string; reasoning: string }>(
      `sessions/${encodeURIComponent(sessionId)}/history/reasoning/${encodeURIComponent(reference)}`,
      { signal, cache: "no-store" },
    );
    if (result?.reference !== reference || typeof result.reasoning !== "string" || !result.reasoning.trim()) {
      throw new Error("Invalid history reasoning response");
    }
    return result.reasoning;
  }

  /** Get the strictly projected user/assistant text history for a child preview. */
  async getMessageHistory(
    sessionId: string,
    sinceMessageId?: string,
  ): Promise<MessageHistoryResponse> {
    const params = new URLSearchParams({ projection: "messages" });
    if (sinceMessageId) params.set("since_message_id", sinceMessageId);
    const path = `sessions/${encodeURIComponent(sessionId)}/history?${params.toString()}`;
    const response = await apiClient.get<unknown>(path, { cache: "no-store" });
    return parseMessageHistory(sessionId, response);
  }

  /**
   * Health check
   */
  async healthCheck(): Promise<boolean> {
    try {
      await apiClient.get("health");
      return true;
    } catch {
      return false;
    }
  }
}

// Export singleton instance
export const agentClient = AgentClient.getInstance();
