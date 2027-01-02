import { cleanup, computed, Scroll, signal, Text, View } from "nsh"
import { reportReviewLinks } from "../../src/lib/project-work/delivery"
import { Button } from "../lotus-kit"
import type { Submission } from "../../src/services/tickets/types"
import { readArtifact } from "./ProjectArtifacts"
import { accessDenied, projectSelectionAccess, type PatrolSelection } from "./ProjectPatrol"
import { ensure, safeId, type ProjectClient } from "./ProjectService"
import { text } from "./preferences"
import { ProjectReviewLink } from "./ProjectReviewLink"

export type ReportAccess = {
  selection(): PatrolSelection
  allowed(): boolean
  revoke(): void
  confirm?(api: ProjectClient, source: PatrolSelection, hash: string): Promise<void>
  stale?(): void
}

export function ProjectSubmissionReport(props: { access: ReportAccess; item: Submission }) {
  const access = props.access, source = access.selection(), t = source.ticket, item = props.item
  const id = t.state === "submitted" ? t.current_submission : t.state === "accepted" ? t.accepted_submission : null
  if (!safeId(id) || item.id !== id || item.work_id !== t.id || item.stale !== false ||
      item.generation !== t.generation || item.contract_revision !== t.contract_revision || !Array.isArray(item.artifacts)) return null
  const artifacts = item.artifacts.filter(a => typeof a?.sha256 === "string" && /^[a-f0-9]{64}$/.test(a.sha256)
    && a.uri === "artifact://ticket/" + a.sha256)
  const hashes = [...new Set(artifacts.map(a => a.sha256))]
  let live = true
  cleanup(() => { live = false })
  // A filter can remove this row while the same board is still displayed.
  // Finish observing the pending response for that board. A hidden control
  // cannot start another read or publish a result, even if it reappears.
  function sameBoard() {
    if (!access.allowed()) return false
    const next = access.selection()
    return next.page === source.page && next.scope === source.scope && next.details === source.details
  }
  const current = () => live && sameBoard() && props.item === item
  async function verifyReport(hash: string, requested: () => boolean) {
    const check = projectSelectionAccess(source, sameBoard)
    await check.verify(requested)
    ensure(requested())
    await access.confirm?.(check.api, source, hash)
    ensure(requested())
    return check
  }
  return (
    <Each of={hashes} key={hash => hash}>
      {hash => {
        const body = signal(""), busy = signal(false), failed = signal(false)
        const links = computed(() => reportReviewLinks(body()))
        async function read() {
          if (!current() || busy() || body()) return
          busy.set(true)
          failed.set(false)
          try {
            const artifact = artifacts.find(a => a.sha256 === hash())!
            const { api, verify } = await verifyReport(artifact.sha256, current)
            const file = await readArtifact(api, source.base, artifact, current, 1024 * 1024)
            const report = new TextDecoder("utf-8", { fatal: true }).decode(file.data)
            ensure(report.trim() && !report.includes("\0"))
            await verify(current)
            if (current()) body.set(report)
          } catch (error) {
            if (accessDenied(error) && sameBoard()) access.revoke()
            else if (current()) {
              if (access.stale && error instanceof Error && error.message === "conflict") access.stale()
              else failed.set(true)
            }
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
              <Each of={links()} key={url => url}>
                {(url, index) => <ProjectReviewLink id={"report-link-" + index()} url={url()} allowed={current}
                  revoke={access.revoke} captureBoard={() => sameBoard} verify={async active => {
                    await verifyReport(hash(), active)
                  }} />}
              </Each>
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
