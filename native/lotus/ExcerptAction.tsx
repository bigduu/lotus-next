import { Overlay, signal, type Bounds } from "nsh"
import { Button, type MarkdownSelection } from "../lotus-kit"

interface Fragment {
  anchor: Bounds
  id: string
  use: () => void
}

// One selection per pane, including on a long transcript. A selection is
// distinct from the whole-message command so losing focus cannot expand it.
export function createExcerpt() {
  const active = signal<Fragment | undefined>(undefined)
  const close = () => active.set(undefined)
  function select(id: string, event: MarkdownSelection, apply?: (text: string) => void) {
    const { pageBounds, text, dragging } = event
    const value = text.trim()
    if (!apply || dragging || !pageBounds || !value) {
      if (active()?.id === id) close()
      return
    }
    active.set({ anchor: pageBounds, id, use: () => apply(value) })
  }
  function use() {
    const fragment = active()
    close()
    fragment?.use()
  }
  return { active, select, close, use }
}

export function ExcerptAction(props: {
  selection: ReturnType<typeof createExcerpt>
  id: string
  label: string
  disabled?: boolean
}) {
  const pick = props.selection
  return (
    <If when={!!pick.active()}>
      <Overlay anchor={pick.active()?.anchor} placement="top" offset={6}
        onPressOutside={pick.close} onCancel={pick.close}>
        <Button id={props.id} compact variant="primary" label={props.label} disabled={props.disabled}
          onPress={pick.use} />
      </Overlay>
    </If>
  )
}
