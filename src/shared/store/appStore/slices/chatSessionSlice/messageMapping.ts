import {
  ChatItem,
  Message,
  SystemMessage,
  UserMessage,
  AssistantTextMessage,
  AssistantToolCallMessage,
  AssistantToolResultMessage,
  MessageImage,
  type TurnStats,
} from "@shared/types/chat";
import { hasUserInputEnvelope, sessionDeliveryFromHistory } from "@/lib/chat/sessionDelivery";
import { parseSessionPermissionMode, type HistoryResponse, type SessionSummary } from "@services/chat/AgentService";
import { permissionHistoryFromMetadata } from "@services/chat/permissionDecision";
import { apiClient } from "@services/api";
import { getDefaultSystemPrompts } from "@shared/utils/defaultSystemPrompts";
import i18n from "@shared/i18n/runtime";
import { mapTokenBudgetUsage } from "@shared/types/tokenBudget";

const DEFAULT_SYSTEM_PROMPT = getDefaultSystemPrompts()[0];
export const DEFAULT_SYSTEM_PROMPT_ID = DEFAULT_SYSTEM_PROMPT?.id || "general_assistant";
export const DEFAULT_BASE_SYSTEM_PROMPT = DEFAULT_SYSTEM_PROMPT?.content?.trim() || "";
const FALLBACK_TOOL_NAME = "tool";

const safeRandomId = (): string => {
  try {
    const c = globalThis.crypto;
    if (c?.randomUUID) return c.randomUUID();
  } catch {
    // ignore
  }
  return `id_${Date.now()}_${Math.random().toString(16).slice(2)}`;
};

const parseBambooAttachmentUrl = (
  url: string,
): { sessionId: string; attachmentId: string } | null => {
  const trimmed = url.trim();
  if (!trimmed.startsWith("bamboo-attachment://")) return null;
  const rest = trimmed.slice("bamboo-attachment://".length);
  const [sessionId, attachmentId] = rest.split("/", 2);
  if (!sessionId || !attachmentId) return null;
  return { sessionId, attachmentId };
};

const resolveImageUrlForRender = (rawUrl: string): string => {
  const ref = parseBambooAttachmentUrl(rawUrl);
  if (!ref) return rawUrl;
  return apiClient.resolveUrl(
    `sessions/${encodeURIComponent(ref.sessionId)}/attachments/${encodeURIComponent(ref.attachmentId)}`,
  );
};

export function assistantHistoryText(
  message: Pick<HistoryResponse["messages"][number], "content" | "content_parts">,
): string {
  const scalar = typeof message.content === "string" ? message.content : "";
  if (scalar.trim() || !Array.isArray(message.content_parts)) return scalar;
  const parts = message.content_parts.flatMap((part) =>
    part?.type === "text" && typeof part.text === "string" && part.text.trim() ? [part.text] : [],
  );
  return parts.length ? parts.join("\n\n") : scalar;
}

function mapTurnStats(value: unknown): TurnStats | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { completed_at, total_tokens } = value as { completed_at?: unknown; total_tokens?: unknown };
  const completedAt = typeof completed_at === "string" && Number.isFinite(Date.parse(completed_at))
    ? completed_at : undefined;
  const totalTokens = typeof total_tokens === "number" && Number.isSafeInteger(total_tokens) && total_tokens >= 0
    ? total_tokens : undefined;
  if (completedAt !== undefined || totalTokens !== undefined) return { completedAt, totalTokens };
  return undefined;
}

const normalizeToolName = (name: string | undefined | null): string | undefined => {
  if (typeof name !== "string") return undefined;
  const trimmed = name.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase() === "unknown") return undefined;
  return trimmed;
};

const inferToolNameFromToolContent = (content: string | undefined): string | undefined => {
  const text = (content || "").trim();
  if (!text) return undefined;

  // Example: Tool policy blocked 'conclusion': ...
  const blockedMatch = text.match(/tool policy blocked ['"`]([^'"`]+)['"`]/i);
  if (blockedMatch?.[1]) {
    return normalizeToolName(blockedMatch[1]);
  }

  // JSON payloads may include "tool_name": "xxx"
  try {
    const parsed = JSON.parse(text) as { tool_name?: unknown };
    if (typeof parsed?.tool_name === "string") {
      return normalizeToolName(parsed.tool_name);
    }
  } catch {
    // best effort only
  }

  return undefined;
};

export const sessionSummaryToChatItem = (s: SessionSummary): ChatItem => {
  const createdAtMs = Number.isFinite(Date.parse(s.created_at))
    ? Date.parse(s.created_at)
    : Date.now();

  const tokenUsage = mapTokenBudgetUsage(s.token_usage);
  return {
    id: s.id,
    localTextChat: s.chat_transport === "local-jsonl" || undefined,
    kind: s.kind,
    parentSessionId: s.parent_session_id ?? null,
    rootSessionId: s.root_session_id,
    spawnDepth: s.spawn_depth,
    createdByScheduleId: s.created_by_schedule_id ?? null,
    isRunning: s.is_running,
    updatedAt: s.updated_at,
    lastActivityAt: s.last_activity_at,
    messageCount: s.message_count,
    hasAttachments: s.has_attachments,
    lastRunStatus: s.last_run_status,
    lastRunError: s.last_run_error,
    planMode: s.plan_mode ?? null,
    subagentType: s.subagent_type ?? null,
    workerOrigin: s.worker_origin ?? null,
    lifecycle: s.lifecycle ?? null,
    residentName: s.resident_name ?? null,
    subagentCount: s.subagent_count ?? 0,
    runningChildCount: s.running_child_count ?? 0,
    activity: s.activity,
    placement: s.placement ?? null,
    title: s.title || i18n.t("chat.session.defaultTitle"),
    titleVersion: s.title_version ?? 0,
    category: s.category,
    categoryUpdatedAt: s.category !== undefined ? s.updated_at : undefined,
    createdAt: createdAtMs,
    createdAtExact: s.created_at,
    pinned: s.pinned,
    serverPin: { pinned: s.pinned, updatedAt: s.updated_at },
    messages: [],
    config: {
      systemPromptId: DEFAULT_SYSTEM_PROMPT_ID,
      baseSystemPrompt: DEFAULT_BASE_SYSTEM_PROMPT,
      lastUsedEnhancedPrompt: null,
      workspacePath: s.workspace_path ?? undefined,
      projectId: s.project_id ?? null,
      model: s.model,
      model_ref: s.model_ref ?? null,
      reasoningEffort: s.reasoning_effort ?? null,
      bypassPermissions: s.bypass_permissions ?? false,
      permissionMode: parseSessionPermissionMode(s.permission_mode),
      goldConfig: s.gold_config ?? null,
      tokenUsage,
      truncationOccurred: s.token_usage?.truncation_occurred,
      segmentsRemoved: s.token_usage?.segments_removed,
      compressionEvents: [],
    },
  };
};

/** @internal Exported for testing only. */
export function mapMessageReferences(message: { thread_id?: string; in_reply_to?: string; correlation_id?: string; metadata?: Record<string, unknown> }): Partial<UserMessage> {
  const marker = message.metadata?.session_message
  const metadata = marker && typeof marker === "object" ? marker as Record<string, unknown> : {}
  const bounded = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 128 ? value : undefined
  return {
    threadId: bounded(message.thread_id ?? metadata.thread_id),
    inReplyTo: bounded(message.in_reply_to ?? metadata.in_reply_to),
    correlationId: bounded(message.correlation_id ?? metadata.correlation_id),
  }
}

/** @internal Exported for testing only. */
export const mapHistoryMessagesToUi = (
  sessionId: string,
  history: Array<{
    id: string;
    role: "user" | "assistant" | "tool" | "system";
    content: string;
    phase?: string;
    name?: string;
    tool_name?: string;
    compressed?: boolean;
    compressed_by_event_id?: string;
    content_parts?: Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string; detail?: string } }
    >;
    image_ocr?: Array<{
      image_url: string;
      lines?: Array<{
        text: string;
        left: number;
        top: number;
        width: number;
        height: number;
      }>;
      error?: string | null;
    }>;
    tool_calls?: Array<{
      id: string;
      type: string;
      function: { name: string; arguments: string };
    }>;
    tool_call_id?: string;
    tool_success?: boolean;
    reasoning?: string;
    metadata?: Record<string, unknown>;
    thread_id?: string;
    in_reply_to?: string;
    correlation_id?: string;
    created_at: string;
  }>,
  historyStartIndex?: number,
  reasoningRefs?: Record<number, string>,
): Message[] => {
  const toolNameByCallId = new Map<string, string>();
  // Pre-build a map from tool_call_id -> metadata from tool result messages.
  // This lets us attach lifecycle metadata to the tool_call card during
  // session loading (when the SSE lifecycle events are no longer available).
  const metadataByToolCallId = new Map<string, Record<string, unknown>>();
  for (const msg of history) {
    if (msg.role === "tool" && msg.tool_call_id && msg.metadata) {
      metadataByToolCallId.set(msg.tool_call_id, msg.metadata);
    }
  }
  const out: Message[] = [];
  let historyIndex = (historyStartIndex ?? 0) - 1;
  const append = (message: Message) => {
    if (historyStartIndex !== undefined) message.historyIndex = historyIndex;
    out.push(message);
  };

  for (const msg of history) {
    historyIndex++;
    const createdAt = msg.created_at || new Date().toISOString();

    if (msg.role === "system") {
      const sys: SystemMessage = {
        role: "system",
        id: msg.id,
        createdAt,
        content: msg.content || "",
        isCompressed: Boolean(msg.compressed),
        compressedEventId: msg.compressed_by_event_id,
      };
      append(sys);
      continue;
    }

    if (msg.role === "user") {
      const ocrByUrl = new Map<string, { ocrText?: string; ocrError?: string }>();
      for (const item of msg.image_ocr || []) {
        const url = item.image_url?.trim();
        if (!url) continue;
        const lines = item.lines || [];
        const text = lines.map((l) => (l?.text || "").trim()).filter(Boolean);
        ocrByUrl.set(url, {
          ocrText: text.length ? text.join("\n") : undefined,
          ocrError: item.error ? String(item.error) : undefined,
        });
      }

      const images: MessageImage[] = [];
      for (const part of msg.content_parts || []) {
        if (part.type !== "image_url") continue;
        const rawUrl = part.image_url?.url || "";
        if (!rawUrl) continue;
        const resolved = resolveImageUrlForRender(rawUrl);
        const ref = parseBambooAttachmentUrl(rawUrl);
        const ocr = ocrByUrl.get(rawUrl.trim());
        images.push({
          id: safeRandomId(),
          url: resolved,
          ocrText: ocr?.ocrText,
          ocrError: ocr?.ocrError,
          name: ref ? `attachment-${ref.attachmentId}` : "image",
          size: 0,
          type: "image/*",
        });
      }

      const delivery = sessionDeliveryFromHistory(msg.id, msg.metadata);
      const user: UserMessage = {
        role: "user",
        id: msg.id,
        createdAt,
        content: msg.content || "",
        images: images.length ? images : undefined,
        isCompressed: Boolean(msg.compressed),
        compressedEventId: msg.compressed_by_event_id,
        ...(delivery ? { delivery } : {}),
        ...(hasUserInputEnvelope(msg.id, sessionId, msg.metadata) ? { submittedByUser: true } : {}),
        ...mapMessageReferences(msg),
      };
      append(user);
      continue;
    }

    if (msg.role === "assistant") {
      const reference = reasoningRefs?.[historyIndex];
      const deferred = typeof reference === "string" && reference.startsWith(`${historyIndex}.`)
        && /^\d+\.[a-zA-Z0-9_-]{43}$/.test(reference) && !msg.reasoning
        ? { deferredReasoning: { sessionId, reference } } : {};
      const toolCalls = msg.tool_calls || [];
      if (toolCalls.length > 0) {
        const assistantText = (msg.content || "").trim();
        const hasReasoning = typeof msg.reasoning === "string" && msg.reasoning.trim().length > 0;
        if (assistantText || hasReasoning || deferred.deferredReasoning) {
          const metadata = hasReasoning
            ? { reasoning: msg.reasoning, backendMessageId: msg.id }
            : { backendMessageId: msg.id };
          const asst: AssistantTextMessage = {
            role: "assistant",
            type: "text",
            id: `${msg.id}_text`,
            ...deferred,
            createdAt,
            content: msg.content || "",
            ...(msg.phase === "commentary" ? { phase: msg.phase } : {}),
            metadata,
            isCompressed: Boolean(msg.compressed),
            compressedEventId: msg.compressed_by_event_id,
          };
          append(asst);
        }

        for (const call of toolCalls) {
          if (call.id) {
            toolNameByCallId.set(
              call.id,
              normalizeToolName(call.function?.name) || FALLBACK_TOOL_NAME,
            );
          }
        }
        // Look up lifecycle metadata from the first tool call's result message.
        const firstCallId = toolCalls[0]?.id;
        const lifecycleMetadata = firstCallId ? metadataByToolCallId.get(firstCallId) : undefined;
        const toolCallMsg: AssistantToolCallMessage = {
          role: "assistant",
          type: "tool_call",
          id: msg.id,
          createdAt,
          toolCalls: toolCalls.map((c) => ({
            toolCallId: c.id,
            toolName: normalizeToolName(c.function?.name) || FALLBACK_TOOL_NAME,
            parameters: (() => {
              try {
                return JSON.parse(c.function?.arguments || "{}") as Record<string, unknown>;
              } catch {
                return { raw: c.function?.arguments || "" };
              }
            })(),
            streamingOutput: "",
          })),
          ...(lifecycleMetadata ? { metadata: lifecycleMetadata } : {}),
          isCompressed: Boolean(msg.compressed),
          compressedEventId: msg.compressed_by_event_id,
        };
        append(toolCallMsg);
        continue;
      }

      const images: MessageImage[] = [];
      for (const part of Array.isArray(msg.content_parts) ? msg.content_parts : []) {
        if (part?.type !== "image_url" || typeof part.image_url?.url !== "string") continue;
        const rawUrl = part.image_url.url.trim();
        if (!rawUrl) continue;
        const ref = parseBambooAttachmentUrl(rawUrl);
        images.push({
          id: `${msg.id}-image-${images.length}`,
          url: resolveImageUrlForRender(rawUrl),
          name: ref ? `attachment-${ref.attachmentId}` : "image",
          size: 0,
          type: "image/*",
        });
      }

      // Runtime-authored notices carry identifying metadata (e.g.
      // `runtime_kind: "background_exec_wait"` + `exec_session_id`) that the
      // message renderer needs to present a localized status card instead of
      // the raw English machine text. Pass the backend metadata through
      // alongside the optional reasoning.
      const runtimeMetadata =
        msg.metadata && typeof msg.metadata === "object" && !Array.isArray(msg.metadata)
          ? msg.metadata
          : {};
      const metadata: AssistantTextMessage["metadata"] = {
        ...runtimeMetadata,
        ...(typeof msg.reasoning === "string" && msg.reasoning.trim().length > 0
          ? { reasoning: msg.reasoning }
          : {}),
      };
      const turnStats = msg.phase === "final_answer" ? mapTurnStats(runtimeMetadata.turn_stats) : undefined;
      const asst: AssistantTextMessage = {
        role: "assistant",
        type: "text",
        id: msg.id,
        createdAt,
        content: assistantHistoryText(msg),
        ...deferred,
        ...(images.length ? { images } : {}),
        ...(msg.phase === "final_answer" || msg.phase === "commentary" ? { phase: msg.phase } : {}),
        ...(turnStats ? { turnStats } : {}),
        metadata: Object.keys(metadata).length ? metadata : undefined,
        isCompressed: Boolean(msg.compressed),
        compressedEventId: msg.compressed_by_event_id,
      };
      append(asst);
      continue;
    }

    if (msg.role === "tool") {
      const toolCallId = msg.tool_call_id?.trim() || `orphan-tool-call:${msg.id}`;
      const toolName =
        normalizeToolName(toolNameByCallId.get(toolCallId)) ||
        normalizeToolName(msg.tool_name) ||
        normalizeToolName(msg.name) ||
        inferToolNameFromToolContent(msg.content) ||
        FALLBACK_TOOL_NAME;
      const inferredError =
        msg.tool_success === false ||
        (msg.tool_success == null &&
          typeof msg.content === "string" &&
          msg.content.trimStart().startsWith("Error:"));
      // Images returned by the tool (e.g. an MCP screenshot) arrive in
      // content_parts, same as user-attached images — surface them for preview.
      const toolImages: MessageImage[] = [];
      for (const part of msg.content_parts || []) {
        if (part.type !== "image_url") continue;
        const rawUrl = part.image_url?.url || "";
        if (!rawUrl) continue;
        toolImages.push({
          id: safeRandomId(),
          url: resolveImageUrlForRender(rawUrl),
          name: "screenshot",
          size: 0,
          type: "image/*",
        });
      }
      const permissionHistory = permissionHistoryFromMetadata(sessionId, toolCallId, msg.metadata);
      const toolResult: AssistantToolResultMessage = {
        role: "assistant",
        type: "tool_result",
        id: msg.id,
        createdAt,
        toolName,
        toolCallId,
        result: {
          tool_name: toolName,
          result: msg.content || "",
          display_preference: "Default",
        },
        isError: inferredError,
        ...(permissionHistory ? { permissionHistory } : {}),
        images: toolImages.length ? toolImages : undefined,
        isCompressed: Boolean(msg.compressed),
        compressedEventId: msg.compressed_by_event_id,
      };
      append(toolResult);
      continue;
    }
  }

  // Ensure we always have at least one message-less session - UI can still render.
  // The "sessionId" param is currently unused but kept for future mapping needs.
  void sessionId;
  return out;
};
