import type { StoreApi } from "zustand/vanilla";
import { ApiError, getBackendStorageScope } from "@services/api";
import { AgentClient, type GetSessionResponse } from "@services/chat/AgentService";
import type { ChatItem } from "@shared/types/chat";
import { compareRfc3339Instants as compare } from "@shared/utils/compareRfc3339Instants";
import type { AppState } from "../../";
import type { ChatSlice } from "./types";

type Pin = NonNullable<ChatItem["serverPin"]>;
type Queue = { birth: string | number; scope: string; tail: Promise<void>; saved?: boolean };
const birthOf = (chat: Pick<ChatItem, "createdAt" | "createdAtExact">) => chat.createdAtExact ?? chat.createdAt;
const fresh = (time: string, baseline?: string) =>
  typeof time === "string" && Number.isFinite(Date.parse(time)) && (!baseline || compare(time, baseline) >= 0);

function readPin(chat: ChatItem, response: GetSessionResponse | void): Pin | undefined {
  const session = response?.session;
  if (!session || session.id !== chat.id || typeof session.pinned !== "boolean" ||
    typeof session.created_at !== "string" || !fresh(session.updated_at, session.created_at)) return;
  const same = chat.createdAtExact ? session.created_at === chat.createdAtExact : Date.parse(session.created_at) === chat.createdAt;
  if (same) return { pinned: session.pinned, updatedAt: session.updated_at };
}

export function createSessionPins(
  set: StoreApi<AppState>["setState"], get: StoreApi<AppState>["getState"],
): Pick<ChatSlice, "pinSession" | "unpinSession" | "applyServerPinned" | "refreshSessionPin"> {
  const client = AgentClient.getInstance();
  const queues = new Map<string, Queue>();
  const find = (id: string) => get().chats.find((item) => item.id === id);
  const update = (chat: ChatItem, fields: Partial<ChatItem>) => set((state) => ({
    chats: state.chats.map((item) => item === chat ? { ...item, ...fields } : item),
  }));

  // Server times order pin changes. An unrelated local title edit may have a later clock.
  const observe = (chat: ChatItem, pin: Pin) => {
    if (!fresh(pin.updatedAt, chat.serverPin?.updatedAt ?? chat.updatedAt)) return false;
    update(chat, {
      serverPin: pin,
      pinned: chat.pinPending ? chat.pinned : pin.pinned,
      updatedAt: fresh(pin.updatedAt, chat.updatedAt) ? pin.updatedAt : chat.updatedAt,
    });
    return true;
  };

  const refreshSessionPin: ChatSlice["refreshSessionPin"] = async (entry) => {
    const chat = find(entry.id);
    if (!chat || birthOf(chat) !== birthOf(entry) || queues.has(chat.id)) return false;
    const scope = getBackendStorageScope();
    const response = await client.getSession(chat.id).catch(() => undefined);
    const pin = readPin(chat, response);
    if (!pin || scope !== getBackendStorageScope() || find(chat.id) !== chat) return false;
    return observe(chat, pin);
  };

  const save = async (id: string, pinned: boolean) => {
    const chat = find(id);
    if (!chat) return false;
    const birth = birthOf(chat);
    const scope = getBackendStorageScope();
    const pending = queues.get(id);
    const queue: Queue = pending?.birth === birth && pending.scope === scope ? pending : {
      birth, scope, saved: chat.pinned, tail: Promise.resolve(),
    };
    const current = () => {
      const item = find(id);
      return item && birthOf(item) === birth && queues.get(id) === queue && getBackendStorageScope() === scope
        ? item : undefined;
    };
    // Serialize each session's writes. The row displays the latest intent throughout the queue.
    const write = queue.tail.then(async () => {
      const before = current();
      if (!before) return;
      const confirmed = () => {
        const pin = current()?.serverPin;
        return pin?.pinned === pinned && (!before.serverPin || compare(pin.updatedAt, before.serverPin.updatedAt) > 0);
      };
      let failure: ApiError | undefined;
      try {
        const receipt = readPin(chat, await client.patchSession(id, { pinned }));
        const item = current();
        if (!item || (receipt?.pinned === pinned && observe(item, receipt))) return;
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.status < 500 && error.status !== 408) throw error;
          failure = error;
        }
      }
      if (!current() || confirmed()) return;
      // Lost, missing or inconsistent acknowledgement. A fresh GET never replays the mutation.
      const response = await client.getSession(id).catch(() => undefined);
      const item = current();
      if (!item) return;
      const pin = readPin(item, response);
      if (pin && observe(item, pin)) {
        if (pin.pinned === pinned) return;
        if (failure) throw failure;
      }
      if (!confirmed()) return "unconfirmed" as const;
    });
    const tail = write.then(() => undefined, () => undefined);
    queue.tail = tail;
    queues.set(id, queue);
    update(chat, { pinned, pinPending: true });
    try {
      const outcome = await write;
      const item = current();
      if (queue.tail !== tail || !item) return false;
      return outcome ?? item.serverPin?.pinned === pinned;
    } catch (error) {
      if (queue.tail !== tail || !current()) return false;
      throw error;
    } finally {
      if (queues.get(id) === queue && queue.tail === tail) {
        const item = current();
        queues.delete(id);
        if (item) update(item, { pinned: item.serverPin?.pinned ?? queue.saved, pinPending: undefined });
      }
    }
  };
  return {
    applyServerPinned: (id, pinned, updatedAt) => {
      const chat = find(id);
      if (chat) observe(chat, { pinned, updatedAt });
    },
    refreshSessionPin,
    pinSession: (id) => save(id, true),
    unpinSession: (id) => save(id, false),
  };
}
