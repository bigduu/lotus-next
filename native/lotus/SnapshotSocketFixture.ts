// A context-local, empty live snapshot. The fixture can exercise actual
// connected-session admission without opening a socket or a system picker.
class SnapshotSocket {
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  constructor() {
    queueMicrotask(() => this.onopen?.())
  }
  send(raw: string) {
    const { type, ch } = JSON.parse(raw)
    const frame = type === "hello"
      ? { type: "welcome" }
      : { ch, seq: 1, event: { type: "snapshot", version: 1, history_committed: false, messages: [] } }
    if (type === "hello" || ch?.startsWith("message."))
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }))
  }
  close() {}
  addEventListener() {}
}
Object.assign(globalThis, { WebSocket: SnapshotSocket })
