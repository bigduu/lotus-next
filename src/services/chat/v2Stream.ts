/**
 * Unified v2 WebSocket client (`GET {origin}/v2/stream`) — THE live transport.
 *
 * A module-level singleton managing ONE WebSocket shared by the account feed
 * and every per-session agent subscription. lotus-next is WSS-only: there is
 * no SSE transport and no fallback — a backend without `/v2/stream` is not
 * supported.
 *
 * Protocol (JSON text frames by default):
 *  - Client to server: {type:"hello"} (optional; no token on loopback/local),
 *    {type:"subscribe", ch:"feed", since}, {type:"subscribe", ch:"agent.<sid>"},
 *    {type:"unsubscribe", ch}, {type:"stop", session_id}, {type:"ping"}.
 *  - Server to client: an exact {type:"welcome"} acknowledgement, followed by
 *    event envelope {ch, seq, event} and control envelope
 *    {ch, seq, control:{type:"terminal"|"feed_reset"|"keepalive", ...}}, or
 *    {type:"pong"}.
 *
 * Wire encoding (opt-in MessagePack): by default the socket speaks JSON text
 * frames. When `isApiV2MsgpackEnabled()` is on, the socket is opened offering
 * the `bamboo.v2.msgpack` subprotocol via `Sec-WebSocket-Protocol`; the SAME
 * envelope schema is then carried as MessagePack binary frames. The active
 * encoding is decided from the NEGOTIATED `ws.protocol` after open: if the
 * backend echoes `bamboo.v2.msgpack` we encode/decode msgpack, otherwise (an
 * older JSON-only backend leaves `ws.protocol` empty) we stay on JSON even
 * though we offered msgpack. JSON remains the default and is byte-for-byte
 * unchanged when the flag is off.
 *
 * Reconnect: a single bounded-backoff reconnect loop owns the socket — for
 * initial connect failures AND post-open drops alike (there is no fallback to
 * degrade to, so the loop simply keeps trying while subscriptions exist; the
 * UI reflects unavailability via `onError`). On every (re)connect only a
 * `hello` is sent first. ALL live channels are subscribed only after the
 * server's exact `welcome` acknowledgement (feed with its latest cursor,
 * agents with their sid). A `feed_reset` control clears the feed cursor so the
 * next (re)subscribe resyncs from scratch.
 *
 * Lifetime: the socket is opened lazily on the first subscribe and closed once
 * no subscriptions (feed or agent) remain.
 */
import type {
  AccountStreamHandlers,
  AgentEvent,
  AgentEventHandlers,
  ChangeEvent,
} from "./AgentService";
import { deviceHello, endPairing, onPairingEnded, pairingEnded, recheckDevice } from "../api/pairedDevice";
import { getRuntimeConfig } from "@/runtime/runtimeConfig";
import { debugLog, isApiV2MsgpackEnabled } from "@shared/utils/debugFlags";
import { decode as msgpackDecode, encode as msgpackEncode } from "@msgpack/msgpack";
import { parseChildActivity, type ChildActivity } from "./childActivity";
import { parseActorChannelFrame, validActorId, type ActorChangedEvent, type ActorSnapshotRequired } from "./actorChannel";

/** Subscription handle returned by a shared v2 channel. */
export interface FeedSubscription {
  close(): void;
}

export type MessageTerminalReason = "complete" | "cancelled" | "error";

export interface VisibleMessageItem {
  id: string;
  content: string;
  created_at: string;
}

export type MessageChannelEvent =
  | {
      type: "snapshot";
      version: number;
      messages: VisibleMessageItem[];
      history_committed: boolean;
      terminal?: MessageTerminalReason;
    }
  | { type: "started"; version: number; message_id: string; created_at: string }
  | {
      type: "delta";
      version: number;
      message_id: string;
      offset: number;
      content: string;
      created_at: string;
    }
  | { type: "discarded"; version: number; message_id: string };

export type MessageChannelControl =
  | { type: "gap"; skipped: number }
  | { type: "terminal"; reason: MessageTerminalReason }
  | { type: "history_committed"; version: number };

export interface MessageChannelHandlers {
  onEvent: (event: MessageChannelEvent) => void;
  onControl: (control: MessageChannelControl) => void;
}

export interface ActorChannelHandlers {
  onEvent: (event: ActorChangedEvent, seq: number) => void;
  onControl: (control: ActorSnapshotRequired) => void;
  onGap: () => void;
}

export interface ActorTreeSnapshotRequired {
  type: "actor_snapshot_required";
  reason: "initial" | "gap" | "changed" | "unavailable";
  cursor: string | null;
}

export interface ActorTreeChannelHandlers {
  onControl: (control: ActorTreeSnapshotRequired) => void;
  onGap: () => void;
}

/**
 * Dispatch a fully-parsed AgentEvent to the appropriate AgentEventHandlers
 * callback. Injected by AgentService so the WS path reuses its single
 * event-to-handler mapping (no logic fork).
 */
export type AgentEventDispatch = (event: AgentEvent, handlers: AgentEventHandlers) => void;

const MAX_BACKOFF_MS = 15_000;
const BASE_BACKOFF_MS = 500;
/** Browser-visible heartbeat interval; protocol Ping/Pong is hidden from JS. */
const HEARTBEAT_INTERVAL_MS = 15_000;
/** An acknowledged connection is half-open after this much inbound silence. */
const HEARTBEAT_STALE_MS = 40_000;
/** Check often enough to recover close to the documented stale threshold. */
const WATCHDOG_TICK_MS = 1_000;
/** Fail closed before Bamboo's longer authorization deadline can strand UI. */
const WELCOME_TIMEOUT_MS = 5_000;
/** A retained Actor replay must prove its prefix within this bounded interval. */
const ACTOR_REPLAY_TIMEOUT_MS = 5_000;

/**
 * The MessagePack subprotocol token offered via `Sec-WebSocket-Protocol` when
 * `isApiV2MsgpackEnabled()` is on, and echoed by the backend on the handshake
 * response when it supports binary frames. Must match the bamboo backend.
 */
const MSGPACK_SUBPROTOCOL = "bamboo.v2.msgpack";

interface FeedChannel {
  handlers: AccountStreamHandlers;
  /** Latest accepted cursor to (re)subscribe with. */
  since: number;
  /** A synchronous application failure stops this feed until explicit restart. */
  deliveryFailed: boolean;
  /** Cursor sent for this socket's exact subscribe epoch. */
  subscribedSince: number | null;
  /** Once an event is accepted, a later reset cannot belong to this subscribe. */
  acceptedInSubscription: boolean;
  /** At most one reset transition is valid for one subscribe epoch. */
  resetHandledInSubscription: boolean;
  /** Reset clears the resume cursor, but live events must still exceed its old floor. */
  postResetFloor: number | null;
}

interface AgentChannel {
  sessionId: string;
  handlers: AgentEventHandlers;
  dispatch: AgentEventDispatch;
  /** Resolves the subscribe Promise on a `terminal` control (or unsubscribe). */
  resolve: () => void;
}

interface MessageChannel {
  handlers: MessageChannelHandlers;
}

interface ActorResume {
  socket: WebSocket;
  anchorEpoch: string | null;
  anchorCursor: number | null;
  awaitingReset: boolean;
  resetCursor: number | null;
  failed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

interface ActorChannel {
  actorId: string;
  subscribers: Set<ActorChannelHandlers>;
  /** Public hub cursor, unrelated to agent or message sequence numbers. */
  cursor: number | null;
  gapNotified: boolean;
  lastControl: ActorSnapshotRequired | null;
  epoch: string | null;
  resume: ActorResume | null;
}

interface ActorTreeChannel {
  rootId: string;
  subscribers: Set<ActorTreeChannelHandlers>;
  /** Last authoritative REST snapshot cursor, never advanced by WS controls. */
  cursor: string | null;
  gapNotified: boolean;
  lastControl: ActorTreeSnapshotRequired | null;
}

type ServerFrame = {
  type?: string;
  ch?: string;
  seq?: number;
  delivery?: unknown;
  event?: unknown;
  control?: { type?: string; [key: string]: unknown };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
};

const isSafeNonNegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

// Keep the WebSocket boundary free of the REST client module and its runtime
// setup. Both boundaries accept the same canonical Bamboo tree token shape.
const treeCursor = (value: unknown): { scope: string; revision: number } | null => {
  if (typeof value !== "string") return null;
  const parts = /^at1-([0-9a-f]{64})-([1-9][0-9]*)$/.exec(value);
  if (!parts) return null;
  const revision = Number(parts[2]);
  return Number.isSafeInteger(revision) && revision > 0 ? { scope: parts[1], revision } : null;
};
const treeCursorCovers = (observed: string | null, required: string | null): boolean => {
  const latest = treeCursor(observed);
  const gap = treeCursor(required);
  return latest !== null && gap !== null && latest.scope === gap.scope && latest.revision >= gap.revision;
};

const isTerminalReason = (value: unknown): value is MessageTerminalReason =>
  value === "complete" || value === "cancelled" || value === "error";

const visibleMessageItem = (value: unknown): VisibleMessageItem | null => {
  if (!isRecord(value) || !hasExactKeys(value, ["id", "content", "created_at"])) return null;
  if (
    typeof value.id !== "string" ||
    typeof value.content !== "string" ||
    typeof value.created_at !== "string"
  ) {
    return null;
  }
  return value as unknown as VisibleMessageItem;
};

const messageEventFromFrame = (frame: ServerFrame): MessageChannelEvent | null => {
  if (
    frame.control !== undefined ||
    !isFeedCursor(frame.seq) ||
    !isRecord(frame.event) ||
    !hasExactKeys(frame as Record<string, unknown>, ["ch", "seq", "event"])
  ) {
    return null;
  }
  const event = frame.event;
  if (event.type === "snapshot") {
    const keys = event.terminal === undefined
      ? ["type", "version", "messages", "history_committed"]
      : ["type", "version", "messages", "history_committed", "terminal"];
    if (
      !hasExactKeys(event, keys) ||
      !isSafeNonNegativeInteger(event.version) ||
      !Array.isArray(event.messages) ||
      typeof event.history_committed !== "boolean" ||
      (event.terminal !== undefined && !isTerminalReason(event.terminal))
    ) {
      return null;
    }
    const messages = event.messages.map(visibleMessageItem);
    if (messages.some((message) => message === null)) return null;
    return { ...event, messages } as MessageChannelEvent;
  }
  if (event.type === "started") {
    if (
      !hasExactKeys(event, ["type", "version", "message_id", "created_at"]) ||
      !isSafeNonNegativeInteger(event.version) ||
      typeof event.message_id !== "string" ||
      typeof event.created_at !== "string"
    ) {
      return null;
    }
    return event as unknown as MessageChannelEvent;
  }
  if (event.type === "delta") {
    if (
      !hasExactKeys(event, ["type", "version", "message_id", "offset", "content", "created_at"]) ||
      !isSafeNonNegativeInteger(event.version) ||
      !isSafeNonNegativeInteger(event.offset) ||
      typeof event.message_id !== "string" ||
      typeof event.content !== "string" ||
      typeof event.created_at !== "string"
    ) {
      return null;
    }
    return event as unknown as MessageChannelEvent;
  }
  if (event.type === "discarded") {
    if (
      !hasExactKeys(event, ["type", "version", "message_id"]) ||
      !isSafeNonNegativeInteger(event.version) ||
      typeof event.message_id !== "string"
    ) {
      return null;
    }
    return event as unknown as MessageChannelEvent;
  }
  return null;
};

const messageControlFromFrame = (frame: ServerFrame): MessageChannelControl | null => {
  if (
    frame.event !== undefined ||
    !isFeedCursor(frame.seq) ||
    !isRecord(frame.control) ||
    !hasExactKeys(frame as Record<string, unknown>, ["ch", "seq", "control"])
  ) {
    return null;
  }
  const control = frame.control;
  if (
    control.type === "gap" &&
    hasExactKeys(control, ["type", "skipped"]) &&
    isSafeNonNegativeInteger(control.skipped)
  ) {
    return control as MessageChannelControl;
  }
  if (
    control.type === "terminal" &&
    hasExactKeys(control, ["type", "reason"]) &&
    isTerminalReason(control.reason)
  ) {
    return control as MessageChannelControl;
  }
  if (
    control.type === "history_committed" &&
    hasExactKeys(control, ["type", "version"]) &&
    isSafeNonNegativeInteger(control.version)
  ) {
    return control as MessageChannelControl;
  }
  return null;
};

/**
 * Feed cursors cross a JSON/MessagePack boundary before becoming JavaScript
 * numbers. Values outside the positive safe-integer range cannot be compared
 * losslessly and must never be acknowledged as durable progress.
 */
const isFeedCursor = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/**
 * Validate the stable outer-envelope/inner-change contract before domain code
 * sees a feed event. Bamboo deliberately repeats the same durable cursor in
 * both places; disagreement is protocol corruption, not a compatibility path.
 */
const feedChangeFromFrame = (frame: ServerFrame): ChangeEvent | null => {
  if (
    !isFeedCursor(frame.seq) ||
    frame.control !== undefined ||
    !isRecord(frame.event)
  ) {
    return null;
  }

  const change = frame.event;
  if (
    !isFeedCursor(change.seq) ||
    change.seq !== frame.seq ||
    typeof change.ts !== "string" ||
    (change.session_id !== undefined && typeof change.session_id !== "string") ||
    !isRecord(change.event) ||
    typeof change.event.type !== "string"
  ) {
    return null;
  }

  return change as unknown as ChangeEvent;
};

const feedResetCursorFromFrame = (frame: ServerFrame): number | null => {
  if (
    frame.seq !== 0 ||
    frame.event !== undefined ||
    !isRecord(frame.control) ||
    frame.control.type !== "feed_reset" ||
    !isFeedCursor(frame.control.from_seq)
  ) {
    return null;
  }
  return frame.control.from_seq;
};

/**
 * Liveness state belongs to one exact WebSocket epoch. Timers and document
 * callbacks capture this object and must prove it is still current before they
 * may send, mutate state, or tear anything down.
 */
interface SocketLiveness {
  socket: WebSocket;
  /** Only the current run and its replayable connection state belong to this socket. */
  agentRuns: Map<string, { start: AgentEvent; connection?: AgentEvent }>;
  phase: "awaiting-welcome" | "subscribing" | "ready";
  lastFrameAt: number;
  pingSent: boolean;
  heartbeatAckSeen: boolean;
  recoveryStarted: boolean;
  welcomeTimer: ReturnType<typeof setTimeout> | null;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  watchdogTimer: ReturnType<typeof setInterval> | null;
  visibilityListener: (() => void) | null;
}

let socket: WebSocket | null = null;
let connecting = false;
let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let intentionalClose = false;
/** True once a non-intentional drop happened; cleared only after protocol readiness. */
let droppedSinceOpen = false;
/** Protocol/liveness state for the exact currently-open socket epoch, if any. */
let socketLiveness: SocketLiveness | null = null;

/**
 * Listeners fired when the socket REOPENS after a non-intentional drop (never
 * on the first open). Agent-channel events emitted during the gap are lost
 * (replay covers critical state only, not token deltas), so consumers use this
 * to reconcile the open conversation immediately instead of waiting for the
 * terminal frame.
 */
const reconnectedListeners = new Set<() => void>();

/** Register a reconnected listener; returns an unsubscribe function. */
export const onReconnected = (listener: () => void): (() => void) => {
  reconnectedListeners.add(listener);
  return () => reconnectedListeners.delete(listener);
};

/**
 * Whether the shared v2 socket is physically OPEN. This deliberately does not
 * imply that Bamboo acknowledged hello or that subscriptions are usable;
 * callers that need account-feed readiness must use {@link isFeedOpen}.
 */
export const isSocketOpen = (): boolean =>
  socket !== null && socket.readyState === WebSocket.OPEN;

const isSocketReady = (expectedSocket: WebSocket | null = socket): boolean => {
  const liveness = socketLiveness;
  return (
    expectedSocket !== null &&
    socket === expectedSocket &&
    expectedSocket.readyState === WebSocket.OPEN &&
    liveness !== null &&
    liveness.socket === expectedSocket &&
    liveness.phase === "ready"
  );
};

let feedChannel: FeedChannel | null = null;

/** Whether the account feed itself is usable on the shared socket. */
export const isFeedOpen = (): boolean =>
  isSocketReady() &&
  feedChannel !== null &&
  !feedChannel.deliveryFailed &&
  feedChannel.subscribedSince !== null;

/** The open account-feed connection lifetime used to fence local UI feedback. */
export const feedConnectionIdentity = (): object | null => isFeedOpen() ? socketLiveness : null;
// Multiple local subscribers may watch the SAME session, so each channel holds
// a SET of subscribers. One subscribe/unsubscribe frame per wire channel.
const agentChannels = new Map<string, Set<AgentChannel>>();
const messageChannels = new Map<string, Set<MessageChannel>>();
interface ChildActivityChannel {
  scope: string;
  seq: number;
  latest: ChildActivity | null;
  subscribers: Set<(value: ChildActivity | null) => void>;
}
const activityChannels = new Map<string, ChildActivityChannel>();
const actorChannels = new Map<string, ActorChannel>();
const actorTreeChannels = new Map<string, ActorTreeChannel>();

const agentCh = (sessionId: string): string => `agent.${sessionId}`;
const messageCh = (sessionId: string): string => `message.${sessionId}`;
const actorCh = (actorId: string): string => `actor.${actorId}`;
const actorTreeCh = (rootId: string): string => `tree.${rootId}`;

const hasSubscriptions = (): boolean =>
  (feedChannel !== null && !feedChannel.deliveryFailed) ||
  agentChannels.size > 0 ||
  messageChannels.size > 0 ||
  activityChannels.size > 0 ||
  actorChannels.size > 0 ||
  actorTreeChannels.size > 0;

const treeControlFromFrame = (frame: ServerFrame, rootId: string): ActorTreeSnapshotRequired | null => {
  if (!isRecord(frame) || !hasExactKeys(frame, ["ch", "seq", "control"]) || frame.ch !== actorTreeCh(rootId)
    || !isRecord(frame.control) || !hasExactKeys(frame.control, ["type", "reason", "cursor"])
    || frame.control.type !== "actor_snapshot_required") return null;
  const reason = frame.control.reason;
  if (reason !== "initial" && reason !== "gap" && reason !== "changed" && reason !== "unavailable") return null;
  const cursor = frame.control.cursor;
  if (cursor === null) {
    if (frame.seq !== 0 || reason === "changed") return null;
  } else {
    const parsed = treeCursor(cursor);
    if (!parsed || frame.seq !== parsed.revision || reason === "unavailable") return null;
  }
  return { type: "actor_snapshot_required", reason, cursor: cursor as string | null };
};

/**
 * Whether the LIVE socket negotiated the MessagePack subprotocol. Decided from
 * the post-handshake `ws.protocol`: only when the backend echoes
 * `bamboo.v2.msgpack` do we encode/decode binary. If we offered msgpack but the
 * backend did not echo it (older JSON-only backend → empty `ws.protocol`), this
 * is false and we stay on JSON. Safe to call any time; defaults to JSON.
 */
const isMsgpackActive = (ws: WebSocket): boolean => ws.protocol === MSGPACK_SUBPROTOCOL;

const sendOnSocket = (ws: WebSocket, payload: Record<string, unknown>): boolean => {
  if (socket === ws && ws.readyState === WebSocket.OPEN) {
    try {
      // Encoding is chosen from the post-open `ws.protocol`, so frames queued
      // before open (flushed after welcome via subscribeAll) get the correct
      // negotiated encoding — the handshake has completed by the time we send.
      ws.send(isMsgpackActive(ws) ? msgpackEncode(payload) : JSON.stringify(payload));
      return true;
    } catch {
      debugLog("[v2Stream]", "send.error", { type: payload.type });
    }
  }
  return false;
};

const send = (payload: Record<string, unknown>): boolean =>
  socket !== null && sendOnSocket(socket, payload);

/**
 * Dispatch Stop on the already-authorized realtime connection.
 *
 * Stop is control-plane traffic, not a queued chat message.  Returning `true`
 * means the frame was handed to the live socket synchronously. Callers may use
 * REST only when this returns `false`; duplicating a session-scoped Stop across
 * transports could otherwise race with a newly-started run for the same session.
 */
export const stopAgent = (sessionId: string): boolean => {
  if (!sessionId || !isSocketReady()) return false;
  return send({ type: "stop", session_id: sessionId });
};

const sendFeedSubscribe = (channel: FeedChannel, ws: WebSocket): boolean => {
  const subscribedSince = channel.since;
  channel.subscribedSince = null;
  channel.acceptedInSubscription = false;
  channel.resetHandledInSubscription = false;
  if (!sendOnSocket(ws, { type: "subscribe", ch: "feed", since: subscribedSince })) {
    return false;
  }
  channel.subscribedSince = subscribedSince;
  return true;
};

/**
 * Isolate only the durable feed when its subscription or acknowledgement
 * boundary fails. The shared socket and agent channels remain live; recovery
 * requires the feed owner to close and create a fresh subscription explicitly.
 */
const failFeedDelivery = (
  channel: FeedChannel,
  operation: "subscribe" | "apply event" | "apply reset",
  error: unknown,
): void => {
  console.warn(`Failed to ${operation} v2 feed:`, error);
  if (feedChannel !== channel || channel.deliveryFailed) return;

  channel.deliveryFailed = true;
  channel.subscribedSince = null;
  if (isSocketReady()) send({ type: "unsubscribe", ch: "feed" });
  try {
    channel.handlers.onError?.();
  } catch (onErrorFailure) {
    console.warn("Failed to report v2 feed handler error:", onErrorFailure);
  }
  closeIfIdle();
};

const clearActorResume = (channel: ActorChannel): void => {
  if (channel.resume?.timer !== null && channel.resume?.timer !== undefined) {
    clearTimeout(channel.resume.timer);
  }
  channel.resume = null;
};

const notifyActorGap = (channel: ActorChannel): void => {
  if (channel.resume) channel.resume.failed = true;
  channel.epoch = null;
  if (channel.gapNotified) return;
  channel.gapNotified = true;
  for (const handlers of [...channel.subscribers]) {
    try {
      handlers.onGap();
    } catch (error) {
      debugLog("[v2Stream]", "actor.gap_listener_error", { error });
    }
  }
};

const sendActorSubscribe = (channel: ActorChannel, ch: string, ws: WebSocket): boolean => {
  clearActorResume(channel);
  const pending: ActorResume = {
    socket: ws, anchorEpoch: channel.epoch, anchorCursor: channel.cursor,
    awaitingReset: true, resetCursor: null, failed: false, timer: null,
  };
  channel.resume = pending;
  if (pending.anchorEpoch !== null && pending.anchorCursor !== null) {
    pending.timer = setTimeout(() => {
      if (socket !== ws || actorChannels.get(ch) !== channel || channel.resume !== pending) return;
      clearActorResume(channel);
      notifyActorGap(channel);
    }, ACTOR_REPLAY_TIMEOUT_MS);
  }
  return sendOnSocket(ws, {
    type: "subscribe", ch,
    ...(channel.cursor === null ? {} : { since: channel.cursor }),
    actor_resume: { epoch: channel.epoch },
  });
};

/** Subscribe every current registry entry for one exact acknowledged socket. */
const subscribeAll = (ws: WebSocket): boolean => {
  if (feedChannel && !feedChannel.deliveryFailed) {
    if (!sendFeedSubscribe(feedChannel, ws)) return false;
  }
  for (const ch of agentChannels.keys()) {
    if (!sendOnSocket(ws, { type: "subscribe", ch })) return false;
  }
  for (const ch of messageChannels.keys()) {
    if (!sendOnSocket(ws, { type: "subscribe", ch })) return false;
  }
  for (const ch of activityChannels.keys()) {
    if (!sendOnSocket(ws, { type: "subscribe", ch })) return false;
  }
  for (const [ch, channel] of actorChannels) {
    if (!sendActorSubscribe(channel, ch, ws)) return false;
  }
  for (const [ch, channel] of actorTreeChannels) {
    if (!sendOnSocket(ws, channel.cursor === null
      ? { type: "subscribe_tree", ch }
      : { type: "subscribe_tree", ch, cursor: channel.cursor })) return false;
  }
  return true;
};

const clearReconnectTimer = (): void => {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
};

const scheduleReconnect = (): void => {
  if (!hasSubscriptions() || intentionalClose) return;
  if (reconnectTimer) return;
  const delay = Math.min(BASE_BACKOFF_MS * 2 ** reconnectAttempts, MAX_BACKOFF_MS);
  reconnectAttempts += 1;
  debugLog("[v2Stream]", "reconnect.schedule", { attempt: reconnectAttempts, delay });
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
};

const notifyAgentGap = (ch: string): void => {
  for (const subscriber of [...(agentChannels.get(ch) ?? [])]) {
    try {
      subscriber.handlers.onAgentObservationGap?.();
    } catch (error) {
      debugLog("[v2Stream]", "agent.gap.listener_error", { error });
    }
  }
};

const clearSocketLiveness = (expectedSocket?: WebSocket): void => {
  const liveness = socketLiveness;
  if (!liveness || (expectedSocket && liveness.socket !== expectedSocket)) return;

  if (liveness.welcomeTimer !== null) {
    clearTimeout(liveness.welcomeTimer);
    liveness.welcomeTimer = null;
  }
  if (liveness.heartbeatTimer !== null) {
    clearInterval(liveness.heartbeatTimer);
    liveness.heartbeatTimer = null;
  }
  if (liveness.watchdogTimer !== null) {
    clearInterval(liveness.watchdogTimer);
    liveness.watchdogTimer = null;
  }
  if (liveness.visibilityListener && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", liveness.visibilityListener);
    liveness.visibilityListener = null;
  }
  for (const channel of [...actorChannels.values()]) {
    const pending = channel.resume;
    if (pending?.socket !== liveness.socket) continue;
    // An interrupted, partially received prefix has not proved its producer.
    // Preserve the visible hints, but never claim this interval was recovered.
    if (pending.anchorEpoch !== null && channel.cursor !== pending.anchorCursor) notifyActorGap(channel);
    clearActorResume(channel);
  }
  if (socketLiveness === liveness) socketLiveness = null;
  for (const ch of liveness.agentRuns.keys()) notifyAgentGap(ch);
};

/**
 * Close only the expected socket epoch. This identity check keeps a late timer
 * or browser callback from an old connection from tearing down its replacement.
 */
const teardownSocket = (expectedSocket?: WebSocket): boolean => {
  const current = socket;
  if (!current || (expectedSocket && current !== expectedSocket)) return false;

  clearSocketLiveness(current);
  current.onopen = null;
  current.onmessage = null;
  current.onerror = null;
  current.onclose = null;
  try {
    current.close();
  } catch {
    /* ignore */
  }
  if (socket === current) socket = null;
  return true;
};

const reportUnavailable = (): void => {
  for (const channel of activityChannels.values()) {
    channel.seq = 0;
    channel.latest = null;
    for (const listener of [...channel.subscribers]) {
      try { listener(null); } catch (error) {
        debugLog("[v2Stream]", "activity.gap_listener_error", { error });
      }
    }
  }
  try {
    feedChannel?.handlers.onError?.();
  } catch (error) {
    debugLog("[v2Stream]", "unavailable.listener_error", { error });
  }
};

/**
 * Fail one exact socket epoch without settling agent subscriptions. The live
 * registries and durable feed cursor survive so the bounded reconnect loop can
 * subscribe them again after the replacement socket is acknowledged.
 */
const failSocketEpoch = (liveness: SocketLiveness, reason: string): void => {
  if (
    socketLiveness !== liveness ||
    socket !== liveness.socket ||
    liveness.recoveryStarted
  ) {
    return;
  }

  liveness.recoveryStarted = true;
  if (feedChannel) {
    feedChannel.subscribedSince = null;
    feedChannel.acceptedInSubscription = false;
    feedChannel.resetHandledInSubscription = false;
  }
  droppedSinceOpen = true;
  debugLog("[v2Stream]", "epoch.unavailable", { reason });
  reportUnavailable();
  teardownSocket(liveness.socket);
  connecting = false;
  scheduleReconnect();
};

const forceReconnectStaleSocket = (liveness: SocketLiveness): void => {
  if (
    socketLiveness !== liveness ||
    socket !== liveness.socket ||
    liveness.recoveryStarted
  ) {
    return;
  }

  debugLog("[v2Stream]", "watchdog.stale_socket", {
    silentForMs: Date.now() - liveness.lastFrameAt,
  });
  // Match a non-intentional onclose exactly, but do not wait for a half-open
  // browser socket to emit one: signal availability once, then reconnect WSS.
  failSocketEpoch(liveness, "heartbeat-stale");
};

const watchdogTick = (liveness: SocketLiveness): void => {
  if (
    socketLiveness !== liveness ||
    socket !== liveness.socket ||
    liveness.socket.readyState !== WebSocket.OPEN ||
    liveness.phase !== "ready" ||
    !liveness.heartbeatAckSeen
  ) {
    return;
  }
  if (Date.now() - liveness.lastFrameAt >= HEARTBEAT_STALE_MS) {
    forceReconnectStaleSocket(liveness);
  }
};

const startAwaitingWelcome = (ws: WebSocket): SocketLiveness => {
  clearSocketLiveness();
  const liveness: SocketLiveness = {
    socket: ws,
    agentRuns: new Map(),
    phase: "awaiting-welcome",
    lastFrameAt: Date.now(),
    pingSent: false,
    heartbeatAckSeen: false,
    recoveryStarted: false,
    welcomeTimer: null,
    heartbeatTimer: null,
    watchdogTimer: null,
    visibilityListener: null,
  };
  socketLiveness = liveness;

  liveness.welcomeTimer = setTimeout(() => {
    if (
      socketLiveness !== liveness ||
      socket !== ws ||
      liveness.phase !== "awaiting-welcome"
    ) {
      return;
    }
    failSocketEpoch(liveness, "welcome-timeout");
  }, WELCOME_TIMEOUT_MS);

  return liveness;
};

const startReadyLiveness = (liveness: SocketLiveness): void => {
  const ws = liveness.socket;
  if (liveness.welcomeTimer !== null) {
    clearTimeout(liveness.welcomeTimer);
    liveness.welcomeTimer = null;
  }
  liveness.lastFrameAt = Date.now();

  liveness.heartbeatTimer = setInterval(() => {
    if (
      socketLiveness !== liveness ||
      socket !== ws ||
      ws.readyState !== WebSocket.OPEN ||
      liveness.phase !== "ready"
    ) {
      return;
    }
    if (sendOnSocket(ws, { type: "ping" })) liveness.pingSent = true;
  }, HEARTBEAT_INTERVAL_MS);

  liveness.watchdogTimer = setInterval(() => watchdogTick(liveness), WATCHDOG_TICK_MS);

  if (typeof document !== "undefined") {
    liveness.visibilityListener = () => {
      if (document.visibilityState === "visible") watchdogTick(liveness);
    };
    document.addEventListener("visibilitychange", liveness.visibilityListener);
  }
};

const markInboundFrame = (ws: WebSocket): SocketLiveness | null => {
  const liveness = socketLiveness;
  if (
    !liveness ||
    liveness.socket !== ws ||
    socket !== ws ||
    liveness.phase !== "ready"
  ) {
    return null;
  }
  liveness.lastFrameAt = Date.now();
  return liveness;
};

const acknowledgeHeartbeat = (liveness: SocketLiveness | null): void => {
  // A server may send unrelated/legacy sys keepalives, but only a pong after
  // this epoch sent a ping proves support for the round-trip heartbeat contract.
  if (!liveness || !liveness.pingSent || liveness.heartbeatAckSeen) return;
  liveness.heartbeatAckSeen = true;
  debugLog("[v2Stream]", "heartbeat.acknowledged", {});
};

const closeIfIdle = (): void => {
  if (hasSubscriptions()) return;
  intentionalClose = true;
  clearReconnectTimer();
  teardownSocket();
  // `teardownSocket` normally owns this cleanup; the explicit call keeps test
  // reset/idle teardown safe even if no WebSocket object remains.
  clearSocketLiveness();
  connecting = false;
  reconnectAttempts = 0;
  // A drop from a previous subscription epoch must not make the next epoch's
  // very first open fire the reconnected listeners.
  droppedSinceOpen = false;
};

/**
 * Decode a raw inbound WS frame into a {@link ServerFrame}, picking the codec
 * from the frame shape: an `ArrayBuffer`/binary payload is MessagePack (msgpack
 * mode), a string is JSON (default). Returns `undefined` on an undecodable
 * frame; the caller logs + ignores (never throws out of `onmessage`).
 */
const decodeFrame = (data: unknown): ServerFrame | undefined => {
  try {
    if (typeof data === "string") {
      return JSON.parse(data) as ServerFrame;
    }
    if (data instanceof ArrayBuffer) {
      return msgpackDecode(new Uint8Array(data)) as ServerFrame;
    }
    if (ArrayBuffer.isView(data)) {
      const view = data as ArrayBufferView;
      return msgpackDecode(
        new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
      ) as ServerFrame;
    }
    debugLog("[v2Stream]", "frame.unknown_data_type", {});
    return undefined;
  } catch (error) {
    console.warn("Failed to parse v2 stream frame:", data, error);
    return undefined;
  }
};

const isExactWelcome = (frame: unknown): frame is { type: "welcome" } =>
  isRecord(frame) &&
  Object.keys(frame).length === 1 &&
  Object.prototype.hasOwnProperty.call(frame, "type") &&
  frame.type === "welcome";

const isWelcomeLike = (frame: unknown): boolean =>
  isRecord(frame) && frame.type === "welcome";

const acknowledgeWelcome = (liveness: SocketLiveness): void => {
  const ws = liveness.socket;
  if (
    socketLiveness !== liveness ||
    socket !== ws ||
    ws.readyState !== WebSocket.OPEN ||
    liveness.phase !== "awaiting-welcome"
  ) {
    return;
  }

  if (liveness.welcomeTimer !== null) {
    clearTimeout(liveness.welcomeTimer);
    liveness.welcomeTimer = null;
  }
  liveness.phase = "subscribing";

  if (!hasSubscriptions()) {
    closeIfIdle();
    return;
  }
  if (!subscribeAll(ws)) {
    failSocketEpoch(liveness, "subscribe-send-failed");
    return;
  }
  if (socketLiveness !== liveness || socket !== ws || !hasSubscriptions()) {
    closeIfIdle();
    return;
  }

  liveness.phase = "ready";
  reconnectAttempts = 0;
  const wasDropped = droppedSinceOpen;
  droppedSinceOpen = false;
  startReadyLiveness(liveness);
  debugLog("[v2Stream]", "ready", { afterDrop: wasDropped });

  if (wasDropped) {
    // A known producer epoch can prove its complete retained interval below.
    // Older servers and unproven numeric cursors retain the snapshot fallback.
    for (const channel of [...actorChannels.values()]) {
      if (channel.resume?.anchorEpoch && channel.resume.anchorCursor !== null) continue;
      channel.cursor = null;
      channel.lastControl = null;
      notifyActorGap(channel);
    }
    // The tree token remains durable across socket epochs. A new REST read
    // can cover the interrupted interval, while subscribe_tree resumes from
    // that same token on this replacement socket.
    for (const channel of [...actorTreeChannels.values()]) {
      channel.lastControl = null;
      channel.gapNotified = true;
      for (const handlers of [...channel.subscribers]) {
        try {
          handlers.onGap();
        } catch (error) {
          debugLog("[v2Stream]", "tree.gap_listener_error", { error });
        }
      }
    }
  }

  if (feedChannel && !feedChannel.deliveryFailed && feedChannel.subscribedSince !== null) {
    try {
      feedChannel.handlers.onOpen?.();
    } catch (error) {
      debugLog("[v2Stream]", "feed.open_listener_error", { error });
    }
  }
  // onOpen is application code and may synchronously remove the last live
  // subscription, tearing down this epoch. Never notify reconnect listeners
  // from a socket that ceased to be current during that callback.
  if (
    socketLiveness !== liveness ||
    socket !== ws ||
    liveness.phase !== "ready" ||
    !hasSubscriptions()
  ) {
    return;
  }
  if (wasDropped) {
    for (const listener of [...reconnectedListeners]) {
      try {
        listener();
      } catch (error) {
        debugLog("[v2Stream]", "reconnected.listener_error", { error });
      }
    }
  }
};

const dispatchAgentEvent = (subscriber: AgentChannel, event: AgentEvent): void => {
  try {
    subscriber.dispatch(event, subscriber.handlers);
  } catch (error) {
    console.warn("Failed to dispatch v2 agent event:", event, error);
  }
};

const handleFrame = (
  frame: ServerFrame | undefined,
  liveness: SocketLiveness | null,
): void => {
  if (frame?.type === "pong" && frame.ch === undefined) {
    acknowledgeHeartbeat(liveness);
    return;
  }
  if (!frame || typeof frame.ch !== "string") {
    debugLog("[v2Stream]", "frame.unknown", {});
    return;
  }

  const { ch, control, event } = frame;

  // Connection-level keepalive data is intentionally not a domain event. Its
  // arrival already refreshed `lastFrameAt` in the exact socket's onmessage.
  if (ch === "sys") return;

  if (ch === "feed") {
    const channel = feedChannel;
    if (!channel || channel.deliveryFailed || channel.subscribedSince === null) return;
    if (control) {
      const resetFrom = feedResetCursorFromFrame(frame);
      if (
        resetFrom !== null &&
        resetFrom === channel.subscribedSince &&
        !channel.acceptedInSubscription &&
        !channel.resetHandledInSubscription
      ) {
        debugLog("[v2Stream]", "feed.reset", {});
        const onReset = channel.handlers.onReset;
        if (!onReset) {
          failFeedDelivery(
            channel,
            "apply reset",
            new Error("feed_reset requires an application reset handler"),
          );
          return;
        }
        const previousSince = channel.since;
        channel.since = 0;
        try {
          onReset();
        } catch (error) {
          channel.since = previousSince;
          failFeedDelivery(channel, "apply reset", error);
          return;
        }
        if (feedChannel === channel && !channel.deliveryFailed) {
          channel.resetHandledInSubscription = true;
          channel.postResetFloor = resetFrom;
        }
      } else {
        debugLog("[v2Stream]", "feed.control.invalid", {});
      }
      return;
    }
    const change = feedChangeFromFrame(frame);
    if (!change) {
      debugLog("[v2Stream]", "feed.frame.invalid_event", {});
      return;
    }
    const acceptanceFloor = Math.max(channel.since, channel.postResetFloor ?? 0);
    if (change.seq <= acceptanceFloor) {
      debugLog("[v2Stream]", "feed.frame.stale", {
        seq: change.seq,
        since: acceptanceFloor,
      });
      return;
    }
    try {
      if (frame.delivery === "live") channel.handlers.onChange(change, "live");
      else channel.handlers.onChange(change);
    } catch (error) {
      failFeedDelivery(channel, "apply event", error);
      return;
    }
    if (feedChannel === channel) {
      channel.since = change.seq;
      channel.acceptedInSubscription = true;
      channel.postResetFloor = null;
    }
    return;
  }

  if (ch.startsWith("message.")) {
    const subscribers = messageChannels.get(ch);
    if (!subscribers || subscribers.size === 0) return;
    if (control !== undefined) {
      const parsed = messageControlFromFrame(frame);
      if (!parsed) {
        debugLog("[v2Stream]", "message.frame.invalid_control", { ch });
        return;
      }
      for (const channel of [...subscribers]) channel.handlers.onControl(parsed);
      return;
    }
    const parsed = messageEventFromFrame(frame);
    if (!parsed) {
      debugLog("[v2Stream]", "message.frame.invalid_event", { ch });
      return;
    }
    for (const channel of [...subscribers]) channel.handlers.onEvent(parsed);
    return;
  }

  if (ch.startsWith("tree.")) {
    const channel = actorTreeChannels.get(ch);
    if (!channel) return;
    const parsed = treeControlFromFrame(frame, channel.rootId);
    if (!parsed) {
      if (!channel.gapNotified) {
        channel.gapNotified = true;
        for (const handlers of [...channel.subscribers]) handlers.onGap();
      }
      return;
    }
    if (parsed.cursor !== null && treeCursorCovers(channel.cursor, parsed.cursor)) return;
    if (channel.lastControl?.reason === parsed.reason && channel.lastControl.cursor === parsed.cursor) return;
    channel.lastControl = parsed;
    channel.gapNotified = false;
    for (const handlers of [...channel.subscribers]) handlers.onControl(parsed);
    return;
  }

  if (ch.startsWith("activity.")) {
    const channel = activityChannels.get(ch);
    if (!channel) return;
    const update = parseChildActivity(frame, channel.scope);
    // The socket is ordered, but a previous subscription's tail can be
    // in flight when a pane immediately reopens on the same activation.
    // Every fresh subscription starts at 1 with a complete snapshot.
    if (!update || (update.seq !== 1 && (!channel.seq || update.seq <= channel.seq))) return;
    channel.seq = update.seq;
    channel.latest = update.activity;
    for (const listener of [...channel.subscribers]) listener(update.activity);
    return;
  }

  if (ch.startsWith("actor.")) {
    const channel = actorChannels.get(ch);
    if (!channel) return;
    const parsed = parseActorChannelFrame(frame, channel.actorId);
    if (!parsed) {
      notifyActorGap(channel);
      return;
    }
    const pending = channel.resume;
    if (parsed.type === "replay_complete") {
      // An acknowledgment has meaning only in the exact subscription that
      // requested it. Late/duplicate controls never move a cursor or clear a gap.
      if (!pending || pending.socket !== socket) return;
      const proof = parsed.control;
      const continuous = !pending.failed && pending.anchorEpoch !== null &&
        proof.epoch === pending.anchorEpoch && proof.resumed_from === pending.anchorCursor &&
        pending.resetCursor === null && proof.cursor === channel.cursor;
      const baseline = proof.resumed_from === null && pending.resetCursor !== null &&
        proof.cursor === pending.resetCursor && proof.cursor === channel.cursor;
      clearActorResume(channel);
      if (continuous || baseline) channel.epoch = proof.epoch;
      else notifyActorGap(channel);
      return;
    }
    if (parsed.type === "control") {
      // A producer reset is accepted once at the start of a subscription;
      // delayed controls cannot rewind an already observed prefix.
      if (channel.cursor !== null && parsed.seq <= channel.cursor && !pending?.awaitingReset) return;
      const interrupted = pending?.anchorEpoch !== null && pending?.anchorEpoch !== undefined;
      if (pending) {
        pending.awaitingReset = false;
        pending.resetCursor = parsed.seq;
      }
      if (interrupted) notifyActorGap(channel);
      channel.cursor = parsed.seq;
      if (!interrupted) channel.gapNotified = false;
      channel.lastControl = parsed.control;
      for (const handlers of [...channel.subscribers]) handlers.onControl(parsed.control);
      return;
    }
    if (pending) pending.awaitingReset = false;
    if (channel.cursor === null || parsed.seq > channel.cursor + 1) {
      notifyActorGap(channel);
    } else if (parsed.seq <= channel.cursor) {
      return;
    }
    channel.cursor = parsed.seq;
    for (const handlers of [...channel.subscribers]) handlers.onEvent(parsed.event, parsed.seq);
    return;
  }

  if (ch.startsWith("agent.")) {
    const subscribers = agentChannels.get(ch);
    if (!subscribers || subscribers.size === 0) return;
    if (control) {
      // A gap can hide the end of one run and the start of its successor.
      liveness?.agentRuns.delete(ch);
      if (control.type === "terminal") {
        debugLog("[v2Stream]", "agent.terminal", { ch, subscribers: subscribers.size });
        // resolve() mutates the set (removes the subscriber) — snapshot first.
        for (const channel of [...subscribers]) {
          channel.resolve();
        }
      } else {
        notifyAgentGap(ch);
      }
      return;
    }
    if (event === undefined) {
      debugLog("[v2Stream]", "agent.frame.no_event", {});
      return;
    }
    const agentEvent = event as AgentEvent;
    const run = liveness?.agentRuns.get(ch);
    if (agentEvent?.type === "execution_started") {
      if (
        agentEvent.session_id === ch.slice("agent.".length) &&
        typeof agentEvent.run_id === "string" &&
        agentEvent.run_id.length > 0
      ) {
        liveness?.agentRuns.set(ch, {
          start: { ...agentEvent },
          connection: run?.start.run_id === agentEvent.run_id ? run.connection : undefined,
        });
      } else {
        liveness?.agentRuns.delete(ch);
        notifyAgentGap(ch);
      }
    } else if (agentEvent?.type === "upstream_connection_retry") {
      // A retry alone cannot establish identity after a gap or a reconnect.
      if (!run || agentEvent.run_id !== run.start.run_id || typeof agentEvent.waiting !== "boolean") return;
      if (agentEvent.waiting && agentEvent.retry_at != null &&
          (typeof agentEvent.retry_at !== "string" || !Number.isFinite(Date.parse(agentEvent.retry_at)))) return;
      run.connection = agentEvent.waiting ? { ...agentEvent } : undefined;
    } else if (isTerminalReason(agentEvent?.type)) {
      // A root terminal event can arrive while children keep the wire channel open.
      liveness?.agentRuns.delete(ch);
    }
    for (const channel of [...subscribers]) {
      dispatchAgentEvent(channel, agentEvent);
    }
    return;
  }

  debugLog("[v2Stream]", "frame.unknown_channel", { ch });
};

onPairingEnded(() => {
  intentionalClose = true;
  connecting = false;
  clearReconnectTimer();
  teardownSocket();
});

const connect = (): void => {
  if (pairingEnded() || !hasSubscriptions()) return;
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }
  if (connecting) return;
  if (typeof WebSocket === "undefined") {
    debugLog("[v2Stream]", "connect.no_websocket", {});
    return;
  }

  connecting = true;
  intentionalClose = false;
  const url = getRuntimeConfig().endpoints.v2Stream;
  debugLog("[v2Stream]", "connect", { url });

  // Opt-in: offer the msgpack subprotocol so the backend can negotiate binary
  // frames. Safe against a JSON-only backend — if it does not echo the protocol
  // on the handshake, `ws.protocol` stays empty and we decode JSON (see
  // `isMsgpackActive`). Default (flag off) opens exactly as before: no
  // protocols arg, JSON text.
  const offerMsgpack = isApiV2MsgpackEnabled();
  let ws: WebSocket;
  try {
    ws = offerMsgpack ? new WebSocket(url, [MSGPACK_SUBPROTOCOL]) : new WebSocket(url);
    if (offerMsgpack) {
      // Receive binary frames as ArrayBuffer (the default `Blob` is async to
      // read); decoding in `onmessage` needs synchronous access to the bytes.
      ws.binaryType = "arraybuffer";
    }
  } catch (error) {
    connecting = false;
    debugLog("[v2Stream]", "connect.error", { error });
    feedChannel?.handlers.onError?.();
    scheduleReconnect();
    return;
  }
  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return;
    connecting = false;
    const liveness = startAwaitingWelcome(ws);
    debugLog("[v2Stream]", "open.awaiting_welcome", {});
    const hello = deviceHello(url);
    if (!hello) {
      endPairing();
      return;
    }
    if (!sendOnSocket(ws, hello)) {
      failSocketEpoch(liveness, "hello-send-failed");
    }
  };

  ws.onmessage = (messageEvent: MessageEvent) => {
    if (socket !== ws) return;
    // Decode by frame shape: string → JSON, ArrayBuffer/binary → msgpack. A
    // malformed/undecodable frame is logged + ignored inside decodeFrame, so
    // this never throws out of onmessage (same discipline as the JSON path).
    const frame = decodeFrame(messageEvent.data);
    const liveness = socketLiveness;
    if (!liveness || liveness.socket !== ws) return;

    if (liveness.phase === "awaiting-welcome") {
      if (isExactWelcome(frame)) acknowledgeWelcome(liveness);
      else debugLog("[v2Stream]", "frame.before_welcome", {});
      return;
    }
    // A synchronous test double or hostile peer can deliver while subscribe
    // frames are still being written. No application data belongs to a
    // partially-subscribed epoch.
    if (liveness.phase === "subscribing") return;
    // Welcome is a one-shot gate. Exact duplicates and malformed welcome-like
    // frames cannot refresh liveness or re-run subscription side effects.
    if (isWelcomeLike(frame)) return;

    handleFrame(frame, markInboundFrame(ws));
  };

  ws.onerror = () => {
    if (socket !== ws) return;
    debugLog("[v2Stream]", "error", {});
    reportUnavailable();
  };

  ws.onclose = () => {
    // A late close from an old socket epoch must not affect its replacement.
    if (socket !== ws) return;
    // A close before welcome can mean rejection or a transient outage.
    // Confirm with the Host while the ordinary backoff remains in effect.
    if (socketLiveness?.phase === "awaiting-welcome") recheckDevice();
    connecting = false;
    clearSocketLiveness(ws);
    debugLog("[v2Stream]", "close", { intentional: intentionalClose });
    socket = null;
    if (intentionalClose) return;
    // Any non-intentional close — including a close before the socket ever
    // opened — feeds the same bounded-backoff reconnect loop. There is no
    // other transport to degrade to; the UI reflects unavailability via
    // `onError` until a reconnect succeeds.
    droppedSinceOpen = true;
    if (feedChannel) feedChannel.subscribedSince = null;
    reportUnavailable();
    scheduleReconnect();
  };
};

/**
 * Subscribe to the account change feed over the shared v2 WebSocket.
 *
 * Mirrors `AgentClient.subscribeToAccountStream`: routes feed `event`
 * envelopes (full ChangeEvent) to `handlers.onChange`, a `feed_reset` control
 * to `handlers.onReset`, WS open to `handlers.onOpen`, and close/error to
 * `handlers.onError`. The caller owns the cursor (localStorage) and passes the
 * resume point as `since`; the client tracks only validated, successfully
 * delivered cursors for reconnects.
 */
export const subscribeFeed = (
  handlers: AccountStreamHandlers,
  since: number,
): FeedSubscription => {
  feedChannel = {
    handlers,
    since: isFeedCursor(since) ? since : 0,
    deliveryFailed: false,
    subscribedSince: null,
    acceptedInSubscription: false,
    resetHandledInSubscription: false,
    postResetFloor: null,
  };
  const channel = feedChannel;
  if (socket && isSocketReady(socket)) {
    if (!sendFeedSubscribe(channel, socket)) {
      const liveness = socketLiveness;
      if (liveness) failSocketEpoch(liveness, "feed-subscribe-send-failed");
    }
  } else {
    connect();
  }

  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      if (feedChannel !== channel) return;
      feedChannel = null;
      if (isSocketReady()) send({ type: "unsubscribe", ch: "feed" });
      closeIfIdle();
    },
  };
};

/**
 * Subscribe to a single session's agent event channel over the shared v2 WS.
 *
 * Mirrors the SSE `subscribeToEvents` semantics so callers need no change:
 *  - Each `event` envelope is dispatched through the injected `dispatch` (the
 *    same AgentEventHandlers mapping the SSE path used).
 *  - A `terminal` control resolves the returned Promise.
 *  - Calling `close()` unsubscribes the channel and resolves the Promise
 *    (mirrors the abort-closes behavior).
 *  - A transient WS disconnect does NOT reject — this client reconnects and
 *    re-subscribes internally, so the Promise stays pending until terminal or
 *    abort (the WS owns reconnection).
 *
 * Returns the Promise plus a `close()` to unsubscribe.
 */
export const subscribeAgent = (
  sessionId: string,
  handlers: AgentEventHandlers,
  dispatch: AgentEventDispatch,
): { promise: Promise<void>; close: () => void; fresh: boolean } => {
  const ch = agentCh(sessionId);
  let settled = false;
  let resolveFn: () => void = () => {};

  const subscriber: AgentChannel = { sessionId, handlers, dispatch, resolve: () => resolveFn() };

  const promise = new Promise<void>((resolve) => {
    resolveFn = () => {
      if (settled) return;
      settled = true;
      const subscribers = agentChannels.get(ch);
      subscribers?.delete(subscriber);
      // Only the LAST local subscriber leaving unsubscribes the wire channel —
      // another pane may still be watching the same session.
      if (!subscribers || subscribers.size === 0) {
        agentChannels.delete(ch);
        socketLiveness?.agentRuns.delete(ch);
        if (isSocketReady()) send({ type: "unsubscribe", ch });
        closeIfIdle();
      }
      resolve();
    };
  });

  const existing = agentChannels.get(ch);
  const isFirstSubscriber = !existing || existing.size === 0;
  if (existing) existing.add(subscriber);
  else agentChannels.set(ch, new Set([subscriber]));

  if (socket && isSocketReady(socket)) {
    // One subscribe frame per channel; later subscribers piggyback on it.
    if (isFirstSubscriber && !sendOnSocket(socket, { type: "subscribe", ch })) {
      const liveness = socketLiveness;
      if (liveness) failSocketEpoch(liveness, "agent-subscribe-send-failed");
    } else if (!isFirstSubscriber) {
      const run = socketLiveness?.agentRuns.get(ch);
      if (run) dispatchAgentEvent(subscriber, { ...run.start });
      if (run?.connection && !settled) dispatchAgentEvent(subscriber, { ...run.connection });
    }
  } else {
    connect();
  }

  return { promise, close: () => resolveFn(), fresh: isFirstSubscriber };
};

/** Subscribe to the strictly message-only `message.{sessionId}` channel. */
export const subscribeMessages = (
  sessionId: string,
  handlers: MessageChannelHandlers,
): FeedSubscription => {
  const ch = messageCh(sessionId);
  const subscriber: MessageChannel = { handlers };
  const existing = messageChannels.get(ch);
  const isFirstSubscriber = !existing || existing.size === 0;
  if (existing) existing.add(subscriber);
  else messageChannels.set(ch, new Set([subscriber]));

  if (socket && isSocketReady(socket)) {
    if (isFirstSubscriber && !sendOnSocket(socket, { type: "subscribe", ch })) {
      const liveness = socketLiveness;
      if (liveness) failSocketEpoch(liveness, "message-subscribe-send-failed");
    }
  } else {
    connect();
  }

  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      const subscribers = messageChannels.get(ch);
      subscribers?.delete(subscriber);
      if (!subscribers || subscribers.size === 0) {
        messageChannels.delete(ch);
        if (isSocketReady()) send({ type: "unsubscribe", ch });
        closeIfIdle();
      }
    },
  };
};

/** Full, bounded snapshots. A new activation always needs fresh authorization. */
export const subscribeChildActivity = (
  actorId: string,
  scope: string,
  listener: (value: ChildActivity | null) => void,
): FeedSubscription => {
  if (!validActorId(actorId)) throw new Error("Invalid ActorId");
  const ch = `activity.${actorId}`;
  const existing = activityChannels.get(ch);
  const channel: ChildActivityChannel = existing?.scope === scope ? existing :
    { scope, seq: 0, latest: null, subscribers: new Set() };
  channel.subscribers.add(listener);
  if (existing !== channel) {
    activityChannels.set(ch, channel);
    if (existing) for (const prior of [...existing.subscribers]) prior(null);
    if (socket && isSocketReady(socket)) {
      if (!sendOnSocket(socket, { type: "subscribe", ch }) && socketLiveness) {
        failSocketEpoch(socketLiveness, "activity-subscribe-send-failed");
      }
    } else connect();
  } else if (channel.latest) listener(channel.latest);
  return {
    close() {
      if (!channel.subscribers.delete(listener)) return;
      if (channel.subscribers.size === 0 && activityChannels.get(ch) === channel) {
        activityChannels.delete(ch);
        if (isSocketReady()) send({ type: "unsubscribe", ch });
        closeIfIdle();
      }
    },
  };
};

/** One logical public Actor channel per ActorId on the existing v2 socket. */
export const subscribeActor = (
  actorId: string,
  handlers: ActorChannelHandlers,
): FeedSubscription => {
  if (!validActorId(actorId)) throw new Error("Invalid ActorId");
  const ch = actorCh(actorId);
  let channel = actorChannels.get(ch);
  const first = !channel;
  if (!channel) {
    channel = { actorId, subscribers: new Set(), cursor: null, gapNotified: false, lastControl: null, epoch: null, resume: null };
    actorChannels.set(ch, channel);
  }
  const currentChannel = channel;
  currentChannel.subscribers.add(handlers);
  if (socket && isSocketReady(socket)) {
    if (first && !sendActorSubscribe(currentChannel, ch, socket)) {
      const liveness = socketLiveness;
      if (liveness) failSocketEpoch(liveness, "actor-subscribe-send-failed");
    }
  } else {
    connect();
  }
  if (currentChannel.gapNotified) handlers.onGap();
  else if (currentChannel.lastControl) handlers.onControl(currentChannel.lastControl);

  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      currentChannel.subscribers.delete(handlers);
      if (currentChannel.subscribers.size === 0 && actorChannels.get(ch) === currentChannel) {
        clearActorResume(currentChannel);
        actorChannels.delete(ch);
        if (isSocketReady()) send({ type: "unsubscribe", ch });
        closeIfIdle();
      }
    },
  };
};

/** Observe one authorized Root tree on the existing authenticated v2 socket. */
export const subscribeActorTree = (
  rootId: string,
  cursor: string | null,
  handlers: ActorTreeChannelHandlers,
): FeedSubscription => {
  if (!validActorId(rootId) || (cursor !== null && !treeCursor(cursor))) {
    throw new Error("Invalid Actor tree subscription");
  }
  const ch = actorTreeCh(rootId);
  let channel = actorTreeChannels.get(ch);
  let subscribe = !channel;
  let staleCaller = false;
  let advancedCursor: string | undefined;
  if (!channel) {
    channel = { rootId, subscribers: new Set(), cursor, gapNotified: false, lastControl: null };
    actorTreeChannels.set(ch, channel);
  } else if (channel.cursor !== cursor) {
    if (cursor !== null && (channel.cursor === null || treeCursorCovers(cursor, channel.cursor))) {
      channel.cursor = cursor;
      channel.lastControl = null;
      channel.gapNotified = false;
      advancedCursor = cursor;
      subscribe = true;
    } else if (cursor !== null && treeCursorCovers(channel.cursor, cursor)) {
      staleCaller = true;
    } else {
      // Conflicting scopes or a lost cursor cannot silently inherit another
      // subscriber's authority. Ask Bamboo for an initial directive again.
      channel.cursor = null;
      channel.lastControl = null;
      channel.gapNotified = true;
      subscribe = true;
    }
  }
  const currentChannel = channel;
  currentChannel.subscribers.add(handlers);
  // A read in one view may advance the shared wire cursor past another view's
  // snapshot. Invalidate those readers before covered wire frames are dropped.
  // This carries only an already-validated cursor, never state or authority.
  if (advancedCursor !== undefined) {
    for (const listener of [...currentChannel.subscribers]) if (listener !== handlers) {
      listener.onControl({ type: "actor_snapshot_required", reason: "changed", cursor: advancedCursor });
    }
  }
  if (socket && isSocketReady(socket)) {
    if (subscribe && !sendOnSocket(socket, currentChannel.cursor === null
      ? { type: "subscribe_tree", ch }
      : { type: "subscribe_tree", ch, cursor: currentChannel.cursor })) {
      const liveness = socketLiveness;
      if (liveness) failSocketEpoch(liveness, "tree-subscribe-send-failed");
    }
  } else {
    connect();
  }
  if (currentChannel.gapNotified || staleCaller) handlers.onGap();
  else if (currentChannel.lastControl) handlers.onControl(currentChannel.lastControl);

  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      currentChannel.subscribers.delete(handlers);
      if (currentChannel.subscribers.size === 0 && actorTreeChannels.get(ch) === currentChannel) {
        actorTreeChannels.delete(ch);
        if (isSocketReady()) send({ type: "unsubscribe", ch });
        closeIfIdle();
      }
    },
  };
};

/** Test-only: reset the singleton state between cases. */
export const __resetV2StreamForTests = (): void => {
  clearReconnectTimer();
  intentionalClose = true;
  teardownSocket();
  clearSocketLiveness();
  connecting = false;
  reconnectAttempts = 0;
  droppedSinceOpen = false;
  reconnectedListeners.clear();
  feedChannel = null;
  agentChannels.clear();
  messageChannels.clear();
  activityChannels.clear();
  actorChannels.clear();
  actorTreeChannels.clear();
};
