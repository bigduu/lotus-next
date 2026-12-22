import { createMemo, createSignal, For, useContext } from "solid-js"
import type { JSX } from "@solidjs/web"
import type { MarkdownText } from "../text"
import { TaskSource } from "../taskSource"
import { DiffBody } from "../../ui/DiffBody"
import { ActivityView } from "./activity"
import { DataView } from "./data"
import { ReviewView } from "./review"
import { TaskView, ApprovalView } from "./TaskViews"
import { LiveSource, ReplySource } from "./bindings"
import type { LibraryBlock, LibraryLeaf } from "./schema"
import "./library.css"

interface Controls {
  compact?: boolean
  text: MarkdownText
  onPreviewImage?: (src: string) => void
}

const labels = {
  diff: "library_diff", preview: "library_preview", gallery: "library_gallery", fileTree: "library_tree",
  terminal: "library_terminal", testReport: "library_test", timeline: "library_timeline", dashboard: "library_dashboard",
  form: "library_form", comparison: "library_comparison", table: "library_table", chart: "library_chart",
  kanban: "library_kanban", dag: "library_dag", approval: "library_approval", tasks: "task_view_title",
  progress: "task_view_progress", breakdown: "task_view_status", metric: "task_view_title",
} as const satisfies Record<LibraryLeaf["type"], Parameters<MarkdownText>[0]>

function title(block: LibraryLeaf) {
  switch (block.source) {
    case "answer.patch": return "library_patch"
    case "turn.gitDiff": return "library_git"
    case "session.commands": return "library_live"
    default: return labels[block.type]
  }
}

function Content(props: Controls & { block: LibraryLeaf }): JSX.Element {
  const host = useContext(TaskSource)
  const reply = useContext(ReplySource)
  const live = useContext(LiveSource)
  const block = props.block
  switch (block.source) {
    case "answer.data": return <DataView block={block} text={props.text} onDraft={host?.onDraft} />
    case "answer.patch": {
      const [split, setSplit] = createSignal(block.mode === "split")
      return <div class="library-patch">
        <button type="button" onClick={() => setSplit(value => !value)}>
          {props.text(split() ? "library_unified" : "library_split")}
        </button>
        <DiffBody headers value={block.patch} path={props.text("library_patch")} split={split()} wrap />
      </div>
    }
    case "session.approval": return <ApprovalView text={props.text} />
    case "session.tasks": return <TaskView block={block} text={props.text} />
    case "session.commands": {
      const activity = createMemo(() => live?.())
      return <ActivityView block={block} text={props.text} sources={activity()?.sources ?? []}
        runningCallIds={activity()?.runningCallIds} onStop={activity()?.onStop} />
    }
    case "turn.commands": case "turn.events": case "turn.testResults": case "turn.usage":
      return <ActivityView block={block} text={props.text} sources={reply?.().sources ?? []}
        totalTokens={reply?.().totalTokens} durationMs={reply?.().durationMs} onDraft={host?.onDraft} />
    case "turn.images": case "turn.fileChanges": case "turn.gitDiff": case "answer.html":
      return <ReviewView compact={props.compact} block={block} text={props.text} sources={reply?.().sources ?? []}
        sessionId={host?.sessionId?.()} workspace={reply?.().workspace} onPreviewImage={props.onPreviewImage} />
  }
}

/** All component declarations are immutable for the lifetime of one parsed fence. */
export function LibraryNode(props: Controls & { block: LibraryBlock }): JSX.Element {
  const block = props.block
  if ("children" in block) return <div class={"library-" + block.type}>
    <For each={block.children}>{child => <LibraryNode {...props} block={child} />}</For>
  </div>
  const origin = block.source === "answer.patch" ? "library_model" : block.source.startsWith("answer.") ? "answer_data_origin"
    : block.source.startsWith("session.") ? "library_current" : "library_record"
  return <section class="library-panel" data-ui-block={block.type} data-ui-source={block.source}>
    <header class="library-heading"><strong>{props.text(title(block))}</strong>
      <span>{props.text(origin)}</span>
    </header>
    <Content {...props} block={block} />
  </section>
}

export function LibraryAnswer(props: Controls & { blocks: LibraryBlock[]; source: string }) {
  return <section class="not-prose lotus-library" aria-label={props.text("library_title")}>
    <div class="library-stack">
      <For each={props.blocks}>{block => <LibraryNode block={block} text={props.text} onPreviewImage={props.onPreviewImage} />}</For>
    </div>
    <details class="library-spec"><summary>{props.text("task_view_layout")}</summary><pre>{props.source}</pre></details>
  </section>
}
