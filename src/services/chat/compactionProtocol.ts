// Wire types and readback validation shared by the browser and NSH clients.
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

export const HISTORY_PAGE_SIZE = 5;
export const SOURCE_PAGE_SIZE = 10;

export interface CompactionHistory {
  /** Absent on servers that return a single window with inline excerpts. */
  next_cursor?: string | null;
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

type Events = CompactionHistory["events"];
type Sources = CompactionHistory["sources"];

function validEvents(events: Events) {
  return Array.isArray(events) && events.every(e => string(e?.id) && date(e.created_at) && isCompactionStrategy(e.strategy)
      && (e.projection == null || (count(e.projection.before) && count(e.projection.after))) && quality(e.quality)
      && [e.messages, e.source_tokens, e.summary_tokens, e.latency_ms].every(nonnegativeFinite)
      && [e.first, e.last].every(v => v === null || string(v)) && Array.isArray(e.parts)
      && e.parts.every(p => [p?.key, p?.first, p?.last].every(string) && nonnegativeFinite(p.tokens) && typeof p.reused === "boolean"));
}

function validSources(sources: Sources) {
  return Array.isArray(sources) && sources.every(s => string(s?.id) && string(s.preview) && string(s.event)
      && ["user", "assistant"].includes(s.role) && [s.pinned, s.can_pin, s.truncated].every(v => typeof v === "boolean"));
}

function validPage(rows: { id: string }[], limit: number, next: string | null, previous?: string) {
  return rows.length <= limit && new Set(rows.map(row => row.id)).size === rows.length
    && (next === null || (string(next) && next !== previous && rows.length > 0));
}

type Page = Pick<CompactionHistory, "session_id" | "revision"> & { next_cursor: string | null };

export function readEventPage(value: unknown, id: string, revision: string, cursor: string) {
  const page = value as Page & { events: Events };
  if (page?.session_id !== id || page.revision !== revision || !validEvents(page.events)
    || !validPage(page.events, HISTORY_PAGE_SIZE, page.next_cursor, cursor)) {
    throw new Error("Invalid compaction event page");
  }
  return { rows: page.events, next: page.next_cursor };
}

export function readSourcePage(value: unknown, id: string, revision: string, event: string, cursor?: string) {
  const page = value as Page & { event: string; sources: Sources };
  if (page?.session_id !== id || page.revision !== revision || page.event !== event || !validSources(page.sources)
    || !page.sources.every(row => row.event === event)
    || !validPage(page.sources, SOURCE_PAGE_SIZE, page.next_cursor, cursor)) {
    throw new Error("Invalid compaction source page");
  }
  return { rows: page.sources, next: page.next_cursor };
}

export function readHistory(value: unknown, id: string): CompactionHistory {
  const data = value as CompactionHistory;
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
    && validEvents(data.events) && validSources(data.sources)
    && (data.next_cursor === undefined || (data.sources.length === 0
      && validPage(data.events, HISTORY_PAGE_SIZE, data.next_cursor)))) {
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

export function readSessionCompactionStatus(value: unknown, sessionId: string): SessionCompactionStatus {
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

export function readCompactionReceipt(receipt: SessionCompactionReceipt, sessionId: string): SessionCompactionReceipt {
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
