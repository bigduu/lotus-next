import type { StoreApi } from "zustand/vanilla";
import { ApiError, getBackendStorageScope } from "@services/api";
import { AgentClient, type GetSessionResponse } from "@services/chat/AgentService";
import type { ChatItem } from "@shared/types/chat";
import { compareRfc3339Instants as compare } from "@shared/utils/compareRfc3339Instants";
import type { AppState } from "../../";
import type { ChatSlice } from "./types";

type Pin = Pick<ChatItem, "pinned" | "updatedAt">;
type Queue = {
  birth: string | number;
  scope: string;
  saved: Pin;
  optimisticAt: string;
  tail: Promise<void>;
};

const birthOf = (chat: Pick<ChatItem, "createdAt" | "createdAtExact">) => chat.createdAtExact ?? chat.createdAt;
const fresh = (time: string, baseline?: string) =>
  typeof time === "string" && Number.isFinite(Date.parse(time)) && (!baseline || compare(time, baseline) >= 0);

function readPin(chat: ChatItem, response: GetSessionResponse | void, baseline?: string) {
  const session = response?.session;
  if (!session || session.id !== chat.id || typeof session.pinned !== "boolean" ||
    typeof session.created_at !== "string" || !fresh(session.updated_at, baseline) ||
    !fresh(session.updated_at, session.created_at)) return;
  const same = chat.createdAtExact ? session.created_at === chat.createdAtExact : Date.parse(session.created_at) === chat.createdAt;
  if (same) return { pinned: session.pinned, updatedAt: session.updated_at };
}

export function createSessionPins(
  set: StoreApi<AppState>["setState"], get: StoreApi<AppState>["getState"],
): Pick<ChatSlice, "pinSession" | "unpinSession" | "applyServerPinned" | "refreshSessionPin"> {
  const client = AgentClient.getInstance();
  const queues = new Map<string, Queue>();
  const find = (id: string) => get().chats.find((item) => item.id === id);
  const update = (chat: ChatItem, pin: Pin) => set((state) => ({
    chats: state.chats.map((item) => item === chat ? { ...item, ...pin } : item),
  }));

  const applyServerPinned: ChatSlice["applyServerPinned"] = (id, pinned, updatedAt) => {
    const chat = find(id);
    if (!chat) return;
    const queue = queues.get(id);
    if (queue && queue.birth === birthOf(chat) && queue.scope === getBackendStorageScope()) {
      // Compare server times, never a local optimistic timestamp. Keep the latest click visible.
      if (fresh(updatedAt, queue.saved.updatedAt)) queue.saved = { pinned, updatedAt };
    } else if (fresh(updatedAt, chat.updatedAt) && (chat.pinned !== pinned || chat.updatedAt !== updatedAt)) {
      update(chat, { pinned, updatedAt });
    }
  };

  const refreshSessionPin: ChatSlice["refreshSessionPin"] = async (entry) => {
    const chat = find(entry.id);
    if (!chat || birthOf(chat) !== birthOf(entry) || queues.has(chat.id)) return false;
    const scope = getBackendStorageScope();
    const response = await client.getSession(chat.id).catch(() => undefined);
    const pin = readPin(chat, response, chat.updatedAt);
    if (!pin || scope !== getBackendStorageScope() || find(chat.id) !== chat) return false;
    update(chat, pin);
    return true;
  };

  const save = async (id: string, pinned: boolean) => {
    const chat = find(id);
    if (!chat) return false;
    const birth = birthOf(chat);
    const scope = getBackendStorageScope();
    const pending = queues.get(id);
    const queue: Queue = pending?.birth === birth && pending.scope === scope ? pending : {
      birth, scope, saved: { pinned: chat.pinned, updatedAt: chat.updatedAt },
      optimisticAt: "", tail: Promise.resolve(),
    };
    const current = () => {
      const item = find(id);
      return item && birthOf(item) === birth && queues.get(id) === queue && getBackendStorageScope() === scope
        ? item : undefined;
    };
    const optimisticAt = new Date().toISOString();
    if (chat.updatedAt !== queue.optimisticAt && chat.updatedAt && fresh(chat.updatedAt, queue.saved.updatedAt)) {
      queue.saved = { pinned: queue.saved.pinned, updatedAt: chat.updatedAt };
    }
    queue.optimisticAt = optimisticAt;
    // One PATCH per click, serialized per session. A later click inherits the last confirmed value.
    const write = queue.tail.then(async () => {
      if (!current()) return;
      const prior = queue.saved;
      let failure: ApiError | undefined;
      try {
        const response = await client.patchSession(id, { pinned });
        const receipt = readPin(chat, response, queue.saved.updatedAt);
        if (receipt?.pinned === pinned) {
          queue.saved = receipt;
          return;
        }
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.status < 500 && error.status !== 408) throw error;
          failure = error;
        }
      }
      if (!current() || (queue.saved !== prior && queue.saved.pinned === pinned)) return;
      // Lost, missing or inconsistent acknowledgement. A GET never replays the mutation.
      const response = await client.getSession(id).catch(() => undefined);
      const observed = readPin(chat, response, queue.saved.updatedAt);
      if (observed) queue.saved = observed;
      if (queue.saved !== prior && queue.saved.pinned === pinned) return;
      if (failure && observed) throw failure;
      return "unconfirmed" as const;
    });
    const tail = write.then(() => undefined, () => undefined);
    queue.tail = tail;
    queues.set(id, queue);
    update(chat, { pinned, updatedAt: optimisticAt });
    try {
      const outcome = await write;
      const item = current();
      if (queue.tail !== tail || !item || item.pinned !== pinned) return false;
      return outcome ?? queue.saved.pinned === pinned;
    } catch (error) {
      if (queue.tail !== tail || !current()) return false;
      throw error;
    } finally {
      if (queues.get(id) === queue && queue.tail === tail) {
        const item = current();
        queues.delete(id);
        if (item && item.pinned === pinned) {
          update(item, {
            pinned: queue.saved.pinned,
            updatedAt: item.updatedAt === queue.optimisticAt ? queue.saved.updatedAt : item.updatedAt,
          });
        }
      }
    }
  };
  return {
    applyServerPinned, refreshSessionPin,
    pinSession: (id) => save(id, true),
    unpinSession: (id) => save(id, false),
  };
}
