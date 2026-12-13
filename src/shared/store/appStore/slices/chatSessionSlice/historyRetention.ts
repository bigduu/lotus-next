import type { ChatItem, Message } from "@shared/types/chatMessages";
import type { AppState } from "../..";
import { isBusyPhase, isTerminalRunStatus } from "../executionStateSlice/reducer";

// Conservative payload estimate, not a browser heap limit. Include nested tool
// results, inline image URLs, metadata and array slots without serializing them.
const INACTIVE_BYTES = 2 * 1024 * 1024;
function payloadBytes(value: unknown, depth = 0): number {
  if (typeof value === "string") return 16 + value.length * 2;
  if (!value || typeof value !== "object") return 8;
  if (depth >= 32) return INACTIVE_BYTES + 1;
  let total = 32;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    total += 8 + payloadBytes((value as Record<string, unknown>)[key], depth + 1);
    if (total > INACTIVE_BYTES) break;
  }
  return total;
}

function inUse(state: AppState, chat: ChatItem) {
  const execution = state.executionBySession?.[chat.id];
  return chat.isRunning || chat.runningChildCount || chat.historyWindow?.invalidated
    || (chat.activity && chat.activity !== "terminal" && chat.activity !== "idle")
    || (chat.lastRunStatus && !isTerminalRunStatus(chat.lastRunStatus))
    || chat.config.syncCursor?.hasPendingQuestion || state.conversationClears[chat.id]?.busy
    || isBusyPhase(execution?.phase) || execution?.backend.isRunning
    || execution?.interaction.pendingQuestion || execution?.interaction.pendingChildApproval;
}

export function createHistoryRetention() {
  // Only immutable arrays from confirmed reads are disposable. An optimistic
  // append, edit or pending local transcript has a different array identity.
  const hydrated = new WeakMap<Message[], { visit: number; bytes?: number }>();
  const cold = new WeakMap<Message[], { birth: string | number; start?: number }>();
  let sequence = 0;

  function remember(messages: Message[]) {
    hydrated.set(messages, { visit: ++sequence });
  }

  function trim(state: AppState, currentId: string | null, protectedRead: (id: string) => boolean) {
    const current = state.chats.find((chat) => chat.id === currentId);
    const candidates = [];
    for (const chat of state.chats) {
      if (!chat.messages.length) continue;
      const saved = hydrated.get(chat.messages);
      if (!saved) continue;
      if (chat === current) {
        saved.visit = ++sequence;
        continue;
      }
      if (chat.id === current?.rootSessionId || chat.id === current?.parentSessionId
        || inUse(state, chat) || protectedRead(chat.id)) continue;
      saved.bytes ??= payloadBytes(chat.messages) + payloadBytes(chat.historyWindow);
      candidates.push({ chat, visit: saved.visit, bytes: saved.bytes });
    }

    let remaining = INACTIVE_BYTES;
    const discard = new Set<ChatItem>();
    for (const entry of candidates.sort((a, b) => b.visit - a.visit)) {
      if (entry.bytes <= remaining) remaining -= entry.bytes;
      else discard.add(entry.chat);
    }
    if (!discard.size) return state.chats;
    return state.chats.map((chat) => {
      if (!discard.has(chat)) return chat;
      const messages: Message[] = [];
      // Keep a position only. A revisit must use fresh, server-issued cursors.
      cold.set(messages, { birth: chat.createdAtExact ?? chat.createdAt, start: chat.historyWindow?.startIndex });
      return { ...chat, messages, historyWindow: undefined,
        config: { ...chat.config, syncCursor: undefined, compressionEvents: undefined } };
    });
  }

  return { remember, trim, isHydrated: (messages: Message[]) => hydrated.has(messages),
    restore(chat: ChatItem) {
      const hint = cold.get(chat.messages);
      return hint?.birth === (chat.createdAtExact ?? chat.createdAt) ? hint : undefined;
    } };
}
