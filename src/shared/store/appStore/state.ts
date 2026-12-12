import { createStore } from "zustand/vanilla";
import { devtools, subscribeWithSelector } from "zustand/middleware";
import { ChatSlice, createChatSlice } from "./slices/chatSessionSlice";
import { ModelSlice, createModelSlice } from "./slices/modelSlice";
import { PromptSlice, createPromptSlice } from "./slices/promptSlice";
import { SessionSlice, createSessionSlice } from "./slices/appSettingsSlice";
import { SkillSlice, createSkillSlice } from "./slices/skillSlice";
import { TokenBudgetSlice, createTokenBudgetSlice } from "./slices/tokenBudgetSlice";
import { TaskListSlice, createTaskListSlice } from "./slices/todoListSlice";
import { InputStateSlice, createInputStateSlice } from "./slices/inputStateSlice";
import { ExecutionStateSlice, createExecutionStateSlice } from "./slices/executionStateSlice";
import { BackgroundBashSlice, createBackgroundBashSlice } from "./slices/backgroundBashSlice";
import { createPermissionModeSlice, type PermissionModeSlice } from "./slices/permissionModeSlice";
import { createProjectSlice, type ProjectSlice } from "./slices/projectSlice";
import { AgentClient } from "@services/chat/AgentService";
import { startAccountFeed, isAccountFeedDisconnected } from "@services/chat/accountFeed";
import { serviceFactory } from "@services/common/ServiceFactory";
import { readStoredProxyAuth } from "@shared/utils/proxyAuth";
import { bambooConfigStore } from "@shared/store/bambooConfigState";
import { providerStore } from "./slices/providerState";
import type { ChatItem, Message } from "@shared/types/chat";

const DEFAULT_PROXY_AUTH_MODE = "auto";
const REQUIRED_PROXY_AUTH_MODE = "required";
const AGENT_HEALTH_CHECK_INTERVAL_MS = 10000;
const SESSION_INDEX_SYNC_INTERVAL_MS = 15000;

type AgentAvailabilitySlice = {
  agentAvailability: boolean | null;
  pendingSessionActivityRefresh: object | null;
  setAgentAvailability: (available: boolean | null) => void;
  checkAgentAvailability: () => Promise<boolean>;
  startAgentHealthCheck: () => void;
};

type SessionIndexSyncSlice = {
  refreshSessionsIndex: () => Promise<void>;
  startSessionsIndexSync: (initialLoad?: Promise<void>) => void;
};

const agentClient = AgentClient.getInstance();
let agentHealthCheckTimer: ReturnType<typeof setInterval> | null = null;
let agentHealthCheckInFlight: Promise<boolean> | null = null;
let sessionsIndexSyncTimer: ReturnType<typeof setInterval> | null = null;
let sessionsIndexRefreshInFlight: Promise<void> | null = null;
let initialSessionsIndexLoad: Promise<void> | null = null;
const chatLookupCache = new WeakMap<ReadonlyArray<ChatItem>, Map<string, ChatItem>>();

export type AppState = ChatSlice &
  ModelSlice &
  PromptSlice &
  SessionSlice &
  SkillSlice &
  TokenBudgetSlice &
  TaskListSlice &
  InputStateSlice &
  ExecutionStateSlice &
  BackgroundBashSlice &
  PermissionModeSlice &
  ProjectSlice &
  AgentAvailabilitySlice &
  SessionIndexSyncSlice;

export const appStore = createStore<AppState>()(
  devtools(
    subscribeWithSelector((set, get, api) => ({
      ...createChatSlice(set, get, api),
      ...createModelSlice(set, get, api),
      ...createPromptSlice(set, get, api),
      ...createSessionSlice(set, get, api),
      ...createSkillSlice(set, get, api),
      ...createTokenBudgetSlice(set, get, api),
      ...createTaskListSlice(set, get, api),
      ...createInputStateSlice(set, get, api),
      ...createExecutionStateSlice(set, get, api),
      ...createBackgroundBashSlice(set, get, api),
      ...createPermissionModeSlice(set, get, api),
      ...createProjectSlice(set, get, api),
      agentAvailability: null,
      pendingSessionActivityRefresh: null,
      setAgentAvailability: (available) => {
        // A replay can deliver thousands of changes on an already healthy feed.
        const state = get();
        if (state.agentAvailability === available) return;
        set({
          agentAvailability: available,
          // Fence index reads started on the other side of a disconnect or
          // reconnect. A successful index refresh clears the token.
          pendingSessionActivityRefresh: available === false || state.pendingSessionActivityRefresh ? {} : null,
        });
      },
      checkAgentAvailability: async () => {
        if (agentHealthCheckInFlight) {
          return agentHealthCheckInFlight;
        }

        agentHealthCheckInFlight = (async () => {
          const available = await agentClient.healthCheck();

          // An HTTP health success must not mask a dead live channel: with the
          // account feed RUNNING but its WS down (e.g. a proxy dropping WS
          // upgrades while plain HTTP stays healthy — the WSS-only outage the
          // availability banner exists to surface), the feed owns the `true`
          // transition via its `onOpen`/`onChange` callbacks. Only while the
          // flag is still `null` (startup, before the feed's first connect
          // resolves) may an HTTP success seed `true`. An HTTP FAILURE stays
          // authoritative either way: the backend itself is down.
          const masksWsOutage =
            available && isAccountFeedDisconnected() && get().agentAvailability !== null;

          if (!masksWsOutage && get().agentAvailability !== available) {
            get().setAgentAvailability(available);
          }

          return available;
        })();

        try {
          return await agentHealthCheckInFlight;
        } finally {
          agentHealthCheckInFlight = null;
        }
      },
      startAgentHealthCheck: () => {
        if (agentHealthCheckTimer) {
          return;
        }

        void get().checkAgentAvailability();

        agentHealthCheckTimer = setInterval(() => {
          void get().checkAgentAvailability();
        }, AGENT_HEALTH_CHECK_INTERVAL_MS);
      },

      refreshSessionsIndex: async () => {
        if (sessionsIndexRefreshInFlight) {
          return sessionsIndexRefreshInFlight;
        }

        sessionsIndexRefreshInFlight = (async () => {
          try {
            // Run one trailing read for changes delivered during restoration.
            // Explicit refreshes after feed resets have their own path.
            if (initialSessionsIndexLoad) await initialSessionsIndexLoad.catch(() => undefined);
            await get().refreshChats();
          } catch (e) {
            // Best-effort: backend may be down during startup/restart.
            console.warn("[AppStore] refreshChats failed:", e);
          }
        })();

        try {
          return await sessionsIndexRefreshInFlight;
        } finally {
          sessionsIndexRefreshInFlight = null;
        }
      },

      startSessionsIndexSync: (initialLoad) => {
        if (sessionsIndexSyncTimer) {
          return;
        }

        if (initialLoad) {
          initialSessionsIndexLoad = initialLoad;
          void initialLoad.then(
            () => { initialSessionsIndexLoad = null; },
            () => {
              initialSessionsIndexLoad = null;
              void get().refreshSessionsIndex();
            },
          );
        } else {
          void get().refreshSessionsIndex();
        }

        sessionsIndexSyncTimer = setInterval(() => {
          void get().refreshSessionsIndex();
        }, SESSION_INDEX_SYNC_INTERVAL_MS);
      },
    })),
    { name: "AppStore" },
  ),
);

const getChatLookup = (chats: ReadonlyArray<ChatItem>): Map<string, ChatItem> => {
  const cached = chatLookupCache.get(chats);
  if (cached) {
    return cached;
  }

  const lookup = new Map(chats.map((chat) => [chat.id, chat]));
  chatLookupCache.set(chats, lookup);
  return lookup;
};

export const selectSessionById =
  (sessionId: string | null) =>
  (state: AppState): ChatItem | null => {
    if (!sessionId) {
      return null;
    }

    return getChatLookup(state.chats).get(sessionId) ?? null;
  };

export const selectCurrentChat = (state: AppState): ChatItem | null => {
  if (!state.currentSessionId) {
    return null;
  }

  return getChatLookup(state.chats).get(state.currentSessionId) ?? null;
};

export const selectCurrentMessages = (state: AppState): Message[] =>
  selectCurrentChat(state)?.messages ?? [];

const applyStoredProxyAuth = async (): Promise<boolean> => {
  const storedAuth = readStoredProxyAuth();
  if (!storedAuth) {
    return false;
  }

  try {
    await serviceFactory.setProxyAuth(storedAuth);
    return true;
  } catch (error) {
    console.error("Failed to apply stored proxy auth during startup:", error);
    return false;
  }
};

const bootstrapProxyAuthGate = async (): Promise<boolean> => {
  try {
    const config = await bambooConfigStore.getState().loadConfig();
    const mode =
      typeof config?.proxy_auth_mode === "string"
        ? config.proxy_auth_mode
        : DEFAULT_PROXY_AUTH_MODE;

    if (mode !== REQUIRED_PROXY_AUTH_MODE) {
      await applyStoredProxyAuth();
      return false;
    }

    // If the backend already has proxy auth configured (e.g. loaded from encrypted
    // config on disk), do not gate startup on localStorage.
    const status = await bambooConfigStore.getState().loadProxyAuthStatus({ force: true });
    if (status?.configured) {
      return false;
    }

    const hasAppliedStoredAuth = await applyStoredProxyAuth();
    if (hasAppliedStoredAuth) {
      return false;
    }

    appStore.setState((state) => ({
      ...state,
      models: [],
      selectedModel: undefined,
      modelsError:
        "Proxy auth mode is set to required. Please configure proxy username/password and apply it.",
      isLoadingModels: false,
    }));

    return true;
  } catch (error) {
    console.error("Failed to evaluate startup proxy auth mode:", error);
    return false;
  }
};

// Staged bootstrap — split into critical vs deferred work so the first useful
// UI (chat shell + session list) appears without waiting for models / prompts.
let isInitialized = false;
let isCriticalDone = false;
let deferredBootstrapPromise: Promise<void> | null = null;

/**
 * Critical bootstrap — loads only what the chat shell needs to render:
 * provider defaults + session list.  Callers should `await` this before
 * rendering the main layout, then fire-and-forget `bootstrapDeferred()`.
 */
const bootstrapCritical = async (force: boolean = false, preferredSessionId?: string | null): Promise<void> => {
  if (isInitialized && !force) {
    return;
  }
  isInitialized = true;

  const live = import.meta.env.MODE !== "test";
  if (live) {
    // Primary real-time channel: one resumable account change-feed that pushes
    // cross-session updates (created/deleted/cleared/title/pinned/message/task)
    // and drives agent availability from its connection state.
    startAccountFeed();
    // Retained as a low-frequency self-healing fallback alongside the feed —
    // recovers from any missed window without the old high-frequency polling.
    appStore.getState().startAgentHealthCheck();
  }

  // Reading membership is independent of provider settings. The session loader
  // waits for those defaults before selecting a session or replaying its state.
  const isVitestRuntime =
    typeof globalThis !== "undefined" &&
    "__vitest_worker__" in (globalThis as Record<string, unknown>);
  const providerReady = isVitestRuntime ? undefined
    : providerStore.getState().loadProviderInstances().catch(() => {
      // The provider store owns the explicit unavailable/incompatible state.
    });

  const initialLoad = appStore.getState().loadChats(preferredSessionId, providerReady);
  if (live) appStore.getState().startSessionsIndexSync(initialLoad);
  await initialLoad;

  isCriticalDone = true;
};

/**
 * Deferred bootstrap — fetches models, resolves proxy-auth gate, and loads
 * system prompts.  None of these block the initial shell render.
 * Errors are logged but never prevent the UI from being interactive.
 */
const bootstrapDeferred = async (): Promise<void> => {
  if (!isCriticalDone) {
    return;
  }

  if (deferredBootstrapPromise) {
    return deferredBootstrapPromise;
  }

  deferredBootstrapPromise = (async () => {
    try {
      const shouldSkipModelBootstrap = await bootstrapProxyAuthGate();

      if (!shouldSkipModelBootstrap) {
        await appStore.getState().fetchModels();
      }

      await appStore.getState().loadSystemPrompts();
    } catch (error) {
      console.error("[AppStore] Deferred bootstrap failed:", error);
    }
  })();

  return deferredBootstrapPromise;
};

/**
 * Backward-compatible wrapper: runs critical path, then deferred in background.
 * Existing callers (App.tsx) can continue to call this without changes.
 */
const initializeStore = async (force: boolean = false, preferredSessionId?: string | null): Promise<void> => {
  await bootstrapCritical(force, preferredSessionId);
  // Fire-and-forget — deferred work must not block the shell from rendering.
  bootstrapDeferred().catch((err) => {
    console.error("[AppStore] Deferred bootstrap error:", err);
  });
};

// Export for explicit initialization by App.tsx after setup is complete.
// Also export staged variants for callers that want finer control.
export { initializeStore, bootstrapCritical, bootstrapDeferred };

// Execution-state selectors
export {
  selectExecutionState,
  selectExecutionPhase,
  selectIsBusy,
  selectIsStreaming,
  selectIsAwaitingUser,
  selectIsInputLocked,
  selectCanCancel,
  selectShouldObserve,
  selectActiveToolCalls,
  selectPendingQuestion,
  selectPendingChildApproval,
  selectRespondMode,
  selectChildren,
  selectChildrenSnapshot,
  selectGeneration,
  selectRailModel,
  selectExecutionByPane,
} from "./selectors/executionSelectors";
