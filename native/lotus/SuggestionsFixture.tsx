import { TextField } from "../lotus-kit"
import { mount, signal, Text, View, type InputRef } from "nsh"
import type { Conversation } from "./conversation"
import { createDraftCompletion } from "./draftCompletion"
import { ComposerSuggestions, createComposerSuggestions } from "./ComposerSuggestions"

function Fixture() {
  let input: InputRef | undefined
  const draft = signal(""),
    workspace = signal("/sample"),
    skillIds = signal<string[]>([]),
    sent = signal(""),
    owner = signal(true)
  const c = {
    base: () => "http://127.0.0.1:19321",
    draft,
    selected: () => "one",
    skillIds,
    owner,
    features: () => ["session_side_chat"],
    info: () => ({ workspace: workspace() }),
    busy: () => false,
    connecting: () => false,
    running: () => false,
    loading: () => false,
    panel: () => null,
    preferences: { prefs: () => ({ completion: true }) },
    send: () => sent.set(draft()),
  } as unknown as Conversation
  const completion = createDraftCompletion(c)
  const suggestions = createComposerSuggestions(c, completion)
  return (
    <View class="flex-1 gap-2 p-4">
      <Text>{"draft=" + draft()}</Text>
      <Text>{"sent=" + sent()}</Text>
      <Text>{"skill=" + skillIds().join(",")}</Text>
      <View testID="workspace" focusable={false} onPress={() => workspace.set("/other")}>
        <Text>切换目录</Text>
      </View>
      <View testID="owner" focusable={false} onPress={() => owner.set(false)}>
        <Text>访客</Text>
      </View>
      <View testID="caret" focusable={false} onPress={() => input?.setSelection(8)}>
        <Text>定位</Text>
      </View>
      <ComposerSuggestions model={suggestions} />
      <TextField
        testID="input"
        multiline
        submitBehavior="submit"
        variant="unstyled"
        class="h-16 w-full border border-border"
        value={draft()}
        ref={(node) => {
          input = node
          suggestions.ref(node)
        }}
        onFocus={() => completion.focused.set(true)}
        onBlur={() => completion.focused.set(false)}
        onCompositionChange={(e) => completion.composing.set(e.composing)}
        onSelectionChange={suggestions.selection}
        onChange={(e) => draft.set(e.value)}
        onSubmit={suggestions.submit}
      />
    </View>
  )
}
mount(Fixture)
