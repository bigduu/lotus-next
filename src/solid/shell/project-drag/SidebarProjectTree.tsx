import { createSignal, Errored, lazy, Loading, omit, onSettled, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import type { DragBindings, SidebarDragParts, SidebarProjectDragProps } from "./SidebarProjectDrag"

const SidebarProjectDrag = lazy(() => import("./SidebarProjectDrag"), { export: "SidebarProjectDrag" })

// The rows own their DOM for the whole visit. Only the sensors and their
// registrations depend on the lazy import.
export function SidebarProjectTree(props: Omit<SidebarProjectDragProps, "onReady"> & {
  children: (parts: SidebarDragParts) => JSX.Element
}) {
  const [bindings, setBindings] = createSignal<DragBindings>()
  const [failed, setFailed] = createSignal(false)
  const pending = () => !bindings() && !failed()
  const Handle: SidebarDragParts["Handle"] = (input) => (
    <Show when={bindings()} keyed fallback={<span aria-hidden="true" class="size-5 shrink-0" />}>
      {(kit) => <kit.Handle {...input} />}
    </Show>
  )
  const Target: SidebarDragParts["Target"] = (input) => {
    let element!: HTMLDivElement
    const active = () => bindings()?.isOver(input) === true
    return <div {...omit(input, "target", "disabled", "style", "children", "ref")} ref={(node) => { element = node }}
      data-sidebar-drop-target={bindings() ? "" : undefined} data-drop-active={active() ? "true" : undefined}
      style={bindings()?.style(input.style, active()) ?? input.style}>
      <Show when={bindings()} keyed>{(kit) => <kit.BindTarget element={element} input={input} />}</Show>
      {input.children}
    </div>
  }
  // Retain normal menu actions if the optional sensor chunk is unavailable.
  const Unavailable = () => {
    onSettled(() => { setFailed(true) })
    return null
  }
  return <>
    <Errored fallback={() => <Unavailable />}>
      <Loading fallback={null}>
        <SidebarProjectDrag {...omit(props, "children")} onReady={setBindings} />
      </Loading>
    </Errored>
    {props.children({ Handle, Target, pending, bound: () => !!bindings() })}
  </>
}
