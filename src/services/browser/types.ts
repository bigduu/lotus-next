export type BrowserProfileMode = "shared" | "clean"

export interface BrowserViewport {
  width: number
  height: number
  device_scale_factor?: number
}

/** Bamboo owns every tab in this agent session. */
export interface BrowserTabSummary {
  tab_id: string
  url: string
  title: string
  active: boolean
}

export interface BrowserPendingDialog {
  dialog_id: string
  tab_id: string
  page_epoch: number
  url: string
  type: "alert" | "confirm" | "prompt"
  message: string
  message_truncated: boolean
  default_value: string
  default_value_truncated: boolean
  expires_at_ms: number
  status: "pending" | "expired"
}

export interface BrowserState {
  page_epoch: number
  /** Opaque native view binding issued by the local browser host for this active tab. */
  native_view_id?: string | null
  /** Active editable caret in viewport CSS pixels, when available. */
  text_caret?: { x: number; y: number; height: number }
  frame_seq: number
  url: string
  title: string
  /** Streamed tabs advertise density negotiation and the larger CSS bounds here. */
  device_scale_factor?: number
  viewport: BrowserViewport
  can_go_back: boolean
  can_go_forward: boolean
  loading?: boolean
  /** Absent when connected to a Bamboo version without tab support. */
  active_tab_id?: string | null
  tabs?: BrowserTabSummary[]
  /** Present on Bamboo versions with JavaScript dialog support. */
  pending_dialog?: BrowserPendingDialog | null
  /** Optional until the server reports the shared/clean profile contract. */
  profile_mode?: BrowserProfileMode
  storage_shared?: boolean
}

export interface BrowserDialogResponse {
  dialog_id: string
  expected_epoch: number
  accept: boolean
  text?: string
}

export type BrowserHistoryDirection = "back" | "forward" | "reload"

export type BrowserInput =
  | {
      kind: "click"
      x: number
      y: number
      button?: "left" | "right" | "middle"
    }
  | { kind: "scroll"; x: number; y: number; delta_x: number; delta_y: number }
  | { kind: "type"; text: string }
  | { kind: "key"; key: string }

export interface BrowserDomSnapshot {
  page_epoch: number
  active_tab_id?: string
  url: string
  title: string
  snapshot: string
}

export interface BrowserFrame {
  blob: Blob
  frame_seq: number
  page_epoch: number
  active_tab_id?: string
  viewport: BrowserViewport
}

export interface BrowserScreenshot {
  blob: Blob
  page_epoch: number
  active_tab_id?: string
}
