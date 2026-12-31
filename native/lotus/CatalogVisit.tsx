import { cleanup, effect, signal, Text, untracked, View, type JSX } from "nsh"
import { Button } from "../lotus-kit"
import { catalog } from "./locales/catalog"
import { nativeText } from "./locales/native"
import { text } from "./preferences"
import { checkOwner } from "./settingsCatalog"
import { sameAuthorization, watchAuthorization } from "./Transport"

// Keep the authorization above the keyed settings tabs. Observe the login
// from the start of the owner check, including while a device tab is open.
// A replacement retires even an unfinished check. Rollback cannot revive it.
export function createCatalogGrant() {
  type Visit = { origin: string; current: () => boolean; confirmed: boolean }
  const visit = signal<Visit | null>(null)
  effect(() => {
    const entry = visit()
    if (entry && !entry.current()) visit.set(null)
  })
  function begin(origin: string) {
    const entry = { origin, current: watchAuthorization(origin), confirmed: false }
    visit.set(entry)
    return () => {
      if (visit() !== entry || !entry.current()) return false
      visit.set({ ...entry, confirmed: true })
      return true
    }
  }
  function open(origin: string) {
    const entry = visit()
    return !!entry && entry.origin === origin && entry.confirmed && entry.current()
  }
  // A late denial must not retire a later successful check, even if the
  // login is unchanged. Capture the admission that launched the request.
  function onDenied() {
    const seen = untracked(visit)
    return () => {
      if (seen && seen === visit()) visit.set(null)
    }
  }
  return { begin, open, onDenied }
}
export type CatalogGrant = ReturnType<typeof createCatalogGrant>

export function CatalogRetry(props: { origin: string; grant: CatalogGrant }) {
  let live = true
  const checking = signal(false), failed = signal(false)
  cleanup(() => { live = false })
  async function refresh() {
    if (!live || props.grant.open(props.origin) || checking()) return
    // Settings admitted the previous login. Recheck the new one before
    // exposing controls, even if the inventory endpoint is still readable.
    const origin = props.origin, confirm = props.grant.begin(origin)
    checking.set(true)
    const owner = await checkOwner(origin).catch(() => false)
    if (!live) return
    checking.set(false)
    if (!owner || props.origin !== origin || !confirm()) failed.set(true)
  }
  return (
    <View class="items-start gap-2">
      <Text testID="catalog-error" class="text-sm text-destructive">
        {failed() ? nativeText("accessUnavailable") : catalog("visitEnded")}
      </Text>
      <Button compact id="catalog-refresh" label={text("refresh_aee88743")}
        disabled={checking()} onPress={() => void refresh()} />
    </View>
  )
}

export function CatalogVisit(props: { origin: string; grant?: CatalogGrant; render(): JSX.Element }) {
  const grant = props.grant ?? createCatalogGrant()
  if (!props.grant) untracked(grant.begin(props.origin))
  return (
    <If when={grant.open(props.origin)} else={<CatalogRetry grant={grant} origin={props.origin} />}>
      {props.render()}
    </If>
  )
}

// Keep duplicate writes serialized across windows of the same login. A late
// reply from a previous login cannot release the new login's claim.
const writes = new Map<string, () => boolean>()
export function claimCatalogWrite(base: string, tab: string) {
  const key = base + "/" + tab
  if (writes.get(key)?.()) return
  const claim = sameAuthorization(base)
  writes.set(key, claim)
  return () => {
    if (writes.get(key) === claim) writes.delete(key)
  }
}
