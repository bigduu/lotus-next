import { keymap, Storage } from "nsh"
import { signIn } from "./Transport"
import "./SessionHostFixture"
import "./ConnectedAppFixture"

// The normal Settings flow explicitly disconnects first. Exercise a second
// in-process client replacing the login without a preceding disconnect.
let rollback: (() => void) | undefined
async function change(other: boolean) {
  const origin = other ? "http://127.0.0.1:19372" : (await Storage.getItem("lotus.backend"))!
  rollback = await signIn(origin, { remote: false, method: "device", secret: "" })
  await Storage.setItem("fixture.login", other ? "other" : "replaced")
}
keymap.bind({
  "mod+j": () => change(false),
  "mod+i": () => change(true),
  "mod+u": async () => { rollback?.(); await Storage.setItem("fixture.login", "undo") },
}, { when: "always", overFocused: true })
