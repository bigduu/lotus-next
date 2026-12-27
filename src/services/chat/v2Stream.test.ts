import { decode as msgpackDecode, encode as msgpackEncode } from "@msgpack/msgpack"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type {
  AccountStreamHandlers,
  AgentEvent,
  AgentEventHandlers,
  ChangeEvent,
} from "./AgentService"

let streamUrl = "ws://127.0.0.1:9562/v2/stream"
vi.mock("@/runtime/runtimeConfig", () => ({
  getRuntimeConfig: () => ({
    endpoints: { v2Stream: streamUrl },
  }),
}))

let msgpackEnabled = false
vi.mock("@shared/utils/debugFlags", () => ({
  debugLog: () => {},
  isApiV2MsgpackEnabled: () => msgpackEnabled,
}))

import {
  __resetV2StreamForTests,
  isFeedOpen,
  isSocketOpen,
  onReconnected,
  stopAgent,
  subscribeAgent,
  subscribeActor,
  subscribeChildActivity,
  subscribeActorTree,
  subscribeFeed,
  subscribeMessages,
  type AgentEventDispatch,
} from "./v2Stream"

const sockets: MockWebSocket[] = []

class MockWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readonly url: string
  readonly offeredProtocols: string[]
  readyState = MockWebSocket.CONNECTING
  protocol = ""
  binaryType = "blob"
  sent: unknown[] = []

  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((event?: Partial<CloseEvent>) => void) | null = null

  constructor(url: string, protocols?: string | string[]) {
    this.url = url
    this.offeredProtocols =
      protocols === undefined ? [] : Array.isArray(protocols) ? protocols : [protocols]
    sockets.push(this)
  }

  send(data: unknown): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED
  }

  openAwaitingWelcome(negotiatedProtocol = ""): void {
    this.protocol = negotiatedProtocol
    this.readyState = MockWebSocket.OPEN
    this.onopen?.()
  }

  welcome(frame: unknown = { type: "welcome" }): void {
    if (this.protocol === "bamboo.v2.msgpack") this.emitBinary(frame)
    else this.emit(frame)
  }

  openReady(negotiatedProtocol = ""): void {
    this.openAwaitingWelcome(negotiatedProtocol)
    this.welcome()
  }

  /** Existing behavior tests use a protocol-ready socket unless stated otherwise. */
  open(negotiatedProtocol = ""): void {
    this.openReady(negotiatedProtocol)
  }

  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent)
  }

  emitBinary(frame: unknown): void {
    const data = Uint8Array.from(msgpackEncode(frame)).buffer
    this.onmessage?.({ data } as MessageEvent)
  }

  emitRaw(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent)
  }

  drop(): void {
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.()
  }

  parsedSent(): Array<Record<string, unknown>> {
    return this.sent.map((frame) => {
      if (typeof frame !== "string") throw new TypeError("expected a JSON text frame")
      return JSON.parse(frame) as Record<string, unknown>
    })
  }

  msgpackSent(): Array<Record<string, unknown>> {
    return this.sent.map((frame) => {
      if (frame instanceof ArrayBuffer) {
        return msgpackDecode(new Uint8Array(frame)) as Record<string, unknown>
      }
      if (ArrayBuffer.isView(frame)) {
        return msgpackDecode(
          new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength),
        ) as Record<string, unknown>
      }
      throw new TypeError("expected a MessagePack binary frame")
    })
  }
}

class MockDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = "hidden"
}

const lastSocket = (): MockWebSocket => sockets.at(-1)!

const change = (seq: number): ChangeEvent => ({
  seq,
  ts: "2026-09-01T00:00:00Z",
  session_id: "session-1",
  event: { type: "token", content: `change-${seq}` },
})

const tokenDispatch: AgentEventDispatch = (event: AgentEvent, handlers: AgentEventHandlers) => {
  if (event.type === "token") handlers.onToken?.(event.content ?? "")
}

describe("v2Stream shared WebSocket client", () => {
  beforeEach(() => {
    sockets.length = 0
    msgpackEnabled = false
    vi.stubGlobal("WebSocket", MockWebSocket as unknown as typeof WebSocket)
  })

  afterEach(() => {
    __resetV2StreamForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("repeats device hello after transport loss and stops after Host rejection", async () => {
    vi.useFakeTimers()
    vi.resetModules()
    const original = streamUrl
    const origin = "https://bamboo.example"
    const top = Object.assign(new EventTarget(), { location: new URL(origin), isSecureContext: true })
    vi.stubGlobal("window", Object.assign(top, { top }))
    streamUrl = "wss://bamboo.example/v2/stream"
    const device = await import("../api/pairedDevice")
    const client = await import("./v2Stream")
    try {
      const device_id = "bamboo_0123456789ab"
      const token = "bd1_" + "1".repeat(32)
      expect(device.receiveDevice(origin, { device_id, device_token: token })).toBe(true)
      client.subscribeFeed({ onChange: vi.fn() }, 0)
      const hello = { type: "hello", device_id, token }
      lastSocket().openReady()
      expect(lastSocket().parsedSent()[0]).toEqual(hello)
      lastSocket().drop()
      vi.advanceTimersByTime(2000)
      expect(sockets).toHaveLength(2)
      lastSocket().openAwaitingWelcome()
      expect(lastSocket().parsedSent()).toEqual([hello])
      const check = vi.fn()
      const stop = device.watchDevice(check)
      lastSocket().onclose?.({ wasClean: true, code: 1012 })
      expect(check).toHaveBeenCalledOnce()
      expect(device.paired()).toBe(true)
      vi.advanceTimersByTime(4000)
      expect(sockets).toHaveLength(3)
      lastSocket().openAwaitingWelcome()
      expect(lastSocket().parsedSent()).toEqual([hello])
      check.mockImplementationOnce(() => device.endPairing())
      lastSocket().onclose?.({ wasClean: true })
      expect(device.pairingEnded()).toBe(true)
      stop()
      vi.advanceTimersByTime(60_000)
      expect(sockets).toHaveLength(3)
    } finally {
      streamUrl = original
      client.__resetV2StreamForTests()
    }
  })

  it("opens lazily but keeps physical and protocol readiness distinct", () => {
    expect(isSocketOpen()).toBe(false)

    const onOpen = vi.fn()
    const feed = subscribeFeed({ onChange: vi.fn(), onOpen }, 0)

    expect(sockets).toHaveLength(1)
    expect(lastSocket().url).toBe("ws://127.0.0.1:9562/v2/stream")
    expect(lastSocket().offeredProtocols).toEqual([])
    expect(isSocketOpen()).toBe(false)

    lastSocket().openAwaitingWelcome()
    expect(isSocketOpen()).toBe(true)
    expect(isFeedOpen()).toBe(false)
    expect(onOpen).not.toHaveBeenCalled()
    expect(lastSocket().parsedSent()).toEqual([{ type: "hello" }])

    lastSocket().welcome()
    expect(isFeedOpen()).toBe(true)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(lastSocket().parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "feed", since: 0 },
    ])

    feed.close()
    expect(isSocketOpen()).toBe(false)
  })

  it("reconnects the whole epoch when its initial feed subscribe cannot be sent", () => {
    vi.useFakeTimers()
    const onOpen = vi.fn()
    const onError = vi.fn()
    subscribeFeed({ onChange: vi.fn(), onOpen, onError }, 5)
    const socket = lastSocket()
    const originalSend = socket.send.bind(socket)
    vi.spyOn(socket, "send").mockImplementation((data) => {
      if (
        typeof data === "string" &&
        JSON.parse(data).type === "subscribe" &&
        JSON.parse(data).ch === "feed"
      ) {
        throw new Error("send failed")
      }
      originalSend(data)
    })

    socket.openReady()

    expect(socket.readyState).toBe(MockWebSocket.CLOSED)
    expect(isSocketOpen()).toBe(false)
    expect(isFeedOpen()).toBe(false)
    expect(onOpen).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(socket.parsedSent()).toEqual([{ type: "hello" }])
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(500)
    const retry = lastSocket()
    retry.openReady()
    expect(isFeedOpen()).toBe(true)
    expect(retry.parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "feed", since: 5 },
    ])
  })

  it("sends hello and the feed resume cursor when the socket opens", () => {
    subscribeFeed({ onChange: vi.fn() }, 5)

    lastSocket().openReady()

    expect(lastSocket().parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "feed", since: 5 },
    ])
  })

  it("drops every pre-welcome frame and admits only an exact one-shot welcome", async () => {
    vi.useFakeTimers()
    const onOpen = vi.fn()
    const onChange = vi.fn()
    const onToken = vi.fn()
    const feed = subscribeFeed({ onChange, onOpen }, 4)
    const agent = subscribeAgent("session-1", { onToken }, tokenDispatch)
    const settled = vi.fn()
    void agent.promise.then(settled)
    const socket = lastSocket()

    socket.openAwaitingWelcome()
    socket.emit({ ch: "feed", seq: 5, event: change(5) })
    socket.emit({
      ch: "agent.session-1",
      seq: 1,
      event: { type: "token", content: "too-early" },
    })
    socket.emit({ ch: "agent.session-1", seq: 2, control: { type: "terminal" } })
    socket.emit({ type: "pong" })
    socket.emit({ ch: "sys", seq: 0, control: { type: "keepalive" } })
    socket.welcome({ type: "welcome", ch: "sys" })
    socket.welcome({ type: "welcome", seq: 0 })
    socket.welcome({ type: "welcome", extra: true })
    await Promise.resolve()

    expect(socket.parsedSent()).toEqual([{ type: "hello" }])
    expect(isSocketOpen()).toBe(true)
    expect(isFeedOpen()).toBe(false)
    expect(onOpen).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
    expect(onToken).not.toHaveBeenCalled()
    expect(settled).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)

    socket.welcome()
    expect(socket.parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "feed", since: 4 },
      { type: "subscribe", ch: "agent.session-1" },
    ])
    expect(isFeedOpen()).toBe(true)
    expect(onOpen).toHaveBeenCalledTimes(1)

    socket.welcome()
    expect(socket.parsedSent()).toHaveLength(3)
    expect(onOpen).toHaveBeenCalledTimes(1)

    socket.emit({
      ch: "agent.session-1",
      seq: 3,
      event: { type: "token", content: "accepted" },
    })
    expect(onToken).toHaveBeenCalledWith("accepted")

    feed.close()
    agent.close()
  })

  it("subscribes the latest live registries exactly once after welcome", () => {
    const staleFeed = subscribeFeed({ onChange: vi.fn() }, 3)
    const socket = lastSocket()
    socket.openAwaitingWelcome()

    const firstAgent = subscribeAgent("session-1", {}, tokenDispatch)
    const survivingAgent = subscribeAgent("session-1", {}, tokenDispatch)
    const removedAgent = subscribeAgent("session-2", {}, tokenDispatch)
    const replacementFeed = subscribeFeed({ onChange: vi.fn() }, 8)
    firstAgent.close()
    removedAgent.close()
    staleFeed.close()

    expect(socket.parsedSent()).toEqual([{ type: "hello" }])
    socket.welcome()

    expect(socket.parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "feed", since: 8 },
      { type: "subscribe", ch: "agent.session-1" },
    ])

    replacementFeed.close()
    survivingAgent.close()
  })

  it("keeps exponential backoff, dropped identity, and agent work until ready", async () => {
    vi.useFakeTimers()
    const onError = vi.fn()
    const reconnected = vi.fn()
    onReconnected(reconnected)
    const feed = subscribeFeed({ onChange: vi.fn(), onError }, 6)
    const agent = subscribeAgent("session-1", {}, tokenDispatch)
    const settled = vi.fn()
    void agent.promise.then(settled)
    const first = lastSocket()
    first.openAwaitingWelcome()
    const staleMessage = first.onmessage

    vi.advanceTimersByTime(4_999)
    expect(first.readyState).toBe(MockWebSocket.OPEN)
    expect(onError).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(first.readyState).toBe(MockWebSocket.CLOSED)
    expect(onError).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()

    vi.advanceTimersByTime(500)
    const second = lastSocket()
    second.openAwaitingWelcome()
    staleMessage?.({ data: JSON.stringify({ type: "welcome" }) } as MessageEvent)
    expect(second.parsedSent()).toEqual([{ type: "hello" }])

    vi.advanceTimersByTime(5_000)
    expect(second.readyState).toBe(MockWebSocket.CLOSED)
    expect(onError).toHaveBeenCalledTimes(2)
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()
    vi.advanceTimersByTime(999)
    expect(sockets).toHaveLength(2)
    vi.advanceTimersByTime(1)

    const third = lastSocket()
    third.openReady()
    expect(reconnected).toHaveBeenCalledTimes(1)
    expect(third.parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "feed", since: 6 },
      { type: "subscribe", ch: "agent.session-1" },
    ])
    expect(settled).not.toHaveBeenCalled()

    third.drop()
    vi.advanceTimersByTime(499)
    expect(sockets).toHaveLength(3)
    vi.advanceTimersByTime(1)
    expect(sockets).toHaveLength(4)

    agent.close()
    feed.close()
    await expect(agent.promise).resolves.toBeUndefined()
  })

  it("does not notify reconnect listeners after onOpen tears down the ready epoch", () => {
    vi.useFakeTimers()
    const reconnected = vi.fn()
    onReconnected(reconnected)
    let feed: ReturnType<typeof subscribeFeed>
    feed = subscribeFeed(
      {
        onChange: vi.fn(),
        onOpen: () => feed.close(),
      },
      0,
    )
    const first = lastSocket()
    first.openAwaitingWelcome()
    first.drop()
    vi.advanceTimersByTime(500)

    const retry = lastSocket()
    retry.openReady()

    expect(retry.readyState).toBe(MockWebSocket.CLOSED)
    expect(isSocketOpen()).toBe(false)
    expect(reconnected).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("treats a hello send failure as an unavailable reconnectable epoch", () => {
    vi.useFakeTimers()
    const onError = vi.fn()
    subscribeFeed({ onChange: vi.fn(), onError }, 0)
    const socket = lastSocket()
    vi.spyOn(socket, "send").mockImplementation(() => {
      throw new Error("hello send failed")
    })

    socket.openAwaitingWelcome()

    expect(socket.readyState).toBe(MockWebSocket.CLOSED)
    expect(isSocketOpen()).toBe(false)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(500)
    expect(sockets).toHaveLength(2)
  })

  it("reconnects on a ready-epoch subscribe failure without settling agent work", async () => {
    vi.useFakeTimers()
    const onError = vi.fn()
    subscribeFeed({ onChange: vi.fn(), onError }, 2)
    const first = lastSocket()
    first.openReady()
    const originalSend = first.send.bind(first)
    vi.spyOn(first, "send").mockImplementation((data) => {
      if (
        typeof data === "string" &&
        JSON.parse(data).type === "subscribe" &&
        JSON.parse(data).ch === "agent.session-1"
      ) {
        throw new Error("agent subscribe failed")
      }
      originalSend(data)
    })

    const agent = subscribeAgent("session-1", {}, tokenDispatch)
    const settled = vi.fn()
    void agent.promise.then(settled)
    await Promise.resolve()

    expect(first.readyState).toBe(MockWebSocket.CLOSED)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(settled).not.toHaveBeenCalled()

    vi.advanceTimersByTime(500)
    const retry = lastSocket()
    retry.openReady()
    expect(retry.parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "feed", since: 2 },
      { type: "subscribe", ch: "agent.session-1" },
    ])

    retry.emit({ ch: "agent.session-1", seq: 1, control: { type: "terminal" } })
    await expect(agent.promise).resolves.toBeUndefined()
  })

  it("cancels the welcome deadline when the last awaiting subscriber leaves", () => {
    vi.useFakeTimers()
    const feed = subscribeFeed({ onChange: vi.fn() }, 0)
    const socket = lastSocket()
    socket.openAwaitingWelcome()
    expect(vi.getTimerCount()).toBe(1)

    feed.close()

    expect(socket.readyState).toBe(MockWebSocket.CLOSED)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(sockets).toHaveLength(1)
  })

  it("routes full feed events and resumes from the latest durable cursor", () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    subscribeFeed({ onChange }, 2)
    const first = lastSocket()
    first.open()

    const event = change(11)
    first.emit({ ch: "feed", seq: 11, event })
    expect(onChange).toHaveBeenCalledWith(event)

    first.drop()
    vi.advanceTimersByTime(500)
    const second = lastSocket()
    expect(second).not.toBe(first)

    second.open()
    expect(second.parsedSent()).toContainEqual({ type: "subscribe", ch: "feed", since: 11 })
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "fails a non-canonical initial feed cursor closed to zero (%s)",
    (since) => {
      subscribeFeed({ onChange: vi.fn() }, since)

      lastSocket().open()

      expect(lastSocket().parsedSent()).toContainEqual({
        type: "subscribe",
        ch: "feed",
        since: 0,
      })
    },
  )

  it("delivers only structurally valid feed events above the accepted cursor", () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    subscribeFeed({ onChange }, 5)
    const first = lastSocket()
    first.open()

    first.emit({ ch: "feed", seq: 5, event: change(5) })
    first.emit({ ch: "feed", seq: 4, event: change(4) })
    first.emit({ ch: "feed", seq: 6, event: change(7) })
    first.emit({ ch: "feed", seq: 6.5, event: change(6.5) })
    first.emit({
      ch: "feed",
      seq: Number.MAX_SAFE_INTEGER + 1,
      event: change(Number.MAX_SAFE_INTEGER + 1),
    })
    first.emit({ ch: "feed", seq: 6, event: { ...change(6), ts: 42 } })
    first.emit({ ch: "feed", seq: 6, event: { ...change(6), session_id: 42 } })
    first.emit({ ch: "feed", seq: 6, event: { ...change(6), event: null } })
    first.emit({ ch: "feed", seq: 6, event: { ...change(6), event: {} } })
    first.emit({ ch: "feed", seq: 6, event: change(6) })
    first.emit({ ch: "feed", seq: 6, event: change(6) })

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(change(6))

    first.drop()
    vi.advanceTimersByTime(500)
    lastSocket().open()
    expect(lastSocket().parsedSent()).toContainEqual({
      type: "subscribe",
      ch: "feed",
      since: 6,
    })
  })

  it("isolates a deterministic feed delivery failure without reconnecting agent channels", () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const onError = vi.fn()
    const onOpen = vi.fn()
    const onChange = vi.fn(() => {
      throw new Error("apply failed")
    })
    const onToken = vi.fn()
    const feed = subscribeFeed({ onChange, onError, onOpen }, 5)
    const agent = subscribeAgent("session-1", { onToken }, tokenDispatch)
    const first = lastSocket()
    first.open()
    expect(isFeedOpen()).toBe(true)

    first.emit({ ch: "feed", seq: 6, event: change(6) })

    expect(first.readyState).toBe(MockWebSocket.OPEN)
    expect(isSocketOpen()).toBe(true)
    expect(isFeedOpen()).toBe(false)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(first.parsedSent()).toContainEqual({ type: "unsubscribe", ch: "feed" })

    first.emit({ ch: "feed", seq: 6, event: change(6) })
    first.emit({ ch: "feed", seq: 7, event: change(7) })
    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 5 } })
    first.emit({
      ch: "agent.session-1",
      seq: 1,
      event: { type: "token", content: "still-live" },
    })
    vi.advanceTimersByTime(10 * 60_000)

    expect(sockets).toHaveLength(1)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onToken).toHaveBeenCalledWith("still-live")

    first.drop()
    vi.advanceTimersByTime(500)
    const second = lastSocket()
    second.open()
    expect(second.parsedSent()).not.toContainEqual({
      type: "subscribe",
      ch: "feed",
      since: 5,
    })
    expect(second.parsedSent()).toContainEqual({
      type: "subscribe",
      ch: "agent.session-1",
    })
    expect(isFeedOpen()).toBe(false)
    expect(onOpen).toHaveBeenCalledTimes(1)

    feed.close()
    const replacementChange = vi.fn()
    const replacement = subscribeFeed({ onChange: replacementChange }, 5)
    expect(isFeedOpen()).toBe(true)
    second.emit({ ch: "feed", seq: 6, event: change(6) })
    expect(replacementChange).toHaveBeenCalledWith(change(6))

    expect(warn).toHaveBeenCalledWith("Failed to apply event v2 feed:", expect.any(Error))
    replacement.close()
    agent.close()
  })

  it("does not keep a zombie socket or reconnect loop for a failed feed alone", () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const onError = vi.fn()
    subscribeFeed(
      {
        onChange: () => {
          throw new Error("permanent apply failure")
        },
        onError,
      },
      5,
    )
    const socket = lastSocket()
    socket.open()

    socket.emit({ ch: "feed", seq: 6, event: change(6) })

    expect(socket.readyState).toBe(MockWebSocket.CLOSED)
    expect(isSocketOpen()).toBe(false)
    expect(isFeedOpen()).toBe(false)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    vi.advanceTimersByTime(10 * 60_000)
    expect(sockets).toHaveLength(1)
  })

  it("does not let a stale feed handle close a replacement owner", () => {
    const firstChange = vi.fn()
    const secondChange = vi.fn()
    const firstFeed = subscribeFeed({ onChange: firstChange }, 5)
    const socket = lastSocket()
    socket.open()
    const secondFeed = subscribeFeed({ onChange: secondChange }, 5)
    const unsubscribesBeforeStaleClose = socket
      .parsedSent()
      .filter((frame) => frame.type === "unsubscribe" && frame.ch === "feed").length

    firstFeed.close()
    socket.emit({ ch: "feed", seq: 6, event: change(6) })

    const unsubscribesAfterStaleClose = socket
      .parsedSent()
      .filter((frame) => frame.type === "unsubscribe" && frame.ch === "feed").length
    expect(unsubscribesAfterStaleClose).toBe(unsubscribesBeforeStaleClose)
    expect(isFeedOpen()).toBe(true)
    expect(firstChange).not.toHaveBeenCalled()
    expect(secondChange).toHaveBeenCalledWith(change(6))
    secondFeed.close()
  })

  it("does not acknowledge a reset whose handler fails before an explicit feed restart", () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const onError = vi.fn()
    const failingReset = vi.fn(() => {
      throw new Error("reset apply failed")
    })
    const firstFeed = subscribeFeed(
      { onChange: vi.fn(), onReset: failingReset, onError },
      42,
    )
    const first = lastSocket()
    first.open()

    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 42 } })
    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 42 } })

    expect(failingReset).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(isFeedOpen()).toBe(false)

    firstFeed.close()
    const acceptedReset = vi.fn()
    subscribeFeed({ onChange: vi.fn(), onReset: acceptedReset }, 42)
    const second = lastSocket()
    second.open()
    expect(second.parsedSent()).toContainEqual({
      type: "subscribe",
      ch: "feed",
      since: 42,
    })

    second.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 42 } })
    expect(acceptedReset).toHaveBeenCalledTimes(1)

    second.drop()
    vi.advanceTimersByTime(500)
    lastSocket().open()
    expect(lastSocket().parsedSent()).toContainEqual({
      type: "subscribe",
      ch: "feed",
      since: 0,
    })
    expect(warn).toHaveBeenCalledWith("Failed to apply reset v2 feed:", expect.any(Error))
  })

  it("does not let a replaced handler failure disable the replacement feed epoch", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const oldError = vi.fn()
    const replacementChange = vi.fn()
    let firstFeed: ReturnType<typeof subscribeFeed>
    firstFeed = subscribeFeed(
      {
        onChange: () => {
          firstFeed.close()
          subscribeFeed({ onChange: replacementChange }, 5)
          throw new Error("old handler failed after replacement")
        },
        onError: oldError,
      },
      5,
    )
    const first = lastSocket()
    first.open()

    first.emit({ ch: "feed", seq: 6, event: change(6) })

    const second = lastSocket()
    expect(second).not.toBe(first)
    second.open()
    expect(isFeedOpen()).toBe(true)
    second.emit({ ch: "feed", seq: 6, event: change(6) })

    expect(oldError).not.toHaveBeenCalled()
    expect(replacementChange).toHaveBeenCalledWith(change(6))
    expect(warn).toHaveBeenCalledWith("Failed to apply event v2 feed:", expect.any(Error))
  })

  it("resets the feed cursor and calls onReset after feed_reset", () => {
    vi.useFakeTimers()
    const onReset = vi.fn()
    subscribeFeed({ onChange: vi.fn(), onReset }, 42)
    const first = lastSocket()
    first.open()

    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 42 } })
    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 42 } })
    expect(onReset).toHaveBeenCalledTimes(1)
    expect(onReset).toHaveBeenCalledWith()

    first.drop()
    vi.advanceTimersByTime(500)
    lastSocket().open()
    expect(lastSocket().parsedSent()).toContainEqual({ type: "subscribe", ch: "feed", since: 0 })
  })

  it("uses the first accepted post-reset event as the new reconnect cursor", () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const onReset = vi.fn()
    subscribeFeed({ onChange, onReset }, 42)
    const first = lastSocket()
    first.open()

    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 42 } })
    first.emit({ ch: "feed", seq: 1, event: change(1) })
    first.emit({ ch: "feed", seq: 42, event: change(42) })
    first.emit({ ch: "feed", seq: 43, event: change(43) })
    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 42 } })
    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 43 } })
    expect(onReset).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(change(43))

    first.drop()
    vi.advanceTimersByTime(500)
    lastSocket().open()
    expect(lastSocket().parsedSent()).toContainEqual({
      type: "subscribe",
      ch: "feed",
      since: 43,
    })
  })

  it("ignores malformed reset controls without changing the accepted cursor", () => {
    vi.useFakeTimers()
    const onReset = vi.fn()
    subscribeFeed({ onChange: vi.fn(), onReset }, 42)
    const first = lastSocket()
    first.open()

    first.emit({ ch: "feed", seq: 1, control: { type: "feed_reset", from_seq: 42 } })
    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset" } })
    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 1.5 } })
    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 41 } })
    first.emit({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 43 } })
    expect(onReset).not.toHaveBeenCalled()

    first.drop()
    vi.advanceTimersByTime(500)
    lastSocket().open()
    expect(lastSocket().parsedSent()).toContainEqual({
      type: "subscribe",
      ch: "feed",
      since: 42,
    })
  })

  it("ignores feed events and resets captured from an old socket epoch", () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    const onReset = vi.fn()
    subscribeFeed({ onChange, onReset }, 5)
    const first = lastSocket()
    first.open()
    const staleMessage = first.onmessage

    first.drop()
    vi.advanceTimersByTime(500)
    const second = lastSocket()
    second.open()

    staleMessage?.({
      data: JSON.stringify({ ch: "feed", seq: 6, event: change(6) }),
    } as MessageEvent)
    staleMessage?.({
      data: JSON.stringify({
        ch: "feed",
        seq: 0,
        control: { type: "feed_reset", from_seq: 5 },
      }),
    } as MessageEvent)

    expect(onChange).not.toHaveBeenCalled()
    expect(onReset).not.toHaveBeenCalled()

    second.drop()
    vi.advanceTimersByTime(500)
    lastSocket().open()
    expect(lastSocket().parsedSent()).toContainEqual({
      type: "subscribe",
      ch: "feed",
      since: 5,
    })
  })

  it("reports feed open, transport error, and close signals", () => {
    const onOpen = vi.fn()
    const onError = vi.fn()
    subscribeFeed({ onChange: vi.fn(), onOpen, onError }, 0)
    const socket = lastSocket()

    socket.open()
    expect(onOpen).toHaveBeenCalledTimes(1)

    socket.onerror?.()
    expect(onError).toHaveBeenCalledTimes(1)

    socket.drop()
    expect(onError).toHaveBeenCalledTimes(2)
  })

  it("dispatches an agent event and resolves on terminal", async () => {
    const onToken = vi.fn()
    const subscription = subscribeAgent("session-1", { onToken }, tokenDispatch)
    const socket = lastSocket()
    socket.open()

    expect(socket.parsedSent()).toContainEqual({
      type: "subscribe",
      ch: "agent.session-1",
    })

    socket.emit({
      ch: "agent.session-1",
      seq: 1,
      event: { type: "token", content: "hello" },
    })
    expect(onToken).toHaveBeenCalledWith("hello")

    socket.emit({ ch: "agent.session-1", seq: 2, control: { type: "terminal" } })
    await expect(subscription.promise).resolves.toBeUndefined()
    expect(socket.parsedSent()).toContainEqual({
      type: "unsubscribe",
      ch: "agent.session-1",
    })
  })

  it("multiplexes feed and agent subscriptions over one socket", () => {
    const feed = subscribeFeed({ onChange: vi.fn() }, 0)
    const agent = subscribeAgent("session-1", {}, tokenDispatch)

    expect(sockets).toHaveLength(1)
    const socket = lastSocket()
    socket.open()

    expect(socket.parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "feed", since: 0 },
      { type: "subscribe", ch: "agent.session-1" },
    ])

    const close = vi.spyOn(socket, "close")
    feed.close()
    expect(close).not.toHaveBeenCalled()

    agent.close()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it("dispatches Stop only on a protocol-ready realtime socket", () => {
    subscribeAgent("session-1", {}, tokenDispatch)
    const socket = lastSocket()

    expect(stopAgent("session-1")).toBe(false)
    expect(socket.sent).toEqual([])

    socket.openAwaitingWelcome()
    expect(stopAgent("session-1")).toBe(false)
    expect(socket.parsedSent()).toEqual([{ type: "hello" }])

    socket.welcome()
    expect(stopAgent("session-1")).toBe(true)
    expect(socket.parsedSent()).toContainEqual({
      type: "stop",
      session_id: "session-1",
    })
  })

  it("encodes Stop with the negotiated MessagePack transport", () => {
    msgpackEnabled = true
    subscribeAgent("session-1", {}, tokenDispatch)
    const socket = lastSocket()
    socket.open("bamboo.v2.msgpack")

    expect(stopAgent("session-1")).toBe(true)
    expect(socket.msgpackSent()).toContainEqual({
      type: "stop",
      session_id: "session-1",
    })
  })

  it("uses one wire channel for multiple local subscribers to the same session", async () => {
    const firstToken = vi.fn()
    const secondToken = vi.fn()
    const first = subscribeAgent("session-1", { onToken: firstToken }, tokenDispatch)
    const second = subscribeAgent("session-1", { onToken: secondToken }, tokenDispatch)
    const socket = lastSocket()
    socket.open()

    const subscribeFrames = socket
      .parsedSent()
      .filter((frame) => frame.type === "subscribe" && frame.ch === "agent.session-1")
    expect(subscribeFrames).toHaveLength(1)

    socket.emit({
      ch: "agent.session-1",
      seq: 1,
      event: { type: "token", content: "shared" },
    })
    expect(firstToken).toHaveBeenCalledWith("shared")
    expect(secondToken).toHaveBeenCalledWith("shared")

    first.close()
    expect(socket.parsedSent()).not.toContainEqual({
      type: "unsubscribe",
      ch: "agent.session-1",
    })

    socket.emit({ ch: "agent.session-1", seq: 2, control: { type: "terminal" } })
    await expect(Promise.all([first.promise, second.promise])).resolves.toEqual([undefined, undefined])

    const unsubscribeFrames = socket
      .parsedSent()
      .filter((frame) => frame.type === "unsubscribe" && frame.ch === "agent.session-1")
    expect(unsubscribeFrames).toHaveLength(1)
  })

  it("replays the observed run identity to a pane joining a background observer", () => {
    const ch = "agent.session-1"
    const started = {
      type: "execution_started", session_id: "session-1", run_id: "existing-run", started_at: "2026-11-18T00:00:00Z",
    }
    const background = vi.fn<AgentEventDispatch>()
    subscribeAgent("session-1", {}, background)
    const socket = lastSocket()
    socket.open()
    socket.emit({ ch, seq: 1, event: started })
    socket.emit({ ch, seq: 2, event: { type: "token", content: "before pane" } })

    const pane = vi.fn<AgentEventDispatch>()
    const attachment = subscribeAgent("session-1", {}, pane)
    expect(attachment.fresh).toBe(false)
    expect(pane.mock.calls.map(([event]) => event)).toEqual([started])
    expect(background).toHaveBeenCalledTimes(2)
    expect(socket.parsedSent().filter((frame) => frame.type === "subscribe" && frame.ch === ch)).toHaveLength(1)

    const token = { type: "token", content: "after pane" }
    socket.emit({ ch, seq: 3, event: token })
    expect(pane.mock.calls.map(([event]) => event)).toEqual([started, token])
  })

  it.each([
    { reason: "terminal event", invalidation: { event: { type: "complete" } } },
    { reason: "gap", invalidation: { control: { type: "gap", skipped: 4 } } },
  ])("drops the shared run identity after a $reason and the final unsubscribe", ({ invalidation }) => {
    const ch = "agent.session-1"
    subscribeFeed({ onChange: vi.fn() }, 0)
    const background = subscribeAgent("session-1", {}, tokenDispatch)
    const socket = lastSocket()
    socket.open()
    socket.emit({ ch, seq: 1, event: { type: "execution_started", session_id: "session-1", run_id: "first-run" } })
    socket.emit({ ch, seq: 2, ...invalidation })

    // The socket can stay subscribed through a root terminal event or an event gap.
    const pane = vi.fn<AgentEventDispatch>()
    const betweenRuns = subscribeAgent("session-1", {}, pane)
    expect(betweenRuns.fresh).toBe(false)
    expect(pane).not.toHaveBeenCalled()

    const successor = { type: "execution_started", session_id: "session-1", run_id: "second-run" }
    socket.emit({ ch, seq: 3, event: successor })
    expect(pane).toHaveBeenCalledExactlyOnceWith(successor, {})
    background.close()
    betweenRuns.close()

    subscribeAgent("session-1", {}, tokenDispatch)
    const reopened = vi.fn<AgentEventDispatch>()
    subscribeAgent("session-1", {}, reopened)
    expect(reopened).not.toHaveBeenCalled()
    expect(lastSocket()).toBe(socket)
  })

  it("only replays the latest valid provider wait for the current session run", () => {
    const ch = "agent.session-1"
    const started = { type: "execution_started", session_id: "session-1", run_id: "run-a" }
    const wait = { type: "upstream_connection_retry", run_id: "run-a", waiting: true, retry_at: null }
    const timed = { ...wait, retry_at: "2026-12-15T09:48:00Z" }
    const onAgentObservationGap = vi.fn()
    const observer = vi.fn<AgentEventDispatch>()
    subscribeAgent("session-1", { onAgentObservationGap }, observer)
    const socket = lastSocket()
    socket.open()
    let seq = 0
    const emit = (event: object) => socket.emit({ ch, seq: ++seq, event })
    const replay = () => {
      const pane = vi.fn<AgentEventDispatch>()
      subscribeAgent("session-1", {}, pane).close()
      return pane.mock.calls.map(([event]) => event)
    }

    emit(wait)
    expect(observer).not.toHaveBeenCalled()
    emit(started)
    emit(wait)
    expect(replay()).toEqual([started, wait])
    emit(timed)
    emit({ ...wait, run_id: "run-b", waiting: false })
    emit({ ...wait, retry_at: "not a timestamp" })
    emit({ ...wait, waiting: "true" })
    expect(replay()).toEqual([started, timed])
    expect(observer.mock.calls.map(([event]) => event)).toEqual([started, wait, timed])
    emit({ ...wait, waiting: false })
    expect(replay()).toEqual([started])

    emit(wait)
    socket.emit({ ch, seq: ++seq, control: { type: "gap", skipped: 2 } })
    expect(onAgentObservationGap).toHaveBeenCalledTimes(1)
    emit(wait)
    expect(replay()).toEqual([])
    emit(started)
    emit(timed)
    const next = { ...started, run_id: "run-b" }
    emit(next)
    emit(wait)
    expect(replay()).toEqual([next])
    emit({ ...wait, run_id: next.run_id })
    emit({ type: "cancelled" })
    expect(replay()).toEqual([])
  })

  it("requires a new observed run identity after a socket reconnects", () => {
    vi.useFakeTimers()
    const ch = "agent.session-1"
    const oldRun = { type: "execution_started", session_id: "session-1", run_id: "old-run" }
    subscribeAgent("session-1", {}, tokenDispatch)
    const first = lastSocket()
    first.open()
    first.emit({ ch, seq: 1, event: oldRun })

    first.drop()
    vi.advanceTimersByTime(500)
    const replacement = lastSocket()
    replacement.open()
    const pane = vi.fn<AgentEventDispatch>()
    const attachment = subscribeAgent("session-1", {}, pane)
    expect(attachment.fresh).toBe(false)
    expect(pane).not.toHaveBeenCalled()

    const resumed = { ...oldRun, run_id: "current-run" }
    replacement.emit({ ch, seq: 1, event: resumed })
    const anotherPane = vi.fn<AgentEventDispatch>()
    subscribeAgent("session-1", {}, anotherPane)
    expect(anotherPane).toHaveBeenCalledExactlyOnceWith(resumed, {})
  })

  it("stops feed delivery and sends one unsubscribe after close", () => {
    const onChange = vi.fn()
    const feed = subscribeFeed({ onChange }, 0)
    const socket = lastSocket()
    socket.open()

    feed.close()
    expect(socket.parsedSent()).toContainEqual({ type: "unsubscribe", ch: "feed" })

    socket.emit({ ch: "feed", seq: 1, event: change(1) })
    expect(onChange).not.toHaveBeenCalled()
  })

  it("re-subscribes every live channel and notifies reconnect listeners", () => {
    vi.useFakeTimers()
    const reconnected = vi.fn()
    const removeListener = onReconnected(reconnected)
    subscribeFeed({ onChange: vi.fn() }, 7)
    subscribeAgent("session-1", {}, tokenDispatch)
    const first = lastSocket()
    first.open()
    expect(reconnected).not.toHaveBeenCalled()

    first.drop()
    vi.advanceTimersByTime(500)
    const second = lastSocket()
    second.open()

    expect(second.parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "feed", since: 7 },
      { type: "subscribe", ch: "agent.session-1" },
    ])
    expect(reconnected).toHaveBeenCalledTimes(1)

    removeListener()
    second.drop()
    vi.advanceTimersByTime(500)
    lastSocket().open()
    expect(reconnected).toHaveBeenCalledTimes(1)
  })

  it("keeps retrying an initial WSS failure instead of falling back to SSE", () => {
    vi.useFakeTimers()
    const onError = vi.fn()
    subscribeFeed({ onChange: vi.fn(), onError }, 0)
    const failed = lastSocket()

    failed.drop()
    expect(onError).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(500)
    expect(sockets).toHaveLength(2)
    const retry = lastSocket()
    retry.open()
    expect(retry.parsedSent()).toContainEqual({ type: "subscribe", ch: "feed", since: 0 })
  })

  it("ignores malformed, incomplete, and unknown frames", () => {
    const onChange = vi.fn()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    subscribeFeed({ onChange }, 0)
    const socket = lastSocket()
    socket.open()

    expect(() => socket.emitRaw("{not json")).not.toThrow()
    expect(() => socket.emit({ seq: 1, event: {} })).not.toThrow()
    expect(() => socket.emit({ ch: "unknown", seq: 1, event: {} })).not.toThrow()
    expect(() => socket.emit({ ch: "feed", seq: 2 })).not.toThrow()
    expect(onChange).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("accepts the public AccountStreamHandlers contract", () => {
    const handlers: AccountStreamHandlers = { onChange: vi.fn() }
    expect(handlers.onChange).toBeTypeOf("function")
  })

  describe("application heartbeat watchdog", () => {
    it("sends JSON pings and consumes an acknowledged top-level pong", () => {
      vi.useFakeTimers()
      const onChange = vi.fn()
      const onError = vi.fn()
      subscribeFeed({ onChange, onError }, 0)
      const socket = lastSocket()
      socket.openAwaitingWelcome()

      vi.advanceTimersByTime(4_999)
      expect(socket.parsedSent()).toEqual([{ type: "hello" }])
      socket.welcome()

      vi.advanceTimersByTime(15_000)
      expect(socket.parsedSent()).toContainEqual({ type: "ping" })

      socket.emit({ type: "pong" })
      expect(onChange).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()
      expect(socket.readyState).toBe(MockWebSocket.OPEN)
    })

    it("encodes ping and decodes pong with negotiated MessagePack", () => {
      vi.useFakeTimers()
      msgpackEnabled = true
      const onChange = vi.fn()
      const onError = vi.fn()
      subscribeFeed({ onChange, onError }, 0)
      const socket = lastSocket()
      socket.open("bamboo.v2.msgpack")

      vi.advanceTimersByTime(15_000)
      expect(socket.msgpackSent()).toContainEqual({ type: "ping" })

      socket.emitBinary({ type: "pong" })
      expect(onChange).not.toHaveBeenCalled()
      vi.advanceTimersByTime(39_999)
      expect(socket.readyState).toBe(MockWebSocket.OPEN)
      vi.advanceTimersByTime(1)
      expect(socket.readyState).toBe(MockWebSocket.CLOSED)
      expect(onError).toHaveBeenCalledTimes(1)
    })

    it("never arms or reconnects without a pong acknowledging a sent ping", () => {
      vi.useFakeTimers()
      const onError = vi.fn()
      subscribeFeed({ onChange: vi.fn(), onError }, 0)
      const socket = lastSocket()
      socket.open()
      socket.emit({ type: "pong" })

      vi.advanceTimersByTime(10 * 60_000)

      expect(sockets).toHaveLength(1)
      expect(socket.readyState).toBe(MockWebSocket.OPEN)
      expect(onError).not.toHaveBeenCalled()
      expect(socket.parsedSent().filter((frame) => frame.type === "ping")).toHaveLength(40)
    })

    it("does not let a legacy sys keepalive arm the pong-gated watchdog", () => {
      vi.useFakeTimers()
      const onError = vi.fn()
      subscribeFeed({ onChange: vi.fn(), onError }, 0)
      const socket = lastSocket()
      socket.open()

      vi.advanceTimersByTime(15_000)
      socket.emit({ ch: "sys", seq: 0, control: { type: "keepalive" } })
      vi.advanceTimersByTime(10 * 60_000)

      expect(sockets).toHaveLength(1)
      expect(socket.readyState).toBe(MockWebSocket.OPEN)
      expect(onError).not.toHaveBeenCalled()
    })

    it("refreshes acknowledged liveness on feed, agent, pong, and sys frames", () => {
      vi.useFakeTimers()
      const onChange = vi.fn()
      const onToken = vi.fn()
      const onError = vi.fn()
      subscribeFeed({ onChange, onError }, 0)
      subscribeAgent("session-1", { onToken }, tokenDispatch)
      const socket = lastSocket()
      socket.open()

      vi.advanceTimersByTime(15_000)
      socket.emit({ type: "pong" })

      vi.advanceTimersByTime(30_000)
      socket.emit({ ch: "feed", seq: 1, event: change(1) })
      vi.advanceTimersByTime(30_000)
      socket.emit({
        ch: "agent.session-1",
        seq: 1,
        event: { type: "token", content: "alive" },
      })
      vi.advanceTimersByTime(30_000)
      socket.emit({ type: "pong" })
      vi.advanceTimersByTime(30_000)
      socket.emit({ ch: "sys", seq: 0, control: { type: "keepalive" } })
      vi.advanceTimersByTime(39_999)

      expect(sockets).toHaveLength(1)
      expect(socket.readyState).toBe(MockWebSocket.OPEN)
      expect(onError).not.toHaveBeenCalled()
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onToken).toHaveBeenCalledWith("alive")
    })

    it("recovers acknowledged silence over WSS and preserves every live channel", async () => {
      vi.useFakeTimers()
      const eventSource = vi.fn()
      vi.stubGlobal("EventSource", eventSource)
      const onError = vi.fn()
      const reconnected = vi.fn()
      onReconnected(reconnected)
      subscribeFeed({ onChange: vi.fn(), onError }, 3)
      const firstAgent = subscribeAgent("session-1", {}, tokenDispatch)
      const sameSessionAgent = subscribeAgent("session-1", {}, tokenDispatch)
      const secondAgent = subscribeAgent("session-2", {}, tokenDispatch)
      const first = lastSocket()
      first.open()
      first.emit({ ch: "feed", seq: 11, event: change(11) })

      vi.advanceTimersByTime(15_000)
      first.emit({ type: "pong" })
      vi.advanceTimersByTime(39_999)
      expect(first.readyState).toBe(MockWebSocket.OPEN)
      vi.advanceTimersByTime(1)

      expect(first.readyState).toBe(MockWebSocket.CLOSED)
      expect(onError).toHaveBeenCalledTimes(1)
      expect(sockets).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(1)

      const settled = vi.fn()
      void Promise.all([firstAgent.promise, sameSessionAgent.promise, secondAgent.promise]).then(
        settled,
      )
      await Promise.resolve()
      expect(settled).not.toHaveBeenCalled()

      vi.advanceTimersByTime(500)
      expect(sockets).toHaveLength(2)
      const second = lastSocket()
      second.open()

      expect(second.parsedSent()).toEqual([
        { type: "hello" },
        { type: "subscribe", ch: "feed", since: 11 },
        { type: "subscribe", ch: "agent.session-1" },
        { type: "subscribe", ch: "agent.session-2" },
      ])
      expect(reconnected).toHaveBeenCalledTimes(1)
      expect(eventSource).not.toHaveBeenCalled()

      second.emit({ ch: "agent.session-1", seq: 1, control: { type: "terminal" } })
      await expect(Promise.all([firstAgent.promise, sameSessionAgent.promise])).resolves.toEqual([
        undefined,
        undefined,
      ])
      expect(settled).not.toHaveBeenCalled()
      secondAgent.close()
    })

    it("resets ACK state and ignores callbacks captured from an old socket epoch", () => {
      vi.useFakeTimers()
      const onError = vi.fn()
      subscribeFeed({ onChange: vi.fn(), onError }, 0)
      const first = lastSocket()
      first.open()
      vi.advanceTimersByTime(15_000)
      first.emit({ type: "pong" })
      const staleMessage = first.onmessage
      const staleClose = first.onclose

      first.drop()
      expect(onError).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(500)
      const second = lastSocket()
      second.open()

      staleMessage?.({ data: JSON.stringify({ type: "pong" }) } as MessageEvent)
      staleClose?.()
      vi.advanceTimersByTime(10 * 60_000)

      expect(sockets).toHaveLength(2)
      expect(second.readyState).toBe(MockWebSocket.OPEN)
      expect(onError).toHaveBeenCalledTimes(1)
    })

    it("runs the same stale recovery immediately when the document becomes visible", () => {
      vi.useFakeTimers()
      const start = new Date("2026-09-01T00:00:00Z")
      vi.setSystemTime(start)
      const mockDocument = new MockDocument()
      const removeListener = vi.spyOn(mockDocument, "removeEventListener")
      vi.stubGlobal("document", mockDocument as unknown as Document)
      const onError = vi.fn()
      subscribeFeed({ onChange: vi.fn(), onError }, 9)
      const first = lastSocket()
      first.open()
      vi.advanceTimersByTime(15_000)
      first.emit({ type: "pong" })

      // Model a suspended browser: wall time advances while interval callbacks
      // do not. Visibility regain must inspect the same per-socket clock now.
      vi.setSystemTime(new Date(start.getTime() + 55_000))
      mockDocument.visibilityState = "visible"
      mockDocument.dispatchEvent(new Event("visibilitychange"))

      expect(first.readyState).toBe(MockWebSocket.CLOSED)
      expect(onError).toHaveBeenCalledTimes(1)
      expect(removeListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function))
      vi.advanceTimersByTime(500)
      expect(sockets).toHaveLength(2)
      lastSocket().open()
      expect(lastSocket().parsedSent()).toContainEqual({
        type: "subscribe",
        ch: "feed",
        since: 9,
      })
    })

    it("clears heartbeat, watchdog, and visibility resources when the last subscriber leaves", () => {
      vi.useFakeTimers()
      const mockDocument = new MockDocument()
      const addListener = vi.spyOn(mockDocument, "addEventListener")
      const removeListener = vi.spyOn(mockDocument, "removeEventListener")
      vi.stubGlobal("document", mockDocument as unknown as Document)
      const feed = subscribeFeed({ onChange: vi.fn() }, 0)
      const socket = lastSocket()
      socket.open()
      vi.advanceTimersByTime(15_000)
      const sentBeforeClose = socket.sent.length

      feed.close()

      expect(addListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function))
      expect(removeListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function))
      expect(socket.readyState).toBe(MockWebSocket.CLOSED)
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(60_000)
      expect(socket.sent).toHaveLength(sentBeforeClose + 1) // final unsubscribe only
      expect(sockets).toHaveLength(1)
    })
  })

  describe("MessagePack negotiation", () => {
    it("uses JSON text frames by default", () => {
      const onChange = vi.fn()
      subscribeFeed({ onChange }, 5)
      const socket = lastSocket()
      socket.open()

      expect(socket.offeredProtocols).toEqual([])
      expect(socket.sent.every((frame) => typeof frame === "string")).toBe(true)

      const event = change(6)
      socket.emit({ ch: "feed", seq: 6, event })
      expect(onChange).toHaveBeenCalledWith(event)
    })

    it("offers the Bamboo subprotocol and requests ArrayBuffer frames when enabled", () => {
      msgpackEnabled = true
      subscribeFeed({ onChange: vi.fn() }, 0)

      expect(lastSocket().offeredProtocols).toEqual(["bamboo.v2.msgpack"])
      expect(lastSocket().binaryType).toBe("arraybuffer")
    })

    it("encodes and decodes MessagePack after successful negotiation", () => {
      msgpackEnabled = true
      const onChange = vi.fn()
      subscribeFeed({ onChange }, 5)
      const socket = lastSocket()
      socket.openAwaitingWelcome("bamboo.v2.msgpack")

      expect(socket.msgpackSent()).toEqual([{ type: "hello" }])
      const event = change(9)
      socket.emitBinary({ ch: "feed", seq: 9, event })
      socket.welcome({ type: "welcome", ch: "feed" })
      expect(onChange).not.toHaveBeenCalled()
      expect(socket.msgpackSent()).toEqual([{ type: "hello" }])

      socket.welcome()

      expect(socket.msgpackSent()).toEqual([
        { type: "hello" },
        { type: "subscribe", ch: "feed", since: 5 },
      ])

      socket.emitBinary({ ch: "feed", seq: 9, event })
      expect(onChange).toHaveBeenCalledWith(event)
    })

    it("applies the same monotonic feed validation to MessagePack frames", () => {
      vi.useFakeTimers()
      msgpackEnabled = true
      const onChange = vi.fn()
      subscribeFeed({ onChange }, 5)
      const first = lastSocket()
      first.open("bamboo.v2.msgpack")

      first.emitBinary({ ch: "feed", seq: 5, event: change(5) })
      first.emitBinary({ ch: "feed", seq: 6, event: change(7) })
      first.emitBinary({ ch: "feed", seq: 6, event: { ...change(6), event: null } })
      first.emitBinary({ ch: "feed", seq: 6, event: change(6) })
      first.emitBinary({ ch: "feed", seq: 6, event: change(6) })

      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onChange).toHaveBeenCalledWith(change(6))

      first.drop()
      vi.advanceTimersByTime(500)
      lastSocket().open("bamboo.v2.msgpack")
      expect(lastSocket().msgpackSent()).toContainEqual({
        type: "subscribe",
        ch: "feed",
        since: 6,
      })
    })

    it("binds MessagePack resets to one exact subscription cursor", () => {
      vi.useFakeTimers()
      msgpackEnabled = true
      const onChange = vi.fn()
      const onReset = vi.fn()
      subscribeFeed({ onChange, onReset }, 5)
      const first = lastSocket()
      first.open("bamboo.v2.msgpack")

      first.emitBinary({
        ch: "feed",
        seq: 0,
        control: { type: "feed_reset", from_seq: 4 },
      })
      first.emitBinary({
        ch: "feed",
        seq: 0,
        control: { type: "feed_reset", from_seq: 6 },
      })
      first.emitBinary({
        ch: "feed",
        seq: 0,
        control: { type: "feed_reset", from_seq: 5 },
      })
      first.emitBinary({
        ch: "feed",
        seq: 0,
        control: { type: "feed_reset", from_seq: 5 },
      })
      first.emitBinary({ ch: "feed", seq: 1, event: change(1) })
      first.emitBinary({ ch: "feed", seq: 5, event: change(5) })
      first.emitBinary({ ch: "feed", seq: 6, event: change(6) })
      first.emitBinary({
        ch: "feed",
        seq: 0,
        control: { type: "feed_reset", from_seq: 6 },
      })

      expect(onReset).toHaveBeenCalledTimes(1)
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onChange).toHaveBeenCalledWith(change(6))

      first.drop()
      vi.advanceTimersByTime(500)
      lastSocket().open("bamboo.v2.msgpack")
      expect(lastSocket().msgpackSent()).toContainEqual({
        type: "subscribe",
        ch: "feed",
        since: 6,
      })
    })

    it("stays on JSON when the server does not echo the offered protocol", () => {
      msgpackEnabled = true
      subscribeFeed({ onChange: vi.fn() }, 3)
      const socket = lastSocket()
      socket.open("")

      expect(socket.offeredProtocols).toEqual(["bamboo.v2.msgpack"])
      expect(socket.sent.every((frame) => typeof frame === "string")).toBe(true)
      expect(socket.parsedSent()).toContainEqual({ type: "subscribe", ch: "feed", since: 3 })
    })

    it("ignores malformed binary input without delivering an event", () => {
      msgpackEnabled = true
      const onChange = vi.fn()
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      subscribeFeed({ onChange }, 0)
      const socket = lastSocket()
      socket.open("bamboo.v2.msgpack")

      expect(() => socket.emitRaw(new Uint8Array([0xc1, 0xff, 0xff]).buffer)).not.toThrow()
      expect(onChange).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(1)
    })
  })

  it("admits only the exact safe message schema", () => {
    const onEvent = vi.fn()
    const onControl = vi.fn()
    subscribeMessages("child-1", { onEvent, onControl })
    const socket = lastSocket()
    socket.open()

    expect(socket.parsedSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "message.child-1" },
    ])

    const snapshot = {
      type: "snapshot",
      version: 2,
      messages: [{ id: "m1", content: "before", created_at: "2026-09-22T00:00:00Z" }],
      history_committed: false,
    }
    const delta = {
      type: "delta",
      version: 3,
      message_id: "m1",
      offset: 6,
      content: " after",
      created_at: "2026-09-22T00:00:00Z",
    }
    socket.emit({ ch: "message.child-1", seq: 1, event: snapshot })
    socket.emit({ ch: "message.child-1", seq: 2, event: delta })
    socket.emit({ ch: "message.child-1", seq: 3, control: { type: "gap", skipped: 4 } })
    socket.emit({
      ch: "message.child-1",
      seq: 4,
      control: { type: "terminal", reason: "complete" },
    })
    socket.emit({
      ch: "message.child-1",
      seq: 5,
      control: { type: "history_committed", version: 4 },
    })

    expect(onEvent.mock.calls.map(([event]) => event)).toEqual([snapshot, delta])
    expect(onControl.mock.calls.map(([control]) => control)).toEqual([
      { type: "gap", skipped: 4 },
      { type: "terminal", reason: "complete" },
      { type: "history_committed", version: 4 },
    ])

    for (const event of [
      { ...snapshot, reasoning: "private" },
      { ...delta, tool_calls: [{ name: "private" }] },
      {
        ...snapshot,
        messages: [{ ...snapshot.messages[0], metadata: { private: true } }],
      },
    ]) {
      socket.emit({ ch: "message.child-1", seq: 6, event })
    }
    socket.emit({ ch: "message.child-1", seq: 7, event: delta, metadata: "private" })
    socket.emit({
      ch: "message.child-1",
      seq: 8,
      control: { type: "terminal", reason: "complete", error: "private" },
    })
    expect(onEvent).toHaveBeenCalledTimes(2)
    expect(onControl).toHaveBeenCalledTimes(3)
  })

  it("shares one message wire subscription across local subscribers", () => {
    const firstEvent = vi.fn()
    const secondEvent = vi.fn()
    const first = subscribeMessages("child-1", { onEvent: firstEvent, onControl: vi.fn() })
    const second = subscribeMessages("child-1", { onEvent: secondEvent, onControl: vi.fn() })
    const socket = lastSocket()
    socket.open()

    expect(socket.parsedSent().filter((frame) => frame.ch === "message.child-1")).toEqual([
      { type: "subscribe", ch: "message.child-1" },
    ])
    socket.emit({
      ch: "message.child-1",
      seq: 1,
      event: {
        type: "started",
        version: 1,
        message_id: "m1",
        created_at: "2026-09-22T00:00:00Z",
      },
    })
    expect(firstEvent).toHaveBeenCalledTimes(1)
    expect(secondEvent).toHaveBeenCalledTimes(1)

    first.close()
    expect(socket.parsedSent()).not.toContainEqual({ type: "unsubscribe", ch: "message.child-1" })
    second.close()
    expect(socket.parsedSent()).toContainEqual({ type: "unsubscribe", ch: "message.child-1" })
  })

  it("shares one canonical Actor channel, fences gaps and reconnects from its own cursor", () => {
    vi.useFakeTimers()
    const firstEvent = vi.fn()
    const secondEvent = vi.fn()
    const firstControl = vi.fn()
    const secondControl = vi.fn()
    const gap = vi.fn()
    const first = subscribeActor("child", { onEvent: firstEvent, onControl: firstControl, onGap: gap })
    const second = subscribeActor("child", { onEvent: secondEvent, onControl: secondControl, onGap: gap })
    const socket = lastSocket()
    socket.open()
    expect(socket.parsedSent().filter((frame) => frame.ch === "actor.child")).toEqual([
      { type: "subscribe", ch: "actor.child", actor_resume: { epoch: null } },
    ])
    socket.emit({ ch: "actor.child", seq: 5, control: {
      type: "actor_snapshot_required", reason: "initial", cursor: 5,
    } })
    expect(firstControl).toHaveBeenCalledOnce()
    expect(secondControl).toHaveBeenCalledOnce()
    const actorEvent = {
      type: "actor_changed", actor_id: "child", root_actor_id: "root", parent_actor_id: "root",
      activation_id: "123e4567-e89b-42d3-a456-426614174000", attempt: 1,
      event_id: `ae1-${"a".repeat(64)}`, class: "semantic",
    }
    socket.emit({ ch: "actor.child", seq: 6, event: actorEvent })
    socket.emit({ ch: "actor.child", seq: 6, event: actorEvent })
    expect(firstEvent).toHaveBeenCalledTimes(1)
    expect(secondEvent).toHaveBeenCalledTimes(1)
    socket.emit({ ch: "actor.child", seq: 8, event: { ...actorEvent, event_id: `ae1-${"b".repeat(64)}` } })
    expect(gap).toHaveBeenCalledTimes(2)
    socket.emit({ ch: "actor.child", seq: 9, event: { ...actorEvent, worker_token: "private" } })
    expect(firstEvent).toHaveBeenCalledTimes(2)

    first.close()
    expect(socket.parsedSent()).not.toContainEqual({ type: "unsubscribe", ch: "actor.child" })
    socket.drop()
    vi.advanceTimersByTime(500)
    const reconnected = lastSocket()
    reconnected.open()
    expect(reconnected.parsedSent()).toContainEqual({ type: "subscribe", ch: "actor.child", since: 8, actor_resume: { epoch: null } })
    second.close()
    expect(reconnected.parsedSent()).toContainEqual({ type: "unsubscribe", ch: "actor.child" })
  })

  it("multiplexes a durable Root tree cursor and admits only exact tree controls", () => {
    const cursor = `at1-${"a".repeat(64)}-7`
    const next = `at1-${"a".repeat(64)}-8`
    const onControl = vi.fn()
    const onGap = vi.fn()
    const feed = subscribeFeed({ onChange: vi.fn() }, 0)
    const tree = subscribeActorTree("root", cursor, { onControl, onGap })
    const socket = lastSocket()
    expect(sockets).toHaveLength(1)
    socket.open()
    expect(socket.parsedSent()).toContainEqual({ type: "subscribe_tree", ch: "tree.root", cursor })
    socket.emit({ ch: "tree.root", seq: 8, control: {
      type: "actor_snapshot_required", reason: "changed", cursor: next,
    } })
    expect(onControl).toHaveBeenCalledExactlyOnceWith({ type: "actor_snapshot_required", reason: "changed", cursor: next })
    socket.emit({ ch: "tree.root", seq: 8, control: {
      type: "actor_snapshot_required", reason: "changed", cursor: next,
    } })
    expect(onControl).toHaveBeenCalledOnce()
    socket.emit({ ch: "tree.root", seq: 9, control: {
      type: "actor_snapshot_required", reason: "gap", cursor: next,
    } })
    socket.emit({ ch: "tree.root", seq: 9, control: {
      type: "actor_snapshot_required", reason: "gap", cursor: next, private_token: "secret",
    } })
    expect(onControl).toHaveBeenCalledOnce()
    expect(onGap).toHaveBeenCalledOnce()
    tree.close()
    expect(socket.parsedSent()).toContainEqual({ type: "unsubscribe", ch: "tree.root" })
    feed.close()
  })

  it("resumes tree observation from the same durable token after reconnect without a second socket", () => {
    vi.useFakeTimers()
    const cursor = `at1-${"a".repeat(64)}-7`
    const onControl = vi.fn()
    const onGap = vi.fn()
    const tree = subscribeActorTree("root", cursor, { onControl, onGap })
    const first = lastSocket()
    first.open()
    first.drop()
    vi.advanceTimersByTime(500)
    const second = lastSocket()
    second.open()
    expect(second.parsedSent()).toContainEqual({ type: "subscribe_tree", ch: "tree.root", cursor })
    expect(onGap).toHaveBeenCalledOnce()
    first.emit({ ch: "tree.root", seq: 8, control: {
      type: "actor_snapshot_required", reason: "changed", cursor: `at1-${"a".repeat(64)}-8`,
    } })
    expect(onControl).not.toHaveBeenCalled()
    tree.close()
  })

  it("keeps a legacy Root cursor null and requires a fresh snapshot directive", () => {
    const onControl = vi.fn()
    const onGap = vi.fn()
    const tree = subscribeActorTree("root", null, { onControl, onGap })
    const socket = lastSocket()
    socket.open()
    expect(socket.parsedSent()).toContainEqual({ type: "subscribe_tree", ch: "tree.root" })
    socket.emit({ ch: "tree.root", seq: 0, control: {
      type: "actor_snapshot_required", reason: "initial", cursor: null,
    } })
    expect(onControl).toHaveBeenCalledOnce()
    socket.emit({ ch: "tree.root", seq: 0, control: {
      type: "actor_snapshot_required", reason: "changed", cursor: null,
    } })
    expect(onGap).toHaveBeenCalledOnce()
    tree.close()
  })

  it("updates an existing tree subscription only with a newer snapshot cursor", () => {
    const firstCursor = `at1-${"a".repeat(64)}-7`
    const nextCursor = `at1-${"a".repeat(64)}-8`
    expect(() => subscribeActorTree("root", `at1-${"a".repeat(64)}-08`, {
      onControl: vi.fn(), onGap: vi.fn(),
    })).toThrow("Invalid Actor tree subscription")
    expect(sockets).toHaveLength(0)
    const first = subscribeActorTree("root", firstCursor, { onControl: vi.fn(), onGap: vi.fn() })
    const socket = lastSocket()
    socket.open()
    const second = subscribeActorTree("root", nextCursor, { onControl: vi.fn(), onGap: vi.fn() })
    expect(sockets).toHaveLength(1)
    expect(socket.parsedSent().filter((frame) => frame.type === "subscribe_tree")).toEqual([
      { type: "subscribe_tree", ch: "tree.root", cursor: firstCursor },
      { type: "subscribe_tree", ch: "tree.root", cursor: nextCursor },
    ])
    first.close()
    expect(socket.parsedSent()).not.toContainEqual({ type: "unsubscribe", ch: "tree.root" })
    second.close()
    expect(socket.parsedSent()).toContainEqual({ type: "unsubscribe", ch: "tree.root" })
  })

  it("does not let a stale Actor snapshot control rewind the current socket cursor", () => {
    const onEvent = vi.fn()
    const onControl = vi.fn()
    const onGap = vi.fn()
    const subscription = subscribeActor("child", { onEvent, onControl, onGap })
    const socket = lastSocket()
    socket.open()
    const event = {
      type: "actor_changed", actor_id: "child", root_actor_id: "root", parent_actor_id: "root",
      activation_id: "123e4567-e89b-42d3-a456-426614174000", attempt: 1,
      event_id: `ae1-${"a".repeat(64)}`, class: "semantic",
    }
    socket.emit({ ch: "actor.child", seq: 5, control: {
      type: "actor_snapshot_required", reason: "initial", cursor: 5,
    } })
    socket.emit({ ch: "actor.child", seq: 6, event })
    socket.emit({ ch: "actor.child", seq: 5, control: {
      type: "actor_snapshot_required", reason: "initial", cursor: 5,
    } })
    socket.emit({ ch: "actor.child", seq: 4, control: {
      type: "actor_snapshot_required", reason: "gap", cursor: 4,
    } })
    socket.emit({ ch: "actor.child", seq: 6, event })
    expect(onControl).toHaveBeenCalledTimes(1)
    expect(onEvent).toHaveBeenCalledTimes(1)
    expect(onGap).not.toHaveBeenCalled()
    subscription.close()
  })

  it("invalidates a reused Actor cursor after reconnect without losing duplicate suppression within the new socket", () => {
    vi.useFakeTimers()
    const onEvent = vi.fn()
    const onControl = vi.fn()
    const onGap = vi.fn()
    const subscription = subscribeActor("child", { onEvent, onControl, onGap })
    const first = lastSocket()
    first.open()
    first.emit({ ch: "actor.child", seq: 5, control: {
      type: "actor_snapshot_required", reason: "initial", cursor: 5,
    } })
    const event = {
      type: "actor_changed", actor_id: "child", root_actor_id: "root", parent_actor_id: "root",
      activation_id: "123e4567-e89b-42d3-a456-426614174000", attempt: 1,
      event_id: `ae1-${"a".repeat(64)}`, class: "semantic",
    }
    first.emit({ ch: "actor.child", seq: 6, event })
    expect(onEvent).toHaveBeenCalledTimes(1)

    first.drop()
    vi.advanceTimersByTime(500)
    const second = lastSocket()
    second.open()
    expect(second.parsedSent()).toContainEqual({ type: "subscribe", ch: "actor.child", since: 6, actor_resume: { epoch: null } })
    expect(onGap).toHaveBeenCalledOnce()

    const lateGap = vi.fn()
    const lateControl = vi.fn()
    const late = subscribeActor("child", { onEvent: vi.fn(), onControl: lateControl, onGap: lateGap })
    expect(lateGap).toHaveBeenCalledOnce()
    expect(lateControl).not.toHaveBeenCalled()

    const reused = { ...event, event_id: `ae1-${"b".repeat(64)}` }
    first.emit({ ch: "actor.child", seq: 7, event: reused })
    expect(onEvent).toHaveBeenCalledTimes(1)
    second.emit({ ch: "actor.child", seq: 6, event: reused })
    second.emit({ ch: "actor.child", seq: 6, event: reused })
    expect(onEvent).toHaveBeenCalledTimes(2)
    expect(onGap).toHaveBeenCalledOnce()
    late.close()
    subscription.close()
  })

  const replayEpoch = "123e4567-e89b-42d3-a456-426614174001"
  const actorMarker = {
    type: "actor_changed", actor_id: "child", root_actor_id: "root", parent_actor_id: "root",
    activation_id: "123e4567-e89b-42d3-a456-426614174000", attempt: 1,
    event_id: `ae1-${"a".repeat(64)}`, class: "semantic",
  }
  const actorBaseline = (socket: MockWebSocket, epoch = replayEpoch) => {
    const emit = socket.protocol ? socket.emitBinary.bind(socket) : socket.emit.bind(socket)
    emit({ ch: "actor.child", seq: 5, control: { type: "actor_snapshot_required", reason: "initial", cursor: 5 } })
    emit({ ch: "actor.child", seq: 5, control: { type: "actor_replay_complete", epoch, cursor: 5, resumed_from: null } })
    emit({ ch: "actor.child", seq: 6, event: actorMarker })
  }
  const reconnectActor = (first: MockWebSocket) => {
    first.drop()
    vi.advanceTimersByTime(500)
    const replacement = lastSocket()
    replacement.open(first.protocol)
    return replacement
  }

  it.each([false, true])("isolates activity, scope changes and reconnect snapshots (msgpack=%s)", binary => {
    vi.useFakeTimers()
    msgpackEnabled = binary
    const scope = JSON.stringify(["child", "root", "root", actorMarker.activation_id, 1])
    const listener = vi.fn(), other = vi.fn()
    const one = subscribeChildActivity("child", scope, listener)
    const first = lastSocket()
    first.open(binary ? "bamboo.v2.msgpack" : "")
    const ch = "activity.child"
    const row = { id: replayEpoch, label: "Read", status: "running", duration_ms: null }
    const event = { type: "child_activity", actor_id: "child", parent_actor_id: "root", root_actor_id: "root",
      activation_id: actorMarker.activation_id, attempt: 1, truncated: false, calls: [row] }
    const emit = (ws: MockWebSocket, seq: number, patch = {}) => {
      const value = { ch, seq, event: { ...event, ...patch } }
      if (binary) ws.emitBinary(value)
      else ws.emit(value)
    }
    const sent = (ws: MockWebSocket) => binary ? ws.msgpackSent() : ws.parsedSent()
    for (const invalid of [
      { actor_id: "other" }, { activation_id: replayEpoch }, { attempt: 2 }, { root_actor_id: "other" },
      { parent_actor_id: "other" }, { reasoning: "private" }, { calls: [row, row] }, { calls: Array(33).fill(row) },
      ...[{ label: "private" }, { duration_ms: 1 }, { status: "completed" }, { id: "private" },
        { status: "ready", duration_ms: 1 }, { arguments: {} }, { result: "private" }].map(patch => ({ calls: [{ ...row, ...patch }] })),
    ]) emit(first, 1, invalid)
    expect(listener).not.toHaveBeenCalled()
    emit(first, 80, { calls: [] }) // in-flight tail before the fresh snapshot
    emit(first, 1)
    emit(first, 2, { calls: [] })
    emit(first, 2)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenLastCalledWith({ calls: [], truncated: false })
    // Even a full earlier snapshot cannot mask a new subscription's first frame.
    emit(first, 1)
    const two = subscribeChildActivity("child", scope, other)
    expect(sent(first)).toEqual([{ type: "hello" }, { type: "subscribe", ch }])
    expect(listener).toHaveBeenCalledTimes(3)
    expect(other).toHaveBeenCalledWith({ calls: [row], truncated: false })
    const next = reconnectActor(first)
    expect(listener).toHaveBeenLastCalledWith(null)
    expect(sent(next)).toEqual([{ type: "hello" }, { type: "subscribe", ch }])
    emit(next, 1, { calls: [] })
    expect(listener).toHaveBeenLastCalledWith({ calls: [], truncated: false })
    const fresh = vi.fn()
    const three = subscribeChildActivity("child", JSON.stringify(["child", "root", "root", replayEpoch, 2]), fresh)
    one.close()
    two.close()
    emit(next, 2)
    expect(fresh).not.toHaveBeenCalled()
    emit(next, 1, { activation_id: replayEpoch, attempt: 2 })
    expect(fresh).toHaveBeenCalledOnce()
    three.close()
    expect(sent(next).filter(frame => frame.type === "unsubscribe")).toEqual([{ type: "unsubscribe", ch }])
  })

  it.each([false, true])("proves retained Actor replay after reconnect without a synthetic gap (msgpack=%s)", (binary) => {
    vi.useFakeTimers()
    msgpackEnabled = binary
    const onEvent = vi.fn(), onControl = vi.fn(), onGap = vi.fn()
    const subscription = subscribeActor("child", { onEvent, onControl, onGap })
    const first = lastSocket()
    first.open(binary ? "bamboo.v2.msgpack" : "")
    actorBaseline(first)
    expect(onGap).not.toHaveBeenCalled()
    const replacement = reconnectActor(first)
    const sent = binary ? replacement.msgpackSent() : replacement.parsedSent()
    expect(sent).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "actor.child", since: 6, actor_resume: { epoch: replayEpoch } },
    ])
    expect(onGap).not.toHaveBeenCalled()
    const emit = binary ? replacement.emitBinary.bind(replacement) : replacement.emit.bind(replacement)
    emit({ ch: "actor.child", seq: 6, event: actorMarker })
    emit({ ch: "actor.child", seq: 7, event: { ...actorMarker, event_id: `ae1-${"b".repeat(64)}` } })
    emit({ ch: "actor.child", seq: 7, control: { type: "actor_replay_complete", epoch: replayEpoch, cursor: 7, resumed_from: 6 } })
    emit({ ch: "actor.child", seq: 7, event: actorMarker })
    vi.advanceTimersByTime(5_000)
    expect(onEvent).toHaveBeenCalledTimes(2)
    expect(onControl).toHaveBeenCalledTimes(1)
    expect(onGap).not.toHaveBeenCalled()
    subscription.close()
  })

  it("keeps a restart gap despite a fresh proof with a reused numeric cursor", () => {
    vi.useFakeTimers()
    const onEvent = vi.fn(), onControl = vi.fn(), onGap = vi.fn()
    const subscription = subscribeActor("child", { onEvent, onControl, onGap })
    const first = lastSocket()
    first.open()
    actorBaseline(first)
    const replacement = reconnectActor(first)
    const newEpoch = "123e4567-e89b-42d3-a456-426614174002"
    replacement.emit({ ch: "actor.child", seq: 5, control: { type: "actor_snapshot_required", reason: "gap", cursor: 5 } })
    replacement.emit({ ch: "actor.child", seq: 5, control: { type: "actor_replay_complete", epoch: newEpoch, cursor: 5, resumed_from: null } })
    replacement.emit({ ch: "actor.child", seq: 6, event: actorMarker })
    expect(onControl).toHaveBeenLastCalledWith({ type: "actor_snapshot_required", reason: "gap", cursor: 5 })
    expect(onGap).toHaveBeenCalledOnce()
    expect(onEvent).toHaveBeenCalledTimes(2)
    const next = reconnectActor(replacement)
    expect(next.parsedSent()).toContainEqual({ type: "subscribe", ch: "actor.child", since: 6, actor_resume: { epoch: newEpoch } })
    next.emit({ ch: "actor.child", seq: 6, control: { type: "actor_replay_complete", epoch: newEpoch, cursor: 6, resumed_from: 6 } })
    expect(onGap).toHaveBeenCalledOnce()
    subscription.close()
  })

  it("requires a bounded completion proof and ignores a late acknowledgment", () => {
    vi.useFakeTimers()
    const onEvent = vi.fn(), onControl = vi.fn(), onGap = vi.fn()
    const subscription = subscribeActor("child", { onEvent, onControl, onGap })
    const first = lastSocket()
    first.open()
    actorBaseline(first)
    const replacement = reconnectActor(first)
    expect(onGap).not.toHaveBeenCalled()
    vi.advanceTimersByTime(4_999)
    expect(onGap).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onGap).toHaveBeenCalledOnce()
    replacement.emit({ ch: "actor.child", seq: 6, control: { type: "actor_replay_complete", epoch: replayEpoch, cursor: 6, resumed_from: 6 } })
    const next = reconnectActor(replacement)
    expect(next.parsedSent()).toContainEqual({ type: "subscribe", ch: "actor.child", since: 6, actor_resume: { epoch: null } })
    subscription.close()
  })

  it.each(["missing_event", "wrong_anchor", "wrong_epoch"])("does not let a replay acknowledgment cover %s", (fault) => {
    vi.useFakeTimers()
    const onEvent = vi.fn(), onControl = vi.fn(), onGap = vi.fn()
    const subscription = subscribeActor("child", { onEvent, onControl, onGap })
    const first = lastSocket()
    first.open()
    actorBaseline(first)
    const replacement = reconnectActor(first)
    const cursor = fault === "missing_event" ? 8 : 6
    if (fault === "missing_event") replacement.emit({ ch: "actor.child", seq: cursor, event: actorMarker })
    replacement.emit({ ch: "actor.child", seq: cursor, control: {
      type: "actor_replay_complete", epoch: fault === "wrong_epoch" ? "123e4567-e89b-42d3-a456-426614174002" : replayEpoch,
      cursor, resumed_from: fault === "wrong_anchor" ? 5 : 6,
    } })
    expect(onGap).toHaveBeenCalledOnce()
    const next = reconnectActor(replacement)
    expect(next.parsedSent()).toContainEqual({ type: "subscribe", ch: "actor.child", since: cursor, actor_resume: { epoch: null } })
    subscription.close()
  })

  it("does not certify an earlier incomplete replay through a second reconnect", () => {
    vi.useFakeTimers()
    const onEvent = vi.fn(), onControl = vi.fn(), onGap = vi.fn()
    const subscription = subscribeActor("child", { onEvent, onControl, onGap })
    const first = lastSocket()
    first.open()
    actorBaseline(first)
    const replacement = reconnectActor(first)
    replacement.emit({ ch: "actor.child", seq: 7, event: actorMarker })
    expect(onGap).not.toHaveBeenCalled()
    const next = reconnectActor(replacement)
    expect(onGap).toHaveBeenCalledOnce()
    expect(next.parsedSent()).toContainEqual({ type: "subscribe", ch: "actor.child", since: 7, actor_resume: { epoch: null } })
    next.emit({ ch: "actor.child", seq: 7, control: { type: "actor_snapshot_required", reason: "gap", cursor: 7 } })
    next.emit({ ch: "actor.child", seq: 7, control: { type: "actor_replay_complete", epoch: replayEpoch, cursor: 7, resumed_from: null } })
    expect(onGap).toHaveBeenCalledOnce()
    expect(onControl).toHaveBeenLastCalledWith({ type: "actor_snapshot_required", reason: "gap", cursor: 7 })
    subscription.close()
  })

  it("does not let an old socket or a closed subscription's timer disturb a replacement", () => {
    vi.useFakeTimers()
    const onEvent = vi.fn(), onControl = vi.fn(), onGap = vi.fn()
    const subscription = subscribeActor("child", { onEvent, onControl, onGap })
    const first = lastSocket()
    first.open()
    actorBaseline(first)
    const replacement = reconnectActor(first)
    const lateMessage = replacement.onmessage!
    const next = reconnectActor(replacement)
    lateMessage({ data: JSON.stringify({ ch: "actor.child", seq: 999, control: {
      type: "actor_replay_complete", epoch: replayEpoch, cursor: 999, resumed_from: 6,
    } }) } as MessageEvent)
    next.emit({ ch: "actor.child", seq: 6, control: { type: "actor_replay_complete", epoch: replayEpoch, cursor: 6, resumed_from: 6 } })
    vi.advanceTimersByTime(5_000)
    expect(onGap).not.toHaveBeenCalled()
    const pending = reconnectActor(next)
    expect(pending.readyState).toBe(MockWebSocket.OPEN)
    subscription.close()
    vi.advanceTimersByTime(5_000)
    expect(onGap).not.toHaveBeenCalled()
  })

  it("re-subscribes message channels and validates MessagePack with the same schema", () => {
    vi.useFakeTimers()
    msgpackEnabled = true
    const onEvent = vi.fn()
    const onControl = vi.fn()
    subscribeMessages("child-1", { onEvent, onControl })
    const first = lastSocket()
    first.open("bamboo.v2.msgpack")
    first.emitBinary({
      ch: "message.child-1",
      seq: 1,
      event: {
        type: "snapshot",
        version: 0,
        messages: [],
        history_committed: true,
      },
    })
    first.emitBinary({
      ch: "message.child-1",
      seq: 2,
      event: {
        type: "snapshot",
        version: 1,
        messages: [],
        history_committed: true,
        reasoning: "private",
      },
    })
    first.emitBinary({
      ch: "message.child-1",
      seq: 3,
      control: { type: "terminal", reason: "complete" },
    })
    expect(onEvent).toHaveBeenCalledTimes(1)
    expect(onControl).toHaveBeenCalledWith({ type: "terminal", reason: "complete" })

    first.drop()
    vi.advanceTimersByTime(500)
    const second = lastSocket()
    second.open("bamboo.v2.msgpack")
    expect(second.msgpackSent()).toEqual([
      { type: "hello" },
      { type: "subscribe", ch: "message.child-1" },
    ])
  })
it("keeps a second active tree view fresh when another view advances the shared cursor", () => {
  const cursor = (revision: number) => `at1-${"a".repeat(64)}-${revision}`
  const inline = { onControl: vi.fn(), onGap: vi.fn() }
  const inspector = { onControl: vi.fn(), onGap: vi.fn() }
  const first = subscribeActorTree("root", cursor(7), inline)
  const socket = lastSocket(); socket.open()
  const second = subscribeActorTree("root", cursor(8), inspector)
  expect(inline.onControl).toHaveBeenCalledExactlyOnceWith({ type: "actor_snapshot_required", reason: "changed", cursor: cursor(8) })
  expect(inspector.onControl).not.toHaveBeenCalled()
  expect(inline.onGap).not.toHaveBeenCalled()
  const third = subscribeActorTree("root", cursor(8), { onControl: vi.fn(), onGap: vi.fn() })
  expect(inline.onControl).toHaveBeenCalledOnce()
  expect(sockets).toHaveLength(1)
  second.close(); third.close()
  expect(socket.parsedSent()).not.toContainEqual({ type: "unsubscribe", ch: "tree.root" })
  first.close()
  expect(socket.parsedSent()).toContainEqual({ type: "unsubscribe", ch: "tree.root" })
})

})
