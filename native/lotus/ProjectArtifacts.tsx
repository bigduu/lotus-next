import { projectText, type ProjectMessage } from "./locales/project"
import { cleanup, signal, Text, View } from "nsh"
import { saveDownload } from "./saveDownload"
import { artifactDownloadName } from "../../src/services/tickets/artifactDownload"
import { Button } from "../lotus-kit"
import { WorkLink } from "./WorkLink"
import { text } from "./preferences"
import { sendRequest } from "./Transport"
import { BambooResponseError } from "./BambooSession"
import { ensure, type ProjectClient } from "./ProjectService"

type Artifact = { uri: string; sha256: string }
const validHash = (value: string) => /^[a-f0-9]{64}$/.test(value)

// The URI is display metadata. Only a content hash is sent to this Bamboo host.
export async function readArtifact(api: ProjectClient, origin: string, artifact: Artifact, current: () => boolean, limit?: number) {
  const hash = artifact.sha256
  ensure(current() && validHash(hash) && typeof artifact.uri === "string")
  await api.owner()
  ensure(current())
  const response = await sendRequest(origin + "/api/v1/tickets/artifacts/" + hash, {}, 60000)
  if (!response.ok) throw new BambooResponseError(response.status)
  ensure(current())
  const bytes = response.headers.get("content-length")
  if (limit && bytes !== null) ensure(Number.isSafeInteger(Number(bytes)) && Number(bytes) > 0 && Number(bytes) <= limit)
  const data = new Uint8Array(await response.arrayBuffer())
  ensure(current())
  if (limit) ensure(data.length > 0 && data.length <= limit)
  ensure(crypto.createHash("sha256").update(data).digest("hex") === hash)
  const name = artifactDownloadName(hash, artifact.uri, response.headers.get("content-type") ?? "")
  return { data, name }
}

export function ProjectArtifacts(props: {
  api: ProjectClient
  origin: string
  artifacts: Artifact[]
  disabled: boolean
  diagnostics?: boolean
  resultTitle?: string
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
      const { api, origin } = props
      const current = () =>
        live && !props.disabled && props.api === api && props.origin === origin &&
        props.artifacts.some((a) => a.sha256 === item.sha256 && a.uri === item.uri)
      const { data, name } = await readArtifact(api, origin, item, current)
      ensure(current())
      await api.owner()
      ensure(current())
      const saved = await saveDownload({
        data,
        name,
        title: projectText("saveArtifact"),
        valid: async () => {
          if (!current()) return false
          await api.owner()
          return current()
        },
      })
      if (live) status.set(saved ? "downloaded" : "")
    } catch {
      if (live) status.set("saveFailed")
    } finally {
      if (live) busy.set(false)
    }
  }
  return (
    <View class="gap-1">
      <Each of={props.artifacts} key={(item) => item.sha256 + item.uri}>
        {(item, index) => (
          <View class="gap-1">
            <If when={props.diagnostics !== false}>
              <Text class="text-sm text-muted-foreground">{item().uri + " · " + item().sha256}</Text>
            </If>
            <If when={props.resultTitle !== undefined} else={
              <Button
                id={"artifact-" + item().sha256}
                compact
                label={projectText("download")}
                disabled={busy() || props.disabled || !validHash(item().sha256)}
                onPress={() => void save(item())}
              />
            }>
              <WorkLink
                id={"artifact-" + item().sha256}
                label={text("ticket_artifact_label").replace("{{number}}", String(index() + 1)) +
                  (props.resultTitle ? " · " + props.resultTitle : "")}
                disabled={busy() || props.disabled || !validHash(item().sha256)}
                onPress={() => void save(item())}
              />
            </If>
          </View>
        )}
      </Each>
      <If when={!!status()}>
        <Text class="text-sm text-muted-foreground">{projectText(status())}</Text>
      </If>
    </View>
  )
}
