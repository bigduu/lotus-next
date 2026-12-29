import type { TaskListMsg } from "./todoList";
import type { TokenUsage } from "./tokenBudget";
import type { ProviderModelRef } from "./providerModelRef";
import type { GoldConfig, GoalState, SessionPlacement } from "@services/chat/AgentService";

export type AgentRole = "planner" | "actor";

export type MessageType = "text" | "plan" | "question" | "tool_call" | "tool_result";

export interface PlanMessage {
  goal: string;
  steps: PlanStep[];
  estimated_total_time: string;
  risks: string[];
  prerequisites?: string[];
}

export interface PlanStep {
  step_number: number;
  action: string;
  reason: string;
  tools_needed: string[];
  estimated_time: string;
}

export interface QuestionMessage {
  type: "question";
  question: string;
  context: string;
  severity: "critical" | "major" | "minor";
  options: QuestionOption[];
  default?: string;
  allow_custom?: boolean;
}

export interface QuestionOption {
  label: string;
  value: string;
  description: string;
}

export interface MessageImage {
  id: string;
  // For newly added images (before backend persistence), we keep base64.
  // For persisted sessions, the backend stores attachments by reference; we render via URL.
  base64?: string;
  url?: string;
  // Optional OCR text persisted on the backend (when enabled) for this image.
  // UI can choose whether/how to display this.
  ocrText?: string;
  ocrError?: string;
  name: string;
  size: number;
  type: string;
  width?: number;
  height?: number;
}

export type DisplayPreference = "Default" | "Collapsible" | "Hidden";

export interface ToolExecutionResult {
  tool_name: string;
  result: string;
  display_preference: DisplayPreference;
}

export type ExecutionStatus = "success" | "error" | "warning";

interface BaseMessage {
  /** Visible occurrence in a paged Bamboo transcript, used for rendering only. */
  historyIndex?: number;
  id: string;
  createdAt: string;
  isError?: boolean;
  isAuthError?: boolean;
  isCompressed?: boolean;
  compressedEventId?: string;
}

export interface CompressionEvent {
  id: string;
  createdAt: string;
  messagesCompressed: number;
  segmentsRemoved: number;
}

export interface SystemMessage extends BaseMessage {
  role: "system";
  content: string;
}

export type SessionDelivery = (
  | { kind: "session" | "child"; sessionId: string }
  | { kind: "discussion"; groupTitle?: string; agentName?: string; participation?: "joined" | "message" }
  | { kind: "runtime" }
) & { displayText?: string };

export interface UserMessage extends BaseMessage {
  role: "user";
  content: string;
  images?: MessageImage[];
  threadId?: string;
  inReplyTo?: string;
  correlationId?: string;
  delivery?: SessionDelivery;
  submittedByUser?: true;
}

export interface UserFileReferenceMessage extends BaseMessage {
  role: "user";
  type: "file_reference";
  paths: string[];
  displayText: string;
}

export interface TurnStats {
  completedAt?: string;
  totalTokens?: number;
}

export interface AssistantTextMessage extends BaseMessage {
  role: "assistant";
  type: "text";
  content: string;
  images?: MessageImage[];
  phase?: "commentary" | "final_answer";
  turnStats?: TurnStats;
  deferredReasoning?: { sessionId: string; reference: string };
  model?: string;
  finishReason?: "stop" | "length" | "error";
  tokenUsage?: { promptTokens: number; completionTokens: number };
  latency?: { firstTokenMs: number; totalDurationMs: number };
  metadata?: {
    usage?: {
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
    };
    reasoning?: string;
    should_continue?: boolean;
    continue_reason?: string;
    continuation_count?: number;
    [key: string]: unknown;
  };
}

export interface AssistantToolCallMessage extends BaseMessage {
  role: "assistant";
  type: "tool_call";
  toolCalls: {
    toolCallId: string;
    toolName: string;
    parameters: Record<string, unknown>;
    // Optional live output streamed during tool execution (e.g. Claude Code CLI).
    streamingOutput?: string;
  }[];
  model?: string;
  finishReason?: "tool_calls";
  /** Lifecycle metadata injected by ToolLifecycle events (timing, mutating flag) */
  metadata?: {
    elapsed_ms?: number;
    is_mutating?: boolean;
    summary?: string;
    [key: string]: unknown;
  };
}

export interface AssistantToolResultMessage extends BaseMessage {
  role: "assistant";
  type: "tool_result";
  toolName: string;
  toolCallId: string;
  result: ToolExecutionResult;
  isError: boolean;
  permissionHistory?: {
    requestId: string;
    generation: string;
    operation: string;
    workingDirectory?: string;
    decision?: "allow_once" | "allow_session" | "allow_workspace" | "allow_global" | "deny_once" | "deny_session";
  };
  /** Images returned by the tool (e.g. an MCP screenshot), for inline preview. */
  images?: MessageImage[];
}

export interface WorkflowResultMessage extends BaseMessage {
  role: "assistant";
  type: "workflow_result";
  workflowName: string;
  parameters?: Record<string, unknown> | string | null;
  status?: ExecutionStatus;
  content: string;
}

export interface AssistantTaskListMessage extends BaseMessage {
  role: "assistant";
  type: "task_list";
  taskList: TaskListMsg;
}

export type Message =
  | UserMessage
  | UserFileReferenceMessage
  | AssistantTextMessage
  | AssistantToolCallMessage
  | AssistantToolResultMessage
  | AssistantTaskListMessage
  | WorkflowResultMessage
  | SystemMessage;

export function isDeliveredMessage(message: Message): message is UserMessage & { delivery: SessionDelivery } {
  return message.role === "user" && "delivery" in message && Boolean(message.delivery);
}

/** Keep distinct visible occurrences separate without rewriting Bamboo IDs. */
export const messageOccurrenceKey = (message: Message): string => message.historyIndex === undefined
  ? message.id : `history-${message.historyIndex}:${message.id}`;

export interface ChatHistoryWindow {
  startIndex: number;
  /** Stable Bamboo IDs, before mapping tool calls to transcript rows. */
  messageIds: string[];
  beforeMessageId: string | null;
  /** A confirmed deletion moved visible positions. Wait for a fresh window. */
  invalidated?: true;
}

/** Creation provenance is a display hint, never authority or live assignment state. */
export function hasWorkerOrigin(kind: unknown, parentId: unknown, origin: unknown): boolean {
  return kind === "root" && parentId == null && (origin === "project_manager" || origin === "supervisor");
}

export interface ChatItem {
  id: string;
  localTextChat?: boolean;
  historyWindow?: ChatHistoryWindow;
  // Backend session metadata (V2).
  kind?: "root" | "child";
  parentSessionId?: string | null;
  rootSessionId?: string;
  spawnDepth?: number;
  createdByScheduleId?: string | null;
  isRunning?: boolean;
  updatedAt?: string;
  lastActivityAt?: string;
  messageCount?: number;
  hasAttachments?: boolean;
  lastRunStatus?: string;
  lastRunError?: string;
  /** Active plan mode runtime state mirrored from backend session summary/SSE. */
  planMode?: import("@services/chat/AgentService").SessionPlanModeState | null;
  /**
   * SubAgent profile id for child sessions ("general-purpose", "plan", ...).
   * Mirrored from `session.metadata["subagent_type"]` into the backend
   * SessionIndexEntry; surfaced to the frontend via the lightweight
   * `GET /v1/sessions` API. Always undefined for root sessions and for
   * legacy children created before subagent profiles were introduced.
   */
  subagentType?: string | null;
  workerOrigin?: "supervisor" | "project_manager" | null;
  /**
   * Child lifecycle, mirrored from `session.metadata["lifecycle"]`:
   * `"resident"` for a reusable resident agent (one stable agent reused for
   * successive tasks), else undefined (one-shot). Lets the Sub-agents panel
   * group residents separately from throwaway children.
   */
  lifecycle?: string | null;
  /** For a resident agent, its stable reuse key (e.g. "essayist"). */
  residentName?: string | null;
  /** Total descendants in this root's flattened sub-agent tree. Children report zero. */
  subagentCount?: number;
  /**
   * How many of this session's direct children are executing right now, from
   * `SessionSummary.running_child_count`. A root yields while it waits for its
   * children, so `isRunning` alone can report `false` during that window even
   * though real work is in flight; this count is the server-side truth that
   * closes the gap, and it needs no local observation, so it also covers
   * sessions this client never opened.
   */
  runningChildCount?: number;
  /**
   * What the session is doing right now, from the backend `SessionSummary.activity`.
   * This is the authoritative "still working?" answer: it distinguishes a
   * delegation or background-shell wait (live work, no runner executing) from a
   * finished run, which `isRunning` cannot do on its own. Absent from older
   * backends; callers must fall back to the local derivation in that case.
   */
  activity?: import("@services/chat/AgentService").SessionActivity;
  /**
   * Which machine this session's agent runs on (deployment kind + host),
   * mirrored from the backend `SessionSummary.placement`. Present for every
   * session; local/root sessions carry the backend's own host, remote children
   * carry their deployed node. Lets the header + sub-agents panel show
   * "which machine this runs on".
   */
  placement?: SessionPlacement | null;
  title: string;
  /**
   * Monotonic title version mirrored from the backend `SessionSummary.title_version`.
   * Used by `applyServerTitle` and `applySessionsList` to determine title precedence:
   * the highest `titleVersion` always wins, regardless of `updatedAt`. Optional and
   * defaults to 0 for legacy sessions / locally-constructed `ChatItem`s that pre-date
   * the title state machine (callers of `addChat` need not set this).
   */
  titleVersion?: number;
  category?: string | null;
  categoryRevision?: number;
  categoryUpdatedAt?: string;
  /** Transient visual feedback for a confirmed live title change. */
  titleMotionVersion?: number;
  createdAt: number;
  /** Original server precision for matching an observed session lifetime. */
  createdAtExact?: string;
  pinned?: boolean;
  /** Last server pin observation. Local edits also bump updatedAt, so it cannot order pin receipts. */
  serverPin?: { pinned: boolean; updatedAt: string };
  pinPending?: boolean;
  messages: Message[];
  config: {
    systemPromptId: string;
    baseSystemPrompt: string;
    lastUsedEnhancedPrompt: string | null;
    agentRole?: AgentRole;
    workspacePath?: string;
    /** Authoritative Project identity assigned at creation or via PATCH. */
    projectId?: string | null;
    model?: string;
    model_ref?: ProviderModelRef | null;
    reasoningEffort?: import("@services/chat/AgentService").ReasoningEffort | null;
    /** Compatibility mirror only; never distinguishes Bypass from Auto. */
    bypassPermissions?: boolean;
    /** Single server-owned mode snapshot. Null means missing/unknown typed support. */
    permissionMode?: import("@services/chat/AgentService").SessionPermissionMode | null;
    /** Exact detail/PATCH ETag, held in memory only and never a browser preference. */
    permissionModeEtag?: string;
    /** Canonical Supervisor opt-in read with the permission mode and ETag. */
    supervisorDispatchInheritsPermissionMode?: true;
    goldConfig?: GoldConfig | null;
    goalState?: GoalState | null;
    tokenUsage?: TokenUsage;
    truncationOccurred?: boolean;
    segmentsRemoved?: number;
    compressionEvents?: CompressionEvent[];
    syncCursor?: {
      messageCount: number;
      lastMessageId: string | null;
      hasPendingQuestion: boolean;
      pendingQuestionToolCallId: string | null;
    };
  };
}
