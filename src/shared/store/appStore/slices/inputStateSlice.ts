import type { StateCreator } from "zustand/vanilla";
import type { AppState } from "../";
import {
  isReasoningEffortSelection,
  type ReasoningEffortSelection,
} from "@shared/utils/reasoningEffort";
import { StorageManager, INPUT_THINKING_MODE_BY_DRAFT_STORAGE_KEY } from "@services/storage/StorageManager";
import { isThinkingMode, type ThinkingMode } from "@services/chat/AgentService";

// Attachment type (same as in InputContainer)
export interface Attachment {
  id: string;
  base64: string;
  name: string;
  size: number;
  type: string;
}

// A one-shot choice follows its own draft. A restored session id with a
// different birth token must never inherit the previous session's override.
export type DraftTeam = { enabled: boolean; birthToken?: string };

// Input state for a single chat session
export interface InputState {
  content: string;
  /** Runtime-only CAS token. Every content mutation receives a unique value. */
  contentRevision: number;
  /** Imported, restored and quoted content is excluded from predictions and automatic recovery. */
  protectedDraft?: boolean;
  referenceText: string | null;
  attachments: Attachment[];
  /** Explicit picker state. Missing means follow the configured/session value. */
  reasoningEffort?: ReasoningEffortSelection;
  /** Unsubmitted Root choice; existing-session mode authority comes from Bamboo. */
  thinkingMode?: ThinkingMode;
  thinkingModeRevision?: number;
  team?: DraftTeam;
}

export interface InputStateSliceState {
  // Map of sessionId to input state
  inputStates: Record<string, InputState>;
}

type DraftContext = Pick<InputState, "attachments" | "referenceText">;

export interface InputStateSliceActions {
  // Set input content for a chat
  setInputContent: (sessionId: string, content: string) => void;
  // Replace content only if no writer has changed it since expectedRevision
  setInputContentIfRevision: (
    sessionId: string,
    expectedRevision: number,
    content: string,
    options?: { protect: DraftContext } | { undoProtection: DraftContext },
  ) => boolean;
  takeSubmittedDraft: (sessionId: string, expected: InputState) => InputState | undefined;
  fillEmptyDraft: (
    sessionId: string,
    expected: Pick<InputState, "contentRevision" | "attachments">,
    draft: Pick<InputState, "content" | "attachments">,
  ) => boolean;
  // Atomically move the text and images together, only into an empty target draft.
  moveInputContentIfRevision: (
    sourceSessionId: string,
    expected: Pick<InputState, "contentRevision" | "attachments">,
    targetSessionId: string,
  ) => boolean;
  // Set reference text for a chat
  setReferenceText: (sessionId: string, referenceText: string | null) => void;
  // Set attachments for a chat
  setAttachments: (sessionId: string, attachments: Attachment[]) => void;
  // Set reasoning effort for a chat
  setInputReasoningEffort: (
    sessionId: string,
    reasoningEffort: ReasoningEffortSelection,
  ) => void;
  // Remove a draft/session-local picker override.
  clearInputReasoningEffort: (sessionId: string) => void;
  setInputTeam: (key: string, choice: DraftTeam) => void;
  clearInputTeamIfCurrent: (key: string, choice: DraftTeam) => void;
  setInputThinkingMode: (draftKey: string, mode: ThinkingMode) => boolean;
  clearInputThinkingModeIfRevision: (draftKey: string, revision: number) => boolean;
  // Clear all input state for a chat
  clearInputState: (sessionId: string) => void;
  // Get input state for a chat (returns default if not found)
  getInputState: (sessionId: string) => InputState;
}

export type InputStateSlice = InputStateSliceState & InputStateSliceActions;

function editDraft(current: InputState, change: Partial<InputState>): InputState {
  const next = { ...current, ...change };
  if (!next.content && !next.attachments.length) delete next.protectedDraft;
  return next;
}

const INPUT_REASONING_BY_SESSION_LS_KEY = "chat_input_reasoning_by_session_v1";

const DEFAULT_INPUT_STATE: InputState = {
  content: "",
  contentRevision: 0,
  referenceText: null,
  attachments: [],
};

// A module-lifetime sequence avoids same-value ABA across panes and component
// remounts. In-flight browser requests cannot survive a full JavaScript runtime
// restart, so this token intentionally does not need persistence.
let inputContentRevisionSequence = 0;

const nextInputContentRevision = (): number => {
  inputContentRevisionSequence += 1;
  return inputContentRevisionSequence;
};

const readReasoningBySession = (): Record<string, ReasoningEffortSelection> => {
  if (typeof window === "undefined") {
    return {};
  }
  try {
    const raw = localStorage.getItem(INPUT_REASONING_BY_SESSION_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const next: Record<string, ReasoningEffortSelection> = {};
    for (const [sessionId, value] of Object.entries(parsed || {})) {
      if (isReasoningEffortSelection(value)) {
        next[sessionId] = value;
      }
    }
    return next;
  } catch {
    return {};
  }
};

const writeReasoningBySession = (value: Record<string, ReasoningEffortSelection>) => {
  if (typeof window === "undefined") {
    return;
  }
  try {
    localStorage.setItem(INPUT_REASONING_BY_SESSION_LS_KEY, JSON.stringify(value));
  } catch {
    // ignore localStorage quota/security errors
  }
};

export const readPersistedInputReasoningEffort = (
  sessionId: string,
): ReasoningEffortSelection | undefined => {
  // New-session sentinels are ephemeral. Their initial value must come from
  // Provider Settings, never a stale previous draft or legacy "last used" key.
  if (sessionId === "" || sessionId === "__new_chat_pane2__") return undefined;
  const bySession = readReasoningBySession();
  if (isReasoningEffortSelection(bySession[sessionId])) {
    return bySession[sessionId];
  }
  return undefined;
};

const defaultInputStateForSession = (sessionId: string): InputState => {
  const reasoningEffort = readPersistedInputReasoningEffort(sessionId);
  const thinkingMode = readThinkingModes()[sessionId];
  return {
    ...DEFAULT_INPUT_STATE,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(thinkingMode ? { thinkingMode, thinkingModeRevision: nextInputContentRevision() } : {}),
  };
};

const readThinkingModes = (): Record<string, ThinkingMode> => {
  const modes: Record<string, ThinkingMode> = Object.create(null);
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(INPUT_THINKING_MODE_BY_DRAFT_STORAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return modes;
    for (const [key, value] of Object.entries(parsed)) {
      if (isThinkingMode(value)) modes[key] = value;
    }
  } catch { /* No persisted choice is safer than accepting malformed data. */ }
  return modes;
};

const writeThinkingModes = (modes: Record<string, ThinkingMode>): boolean => {
  try {
    const raw = JSON.stringify(modes);
    localStorage.setItem(INPUT_THINKING_MODE_BY_DRAFT_STORAGE_KEY, raw);
    return localStorage.getItem(INPUT_THINKING_MODE_BY_DRAFT_STORAGE_KEY) === raw;
  } catch { return false; }
};

export const createInputStateSlice: StateCreator<AppState, [], [], InputStateSlice> = (
  set,
  get,
) => ({
  // State
  inputStates: {},

  // Set input content for a chat
  setInputContent: (sessionId, content) =>
    set((state) => ({
      inputStates: {
        ...state.inputStates,
        [sessionId]: editDraft(state.inputStates[sessionId] || defaultInputStateForSession(sessionId), {
          content, contentRevision: nextInputContentRevision(),
        }),
      },
    })),

  setInputContentIfRevision: (sessionId, expectedRevision, content, options) => {
    let replaced = false;
    set((state) => {
      const current = state.inputStates[sessionId] || defaultInputStateForSession(sessionId);
      if (current.contentRevision !== expectedRevision) return state;
      // Image and reference edits do not advance the text revision. Check
      // both before publishing protected text to any draft subscribers.
      const expected = options && ("protect" in options ? options.protect : options.undoProtection);
      if (expected && (current.attachments !== expected.attachments ||
          current.referenceText !== expected.referenceText)) return state;
      replaced = true;
      const next = editDraft(current, {
        content, contentRevision: nextInputContentRevision(),
        ...(options && "protect" in options ? { protectedDraft: true } : {}),
      });
      // Only an editor history event restoring an ordinary draft can
      // release non-empty text. Images have a separate protection lifetime.
      if (options && "undoProtection" in options && !current.attachments.length) delete next.protectedDraft;
      return {
        inputStates: {
          ...state.inputStates,
          [sessionId]: next,
        },
      };
    });
    return replaced;
  },

  // Clear one submitted revision atomically. A later failure can only restore
  // into this exact empty draft, even if the next writer types and erases.
  takeSubmittedDraft: (sessionId, expected) => {
    let released: InputState | undefined;
    set((state) => {
      const current = state.inputStates[sessionId];
      if (!current || current.contentRevision !== expected.contentRevision ||
          current.attachments !== expected.attachments || current.referenceText !== expected.referenceText) return state;
      released = editDraft(current, { content: "", attachments: [], contentRevision: nextInputContentRevision() });
      return { inputStates: { ...state.inputStates, [sessionId]: released } };
    });
    return released;
  },

  // An exchange must not expose a text-only intermediate draft to subscribers.
  fillEmptyDraft: (sessionId, expected, draft) => {
    let filled = false;
    set((state) => {
      const current = state.inputStates[sessionId] || defaultInputStateForSession(sessionId);
      if (current.contentRevision !== expected.contentRevision || current.attachments !== expected.attachments ||
          current.content || current.attachments.length || current.referenceText) return state;
      filled = true;
      return { inputStates: {
        ...state.inputStates,
        [sessionId]: {
          ...current, content: draft.content, attachments: draft.attachments, protectedDraft: true,
          contentRevision: nextInputContentRevision(),
        },
      } };
    });
    return filled;
  },

  moveInputContentIfRevision: (sourceSessionId, expected, targetSessionId) => {
    let moved = false;
    set((state) => {
      const source = state.inputStates[sourceSessionId] ||
        defaultInputStateForSession(sourceSessionId);
      const target = state.inputStates[targetSessionId] ||
        defaultInputStateForSession(targetSessionId);
      if (source.contentRevision !== expected.contentRevision || source.attachments !== expected.attachments ||
          target.content || target.attachments.length || target.referenceText) return state;
      moved = true;
      return {
        inputStates: {
          ...state.inputStates,
          [sourceSessionId]: editDraft(source, {
            attachments: [], content: "", contentRevision: nextInputContentRevision(),
          }),
          [targetSessionId]: {
            ...target,
            ...(source.protectedDraft ? { protectedDraft: true } : {}),
            attachments: source.attachments,
            content: source.content,
            contentRevision: nextInputContentRevision(),
          },
        },
      };
    });
    return moved;
  },

  // Set reference text for a chat
  setReferenceText: (sessionId, referenceText) =>
    set((state) => ({
      inputStates: {
        ...state.inputStates,
        [sessionId]: {
          ...(state.inputStates[sessionId] || defaultInputStateForSession(sessionId)),
          referenceText,
        },
      },
    })),

  // Set attachments for a chat
  setAttachments: (sessionId, attachments) =>
    set((state) => ({
      inputStates: {
        ...state.inputStates,
        [sessionId]: editDraft(state.inputStates[sessionId] || defaultInputStateForSession(sessionId), { attachments }),
      },
    })),

  // Set reasoning effort for a chat
  setInputReasoningEffort: (sessionId, reasoningEffort) => {
    set((state) => ({
      inputStates: {
        ...state.inputStates,
        [sessionId]: {
          ...(state.inputStates[sessionId] || defaultInputStateForSession(sessionId)),
          reasoningEffort,
        },
      },
    }));

    // New-session picks are one-shot and stay in memory. Once the server
    // acknowledges the new session, ChatPane clears the sentinel selection.
    if (sessionId !== "" && sessionId !== "__new_chat_pane2__") {
      const bySession = readReasoningBySession();
      bySession[sessionId] = reasoningEffort;
      writeReasoningBySession(bySession);

      // Also persist session-local picker state to IndexedDB.
      const manager = StorageManager.getInstance();
      manager.saveInputReasoning(sessionId, reasoningEffort).catch(() => {});
    }
  },

  clearInputReasoningEffort: (sessionId) => {
    set((state) => {
      const current = state.inputStates[sessionId];
      if (!current || current.reasoningEffort === undefined) return state;
      const { reasoningEffort: _reasoningEffort, ...rest } = current;
      return {
        inputStates: {
          ...state.inputStates,
          [sessionId]: rest,
        },
      };
    });

    const bySession = readReasoningBySession();
    if (Object.prototype.hasOwnProperty.call(bySession, sessionId)) {
      delete bySession[sessionId];
      writeReasoningBySession(bySession);
    }
    StorageManager.getInstance().saveInputReasoning(sessionId, null).catch(() => {});
  },

  setInputTeam: (key, team) => set((state) => ({
    inputStates: {
      ...state.inputStates,
      [key]: { ...(state.inputStates[key] ?? defaultInputStateForSession(key)), team },
    },
  })),

  clearInputTeamIfCurrent: (key, choice) => set((state) => {
    const current = state.inputStates[key];
    if (current?.team !== choice) return state;
    const { team: _team, ...rest } = current;
    return { inputStates: { ...state.inputStates, [key]: rest } };
  }),

  setInputThinkingMode: (draftKey, mode) => {
    if (!isThinkingMode(mode)) return false;
    const modes = readThinkingModes();
    modes[draftKey] = mode;
    if (!writeThinkingModes(modes)) return false;
    set((state) => ({
      inputStates: {
        ...state.inputStates,
        [draftKey]: {
          ...(state.inputStates[draftKey] || defaultInputStateForSession(draftKey)),
          thinkingMode: mode,
          thinkingModeRevision: nextInputContentRevision(),
        },
      },
    }));
    StorageManager.getInstance().saveInputThinkingMode(draftKey, mode).catch(() => {});
    return true;
  },

  clearInputThinkingModeIfRevision: (draftKey, revision) => {
    const current = get().inputStates[draftKey];
    if (!current || current.thinkingMode === undefined || current.thinkingModeRevision !== revision) return false;
    const modes = readThinkingModes();
    // Another tab's differing choice must not be cleared by this ACK either.
    if (modes[draftKey] !== current.thinkingMode) return false;
    delete modes[draftKey];
    if (!writeThinkingModes(modes)) return false;
    const { thinkingMode: _mode, ...rest } = current;
    set((state) => ({ inputStates: {
      ...state.inputStates, [draftKey]: { ...rest, thinkingModeRevision: nextInputContentRevision() },
    } }));
    StorageManager.getInstance().saveInputThinkingMode(draftKey, null).catch(() => {});
    return true;
  },

  // Clear all input state for a chat
  clearInputState: (sessionId) =>
    set((state) => {
      const { [sessionId]: _, ...remainingInputStates } = state.inputStates;
      return {
        inputStates: remainingInputStates,
      };
    }),

  // Get input state for a chat (returns default if not found)
  getInputState: (sessionId) => {
    return get().inputStates[sessionId] || defaultInputStateForSession(sessionId);
  },
});
