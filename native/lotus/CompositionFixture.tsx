import { mount, signal, Text, View, type InputRef } from "nsh"
import { CompositionInput } from "../lotus-kit/TextInputSurface"

function Fixture() {
  const caret = signal({ x: 100, y: 70 })
  const events = signal("")
  const composing = signal(false)
  const rect = signal("")
  let editor: InputRef | undefined
  return (
    <View class="flex-1">
      <View testID="commit" style={{ height: 32 }} onPress={() => editor?.commitComposition()}>
        <Text>Commit</Text>
      </View>
      <View testID="move" style={{ height: 32 }} onPress={() => caret.set({ x: 215, y: 160 })}>
        <Text>Move</Text>
      </View>
      <Text>{composing() ? "Composing" : "Idle"}</Text>
      <Text>{"Sent " + events()}</Text>
      <Text>{"Rect " + rect()}</Text>
      <CompositionInput
        id="compose"
        label="Composition"
        context="first"
        x={caret().x}
        y={caret().y}
        height={22}
        available={600}
        inputRef={(ref) => {
          editor = ref
        }}
        onText={(text) => events.set(events() + "[" + text + "]")}
        onComposing={(active) => composing.set(active)}
        onCaretMove={({ pageBounds }) => {
          const { x, y } = pageBounds.origin
          if (pageBounds.size.height > 0) rect.set(Math.round(x) + "," + Math.round(y))
        }}
        restore={() => editor?.blur()}
      />
    </View>
  )
}
mount(Fixture)
