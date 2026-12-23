import { createEffect, Show, untrack, useContext } from "solid-js"
import { ComparisonHandoff } from "../../comparisonState"
import type { MarkdownText } from "../../text"
import type { Group } from "./group"
import { controller } from "./controller"
import { ViewNode } from "./Node"
import "../library.css"
import "../v4/design.css"
import "./region.css"

export function Region(props: { group: Group; index: number; text: MarkdownText }) {
  const shared = controller(untrack(() => props.group.identity), useContext(ComparisonHandoff))
  createEffect(() => props.group, group => shared.attach(group))
  const tree = () => shared.trees()?.[props.index]
  const failed = () => shared.trees() === null
  return <section class="not-prose lotus-library lotus-composed lotus-jsx" aria-label={props.text("jsx_local")}
    data-ready={tree() ? "true" : failed() ? "failed" : "pending"}>
    <div class="lj-origin"><span>{props.text("jsx_local")}</span></div>
    <Show when={tree()} fallback={<div role="status">{props.text(failed() ? "jsx_unavailable" : "library_loading")}</div>}>
      {view => <ViewNode view={view()} send={shared.send} text={props.text} />}
    </Show>
    <div class="lu-footer"><details class="library-spec" open={failed()}>
      <summary>{props.text("task_view_layout")}</summary><pre>{props.group.sources[props.index]}</pre>
    </details></div>
  </section>
}
