import { signal, Text, View } from "nsh"
import { Button, Modal, TextField } from "../lotus-kit"
import { ProjectArtifacts } from "./ProjectArtifacts"
import { approval, type RequestDecision } from "./ProjectReview"
import type { ProjectClient } from "./ProjectService"
import type { Details } from "./ProjectTickets"

const muted = "text-sm text-muted-foreground"
const title = "text-base font-medium text-foreground"

export function ProjectHistory(props: {
  data: Details
  api: ProjectClient
  origin: string
  disabled: boolean
  replyAllowed: (request: RequestDecision["request"]) => boolean
  respond: (decision: RequestDecision) => void
  reference?: (request: { work_id: string; id: string; title: string }) => void
}) {
  const view = () => props.data
  const disabled = () => props.disabled
  const replyAllowed = (req: RequestDecision["request"]) => props.replyAllowed(req)
  const response = signal<RequestDecision | null>(null)
  const replyLabel = () =>
    response()?.reply === "approve" ? "批准本次操作" : response()?.reply === "deny" ? "拒绝本次操作" : "答复问题"
  function sendReply() {
    const decision = response()
    if (
      !decision ||
      !replyAllowed(decision.request) ||
      disabled() ||
      (decision.reply === "answer" && !decision.answer.trim())
    )
      return
    response.set(null)
    props.respond(decision)
  }
  return (
    <View class="gap-2">
      <Each of={view()?.assignments ?? []} key={(a) => a.id}>
        {(a) => <Text class={muted}>{a().state + " · " + (a().runtime?.session_id || a().id)}</Text>}
      </Each>
      <Each of={view()?.requests ?? []} key={(r) => r.id}>
        {(r) => (
          <View class="gap-2">
            <Text class={title}>{(r().status === "open" ? "待处理" : r().status) + " · " + r().prompt}</Text>
            <If when={!!approval(r())}>
              <Text class={muted}>{approval(r())?.kind + " → " + approval(r())?.target}</Text>
              <Text class={muted}>
                {"风险 · " +
                  approval(r())?.risk +
                  "　权限 · " +
                  (approval(r())?.permissions?.join("、") || "无额外权限")}
              </Text>
              <If when={!!approval(r())?.amount}>
                <Text class={muted}>{"金额 · " + approval(r())?.amount}</Text>
              </If>
              <Text class={muted}>{"数据摘要 · " + approval(r())?.data_hash}</Text>
            </If>
            <If when={!!r().answer}>
              <Text class={muted}>{"答复 · " + r().answer}</Text>
            </If>
            <If when={!!props.reference && r().status === "open"}>
              <Button
                compact
                id={"work-reference-" + r().id}
                label="在消息中引用"
                disabled={disabled()}
                onPress={() =>
                  props.reference?.({ work_id: r().work_id, id: r().id, title: view().ticket.contract.title })
                }
              />
            </If>
            <If when={replyAllowed(r())}>
              <View class="flex-row flex-wrap gap-2">
                <If
                  when={!!approval(r())}
                  else={
                    <Button
                      compact
                      id={"work-answer-" + r().id}
                      label="答复问题"
                      disabled={disabled()}
                      onPress={() => response.set({ request: r(), reply: "answer", answer: "" })}
                    />
                  }
                >
                  <Button
                    compact
                    id={"work-approve-" + r().id}
                    label="批准本次操作"
                    disabled={disabled()}
                    onPress={() => response.set({ request: r(), reply: "approve", answer: "" })}
                  />
                  <Button
                    compact
                    id={"work-deny-" + r().id}
                    label="拒绝"
                    disabled={disabled()}
                    onPress={() => response.set({ request: r(), reply: "deny", answer: "" })}
                  />
                </If>
              </View>
            </If>
          </View>
        )}
      </Each>
      <Each of={view()?.submissions ?? []} key={(r) => r.id}>
        {(r) => (
          <View class="gap-1">
            <Text class={muted}>{"提交 · " + r().id}</Text>
            <Text class={muted}>{r().evidence?.join("\n")}</Text>
            <ProjectArtifacts
              api={props.api}
              origin={props.origin}
              artifacts={r().artifacts ?? []}
              disabled={disabled()}
            />
          </View>
        )}
      </Each>
      <If when={!view()?.assignments?.length && !view()?.requests.length && !view()?.submissions.length}>
        <Text class={muted}>暂无分配、请求或提交</Text>
      </If>
      <If when={!!response()}>
        <Modal
          title={replyLabel()}
          action={replyLabel()}
          cancel={() => response.set(null)}
          confirm={sendReply}
          danger={response()?.reply === "approve"}
          subject={view().ticket.contract.title}
          disabled={disabled() || (response()?.reply === "answer" && !response()?.answer.trim())}
        >
          <Text class={title}>{response()?.request.prompt}</Text>
          <If
            when={response()?.reply === "answer"}
            else={
              <Text class={muted}>
                {response()
                  ? approval(response()!.request)?.kind +
                    " → " +
                    approval(response()!.request)?.target +
                    " · 风险 " +
                    approval(response()!.request)?.risk
                  : ""}
              </Text>
            }
          >
            <TextField
              testID="work-answer"
              accessibilityLabel="答复"
              placeholder="输入答复"
              value={response()?.answer ?? ""}
              onChange={(e) => {
                if (response()) response.set({ ...response()!, answer: e.value })
              }}
            />
          </If>
        </Modal>
      </If>
    </View>
  )
}
