import { mount, signal, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { Button, TextField } from "../lotus-kit"
import { createConversation } from "./conversation"
import { DraftRetention } from "./DraftRetention"
import { DetachedNotice } from "./DetachedDraft"
import { saveDownload } from "./saveDownload"
import { SessionList } from "./SessionList"

function Fixture() {
  const chat = createConversation()
  const secondary = createConversation(chat, false)
  chat.mirror(secondary)
  const panel = signal(""), written = signal("")
  // Drive the same post-selection authorization without opening the system
  // panel, requesting a filesystem grant or writing to the user's Downloads.
  return (
    <View class="flex-1">
      <View class="w-[289px] flex-1"><SessionList chat={chat} query="" close={() => {}} /></View>
      <Text>{chat.info()?.title}</Text>
      <TextField testID="main-text" value={chat.draft()} onChange={event => chat.draft.set(event.value)} />
      <Button id="open-split" label="Split" onPress={() => void secondary.connect(chat.base(), "one")} />
      <Text>{secondary.info() ? "Split " + secondary.info()?.title : ""}</Text>
      <TextField testID="split-text" value={secondary.draft()} onChange={event => secondary.draft.set(event.value)} />
      <Button id="stage-side" label="Side draft" onPress={() => chat.sideQuestion.set("private side")} />
      <Button id="stage-retry" label="Unknown delivery" onPress={() => chat.sideIntent.set({
        signature: "retry", request: {
          id: "retry", source_generation: "one", expected_chat_id: "chat", previous_turn_id: "earlier",
        },
      })} />
      <Button id="reload-chat" label="Reload" onPress={chat.refreshCurrent} />
      <If when={!!chat.detachedDraft()}><DetachedNotice chat={chat} /></If>
      <DraftRetention chat={chat} save={(name, ext, data, valid) =>
        saveDownload({ name, title: name, data, valid }, {
          directory: "/fixture/Downloads",
          async choose() {
            panel.set(name + "." + ext)
            return "/fixture/Downloads/copy.json"
          },
          async write(_, data) { written.set(String(data)) },
        })
      } />
      <Text>{chat.notice()}</Text>
      <Text>{panel()}</Text>
      <Text testID="saved-copy">{written()}</Text>
    </View>
  )
}

installTheme()
mount(Fixture)
