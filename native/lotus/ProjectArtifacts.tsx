import { projectText, type ProjectMessage } from "./locales/project"
import { cleanup, signal, Text, View } from "nsh"
import { pickSavePath } from "nsh/desktop"
import { homedir } from "os"
import { writeFile } from "fs/promises"
import { artifactDownloadName } from "../../src/services/tickets/artifactDownload"
import { Button } from "../lotus-kit"
import { sendRequest } from "./Transport"
import { ensure, type ProjectClient } from "./ProjectService"

type Artifact = { uri: string; sha256: string }
const validHash = (value: string) => /^[a-f0-9]{64}$/.test(value)

// The URI is display metadata. Only a content hash is sent to this Bamboo host.
export async function readArtifact(api: ProjectClient, origin: string, artifact: Artifact) {
  const hash = artifact.sha256
  ensure(validHash(hash) && typeof artifact.uri === "string")
  await api.owner()
  const response = await sendRequest(origin + "/api/v1/tickets/artifacts/" + hash, {}, 60000)
  ensure(response.ok)
  const data = new Uint8Array(await response.arrayBuffer())
  ensure(crypto.createHash("sha256").update(data).digest("hex") === hash)
  const name = artifactDownloadName(hash, artifact.uri, response.headers.get("content-type") ?? "")
  return { data, name }
}

export function ProjectArtifacts(props: {
  api: ProjectClient
  origin: string
  artifacts: Artifact[]
  disabled: boolean
}) {
  const busy = signal(false),
    status = signal<ProjectMessage>("")
  let live = true
  cleanup(() => {
    live = false
  })
  async function save(item: Artifact) {
    if (!live || props.disabled || busy()) return
    status.set("verifyDownload")
    busy.set(true)
    try {
      const { data, name } = await readArtifact(props.api, props.origin, item)
      if (!live || props.disabled) return
      await props.api.owner()
      if (!live || props.disabled) return
      const directory = homedir() + "/Downloads"
      const path = await pickSavePath({ fileName: name, directory, title: projectText("saveArtifact") })
      if (!path) {
        status.set("")
        return
      }
      ensure(
        path.startsWith(directory + "/") && !path.split("/").some((segment) => segment === "." || segment === ".."),
      )
      await props.api.owner()
      ensure(live && !props.disabled)
      await writeFile(path, data)
      if (live) status.set("downloaded")
    } catch {
      if (live) status.set("saveFailed")
    } finally {
      if (live) busy.set(false)
    }
  }
  return (
    <View class="gap-1">
      <Each of={props.artifacts} key={(item) => item.sha256 + item.uri}>
        {(item) => (
          <View class="gap-1">
            <Text class="text-sm text-muted-foreground">{item().uri + " · " + item().sha256}</Text>
            <Button
              id={"artifact-" + item().sha256}
              compact
              label={projectText("download")}
              disabled={busy() || props.disabled || !validHash(item().sha256)}
              onPress={() => void save(item())}
            />
          </View>
        )}
      </Each>
      <If when={!!status()}>
        <Text class="text-sm text-muted-foreground">{projectText(status())}</Text>
      </If>
    </View>
  )
}
