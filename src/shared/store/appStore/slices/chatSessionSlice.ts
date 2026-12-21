import { uiText } from "@shared/i18n/text"
import { getCompletedAnswerHandoffs, invalidateCompletedAnswerForDeletedMessage, invalidateCompletedAnswers, reconcileCompletedAnswers } from "@/lib/completedAnswerHandoffRegistry";
import { matchesCompletedAnswer } from "@/lib/completedAnswerHandoff";
import { DEFAULT_SUPERVISOR_SESSION_ID } from "@/lib/supervisor";
import type { StateCreator } from "zustand/vanilla";
import { ChatItem, Message } from "@shared/types/chat";
import { messageOccurrenceKey } from "@shared/types/chatMessages";
import {
  AgentClient,
  parseSessionPermissionMode,
  type HistoryPageRequest,
  type HistoryResponse,
  type SessionSummary,
} from "@services/chat/AgentService";
import { ApiError, getBackendStorageScope } from "@services/api";
import { getApiErrorCode } from "@services/api/errors";
import { ConversationClearError, readClearedConversation, requestConversationClear } from "@services/chat/conversationClear";
import { isWorkChildSessionId, readSessionExecutionDetail } from "@services/chat/sessionExecutionCompatibility";
import type { AppState } from "../";
import { providerStore } from "./providerState";
import { tokenBudgetRevision } from "./tokenBudgetSlice";
import { mapTokenBudgetUsage } from "@shared/types/tokenBudget";
import { applyExecutionEvent, applySessionSummaries } from "./executionStateSlice";
import { applyReplayableSessionEventToList, isSessionMetadataEvent } from "./sessionMetadataSlice";
import i18n from "@shared/i18n/runtime";
import { isReasoningEffort } from "@shared/utils/reasoningEffort";
import { resolveAdmittedModelRef } from "@shared/types/providerConfig";
import { debugLog } from "@shared/utils/debugFlags";
import { compareRfc3339Instants } from "@shared/utils/compareRfc3339Instants";
import {
  DEFAULT_BASE_SYSTEM_PROMPT,
  assistantHistoryText,
  mapHistoryMessagesToUi,
  sessionSummaryToChatItem,
} from "./chatSessionSlice/messageMapping";
import {
  REFRESH_CHATS_THROTTLE_MS,
  applySessionsList,
  clearRefreshChatsThrottleWindow,
  consumeTrailingRefreshCallbacks,
  executeLoadSubagentSessions,
  executeForcedRefreshChats,
  executeRefreshChats,
  listAllSessionPages,
  mergeSessionsList,
  refreshChatsState,
  settleTrailingRefreshCallbacks,
} from "./chatSessionSlice/refreshChats";

// Re-export public types + the test-only history mapper so existing import
// paths (`@shared/store/appStore/slices/chatSessionSlice`) keep resolving.
export type {
  ChatSlice,
  DeleteMessageResult,
  DeleteMessageFailureReason,
} from "./chatSessionSlice/types";
export { mapHistoryMessagesToUi } from "./chatSessionSlice/messageMapping";

import type { ChatSlice, ConversationClearState } from "./chatSessionSlice/types";
import type { ManagedSessionSelection } from "@services/supervisorScope/managedSessions";
import { createHistoryRetention } from "./chatSessionSlice/historyRetention";
import { extendHistoryWithDelta, historyMessageId, isEarlierHistoryPage, prependHistoryPage, readHistoryWindow, RECENT_HISTORY_PAGE, retainConfirmedHistory, type HistoryPage } from "./chatSessionSlice/historyWindow";

const agentClient = AgentClient.getInstance();

/**
 * A completed turn is readable only when history ends in a non-tool assistant
 * message. `complete` can arrive on the live agent channel before the final
 * session checkpoint, in which case history commonly still ends in `user`, an
 * assistant tool-call, or a `tool` result.
 */
export const hasTerminalAssistantTail = (
  messages: HistoryResponse["messages"],
): boolean => {
  const tail = messages.findLast((message) => message.role !== "system");
  if (tail?.role !== "assistant" || (tail.tool_calls?.length ?? 0) > 0) return false;
  if (assistantHistoryText(tail).trim()) return true;
  return Array.isArray(tail.content_parts) && tail.content_parts.some((part) =>
    part?.type === "image_url" && typeof part.image_url?.url === "string" && Boolean(part.image_url.url.trim()),
  );
};

// Multi-device reconcile debounce: coalesce a burst of account-feed events for
// the open session (e.g. a turn driven on another device emits several change
// events) into a single history+pending reload.
const reconcileTimers = new Map<string, ReturnType<typeof setTimeout>>();
const RECONCILE_DEBOUNCE_MS = 300;
// Each store/session has one current reader; a settled newer read never revives
// an older snapshot, even when that newer read failed or was abandoned.
const historyReads = new WeakMap<() => AppState, Map<string, object>>();
const managedHistoryBindingFailures = ["conflict", "missing", "unsupported", "forbidden", "authentication", "invalid"];
const isHistoryCursorStale = (error: unknown) =>
  error instanceof ApiError && error.status === 409 && getApiErrorCode(error) === "history_cursor_stale";

export const createChatSlice: StateCreator<AppState, [], [], ChatSlice> = (set, get) => {
  const deferredClears = new Set<string>();
  const replacementRequired = new Set<string>();
  const earlierHistoryReads = new Map<string, object>();
  // Publish clicks immediately, but write them in order per session. A failed
  // toggle must restore the last confirmed value, even after several clicks.
  const pendingPins = new Map<string, {
    birth: string | number;
    saved: Pick<ChatItem, "pinned" | "updatedAt">;
    optimisticAt: string;
    tail: Promise<void>;
  }>();
  const savePin = async (id: string, pinned: boolean) => {
    const chat = get().chats.find((item) => item.id === id);
    if (!chat) return false;
    const birth = chat.createdAtExact ?? chat.createdAt;
    const pending = pendingPins.get(id);
    const queue = pending?.birth === birth ? pending : {
      birth, saved: { pinned: chat.pinned, updatedAt: chat.updatedAt },
      optimisticAt: "", tail: Promise.resolve(),
    };
    const sameSession = (item: ChatItem) => item.id === id && (item.createdAtExact ?? item.createdAt) === birth;
    const optimisticAt = new Date().toISOString();
    if (chat.updatedAt !== queue.optimisticAt) queue.saved.updatedAt = chat.updatedAt;
    queue.optimisticAt = optimisticAt;
    const write = queue.tail.then(async () => {
      if (pendingPins.get(id) !== queue || !get().chats.some(sameSession)) return false;
      await agentClient.patchSession(id, { pinned });
      queue.saved.pinned = pinned;
      if (!queue.saved.updatedAt || Date.parse(queue.saved.updatedAt) < Date.parse(optimisticAt)) {
        queue.saved.updatedAt = optimisticAt;
      }
      return true;
    });
    const tail = write.then(() => undefined, () => undefined);
    queue.tail = tail;
    pendingPins.set(id, queue);
    set((state) => ({
      chats: state.chats.map((item) => item.id === id ? { ...item, pinned, updatedAt: optimisticAt } : item),
    }));

    const latest = () => pendingPins.get(id) === queue && queue.tail === tail && get().chats.some(sameSession);
    try {
      return (await write) && latest();
    } catch (error) {
      if (!latest()) return false;
      set((state) => ({
        chats: state.chats.map((item) => sameSession(item) && item.pinned === pinned
          ? {
              ...item, pinned: queue.saved.pinned,
              updatedAt: item.updatedAt === optimisticAt ? queue.saved.updatedAt : item.updatedAt,
            }
          : item),
      }));
      throw error;
    } finally {
      if (pendingPins.get(id) === queue && queue.tail === tail) pendingPins.delete(id);
    }
  };
  const pendingTitleRenames = new Map<string, {
    baselineTitle: string; title: string; version: number; createdAt: string | number;
  }>();
  const historyPrefixReads = new Map<string, Set<AbortController>>();
  const retention = createHistoryRetention();
  const trimHistory = (state: AppState, currentId = state.currentSessionId) => {
    const handoffs = getCompletedAnswerHandoffs();
    return retention.trim(state, currentId, (id) => Boolean(historyReads.get(get)?.has(id)
      || earlierHistoryReads.has(id) || historyPrefixReads.has(id) || replacementRequired.has(id)
      || handoffs.some((entry) => entry.sessionId === id)));
  };
  const retireHistoryPrefixReads = (sessionId: string) => {
    const reads = historyPrefixReads.get(sessionId);
    historyPrefixReads.delete(sessionId);
    for (const request of reads ?? []) request.abort();
  };
  // Retain the pre-write revision until its clear-feed reconciliation arrives;
  // the account event can be delivered after the HTTP response.
  type ClearTokenFence = { revision: ReturnType<typeof tokenBudgetRevision>; selection: ManagedSessionSelection | undefined };
  const pendingClearRevisions = new Map<string, ClearTokenFence>();
  const acknowledgedClears = new Map<string, AppState["managedHistoryBindings"][string] | undefined>();
  const replacementRevisions = new Map<string, ClearTokenFence>();
  const clearTokenFence = (sessionId: string, selection: ManagedSessionSelection | undefined,
    sameIdentity?: (a: ManagedSessionSelection, b: ManagedSessionSelection) => boolean) =>
    [pendingClearRevisions.get(sessionId), replacementRevisions.get(sessionId)]
      .find((candidate) => candidate && (candidate.selection
        ? selection && sameIdentity?.(candidate.selection, selection) : !selection));
  let navigationRevision = 0;
  let navigationResetRevision = 0;
  const sessionNavigationRevisions = new Map<string, number>();
  const reconcileClear = (sessionId: string, newEvent: boolean) => {
    // An event has no revision. Fence work known at notification time, not
    // newer work created while the replacement read is in flight.
    historyReads.get(get)?.delete(sessionId);
    earlierHistoryReads.delete(sessionId);
    retireHistoryPrefixReads(sessionId);
    if (newEvent) invalidateCompletedAnswers(sessionId);
    const timer = reconcileTimers.get(sessionId);
    if (timer) { clearTimeout(timer); reconcileTimers.delete(sessionId); }
    if (!get().chats.some((chat) => chat.id === sessionId)) return;
    if (newEvent) {
      const pendingRevision = pendingClearRevisions.get(sessionId);
      if (pendingRevision) {
        replacementRevisions.set(sessionId, pendingRevision);
        pendingClearRevisions.delete(sessionId);
      } else if (!replacementRequired.has(sessionId)) replacementRevisions.delete(sessionId);
    }
    replacementRequired.add(sessionId);
    if (get().conversationClears[sessionId]?.busy) { deferredClears.add(sessionId); return; }
    deferredClears.delete(sessionId);
    void get().loadChatHistory(sessionId, { mode: "replace" });
  };
  const clearState = (sessionId: string, value: ConversationClearState) => {
    if (value.busy) retireHistoryPrefixReads(sessionId);
    set((state) => ({ conversationClears: { ...state.conversationClears, [sessionId]: value } }));
    if (!value.busy && deferredClears.delete(sessionId)) reconcileClear(sessionId, false);
  };
  return ({
  chats: [],
  currentSessionId: null,
  latestActiveSessionId: null,
  sessionIndexRevision: 0,
  conversationClears: {},
  managedHistoryBindings: {},

  addChat: async (chatData) => {
    const title = (chatData.title || i18n.t("chat.sidebar.newSession")).trim();
    const basePrompt = chatData.config?.baseSystemPrompt?.trim() || "";
    const providerState = providerStore.getState();
    const providerSnapshot = providerState.providerSnapshot;
    const defaultChat = providerSnapshot?.defaults?.chat;
    const model = chatData.config?.model?.trim() || defaultChat?.model?.trim() || undefined;

    // Resolve model_ref when feature flag is ON
    // Always use provider defaults for new sessions, not the global selectedModelRef.
    // selectedModelRef is session-scoped user selection and should not leak into new sessions.
    let modelRef: { provider: string; model: string } | undefined;
    let providerValue: string | undefined;
    if (providerStore.getState().isProviderModelRefEnabled()) {
      // Prefer caller-provided model_ref (e.g. from EmptyTaskLauncher with explicit config)
      const callerModelRef = chatData.config?.model_ref;
      if (callerModelRef?.provider?.trim() && callerModelRef?.model?.trim()) {
        modelRef = callerModelRef;
        providerValue = callerModelRef.provider;
      } else {
        // Fall back to the authoritative instance-based provider defaults.
        if (defaultChat?.provider?.trim() && defaultChat?.model?.trim()) {
          modelRef = defaultChat;
          providerValue = defaultChat.provider;
        }
      }
    }

    // Send only an explicit caller/Chat-role value. When the Chat role is
    // Auto, omission is meaningful: Bamboo owns provider/model inheritance.
    const reasoningEffort =
      chatData.config?.reasoningEffort ??
      defaultChat?.reasoning_effort;

    const created = await agentClient.createSession({
      title,
      system_prompt: basePrompt || undefined,
      model,
      model_ref: modelRef,
      provider: providerValue,
      reasoning_effort: reasoningEffort || undefined,
      gold_config: chatData.config?.goldConfig ?? undefined,
      // Explicit caller mode wins; when omitted the server stamps its durable
      // permission-policy default. The authoritative mode read back below.
      permission_mode:
        chatData.config?.permissionMode === "default"
          ? "default"
          : chatData.config?.permissionMode === "bypass"
            ? "bypass"
            : chatData.config?.permissionMode === "auto"
              ? "auto"
              : undefined,
    });

    const newChat: ChatItem = {
      ...sessionSummaryToChatItem(created.session),
      title,
      config: {
        ...chatData.config,
        permissionMode: parseSessionPermissionMode(created.session.permission_mode),
        permissionModeEtag: undefined,
        bypassPermissions: created.session.bypass_permissions ?? false,
        model: created.session.model,
        model_ref: created.session.model_ref ?? null,
        reasoningEffort: created.session.reasoning_effort ?? null,
        goldConfig: created.session.gold_config ?? chatData.config?.goldConfig ?? null,
        // If the caller provided a base prompt, keep it; otherwise fall back.
        baseSystemPrompt: basePrompt || DEFAULT_BASE_SYSTEM_PROMPT,
      },
      messages: [],
    };

    set((state) => {
      const chats = [newChat, ...trimHistory(state, newChat.id).filter((c) => c.id !== newChat.id)];
      return {
        ...state,
        chats,
        currentSessionId: newChat.id,
        latestActiveSessionId: newChat.id,
      };
    });

    return newChat.id;
  },

  selectSession: (sessionId) => {
    const prev = get();
    if (prev.currentSessionId === sessionId && prev.latestActiveSessionId === sessionId) {
      return;
    }
    if (prev.currentSessionId && prev.currentSessionId !== sessionId) {
      earlierHistoryReads.delete(prev.currentSessionId);
      retireHistoryPrefixReads(prev.currentSessionId);
    }
    set((state) => ({ currentSessionId: sessionId, latestActiveSessionId: sessionId,
      chats: trimHistory(state, sessionId) }));
  },

  getSessionNavigationRevision: (sessionIds) => {
    if (!sessionIds) return navigationRevision;
    let revision = navigationResetRevision;
    for (const id of sessionIds) revision = Math.max(revision, sessionNavigationRevisions.get(id) ?? 0);
    return revision;
  },
  invalidateSessionNavigation: (sessionId) => {
    navigationRevision += 1;
    const reads = historyReads.get(get);
    if (!sessionId) {
      navigationResetRevision = navigationRevision;
      sessionNavigationRevisions.clear();
      earlierHistoryReads.clear();
      for (const id of historyPrefixReads.keys()) retireHistoryPrefixReads(id);
      reads?.clear(); pendingClearRevisions.clear(); replacementRevisions.clear(); acknowledgedClears.clear();
      return;
    }
    const affected = new Set([sessionId, ...get().chats.filter((chat) => chat.rootSessionId === sessionId).map((chat) => chat.id)]);
    for (const id of affected) {
      sessionNavigationRevisions.set(id, navigationRevision);
      earlierHistoryReads.delete(id);
      retireHistoryPrefixReads(id);
      reads?.delete(id); pendingClearRevisions.delete(id); replacementRevisions.delete(id); acknowledgedClears.delete(id);
    }
  },

  deleteSession: async (sessionId) => {
    const scope = getBackendStorageScope();
    const original = get().chats.find((chat) => chat.id === sessionId);
    const createdAt = original?.createdAtExact ?? original?.createdAt;
    await agentClient.deleteSession(sessionId);
    if (getBackendStorageScope() !== scope) return;
    const current = get().chats.find((chat) => chat.id === sessionId);
    if (current && (current.createdAtExact ?? current.createdAt) !== createdAt) return;
    get().invalidateSessionNavigation(sessionId);

    const removedIds = get().chats
      .filter((chat) => chat.id === sessionId || chat.rootSessionId === sessionId)
      .map((chat) => chat.id);
    get().resetSessionPermissionModes(removedIds);
    for (const id of new Set([sessionId, ...removedIds])) invalidateCompletedAnswers(id);
    set((state) => {
      const toDelete = new Set<string>();
      for (const chat of state.chats) {
        if (chat.id === sessionId) toDelete.add(chat.id);
        if (chat.rootSessionId === sessionId) toDelete.add(chat.id);
      }

      const newChats = state.chats.filter((c) => !toDelete.has(c.id));
      const nextCurrent =
        state.currentSessionId && toDelete.has(state.currentSessionId)
          ? null
          : state.currentSessionId;
      const nextLatest =
        state.latestActiveSessionId && toDelete.has(state.latestActiveSessionId)
          ? (newChats[0]?.id ?? null)
          : state.latestActiveSessionId;

      const managedHistoryBindings = { ...state.managedHistoryBindings };
      for (const id of toDelete) delete managedHistoryBindings[id];
      return {
        ...state,
        managedHistoryBindings,
        chats: newChats,
        currentSessionId: nextCurrent,
        latestActiveSessionId: nextLatest,
      };
    });
  },

  deleteSessions: async (sessionIds) => {
    for (const id of sessionIds) {
      await get().deleteSession(id);
    }
  },

  updateSession: (sessionId, updates, options) => {
    const hasSessionLevelConfigUpdate =
      !!updates.config &&
      (Object.prototype.hasOwnProperty.call(updates.config, "model") ||
        Object.prototype.hasOwnProperty.call(updates.config, "reasoningEffort") ||
        Object.prototype.hasOwnProperty.call(updates.config, "goldConfig"));
    const hasSessionLevelTopLevelUpdate =
      typeof updates.title === "string" || typeof updates.pinned === "boolean";
    const shouldBumpUpdatedAt = hasSessionLevelConfigUpdate || hasSessionLevelTopLevelUpdate;
    const localUpdatedAt = shouldBumpUpdatedAt ? new Date().toISOString() : undefined;

    set((state) => {
      const chats = state.chats.map((chat) =>
        chat.id === sessionId
          ? {
              ...chat,
              ...updates,
              ...(localUpdatedAt ? { updatedAt: localUpdatedAt } : {}),
            }
          : chat,
      );
      return { ...state, chats };
    });

    // Best-effort backend patch for session-level metadata updates.
    const patch: Record<string, unknown> = {};
    if (typeof updates.title === "string") {
      patch.title = updates.title;
    }
    if (typeof updates.pinned === "boolean") {
      patch.pinned = updates.pinned;
    }
    if (updates.config && Object.prototype.hasOwnProperty.call(updates.config, "model")) {
      patch.model = updates.config.model ?? null;
    }
    if (updates.config && Object.prototype.hasOwnProperty.call(updates.config, "model_ref")) {
      if (providerStore.getState().isProviderModelRefEnabled()) {
        patch.model_ref = updates.config.model_ref ?? null;
        if (updates.config.model_ref) {
          patch.provider = updates.config.model_ref.provider;
        }
      }
    }
    if (updates.config && Object.prototype.hasOwnProperty.call(updates.config, "reasoningEffort")) {
      const reasoningEffort = updates.config.reasoningEffort;
      if (reasoningEffort) {
        patch.reasoning_effort = reasoningEffort;
      } else {
        patch.clear_reasoning_effort = true;
      }
    }
    if (updates.config && Object.prototype.hasOwnProperty.call(updates.config, "goldConfig")) {
      patch.gold_config = updates.config.goldConfig ?? {
        enabled: false,
        auto_answer_enabled: false,
        auto_continue_enabled: false,
      };
    }
    // Callers that already persisted these fields via an awaited direct
    // `patchSession` (e.g. the model / reasoning-effort handlers) pass
    // `skipBackendPatch` so we update local state only — otherwise this would
    // fire a redundant second PATCH for the same change.
    if (!options?.skipBackendPatch && Object.keys(patch).length > 0) {
      // NOTE: `patchSession` returns void, so the backend's bumped
      // `title_version` (and any other authoritative server fields) is not
      // available here. The backend emits SSE events (e.g. `session_title_updated`)
      // that `applyServerTitle` reconciles into local state.
      agentClient.patchSession(sessionId, patch).catch((e) => {
        console.warn(`[ChatSlice] Failed to patch session ${sessionId}:`, e);
      });
    }
  },

  changeSessionModel: async (sessionId, model, liveModelSelection = false) => {
    const chat = get().chats.find((item) => item.id === sessionId);
    const { providerSnapshot, providerStatus } = providerStore.getState();
    const nextRef = providerStatus === "ready"
      ? resolveAdmittedModelRef(providerSnapshot, model)
      : undefined;
    if (!nextRef || !chat || chat.isRunning && !liveModelSelection) {
      throw new Error("Cannot change this session's model");
    }

    // /execute prefers the saved session model over its request payload. Wait
    // for this write before updating the picker or admitting the next send.
    await agentClient.patchSession(sessionId, {
      model: nextRef.model,
      provider: nextRef.provider,
      model_ref: nextRef,
    });
    const committedAt = new Date().toISOString();
    set((state) => ({
      ...state,
      chats: state.chats.map((item) =>
        item.id === sessionId
          ? {
              ...item,
              updatedAt: committedAt,
              config: { ...item.config, model: nextRef.model, model_ref: nextRef },
            }
          : item,
      ),
    }));
  },

  changeSessionReasoningEffort: async (sessionId, reasoningEffort) => {
    // Auto is represented by clearing the session override. Concrete values,
    // including `none`, remain durable and outrank provider/model defaults.
    let writeError: unknown;
    let writeFailed = false;
    try {
      await agentClient.patchSession(
        sessionId,
        reasoningEffort
          ? { reasoning_effort: reasoningEffort }
          : { clear_reasoning_effort: true },
      );
    } catch (error) { writeError = error; writeFailed = true; }
    const { session } = await (isWorkChildSessionId(sessionId)
      ? readSessionExecutionDetail(sessionId)
      : agentClient.getSession(sessionId));
    if (session.id !== sessionId || session.reasoning_effort != null && !isReasoningEffort(session.reasoning_effort)) {
      throw new Error(uiText("the_server_did_not_return_a_valid_standard_reasoning_le_6ca8bf7b"));
    }
    // The canonical producer omits this field when no override is persisted.
    const actualEffort = session.reasoning_effort ?? null;
    const committedAt = new Date().toISOString();
    set((state) => ({
      ...state,
      chats: state.chats.map((chat) =>
        chat.id === sessionId
          ? {
              ...chat,
              updatedAt: committedAt,
              config: { ...chat.config, reasoningEffort: actualEffort },
            }
          : chat,
      ),
    }));
    if (actualEffort !== reasoningEffort) {
      if (writeFailed) throw writeError;
      throw new Error(uiText("the_saved_standard_reasoning_level_differs_from_the_sel_f56da729"));
    }
  },

  persistSessionTitle: async (sessionId, title) => {
    const previous = get().chats.find((chat) => chat.id === sessionId);
    if (!previous) return;
    const version = previous.titleVersion ?? 0;
    const createdAt = previous.createdAtExact ?? previous.createdAt;
    const pending = pendingTitleRenames.get(sessionId);
    const baselineTitle = pending?.version === version && pending.createdAt === createdAt
      && pending.title === previous.title ? pending.baselineTitle : previous.title;
    const rename = { baselineTitle, title, version, createdAt };
    pendingTitleRenames.set(sessionId, rename);
    set((state) => ({
      ...state,
      chats: state.chats.map((chat) =>
        chat.id === sessionId
          ? { ...chat, title, titleMotionVersion: undefined, updatedAt: new Date().toISOString() }
          : chat,
      ),
    }));

    try {
      await agentClient.patchSession(sessionId, { title });
      // NOTE: `patchSession` returns void, so we cannot read the new
      // `title_version` from the PATCH response. The backend emits a
      // `session_title_updated` SSE event after the PATCH bumps the version,
      // and `applyServerTitle` will reconcile `titleVersion` locally there.
    } catch (e) {
      if (pendingTitleRenames.get(sessionId) === rename) {
        set((state) => ({
          ...state,
          chats: state.chats.map((chat) =>
            chat.id === sessionId && chat.title === title && (chat.titleVersion ?? 0) === version
              && (chat.createdAtExact ?? chat.createdAt) === createdAt ? { ...chat, title: baselineTitle } : chat,
          ),
        }));
      }
      console.warn(`[ChatSlice] persistSessionTitle failed for ${sessionId}:`, e);
      throw e;
    } finally {
      if (pendingTitleRenames.get(sessionId) === rename) pendingTitleRenames.delete(sessionId);
    }
  },

  applyServerCategory: (event) => set((state) => {
    if (event.type !== "session_category_updated") return state;
    const chats = state.chats.slice();
    applyReplayableSessionEventToList({ ...event, type: "session_category_updated" }, chats);
    return chats.some((chat, index) => chat !== state.chats[index]) ? { chats } : state;
  }),

  applyServerTitle: (sessionId, title, titleVersion, animate) =>
    set((state) => {
      const existing = state.chats.find((c) => c.id === sessionId);
      if (!existing) return state;
      if (!Number.isSafeInteger(titleVersion) || titleVersion <= (existing.titleVersion ?? 0)) return state;
      const titleMotionVersion = animate && state.currentSessionId === sessionId && title !== existing.title
        ? titleVersion : undefined;
      return {
        ...state,
        chats: state.chats.map((chat) =>
          chat.id === sessionId
            ? { ...chat, title, titleVersion, titleMotionVersion, updatedAt: new Date().toISOString() }
            : chat,
        ),
      };
    }),

  applyServerPinned: (sessionId, pinned, updatedAt) =>
    set((state) => {
      const existing = state.chats.find((c) => c.id === sessionId);
      if (!existing) return state;
      // Suppress stale replays: if the local copy is newer than the incoming
      // event, ignore. (`pinned` has no version field; we use `updatedAt`.)
      const incoming = Date.parse(updatedAt);
      const local = existing.updatedAt ? Date.parse(existing.updatedAt) : NaN;
      if (Number.isFinite(incoming) && Number.isFinite(local) && incoming < local) {
        return state;
      }
      const pending = pendingPins.get(sessionId);
      if (pending && pending.birth === (existing.createdAtExact ?? existing.createdAt)) {
        // A previous click can be confirmed while the next write is queued.
        if (!pending.saved.updatedAt || !(incoming < Date.parse(pending.saved.updatedAt))) {
          pending.saved = { pinned, updatedAt };
        }
        return state;
      }
      // Idempotent — skip the re-render if nothing actually changed.
      if (existing.pinned === pinned) return state;
      return {
        ...state,
        chats: state.chats.map((chat) =>
          chat.id === sessionId ? { ...chat, pinned, updatedAt } : chat,
        ),
      };
    }),

  pinSession: (sessionId) => savePin(sessionId, true),
  unpinSession: (sessionId) => savePin(sessionId, false),

  setMessages: (sessionId, messages) => {
    const chat = get().chats.find((c) => c.id === sessionId);
    if (chat) {
      get().updateSession(sessionId, { messages });
    }
  },

  addMessage: async (sessionId, message) => {
    const chat = get().chats.find((c) => c.id === sessionId);
    if (!chat) return;
    const updatedMessages = [...chat.messages, message];
    get().updateSession(sessionId, { messages: updatedMessages });
  },

  updateMessage: (sessionId, messageId, updates) => {
    const chat = get().chats.find((c) => c.id === sessionId);
    if (!chat) return;

    const updatedMessages = chat.messages.map((msg) => {
      if (msg.id !== messageId) return msg;
      const updatedMsg = { ...msg } as Record<string, unknown>;
      Object.keys(updates).forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(updatedMsg, key)) {
          updatedMsg[key] = (updates as Record<string, unknown>)[key];
        }
      });
      return updatedMsg as unknown as Message;
    });

    get().updateSession(sessionId, { messages: updatedMessages });
  },

  invalidateHistoryAfterCheckpoint: (sessionId, messageId) => {
    const chat = get().chats.find((item) => item.id === sessionId);
    if (!chat) return;
    historyReads.get(get)?.delete(sessionId);
    earlierHistoryReads.delete(sessionId);
    retireHistoryPrefixReads(sessionId);
    // A shorter snapshot must win even when a feed read supersedes the
    // immediate reload, or the first read fails and a later one succeeds.
    replacementRequired.add(sessionId);
    const retained = chat.messages.findIndex((message) => historyMessageId(message) === messageId);
    invalidateCompletedAnswers(sessionId, { messages: chat.messages, targetId: chat.messages[retained]?.id ?? null });
    get().updateSession(sessionId, {
      historyWindow: chat.historyWindow && { ...chat.historyWindow, invalidated: true },
      messages: retained < 0 ? chat.messages : chat.messages.slice(0, retained + 1),
    }, { skipBackendPatch: true });
  },

  invalidateHistoryAfterMessageDelete: (sessionId, messageId) => {
    const chat = get().chats.find((item) => item.id === sessionId);
    if (!chat) return;
    // The deletion has been acknowledged. Even an unpaged transcript must
    // retire the deleted text and old reads before a slow or failed reload.
    historyReads.get(get)?.delete(sessionId);
    earlierHistoryReads.delete(sessionId);
    retireHistoryPrefixReads(sessionId);
    get().updateSession(sessionId, {
      historyWindow: chat.historyWindow && { ...chat.historyWindow, invalidated: true },
      messages: chat.messages.filter((message) => historyMessageId(message) !== messageId),
    }, { skipBackendPatch: true });
  },

  deleteMessage: async (sessionId, messageId) => {
    const chat = get().chats.find((c) => c.id === sessionId);
    if (!chat) {
      return {
        success: false,
        sessionId,
        messageId,
        reason: "session_not_found",
      };
    }
    if (!chat.messages.some((msg) => msg.id === messageId)) {
      return {
        success: false,
        sessionId,
        messageId,
        reason: "message_not_found",
      };
    }

    try {
      await agentClient.deleteSessionMessage(sessionId, messageId);
    } catch (e) {
      console.warn(
        `[ChatSlice] Failed to delete message ${messageId} from session ${sessionId}:`,
        e,
      );

      if (e instanceof ApiError) {
        if (e.status === 404) {
          return {
            success: false,
            sessionId,
            messageId,
            reason: "backend_not_found",
            statusCode: e.status,
            errorMessage: e.message,
          };
        }
        if (e.status === 409) {
          return {
            success: false,
            sessionId,
            messageId,
            reason: "session_running",
            statusCode: e.status,
            errorMessage: e.message,
          };
        }
        return {
          success: false,
          sessionId,
          messageId,
          reason: "backend_error",
          statusCode: e.status,
          errorMessage: e.message,
        };
      }

      return {
        success: false,
        sessionId,
        messageId,
        reason: "backend_error",
        errorMessage: e instanceof Error ? e.message : undefined,
      };
    }

    invalidateCompletedAnswerForDeletedMessage(sessionId, messageId);
    const current = get().chats.find((item) => item.id === sessionId);
    if (current?.historyWindow) get().invalidateHistoryAfterMessageDelete(sessionId, messageId);
    else if (current) get().updateSession(sessionId, {
      messages: current.messages.filter((message) => message.id !== messageId),
    }, { skipBackendPatch: true });

    return {
      success: true,
      sessionId,
      messageId,
    };
  },

  refreshChats: async () => {
    // If a request is already in flight, wait for it
    if (refreshChatsState.inFlight) {
      return refreshChatsState.inFlight;
    }

    // If we're within the throttle window, queue a trailing call
    if (refreshChatsState.timer) {
      if (!refreshChatsState.trailingPromise) {
        refreshChatsState.trailingPromise = new Promise<void>((resolve, reject) => {
          refreshChatsState.trailingResolve = resolve;
          refreshChatsState.trailingReject = reject;
        });
      }
      return refreshChatsState.trailingPromise;
    }

    // Start throttle window. The timer callback is responsible for flushing
    // any trailing call that arrives while this window is active.
    refreshChatsState.timer = setTimeout(() => {
      refreshChatsState.timer = null;

      if (refreshChatsState.trailingPromise) {
        const callbacks = consumeTrailingRefreshCallbacks();
        settleTrailingRefreshCallbacks(executeRefreshChats(set, get), callbacks);
      }
    }, REFRESH_CHATS_THROTTLE_MS);

    // Execute immediately
    return executeRefreshChats(set, get);
  },

  refreshChatsNow: async () => {
    const trailingCallbacks = clearRefreshChatsThrottleWindow();
    debugLog("[ChatSlice]", "refreshChatsNow.start", {
      hadTrailingCallbacks: Boolean(trailingCallbacks),
      hasInflight: Boolean(refreshChatsState.inFlight),
    });
    const refreshPromise = refreshChatsState.inFlight
      ? executeForcedRefreshChats(set, get)
      : executeRefreshChats(set, get);
    settleTrailingRefreshCallbacks(refreshPromise, trailingCallbacks);
    return refreshPromise;
  },

  loadChats: async (preferredSessionId, providerReady) => {
    debugLog("[ChatSlice]", "loadChats.start", {});
    // First send admits a draft with its current model and workspace. Creating
    // a Root during bootstrap can persist a missing model before setup finishes.
    const query = { kind: "root" } as const;
    const initialRevision = get().sessionIndexRevision;
    let sessions: SessionSummary[];
    try {
      sessions = await listAllSessionPages(query);
    } finally {
      await providerReady;
    }
    if (providerReady && get().sessionIndexRevision !== initialRevision) {
      // A feed refresh applied newer membership while defaults were loading.
      sessions = await listAllSessionPages(query);
    }

    const chats = sessions.map(sessionSummaryToChatItem);
    const currentSessionId = sessions.find((session) => session.id === preferredSessionId)?.id
      ?? sessions.find((session) => session.id !== DEFAULT_SUPERVISOR_SESSION_ID
        || session.message_count > 0 || session.is_running)?.id ?? null;
    debugLog("[ChatSlice]", "loadChats.listResolved", {
      count: sessions.length,
      currentSessionId,
    });

    // Reconcile executionBySession against every summary.
    let executionBySession = applySessionSummaries(get().executionBySession, sessions);

    // Replay active running sessions so the UI reflects live state immediately
    // after boot (removes the need for OPTIMISTIC_RACE_WINDOW_MS).
    try {
      const running = await agentClient.getRunningSessions();
      debugLog("[ChatSlice]", "loadChats.runningSnapshot", {
        count: running.sessions.length,
      });
      if (running.sessions.length > 0) {
        // Partition criticalEvents into metadata vs execution before replay.
        // Metadata events (title/pinned) flow through `applyReplayableSessionEvent`
        // so live SSE and boot replay share the same precedence rules; the
        // execution reducer never sees them.
        const partitioned = running.sessions.map((s) => {
          const executionOnly = [];
          for (const event of s.last_critical_events) {
            if (isSessionMetadataEvent(event)) {
              // Bake replay metadata into the local `chats` snapshot before
              // the single trailing `set`. Applying against the store here
              // would be overwritten by that `set` because `chats` was built
              // from the baseline before replay events arrived.
              applyReplayableSessionEventToList(event, chats);
              continue;
            }
            executionOnly.push(event);
          }
          return {
            sessionId: s.session_id,
            runId: s.run_id,
            criticalEvents: executionOnly,
          };
        });

        executionBySession = applyExecutionEvent(
          executionBySession,
          {
            type: "applyRunningSnapshot",
            sessions: partitioned,
          },
          () => new Date().toISOString(),
        );
      }
    } catch (error) {
      debugLog("[ChatSlice]", "loadChats.runningSnapshot.error", { error });
      // Non-fatal: if the backend doesn't support /runs/active yet,
      // fall back to the summary-based reconciliation above.
    }

    get().resetSessionPermissionModes();
    set({
      chats,
      latestActiveSessionId: currentSessionId,
      currentSessionId,
      executionBySession,
    });

    debugLog("[ChatSlice]", "loadChats.applied", {
      currentSessionId,
      chatCount: chats.length,
      executionSessionCount: Object.keys(executionBySession || {}).length,
    });

    if (currentSessionId) {
      // Lazy load history for the initial session.
      debugLog("[ChatSlice]", "loadChats.loadInitialHistory", { currentSessionId });
      await get().loadChatHistory(currentSessionId);
    }
  },

  loadSubagentSessions: (sessionId, options) =>
    executeLoadSubagentSessions(sessionId, set, get, options),

  restoreSession: async (sessionId) => {
    const existing = get().chats.find((chat) => chat.id === sessionId);
    if (existing) {
      await get().loadSubagentSessions(sessionId);
      return true;
    }

    try {
      const detail = await agentClient.getSession(sessionId);
      if (detail.session.kind === "root") {
        applySessionsList([detail.session], set, { kind: "upsert" });
        await get().loadSubagentSessions(detail.session.id, { force: true });
      } else {
        // Re-read the root so `subagent_count` is authoritative even when the
        // root page raced with creation/deletion of this persisted child.
        const rootDetail = await agentClient.getSession(detail.session.root_session_id);
        if (rootDetail.session.kind !== "root") return false;
        applySessionsList([rootDetail.session], set, { kind: "upsert" });
        await get().loadSubagentSessions(rootDetail.session.id, { force: true });
      }
      return get().chats.some((chat) => chat.id === sessionId);
    } catch (error) {
      debugLog("[ChatSlice]", "restoreSession.error", { sessionId, error });
      return false;
    }
  },

  stageSessionForNavigation: async (target) => {
    try {
      const root = target.kind === "root" ? target : (await agentClient.getSession(target.root_session_id)).session;
      if (root.kind !== "root" || root.id !== target.root_session_id) return null;
      const children = (root.subagent_count ?? 0) > 0
        ? await listAllSessionPages({ kind: "child", root_session_id: root.id }) : [];
      if (target.kind === "child") {
        const listed = children.find((item) => item.id === target.id);
        if (!listed || listed.created_at !== target.created_at || listed.kind !== target.kind
          || listed.root_session_id !== target.root_session_id || (listed.parent_session_id ?? null) !== (target.parent_session_id ?? null)
          || (listed.project_id ?? null) !== (target.project_id ?? null)) return null;
      }
      return [root, ...children.map((item) => item.id === target.id ? target : item)];
    } catch (error) {
      debugLog("[ChatSlice]", "stageSessionForNavigation.error", { sessionId: target.id, error });
      return null;
    }
  },

  dismissConversationClear: (sessionId) => {
    const state = get().conversationClears[sessionId];
    if (state?.busy || state?.error === "unknown" || state?.error === "readback_failed") return;
    set((current) => {
      const { [sessionId]: _, ...rest } = current.conversationClears;
      return { conversationClears: rest };
    });
  },

  refreshConversationClear: async (sessionId) => {
    const prior = get().conversationClears[sessionId];
    if (prior?.busy) return;
    // Explicit GET-only refresh after a refusal; it cannot turn a refusal into
    // a successful mutation. Keep the typed error visible.
    try {
      const read = get().loadChatHistory(sessionId, { mode: "replace", throwOnError: true });
      clearState(sessionId, { ...prior, busy: true });
      await read;
      await get().refreshChatsNow();
      clearState(sessionId, { ...prior, busy: false, refreshFailed: false });
    } catch (error) {
      clearState(sessionId, { ...prior, busy: false, refreshFailed: true });
      throw error;
    }
  },

  clearConversation: async (sessionId) => {
    const prior = get().conversationClears[sessionId];
    if (prior?.busy) return;
    // C1 has no idempotent operation receipt. An uncertain write stays locked
    // across dialog reopen; only explicit read-only verification is available.
    if (prior?.error === "unknown" || prior?.error === "readback_failed") {
      throw new ConversationClearError(prior.error);
    }
    const bindingAtStart = get().managedHistoryBindings[sessionId];
    const tokenRevisionAtStart = tokenBudgetRevision(get, sessionId);
    acknowledgedClears.delete(sessionId);
    pendingClearRevisions.set(sessionId, { revision: tokenRevisionAtStart, selection: bindingAtStart?.selection });
    clearState(sessionId, { busy: true });
    historyReads.get(get)?.delete(sessionId);
    earlierHistoryReads.delete(sessionId);
    try {
      await requestConversationClear(sessionId, agentClient);
      // The original C1 write is ID-only; if the view binding changed during
      // the request, do not confirm its outcome with a different read path.
      if (get().managedHistoryBindings[sessionId] !== bindingAtStart) throw new ConversationClearError("unknown");
      acknowledgedClears.set(sessionId, bindingAtStart);
      // Verification alone applies the canonical fields; never optimistically
      // erase messages after POST, and never route through best-effort history.
      await get().verifyConversationClear(sessionId, { tokenRevision: tokenRevisionAtStart });
    } catch (cause) {
      const error = cause instanceof ConversationClearError ? cause : new ConversationClearError("unknown", { cause });
      if (error.reason !== "readback_failed") acknowledgedClears.delete(sessionId);
      if (error.reason !== "unknown" && error.reason !== "readback_failed") pendingClearRevisions.delete(sessionId);
      clearState(sessionId, { busy: false, error: error.reason });
      throw error;
    }
  },

  verifyConversationClear: async (sessionId, options) => {
    const prior = get().conversationClears[sessionId];
    const reads = historyReads.get(get) ?? new Map<string, object>();
    historyReads.set(get, reads);
    const request = {};
    reads.set(sessionId, request);
    const binding = get().managedHistoryBindings[sessionId];
    const readbackFence = binding ? undefined : clearTokenFence(sessionId, undefined);
    let tokenRevision = options?.tokenRevision ?? readbackFence?.revision ?? tokenBudgetRevision(get, sessionId);
    const current = () => reads.get(sessionId) === request && get().managedHistoryBindings[sessionId] === binding;
    clearState(sessionId, { ...prior, busy: true });
    try {
      let history: HistoryResponse;
      let session: Awaited<ReturnType<typeof readClearedConversation>>["session"] | undefined;
      let verifiedSelection = binding?.selection;
      let sameSelectionIdentity: typeof import("@services/supervisorScope/managedSessions").sameManagedSelectionIdentity | undefined;
      if (binding) {
        if (binding.status !== "active") throw new ConversationClearError("readback_failed");
        const managed = await import("@services/supervisorScope/managedSessions");
        sameSelectionIdentity = managed.sameManagedSelectionIdentity;
        const fence = clearTokenFence(sessionId, binding.selection, sameSelectionIdentity);
        tokenRevision = options?.tokenRevision ?? fence?.revision ?? tokenRevision;
        const result = await managed.readBoundHistoryRefreshingMetadata(binding.selection, current, { clearReadback: true });
        history = result.history;
        verifiedSelection = result.selection;
        const evidence = history.bound_clear_evidence;
        if (history.session_id !== sessionId || history.is_delta !== false || history.truncated !== false
          || history.bound_token_usage !== null || !Array.isArray(history.messages)
          || !evidence || !Number.isSafeInteger(evidence.full_message_count) || evidence.full_message_count < 0
          || evidence.full_message_count !== history.messages.length || history.messages.length > 1
          || history.messages.some((message) => message.role !== "system") || evidence.execution_active !== false
          || evidence.has_pending_question !== false || evidence.has_pending_approval !== false) {
          throw new ConversationClearError("readback_failed");
        }
      } else {
        ({ history, session } = await readClearedConversation(sessionId, agentClient));
      }
      if (!current()) throw new ConversationClearError("readback_failed");
      const chat = get().chats.find((item) => item.id === sessionId);
      if (!chat) throw new ConversationClearError("readback_failed");
      const latest = get();
      const latestTokenRevision = tokenBudgetRevision(get, sessionId);
      const newerUsage = latestTokenRevision.usage !== tokenRevision.usage;
      const newerTruncation = latestTokenRevision.truncation !== tokenRevision.truncation;
      const update: Partial<ChatItem> = {
        messages: mapHistoryMessagesToUi(sessionId, history.messages),
        historyWindow: undefined,
        messageCount: history.messages.length,
        ...(session ? { hasAttachments: session.has_attachments } : {}),
        config: { ...chat.config, tokenUsage: newerUsage ? latest.tokenUsages[sessionId] : undefined,
          truncationOccurred: newerTruncation ? latest.truncationOccurred[sessionId] : undefined,
          segmentsRemoved: newerTruncation ? latest.segmentsRemoved[sessionId] : undefined,
          // C1 does not clear compression events. Preserve their readback.
          compressionEvents: (history.compression_events ?? []).map((event) => ({
            id: event.id, createdAt: event.created_at, messagesCompressed: event.messages_compressed, segmentsRemoved: event.segments_removed,
          })),
          syncCursor: { messageCount: history.messages.length, lastMessageId: history.messages.at(-1)?.id ?? null,
            hasPendingQuestion: false, pendingQuestionToolCallId: null },
        },
      };
      if (binding && verifiedSelection) {
        let applied = false;
        set((state) => {
          if (!current()) return state;
          const target = state.chats.find((item) => item.id === sessionId);
          if (!target) return state;
          applied = true;
          return { ...state,
            chats: state.chats.map((item) => item.id === sessionId ? { ...item, ...update } : item),
            managedHistoryBindings: { ...state.managedHistoryBindings,
              [sessionId]: { selection: verifiedSelection!, status: "active" as const } },
          };
        });
        if (!applied) throw new ConversationClearError("readback_failed");
      } else {
        get().updateSession(sessionId, update, { skipBackendPatch: true });
      }
      invalidateCompletedAnswers(sessionId);
      if (tokenBudgetRevision(get, sessionId).usage === tokenRevision.usage) get().clearTokenUsageValue(sessionId, { fromSnapshot: true });
      if (tokenBudgetRevision(get, sessionId).truncation === tokenRevision.truncation) get().clearTruncationInfo(sessionId, { fromSnapshot: true });
      const acknowledgedBinding = acknowledgedClears.get(sessionId);
      const sameAcknowledgedTarget = acknowledgedBinding === binding || Boolean(binding && acknowledgedBinding
        && binding.status === "active" && acknowledgedBinding.status === "active"
        && sameSelectionIdentity?.(acknowledgedBinding.selection, binding.selection));
      const acknowledged = prior?.error !== "unknown" && acknowledgedClears.has(sessionId) && sameAcknowledgedTarget;
      if (acknowledged) acknowledgedClears.delete(sessionId);
      clearState(sessionId, acknowledged
        ? { busy: false, confirmed: true }
        : { busy: false, error: "unknown", readbackConfirmed: true });
    } catch (cause) {
      if (binding && current() && cause instanceof ApiError && cause.status === 409) {
        set((state) => state.managedHistoryBindings[sessionId] !== binding ? state : {
          managedHistoryBindings: { ...state.managedHistoryBindings, [sessionId]: { ...binding, status: "stale" } },
        });
      }
      clearState(sessionId, { busy: false, error: prior?.error === "unknown" ? "unknown" : "readback_failed",
        refreshFailed: prior?.error === "unknown" || prior?.error === "readback_failed" });
      if (cause instanceof ConversationClearError) throw cause;
      throw new ConversationClearError("readback_failed", { cause });
    } finally {
      if (reads.get(sessionId) === request) reads.delete(sessionId);
    }
  },

  reconcileClearedConversation: (sessionId) => reconcileClear(sessionId, true),

  readHistoryPrefix: async (sessionId, window, isOriginCurrent, originSignal, selection) => {
    const initial = get();
    const chat = initial.chats.find((item) => item.id === sessionId);
    const binding = initial.managedHistoryBindings[sessionId];
    const clear = initial.conversationClears[sessionId];
    const isCurrent = () => {
      const state = get();
      const target = state.chats.find((item) => item.id === sessionId);
      return isOriginCurrent() && state.currentSessionId === sessionId && target && !target.historyWindow?.invalidated
        && target.createdAt === chat?.createdAt && target.createdAtExact === chat?.createdAtExact
        && state.managedHistoryBindings[sessionId] === binding && state.conversationClears[sessionId] === clear
        && !replacementRequired.has(sessionId);
    };
    const changed = () => new DOMException("Earlier history changed before it could be read", "AbortError");
    if (!chat || chat.historyWindow !== window || !isCurrent() || originSignal?.aborted || binding?.status === "stale"
      || clear?.busy || clear?.error === "unknown" || clear?.error === "readback_failed") throw changed();

    const request = new AbortController();
    const reads = historyPrefixReads.get(sessionId) ?? new Set<AbortController>();
    reads.add(request);
    historyPrefixReads.set(sessionId, reads);
    const cancel = () => request.abort();
    originSignal?.addEventListener("abort", cancel, { once: true });
    const { signal } = request;
    const assertCurrent = () => { if (signal.aborted || !isCurrent()) throw changed(); };
    try {
      let readPage = (page: HistoryPageRequest) => agentClient.getHistory(sessionId, undefined, signal, page);
      if (binding) {
        const { managedSessionsClient } = await import("@services/supervisorScope/managedSessions");
        readPage = (page) => managedSessionsClient.readBoundHistory(binding.selection, { page, signal });
      }
      // Keep separate page buffers so long transcripts are joined only once,
      // outside the on-screen history store.
      const pages: Message[][] = [];
      let start = window.startIndex;
      let cursor = window.beforeMessageId;
      let remaining = selection?.limit ?? Infinity;
      while (cursor && remaining > 0) {
        assertCurrent();
        const response = await readPage({ ...RECENT_HISTORY_PAGE, before_message_id: cursor });
        assertCurrent();
        if (response.session_id !== sessionId) throw new Error("History session mismatch");
        const earlier = readHistoryWindow(sessionId, response);
        if (!earlier || !isEarlierHistoryPage(earlier.window, start)) throw changed();
        const messages = selection ? earlier.messages.filter(selection.include).slice(-remaining) : earlier.messages;
        if (messages.length) pages.push(messages);
        remaining -= messages.length;
        start = earlier.window.startIndex;
        cursor = earlier.window.beforeMessageId;
      }
      return pages.reverse().flat();
    } finally {
      originSignal?.removeEventListener("abort", cancel);
      reads.delete(request);
      if (reads.size === 0 && historyPrefixReads.get(sessionId) === reads) historyPrefixReads.delete(sessionId);
    }
  },

  loadEarlierChatHistory: async (sessionId, signal, beforePrepend) => {
    const initial = get();
    const chat = initial.chats.find((item) => item.id === sessionId);
    const cursor = chat?.historyWindow?.beforeMessageId;
    const binding = initial.managedHistoryBindings[sessionId];
    if (initial.currentSessionId !== sessionId || !chat || !cursor || chat.historyWindow?.invalidated || binding?.status === "stale"
      || initial.conversationClears[sessionId]?.busy || replacementRequired.has(sessionId)
      || signal.aborted || earlierHistoryReads.has(sessionId)) return;
    const request = {};
    earlierHistoryReads.set(sessionId, request);
    const currentChat = () => {
      const state = get();
      if (signal.aborted || earlierHistoryReads.get(sessionId) !== request || state.currentSessionId !== sessionId
        || state.managedHistoryBindings[sessionId] !== binding || state.conversationClears[sessionId]?.busy
        || replacementRequired.has(sessionId)) return undefined;
      return state.chats.find((item) => item.id === sessionId && item.createdAt === chat.createdAt
        && item.createdAtExact === chat.createdAtExact && !item.historyWindow?.invalidated && item.historyWindow?.beforeMessageId === cursor);
    };
    const reloadRecent = () => get().loadChatHistory(sessionId, {
      resetHistoryWindow: true, throwOnError: true, signal, canApply: () => Boolean(currentChat()),
    });
    let managedModule: typeof import("@services/supervisorScope/managedSessions") | undefined;
    try {
      const page = { ...RECENT_HISTORY_PAGE, before_message_id: cursor };
      let selection = binding?.selection;
      let history: HistoryResponse;
      if (selection) {
        managedModule = await import("@services/supervisorScope/managedSessions");
        if (!currentChat()) return;
        const read = await managedModule.readBoundHistoryRefreshingMetadata(selection, () => Boolean(currentChat()), { page, signal });
        history = read.history;
        selection = read.selection;
      } else {
        history = await agentClient.getHistory(sessionId, undefined, signal, page);
      }
      const latest = currentChat();
      if (!latest?.historyWindow) return;
      if (history.session_id !== sessionId) throw new Error("History session mismatch");
      const parsed = readHistoryWindow(sessionId, history);
      if (!parsed) { await reloadRecent(); return; }
      const joined = prependHistoryPage(parsed, {
        window: latest.historyWindow, messages: latest.messages, total: latest.config.syncCursor?.messageCount ?? parsed.total,
      });
      if (!joined) {
        await reloadRecent();
        return;
      }
      if (retention.isHydrated(latest.messages)) retention.remember(joined.messages);
      beforePrepend();
      set((state) => ({
        chats: state.chats.map((item) => item === latest ? {
          ...item,
          messages: joined.messages,
          historyWindow: joined.window,
        } : item),
        ...(selection && binding && selection !== binding.selection ? {
          managedHistoryBindings: { ...state.managedHistoryBindings, [sessionId]: { selection, status: "active" } },
        } : {}),
      }));
    } catch (error) {
      if (!currentChat()) return;
      if (isHistoryCursorStale(error)) {
        await reloadRecent();
        return;
      }
      if (binding && managedHistoryBindingFailures.includes(managedModule?.managedSessionsProblem(error).kind ?? "")) {
        set((state) => ({ managedHistoryBindings: { ...state.managedHistoryBindings, [sessionId]: { ...binding, status: "stale" } } }));
      }
      throw error;
    } finally {
      if (earlierHistoryReads.get(sessionId) === request) earlierHistoryReads.delete(sessionId);
    }
  },

  loadChatHistory: async (sessionId, options) => {
    const stagedTarget = options?.stagedSessions?.find((item) => item.id === sessionId);
    if ((options?.stagedSessions && !stagedTarget) || (options?.readHistory && !options.selectOnApply)
      || (options?.managedSelection && (!options.selectOnApply || options.managedSelection.target.session_id !== sessionId))
      || ((options?.stagedSessions || options?.selectOnApply)
      && (!options.beforeApply || !options.canApply || !options.throwOnError || options.mode === "monotonic"))) {
      throw new Error("Staged session history requires a guarded target");
    }
    const stagedChat = stagedTarget ? sessionSummaryToChatItem(stagedTarget) : undefined;
    let discarded: DOMException | undefined;
    const discardRead = () => {
      // Strict consumers may retire live evidence only after confirmation.
      if (options?.throwOnError) {
        discarded ??= new DOMException("History read was discarded before confirmation", "AbortError");
        throw discarded;
      }
    };
    if (options?.signal?.aborted) return discardRead();
    if (get().conversationClears[sessionId]?.busy) return discardRead();
    const bindingAtStart = get().managedHistoryBindings[sessionId];
    if (bindingAtStart?.status === "stale" && !options?.managedSelection) {
      if (options?.throwOnError) throw new Error("Managed session must be selected again");
      return;
    }
    let selection = options?.managedSelection ?? bindingAtStart?.selection;
    let metadataRefreshed = false;
    const bindingIsCurrent = () => get().managedHistoryBindings[sessionId] === bindingAtStart;
    let managedModule: typeof import("@services/supervisorScope/managedSessions") | undefined;
    const reads = historyReads.get(get) ?? new Map<string, object>();
    historyReads.set(get, reads);
    const request = {};
    reads.set(sessionId, request);
    const isCurrentRead = () => reads.get(sessionId) === request;
    const tokenRevisionAtStart = tokenBudgetRevision(get, sessionId);
    const initialChat = get().chats.find((item) => item.id === sessionId);
    const restore = initialChat && retention.restore(initialChat);
    const mode = options?.mode ?? "replace";
    const retries = Math.max(0, options?.retries ?? 0);
    const retryDelayMs = Math.max(0, options?.retryDelayMs ?? 0);
    const readBoundHistory = async (candidate: ManagedSessionSelection, page?: HistoryPageRequest, sinceMessageId?: string) => {
      managedModule ??= await import("@services/supervisorScope/managedSessions");
      const boundOptions = { ...(page ? { page } : {}), ...(sinceMessageId ? { sinceMessageId } : {}),
        ...(options?.signal ? { signal: options.signal } : {}) };
      if (!bindingAtStart || options?.managedSelection) return managedModule.managedSessionsClient.readBoundHistory(candidate, boundOptions);
      const result = await managedModule.readBoundHistoryRefreshingMetadata(candidate,
        () => !options?.signal?.aborted && isCurrentRead() && bindingIsCurrent(), boundOptions);
      metadataRefreshed ||= result.selection !== candidate;
      selection = result.selection;
      return result.history;
    };
    const readCurrentHistory = (page?: HistoryPageRequest, sinceMessageId?: string) => selection
      ? readBoundHistory(selection, page, sinceMessageId) : options?.readHistory ? options.readHistory()
        : agentClient.getHistory(sessionId, sinceMessageId, options?.signal, page);
    const auxiliaryReadIsCurrent = () => !options?.signal?.aborted && isCurrentRead() && bindingIsCurrent();
    const readEarlierPage = async (recent: HistoryPage) => {
      const cursor = recent.window.beforeMessageId;
      if (!cursor || !auxiliaryReadIsCurrent()) return undefined;
      const response = await readCurrentHistory({ ...RECENT_HISTORY_PAGE, before_message_id: cursor });
      if (!auxiliaryReadIsCurrent()) return undefined;
      if (response.session_id !== sessionId) throw new Error("History session mismatch");
      const older = readHistoryWindow(sessionId, response);
      return older ? prependHistoryPage(older, recent) : undefined;
    };

    debugLog("[ChatSlice]", "loadChatHistory.start", {
      sessionId,
      mode,
      retries,
      retryDelayMs,
      waitForAssistant: options?.waitForAssistant ?? false,
    });

    try {
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        if (options?.signal?.aborted || !isCurrentRead()) return discardRead();
        try {
          // Avoid spurious backend calls when the UI layout references a stale session id.
          // (e.g. after backend reset or manual data cleanup)
          const chat = get().chats.find((c) => c.id === sessionId) ?? stagedChat;
          if (!chat) {
            debugLog("[ChatSlice]", "loadChatHistory.skipMissingChat", { sessionId, attempt });
            if (options?.throwOnError) throw new Error("Session is unavailable");
            return;
          }

          const history = await readCurrentHistory(RECENT_HISTORY_PAGE);
          if (options?.signal?.aborted || selection && !bindingIsCurrent()) return discardRead();
          if (history.session_id !== sessionId) throw new Error("History session mismatch");
          if (!isCurrentRead()) return discardRead();
          // Clear replacement intent survives superseding monotonic reads and
          // failures. Read token state too: the live cache outranks list config.
          const afterClear = replacementRequired.has(sessionId);
          const clearFence = clearTokenFence(sessionId, selection, managedModule?.sameManagedSelectionIdentity);
          const tokenRevision = clearFence?.revision
            ?? (selection ? tokenRevisionAtStart : afterClear ? tokenBudgetRevision(get, sessionId) : { usage: 0, truncation: 0 });
          // A separately fetched ID-only detail could belong to a different
          // lifetime. The bound response includes token state from its snapshot.
          const detail = afterClear && !selection ? (await agentClient.getSession(sessionId)).session : undefined;
          if (options?.signal?.aborted || !isCurrentRead() || selection && !bindingIsCurrent()) return discardRead();
          if (afterClear && !selection && detail?.id !== sessionId) throw new Error("History session mismatch");
          if (selection && !Object.hasOwn(history, "bound_token_usage")) throw new Error("Bound token snapshot unavailable");
          const refreshTokenState = afterClear || Boolean(selection);
          const tokenConfig = refreshTokenState && selection ? {
            tokenUsage: mapTokenBudgetUsage(history.bound_token_usage),
            truncationOccurred: history.bound_token_usage?.truncation_occurred,
            segmentsRemoved: history.bound_token_usage?.segments_removed,
          } : detail ? sessionSummaryToChatItem(detail).config : undefined;
          const cachedChat = get().chats.find((item) => item.id === sessionId) ?? stagedChat;
          if (!cachedChat) return discardRead();
          debugLog("[ChatSlice]", "loadChatHistory.response", {
            sessionId,
            attempt,
            historyMessageCount: history.messages.length,
            localMessageCount: cachedChat.messages.length,
            localStoredMessageCount: cachedChat.messageCount ?? null,
            lastMessageId: history.messages[history.messages.length - 1]?.id ?? null,
            lastRole: history.messages[history.messages.length - 1]?.role ?? null,
          });

          const terminalAssistantReady = hasTerminalAssistantTail(history.messages);
          const terminalTail = terminalAssistantReady ? history.messages.findLast((message) => message.role !== "system") : undefined;
          const handoffs = options?.waitForAssistant ? getCompletedAnswerHandoffs().filter((entry) => entry.sessionId === sessionId) : [];
          const savedAnswers = handoffs.length ? history.messages.flatMap((message) => message.role === "assistant"
            && (message.phase === "final_answer" || message === terminalTail) ? [assistantHistoryText(message)] : []) : [];
          const matchedHandoffs = handoffs.filter((entry) => savedAnswers.some((text) => matchesCompletedAnswer(text, entry.text)));
          if (options?.waitForAssistant && !terminalAssistantReady && !matchedHandoffs.length && attempt < retries) {
            // A live terminal event may precede the final history checkpoint. A
            // tool tail is just as incomplete as a user tail, so keep waiting for
            // the durable, non-tool assistant message before applying history.
            const delay = retryDelayMs > 0 ? retryDelayMs * (attempt + 1) : 200 * (attempt + 1);
            debugLog("[ChatSlice]", "loadChatHistory.waitForAssistant.retry", {
              sessionId,
              attempt,
              delay,
              lastRole: history.messages[history.messages.length - 1]?.role ?? null,
            });
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }

          let paged = readHistoryWindow(sessionId, history);
          if (paged && paged.window.startIndex + paged.window.messageIds.length !== paged.total) {
            throw new Error("Invalid recent history page");
          }
          const retainPrefix = !afterClear && !cachedChat.historyWindow?.invalidated && !options?.resetHistoryWindow && !options?.managedSelection;
          if (paged && retainPrefix && !options?.readHistory) {
            // Restore the previously loaded range before exposing any rows.
            // The viewport still owns the exact entry key and pixel offset.
            while (restore?.start !== undefined && paged.window.startIndex > restore.start) {
              if (get().currentSessionId !== sessionId && !options?.selectOnApply) return discardRead();
              const older = await readEarlierPage(paged);
              if (!older) return discardRead();
              paged = older;
            }
            const previous = get().chats.find((item) => item.id === sessionId)?.historyWindow;
            const previousEnd = previous ? previous.startIndex + previous.messageIds.length : 0;
            const previousLastId = previous?.messageIds.at(-1);
            if (previousLastId && paged.window.startIndex >= previousEnd && auxiliaryReadIsCurrent()) {
              // Forward deltas include inline reasoning. Stay on the paged
              // representation when the host supports deferred blocks.
              let bridged: HistoryPage | undefined;
              if (!history.reasoning_refs) {
                const response = await readCurrentHistory(undefined, previousLastId);
                if (!auxiliaryReadIsCurrent()) return discardRead();
                if (response.session_id !== sessionId) throw new Error("History session mismatch");
                const latest = get().chats.find((item) => item.id === sessionId);
                if (latest) bridged = extendHistoryWithDelta(latest, paged, response);
              }
              if (bridged) paged = bridged;
              else {
                // A reused legacy ID can make the forward cursor ambiguous.
                // Opaque older cursors can still approach the earlier window.
                while (paged.window.startIndex >= previousEnd) {
                  const older = await readEarlierPage(paged);
                  if (!older) break;
                  paged = older;
                }
              }
            }
            const current = get().chats.find((item) => item.id === sessionId);
            if (current) paged = retainConfirmedHistory(current, paged);
          }
          if (paged && matchedHandoffs.length && !options?.readHistory) {
            // A terminal handoff still needs its own durable turn anchor.
            // Keep the old unpaged read's reach for this targeted lookup.
            while (paged.window.messageIds.length < 2000) {
              const messages = paged.messages;
              if (matchedHandoffs.every((entry) => {
                const id = entry.acknowledgedMessageId ?? entry.baselineMessageId;
                return id === null || messages.some((message) => message.id === id
                  && (entry.acknowledgedMessageId === null || message.role === "user"));
              })) break;
              const older = await readEarlierPage(paged);
              if (!older) break;
              paged = older;
            }
          }

          // Keep the response staged while an opt-in target check is pending.
          // A newer read, clear, navigation, or abort retires this read even if
          // the asynchronous check later succeeds.
          if (options?.beforeApply && !await options.beforeApply()) return discardRead();
          if ((options?.canApply && !options.canApply()) || options?.signal?.aborted || !isCurrentRead()
            || selection && !bindingIsCurrent()) return discardRead();
          const currentChat = get().chats.find((item) => item.id === sessionId) ?? stagedChat;
          if (!currentChat || restore && retention.restore(currentChat) !== restore) return discardRead();
          if (paged) {
            if (currentChat.createdAt !== chat.createdAt || currentChat.createdAtExact !== chat.createdAtExact) return discardRead();
            if (retainPrefix) {
              paged = retainConfirmedHistory(currentChat, paged);
            }
          }
          let nextMessages = paged?.messages ?? mapHistoryMessagesToUi(sessionId, history.messages);
          const historyWindow = paged?.window;
          const historyCount = paged?.total ?? history.messages.length;
          let retainedMessages = false;
          let retainedLocalContent = false;

          if (mode === "monotonic" && !afterClear && !currentChat.historyWindow?.invalidated) {
            const prevMessages = currentChat.messages || [];
            const previousByOccurrence = new Map<string, Message>();
            const unpositionedById = new Map<string, Message>();
            for (const message of prevMessages) {
              if (message.historyIndex === undefined) unpositionedById.set(message.id, message);
              else previousByOccurrence.set(messageOccurrenceKey(message), message);
            }
            // A live record has no durable position yet. It can enrich the
            // newest matching ID, while earlier duplicates use their own row.
            const newestById = paged && unpositionedById.size
              ? new Map(nextMessages.map((message) => [message.id, message])) : undefined;
            // A complete legacy response has no history indices. If its row
            // order is stable, a repeated ID must not borrow its last occurrence.
            const sameUnpagedOrder = !paged && prevMessages.length === nextMessages.length
              && prevMessages.every((message, index) => message.historyIndex === undefined
                && message.id === nextMessages[index].id && message.role === nextMessages[index].role);
            let assistantEnriched = false;
            nextMessages = nextMessages.map((next, index) => {
              const previousLive = next.historyIndex === undefined || newestById?.get(next.id) === next
                ? unpositionedById.get(next.id) : undefined;
              const previous = sameUnpagedOrder
                ? prevMessages[index]
                : previousLive ?? previousByOccurrence.get(messageOccurrenceKey(next));
              if (previous?.role !== "assistant" || previous.type !== "text" || next.role !== "assistant" || next.type !== "text") return next;
              // Message identity/count may stay fixed while final persistence
              // fills an empty or partial body. Monotonic reads admit that
              // enrichment and keep known text and images through older snapshots.
              // Explicit edit/clear/restore reads still use replacement mode.
              const textEnriched = next.content.trim() && (!previous.content.trim()
                || next.content.length > previous.content.length && next.content.startsWith(previous.content));
              const retainText = previous.content.trim() && (!next.content.trim()
                || previous.content.length > next.content.length && previous.content.startsWith(next.content));
              const previousImages = previous.images ?? [];
              const nextImages = next.images ?? [];
              const imagesEnriched = nextImages.length > previousImages.length
                && previousImages.every((image, index) => image.url === nextImages[index].url);
              const retainImages = previousImages.length > nextImages.length
                && nextImages.every((image, index) => image.url === previousImages[index].url);
              const statsEnriched = (previous.turnStats?.completedAt === undefined && next.turnStats?.completedAt !== undefined)
                || (previous.turnStats?.totalTokens === undefined && next.turnStats?.totalTokens !== undefined);
              const retainStats = (previous.turnStats?.completedAt !== undefined && next.turnStats?.completedAt === undefined)
                || (previous.turnStats?.totalTokens !== undefined && next.turnStats?.totalTokens === undefined);
              // A page can replace, add or retire saved reasoning without
              // changing either the visible answer or its message ID.
              const wasTruncated = previous.metadata?.output_truncated === true;
              const truncationChanged = wasTruncated !== (next.metadata?.output_truncated === true);
              const sameAnswerChanged = previous.content === next.content && (
                previous.deferredReasoning?.reference !== next.deferredReasoning?.reference || truncationChanged
              );
              if (textEnriched || imagesEnriched || statsEnriched || sameAnswerChanged) assistantEnriched = true;
              // A shorter page may be installed for another row's update. Keep
              // the notice with the text it describes, not with the stale prefix.
              let metadata = next.metadata;
              if (retainText && truncationChanged) {
                metadata = { ...metadata };
                if (wasTruncated) metadata.output_truncated = true;
                else delete metadata.output_truncated;
              }
              if (retainText || retainImages || retainStats) retainedLocalContent = true;
              return retainText || retainImages || retainStats ? {
                ...next,
                ...(retainText ? { content: previous.content, metadata } : {}),
                ...(retainImages ? { images: previous.images } : {}),
                ...(retainStats ? {
                  phase: "final_answer" as const,
                  turnStats: {
                    completedAt: next.turnStats?.completedAt ?? previous.turnStats?.completedAt,
                    totalTokens: next.turnStats?.totalTokens ?? previous.turnStats?.totalTokens,
                  },
                } : {}),
              } : next;
            });
            const prevLen = prevMessages.length;
            const nextLen = nextMessages.length;
            const nextLastRole = nextMessages[nextMessages.length - 1]?.role;
            const prevLastRole = prevMessages[prevMessages.length - 1]?.role;
            const prevLastMessage = prevMessages[prevMessages.length - 1] as Message | undefined;
            const nextLastMessage = nextMessages[nextMessages.length - 1] as Message | undefined;
            const prevLastId = prevLastMessage?.id;
            const nextLastId = nextLastMessage?.id;

            // Avoid wiping newer in-memory UI state with shorter backend snapshots.
            // Only replace when backend is strictly longer, or when lengths are equal
            // but backend clearly progressed from a user tail / changed terminal item.
            let shouldReplace = false;
            if (nextLen > prevLen) {
              shouldReplace = true;
            } else if (nextLen === prevLen) {
              const resolvedUserTail = prevLastRole === "user" && nextLastRole !== "user";
              const terminalChanged =
                typeof prevLastId === "string" &&
                typeof nextLastId === "string" &&
                prevLastId !== nextLastId;
              shouldReplace = resolvedUserTail || terminalChanged || assistantEnriched;
            }
            if (historyWindow && currentChat.historyWindow && currentChat.config.syncCursor) {
              const prior = currentChat.config.syncCursor;
              if (historyCount < prior.messageCount) shouldReplace = false;
              if (historyCount > prior.messageCount && historyMessageId(prevLastMessage) === prior.lastMessageId) shouldReplace = true;
            }

            debugLog("[ChatSlice]", "loadChatHistory.monotonicDecision", {
              sessionId,
              attempt,
              prevLen,
              nextLen,
              prevLastRole: prevLastRole ?? null,
              nextLastRole: nextLastRole ?? null,
              prevLastId: prevLastId ?? null,
              nextLastId: nextLastId ?? null,
              shouldReplace,
            });

            if (!shouldReplace) {
              // History text stays monotonic, but the same verified snapshot's
              // token state and metadata revision still need to be applied.
              nextMessages = currentChat.messages;
              retainedMessages = true;
            }
          }

          const liveTokenState = get();
          const latestTokenRevision = tokenBudgetRevision(get, sessionId);
          const newerUsage = refreshTokenState && latestTokenRevision.usage !== tokenRevision.usage;
          const newerTruncation = refreshTokenState && latestTokenRevision.truncation !== tokenRevision.truncation;
          const liveGoal = currentChat.config.goalState;
          const historyGoal = history.goal_state;
          // Goal events may arrive while the history read is in flight.
          const preserveLiveGoal = liveGoal && liveGoal !== chat.config.goalState
            && (!historyGoal || compareRfc3339Instants(liveGoal.updated_at, historyGoal.updated_at) > 0);
          const goalUpdate = {
            ...(history.gold_config !== undefined ? { goldConfig: history.gold_config } : {}),
            ...(history.gold_config !== undefined || historyGoal !== undefined
              ? { goalState: preserveLiveGoal ? liveGoal : historyGoal ?? null } : {}),
          };
          // History owns only its hydrated fields. A permission read/write may
          // have confirmed a newer mode/ETag while getHistory was in flight.
          const historyConfig = {
            ...(tokenConfig ? { tokenUsage: newerUsage ? liveTokenState.tokenUsages[sessionId] : tokenConfig.tokenUsage,
              truncationOccurred: newerTruncation ? liveTokenState.truncationOccurred[sessionId] : tokenConfig.truncationOccurred,
              segmentsRemoved: newerTruncation ? liveTokenState.segmentsRemoved[sessionId] : tokenConfig.segmentsRemoved } : {}),
            ...goalUpdate,
            compressionEvents: (history.compression_events || []).map((event) => ({
              id: event.id,
              createdAt: event.created_at,
              messagesCompressed: event.messages_compressed,
              segmentsRemoved: event.segments_removed,
            })),
            syncCursor: {
              messageCount: historyCount,
              lastMessageId: history.messages[history.messages.length - 1]?.id ?? null,
              hasPendingQuestion: Boolean(
                get().executionBySession?.[sessionId]?.interaction.pendingQuestion,
              ),
              pendingQuestionToolCallId:
                get().executionBySession?.[sessionId]?.interaction.pendingQuestion?.toolCallId ??
                null,
            },
          };
          const resolvedHistoryConfig = retainedMessages ? {
            ...goalUpdate,
            ...(tokenConfig ? {
              tokenUsage: newerUsage ? liveTokenState.tokenUsages[sessionId] : tokenConfig.tokenUsage,
              truncationOccurred: newerTruncation ? liveTokenState.truncationOccurred[sessionId] : tokenConfig.truncationOccurred,
              segmentsRemoved: newerTruncation ? liveTokenState.segmentsRemoved[sessionId] : tokenConfig.segmentsRemoved,
            } : {}),
          } : historyConfig;
          const historyUpdate: Partial<ChatItem> = {
            messages: nextMessages,
            historyWindow: retainedMessages ? currentChat.historyWindow : historyWindow,
            messageCount: retainedMessages ? Math.max(currentChat.messageCount ?? 0, historyCount) : historyCount,
            config: { ...currentChat.config, ...resolvedHistoryConfig },
          };
          const selectedBinding = options?.managedSelection ?? (metadataRefreshed ? selection : undefined);
          if (options?.selectOnApply || options?.stagedSessions || selectedBinding) {
            let applied = false;
            set((state) => {
              if ((options?.canApply && !options.canApply()) || options?.signal?.aborted || !isCurrentRead()
                || selection && !bindingIsCurrent()) return state;
              const staged = options?.stagedSessions ?? [];
              const root = staged.find((item) => item.kind === "root");
              if (staged.length && !root) return state;
              let merged = state;
              if (root) merged = mergeSessionsList(merged, [root], { kind: "upsert" });
              if (root) merged = mergeSessionsList(merged, staged.filter((item) => item.kind === "child"), { kind: "children", rootSessionId: root.id });
              const target = merged.chats.find((item) => item.id === sessionId);
              if (!target) return state;
              applied = true;
              return { ...merged, chats: merged.chats.map((item) => item.id === sessionId
                ? { ...item, ...historyUpdate, config: { ...target.config, ...resolvedHistoryConfig } } : item),
                ...(selectedBinding ? { managedHistoryBindings: { ...state.managedHistoryBindings,
                  [sessionId]: { selection: { supervisor: { ...selectedBinding.supervisor }, target: { ...selectedBinding.target } }, status: "active" as const } } } : {}),
                ...(options?.selectOnApply ? { currentSessionId: sessionId, latestActiveSessionId: sessionId } : {}) };
            });
            if (!applied) return discardRead();
            if (options?.stagedSessions) get().reconcileSessionPermissionModes(options.stagedSessions.filter((item) => item.kind === "child"));
          } else {
            get().updateSession(sessionId, historyUpdate, { skipBackendPatch: true });
          }
          if (!retainedMessages && !retainedLocalContent) retention.remember(nextMessages);
          reconcileCompletedAnswers(sessionId, nextMessages);
          if (afterClear) { replacementRequired.delete(sessionId); replacementRevisions.delete(sessionId); }
          if (refreshTokenState) {
            if (tokenBudgetRevision(get, sessionId).usage === tokenRevision.usage) {
              get().clearTokenUsageValue(sessionId, { fromSnapshot: true });
              if (tokenConfig?.tokenUsage && tokenBudgetRevision(get, sessionId).usage === tokenRevision.usage)
                get().updateTokenUsage(sessionId, tokenConfig.tokenUsage, { fromSnapshot: true });
            }
            if (tokenBudgetRevision(get, sessionId).truncation === tokenRevision.truncation) {
              get().clearTruncationInfo(sessionId, { fromSnapshot: true });
              if (selection && tokenConfig?.truncationOccurred !== undefined && tokenConfig.segmentsRemoved !== undefined
                && tokenBudgetRevision(get, sessionId).truncation === tokenRevision.truncation)
                get().setTruncationInfo(sessionId, tokenConfig.truncationOccurred, tokenConfig.segmentsRemoved, { fromSnapshot: true });
            }
          }
          debugLog("[ChatSlice]", "loadChatHistory.applied", {
            sessionId,
            attempt,
            mode,
            messageCount: history.messages.length,
            lastMessageId: history.messages[history.messages.length - 1]?.id ?? null,
          });
          return;
        } catch (error) {
          // A retired managed pane must not surface a late identity conflict.
          if (selection && (options?.signal?.aborted || !isCurrentRead() || !bindingIsCurrent())) return discardRead();
          // Supersession removes write/retry authority, not opted-in errors.
          if (options?.signal?.aborted || !isCurrentRead() || selection && !bindingIsCurrent() || (discarded !== undefined && error === discarded)) {
            if (options?.throwOnError) throw error;
            return;
          }
          if (isHistoryCursorStale(error)) return discardRead();
          if (selection && bindingAtStart && bindingIsCurrent()) {
            const problem = managedModule?.managedSessionsProblem(error);
            if (problem && managedHistoryBindingFailures.includes(problem.kind)) {
              set((state) => state.managedHistoryBindings[sessionId] !== bindingAtStart ? state : {
                managedHistoryBindings: { ...state.managedHistoryBindings, [sessionId]: { ...bindingAtStart, status: "stale" } },
              });
              if (options?.throwOnError) throw error;
              return;
            }
          }
          if (attempt >= retries) {
            console.warn(`[ChatSlice] Failed to load history for ${sessionId}:`, error);
            debugLog("[ChatSlice]", "loadChatHistory.error.final", {
              sessionId,
              attempt,
              retries,
              error,
            });
            if (options?.throwOnError) throw error;
            return;
          }
          const delay = retryDelayMs > 0 ? retryDelayMs * (attempt + 1) : 200 * (attempt + 1);
          debugLog("[ChatSlice]", "loadChatHistory.error.retry", {
            sessionId,
            attempt,
            delay,
            error,
          });
          await new Promise((resolve) => setTimeout(resolve, delay));
          if (options?.signal?.aborted || !isCurrentRead()) {
            if (options?.throwOnError) throw error;
            return;
          }
        }
      }
    } finally {
      if (isCurrentRead()) {
        reads.delete(sessionId);
        if (options?.selectOnApply || get().currentSessionId !== sessionId) {
          set((state) => {
            const chats = trimHistory(state);
            return chats === state.chats ? state : { chats };
          });
        }
      }
    }
  },

  reconcileOpenSession: (sessionId, reason) => {
    // Only the open session is reconciled from the feed — other sessions are
    // handled by the (debounced) list-level refresh.
    if (!sessionId || get().currentSessionId !== sessionId) {
      return;
    }
    const existing = reconcileTimers.get(sessionId);
    if (existing) {
      clearTimeout(existing);
    }
    reconcileTimers.set(
      sessionId,
      setTimeout(() => {
        reconcileTimers.delete(sessionId);
        // Bail if the user switched away while the timer was pending.
        if (get().currentSessionId !== sessionId) {
          return;
        }
        void (async () => {
          debugLog("[ChatSlice]", "reconcileOpenSession.start", {
            sessionId,
            reason: reason ?? null,
          });
          // monotonic: catches a behind (passive-viewer) device up; a no-op on
          // the device driving the run (its local state is ahead). A durable
          // message append must render immediately — especially queued guidance
          // admitted between a tool result and the next provider call. Terminal
          // events still wait for the assistant tail to reach durable history.
          const managed = Boolean(get().managedHistoryBindings[sessionId]);
          try {
            await get().loadChatHistory(sessionId, {
              mode: "monotonic",
              waitForAssistant: reason !== "message_appended",
              retries: 3,
              retryDelayMs: 250,
              throwOnError: managed,
            });
          } catch { return; }
          // This endpoint has no target binding. Do not mix a replacement
          // session's pending question into an identity-bound view.
          if (managed || get().managedHistoryBindings[sessionId]) return;
          // Reconcile the pending clarification so one answered/raised on another
          // device clears/appears here too.
          try {
            const pending = await agentClient.getPendingQuestion(sessionId);
            if (get().currentSessionId !== sessionId || get().managedHistoryBindings[sessionId]) {
              return;
            }
            if (pending.has_pending_question) {
              get().setPendingQuestion(sessionId, {
                question: pending.question ?? "",
                options: pending.options ?? [],
                allowCustom: pending.allow_custom ?? true,
                toolCallId: pending.tool_call_id ?? null,
              });
            } else {
              get().clearPendingQuestion(sessionId);
            }
          } catch (e) {
            debugLog("[ChatSlice]", "reconcileOpenSession.pendingError", { sessionId, error: e });
          }
        })();
      }, RECONCILE_DEBOUNCE_MS),
    );
  },
  });
};
