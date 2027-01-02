import { signal, Text } from "nsh"
import { dubhiveTarget } from "../../src/services/project/dubhiveTarget"
import { Button, IconButton, Menu, Modal, SelectField } from "../lotus-kit"
import type { DubhiveClient } from "../../src/services/project/types"
import { openDubhive } from "./Dubhive"
import { text } from "./preferences"
import { projectClient } from "./ProjectService"
import type { Conversation } from "./conversation"

export function DubhiveEntry(props: { chat: Conversation; disabled: boolean }) {
  const c = props.chat
  const menu = signal(false)
  const visible = signal(false)
  return (
    <>
      <Menu id="dubhive-actions" open={menu()} setOpen={menu.set} width={226} align="end"
        trigger={<IconButton id="open-dubhive-sidebar" menuOpen={menu()} label={text("dubhive_board_title")} icon="board" disabled={props.disabled} />}
        options={[
          { id: "board", label: text("dubhive_board_title"), disabled: props.disabled },
          { id: "binding", label: text("dubhive_binding"), disabled: props.disabled },
        ]}
        choose={id => {
          if (props.disabled) return
          if (id === "board") void openDubhive(c)
          else visible.set(true)
        }}
      />
      <If when={visible() && c.owner()}>
        <Binding chat={c} close={() => visible.set(false)} />
      </If>
    </>
  )
}

function Binding(props: { chat: Conversation; close: () => void }) {
  const c = props.chat
  const base = c.base()
  const api = projectClient(base, () => c.base() === base && c.owner())
  const clients = signal<DubhiveClient[]>([])
  const index = signal(0)
  const selected = signal("")
  const current = () => clients()[index()]
  const choice = () => current()?.projects.find(p => p.id === selected())
  const saving = signal(false)
  const loading = signal(true)
  const error = signal("")
  function choose(i: number) {
    index.set(i)
    selected.set(clients()[i]?.projects.find(p => p.key)?.id ?? "")
  }
  async function load() {
    loading.set(true)
    error.set("")
    try {
      await api.owner()
      const result = await api.call<{ clients: DubhiveClient[] }>("dubhive/clients")
      if (result.clients.some(d => !d.target_id)) throw Error("Unknown target")
      clients.set(result.clients)
      choose(0)
      if (!result.clients.length) error.set(text("dubhive_empty"))
    } catch { error.set(text("dubhive_unavailable")) }
    finally { loading.set(false) }
  }
  async function save() {
    if (error()) return load()
    const client = current()
    if (saving() || !client || !choice()) return
    const expected = choice()?.key ?? ""
    saving.set(true)
    try {
      const result = await api.call<{ key: string }>("dubhive/clients", "POST", {
        profile: client.profile, device_id: client.device_id, target_id: client.target_id, expected, project_id: selected(),
      })
      if (typeof result.key !== "string" || !!result.key === !!expected) throw Error("conflict")
      c.notice.set(text("dubhive_saved"))
      const fresh = await api.call<{ clients: DubhiveClient[] }>("dubhive/clients")
      const next = fresh.clients.findIndex(d => d.device_id === client.device_id && d.profile === client.profile && d.target_id === client.target_id)
      if (next < 0) throw Error("Target changed")
      clients.set(fresh.clients)
      index.set(next)
      if (!choice()) selected.set("")
    } catch { error.set(text("dubhive_conflict")) }
    finally { saving.set(false) }
  }
  void load()
  return (
    <Modal title={text("dubhive_binding")} description={text("dubhive_map_help")}
      action={error() ? text("retry_b8784c8d") : text(choice()?.key ? "dubhive_revoke" : "dubhive_grant")}
      cancel={props.close} confirm={() => void save()} busy={saving()}
      disabled={loading() || (!error() && !choice())}>
      <If when={!!error() || loading()}>
        <Text class="text-sm text-muted-foreground">{error() || text("loading_4927a53b")}</Text>
      </If>
      <If when={!loading() && !error() && !!current()}>
        <SelectField id="dubhive-client" label={"Dubhive · " + text("project_79f326be")} value={String(index())}
          options={clients().map((d,i) => ({value: String(i), label: (d.target_name || d.target_id) + " · " + d.name + (d.profile ? " · " + d.profile : "")}))}
          disabled={saving() || clients().length === 1} onChange={value => choose(Number(value))} />
        <SelectField id="dubhive-project" label={text("dubhive_project")} value={selected()}
          options={[{value: "", label: text("dubhive_none")}, ...current().projects.map(p => ({value: p.id, label: (p.key ? "✓ " : "") + p.name}))]}
          placeholder={text("dubhive_none")} disabled={saving()} onChange={selected.set} />
        <If when={!!choice()?.key && !!dubhiveTarget(current())}>
          <Button id="dubhive-runtime" label={text("dubhive_runtime")} compact disabled={saving()}
            onPress={() => void openDubhive(c, dubhiveTarget(current()))} />
        </If>
        <If when={!current().projects.length}>
          <Text class="text-sm text-muted-foreground">{text("dubhive_no_match")}</Text>
        </If>
      </If>
    </Modal>
  )
}
