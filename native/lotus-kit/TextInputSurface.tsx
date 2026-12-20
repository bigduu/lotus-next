import { cleanup, signal, View, type JSX, type KeyEvent, type ViewProps, type ViewRef } from "nsh"
import { Input, type InputProps } from "nsh/base"

type Point = { x: number; y: number }
export interface TextInputSurfaceProps {
  id: string
  label: string
  width: number
  height: number
  caret?: Point & { height: number }
  context: string
  children: JSX.Element
  onText: (text: string) => void
  onKey: (event: KeyEvent) => void
  onComposing: (active: boolean) => void
  onPress: (point: Point) => void
  onLeave?: () => void
  onWheel?: ViewProps["onWheel"]
  onContextMenu?: ViewProps["onContextMenu"]
  onAuxClick?: ViewProps["onAuxClick"]
}

// Only named/editing keys are consumed here. Capturing "all" would swallow
// the first keystroke before NSH could hand it to the system input method.
const editingKeys = [
  "space",
  "shift+space",
  "tab",
  "shift+tab",
  "enter",
  "shift+enter",
  "escape",
  "mod+a",
  "mod+c",
  "mod+v",
  "mod+shift+v",
  "mod+z",
  "mod+shift+z",
  "backspace",
  "delete",
  "mod+backspace",
  "alt+backspace",
  "alt+delete",
  ...["left", "right", "up", "down", "home", "end", "pageup", "pagedown"].flatMap((key) =>
    ["", "shift+", "mod+", "mod+shift+", "alt+", "alt+shift+"].map((prefix) => prefix + key),
  ),
]

// A rendered surface supplies coordinates in local points. The native
// field editor owns marked text and candidate placement until commit.
export function TextInputSurface(p: TextInputSurfaceProps) {
  let page: ViewRef | undefined
  const last = signal<Point>({ x: 0, y: 0 })
  const line = () => Math.min(p.height, Math.max(18, p.caret?.height ?? 20))
  const left = () => Math.max(0, Math.min(p.width - 4, p.caret?.x ?? last().x))
  const top = () => Math.max(0, Math.min(p.height - line(), p.caret?.y ?? last().y))
  return (
    <View captureKeys="text" onFocusOut={p.onLeave} style={{ width: p.width, height: p.height }}>
      <View
        testID={p.id}
        class="flex-1 overflow-hidden"
        focusable
        ref={(view) => {
          page = view
        }}
        captureKeys={editingKeys}
        accessibilityLabel={p.label}
        onPress={(e) => {
          last.set(e.position)
          page?.focus()
          p.onPress(e.position)
        }}
        onKeyDown={(e) => {
          const { control, platform } = e.modifiers
          if (
            e.isComposing ||
            (e.defaultPrevented && !control && !platform && e.key !== " " && Array.from(e.key).length === 1)
          )
            return
          p.onKey(e)
        }}
        onContextMenu={p.onContextMenu}
        onAuxClick={p.onAuxClick}
        onWheel={p.onWheel}
      >
        {p.children}
        <Each of={[p.context]} key={(context) => context}>
          {() => (
            <View
              style={{ position: "absolute", left: 0, top: 0, width: p.width, height: p.height, pointerEvents: "none" }}
            >
              <CompositionInput
                id={p.id + "-ime"}
                label={p.label}
                context={p.context}
                x={left()}
                y={top()}
                height={line()}
                available={p.width}
                onText={p.onText}
                onComposing={p.onComposing}
                restore={() => page?.focus()}
              />
            </View>
          )}
        </Each>
      </View>
    </View>
  )
}

// Separate the AppKit editor from pointer routing. The page must keep
// receiving clicks, even in the middle of the candidate anchor.
export function CompositionInput(
  p: Pick<TextInputSurfaceProps, "id" | "label" | "onText" | "onComposing" | "context" | "height"> &
    Point & {
      available: number
      restore: () => void
      inputRef?: InputProps["ref"]
      onCaretMove?: InputProps["onCaretMove"]
    },
) {
  const owner = p.context
  const value = signal("")
  const marked = signal(false)
  const length = signal(0)
  let live = true
  cleanup(() => {
    live = false
    if (marked()) p.onComposing(false)
  })
  function finish() {
    if (!live || owner !== p.context) return
    p.restore()
    queueMicrotask(() => {
      if (live) value.set("")
    })
  }
  // Very narrow fields give AppKit a zero firstRectForCharacterRange.
  // Keep room for the marked run, even at the right edge of a pane.
  const width = () => Math.min(p.available, Math.max(64, Math.min(320, length() * 12 + 16)))
  return (
    <Input
      testID={p.id}
      ref={p.inputRef}
      accessibilityLabel={p.label}
      value={value()}
      autoCapitalize="none"
      autoCorrect={false}
      class="bg-background text-foreground"
      style={{
        position: "absolute",
        padding: 0,
        borderWidth: 0,
        left: Math.max(0, Math.min(p.available - width(), p.x)),
        top: p.y,
        height: p.height,
        width: width(),
        opacity: marked() ? 1 : 0,
      }}
      onCaretMove={p.onCaretMove}
      onCompositionChange={(e) => {
        if (!live || owner !== p.context) return
        marked.set(e.composing)
        length.set(e.text.length)
        p.onComposing(e.composing)
        if (!e.composing) finish()
      }}
      onChange={(e) => {
        // A commit can precede the final composition event.
        if (!live || owner !== p.context || !e.value) return
        value.set(e.value)
        p.onText(e.value)
        if (!marked()) finish()
      }}
    />
  )
}
