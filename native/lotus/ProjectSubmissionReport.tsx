import { cleanup, Scroll, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import type { Submission } from "../../src/services/tickets/types"
import { readArtifact } from "./ProjectArtifacts"
import { accessDenied, projectSelectionAccess, type PatrolSelection } from "./ProjectPatrol"
import { ensure, safeId } from "./ProjectService"
import { text } from "./preferences"

export type ReportAccess = { selection(): PatrolSelection; allowed(): boolean; revoke(): void }

export function ProjectSubmissionReport(props: { access: ReportAccess; item: Submission }) {
  const source = props.access.selection(), t = source.ticket, item = props.item
  const id = t.state === "submitted" ? t.current_submission : t.state === "accepted" ? t.accepted_submission : null
  if (!safeId(id) || item.id !== id || item.work_id !== t.id || item.stale !== false ||
      item.generation !== t.generation || item.contract_revision !== t.contract_revision || !Array.isArray(item.artifacts)) return null
  const artifacts = item.artifacts.filter(a => typeof a?.sha256 === "string" && /^[a-f0-9]{64}$/.test(a.sha256)
    && a.uri === "artifact://ticket/" + a.sha256)
  const hashes = [...new Set(artifacts.map(a => a.sha256))]
  let live = true
  cleanup(() => { live = false })
  const current = () => live && props.access.allowed() && props.item === item && props.access.selection().details === source.details
  return (
    <Each of={hashes} key={hash => hash}>
      {hash => {
        const body = signal(""), busy = signal(false), failed = signal(false)
        async function read() {
          if (!current() || busy() || body()) return
          busy.set(true)
          failed.set(false)
          try {
            const { api, verify } = projectSelectionAccess(source, current)
            await verify()
            const artifact = artifacts.find(a => a.sha256 === hash())!
            const file = await readArtifact(api, source.base, artifact, 1024 * 1024)
            const report = new TextDecoder("utf-8", { fatal: true }).decode(file.data)
            ensure(report.trim() && !report.includes("\0"))
            await verify()
            if (current()) body.set(report)
          } catch (error) {
            if (!current()) return
            if (accessDenied(error)) props.access.revoke()
            else failed.set(true)
          } finally {
            if (live) busy.set(false)
          }
        }
        return (
          <View class="gap-1">
            <If when={!!body()} else={
              <Button compact id={"report-" + hash()} label={text("project_coding_read")}
                disabled={busy()} onPress={() => void read()} />
            }>
              <Text class="text-sm font-medium text-foreground">{text("project_coding_report")}</Text>
              <Scroll class="shrink" style={{ maxHeight: 280 }}>
                <View selectable>
                  <Text testID="worker-report" class="text-sm text-foreground">{body()}</Text>
                </View>
              </Scroll>
            </If>
            <If when={failed()}>
              <Text class="text-sm text-destructive">{text("ticket_the_artifact_could_not_be_read_refresh_and_tr_d3969eb3")}</Text>
            </If>
          </View>
        )
      }}
    </Each>
  )
}
