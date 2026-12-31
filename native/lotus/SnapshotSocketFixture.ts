// A context-local, empty live snapshot. The fixture can exercise actual
// connected-session admission without opening a socket or a system picker.
export class SnapshotSocket {
  static stream?: SnapshotSocket
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: () => void
  constructor() {
    queueMicrotask(() => this.onopen?.())
  }
  send(raw: string) {
    const { type, ch } = JSON.parse(raw)
    if (ch?.startsWith("message.")) SnapshotSocket.stream = this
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
