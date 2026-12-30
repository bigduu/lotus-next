import { keymap, Storage } from "nsh"
import { signIn } from "./Transport"
import "./CatalogFixture"

async function replace() {
  await signIn("http://127.0.0.1:19351", { remote: false, method: "device", secret: "" })
  await Storage.setItem("test.login", "replaced")
}

keymap.bind({ "mod+j": () => void replace() }, { when: "always", overFocused: true })
