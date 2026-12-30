import { mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { projectClient, projectErrorKey } from "./ProjectService"

// Force an independent owner decision between a dispatch and its receipt.
function Fixture() {
  const api = projectClient("http://127.0.0.1:19367", () => true)
  const result = signal("")
  async function reply() {
    await api.owner()
    const receipt = api.call("tickets/requests/respond", "POST", { operation_id: "one" })
      .then(() => "accepted", e => projectErrorKey(e) + "/" + projectErrorKey(e, true))
    await api.owner().catch(() => {})
    result.set(await receipt)
  }
  return (
    <View class="flex-1 bg-background">
      <Button id="reply" label="Reply" onPress={() => void reply()} />
      <Text>{result()}</Text>
    </View>
  )
}
installTheme()
mount(Fixture)
