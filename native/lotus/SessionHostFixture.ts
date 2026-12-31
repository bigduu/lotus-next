import { host } from "nsh"
import { bindProfile } from "./ProfileIdentity"
import { admitEngine } from "./Transport"

// Establish the test host before the real app constructs its first pane.
const profile = host.params.profile
if (typeof profile === "string" && profile) {
  admitEngine()
  bindProfile(profile)
}
