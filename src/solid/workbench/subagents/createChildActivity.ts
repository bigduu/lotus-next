import { createEffect, createMemo, createSignal, type Accessor } from "solid-js"
import type { PublicActorSnapshotNode } from "@services/chat/actorSnapshot"
import { activityScope, type ChildActivity } from "@services/chat/childActivity"
import { onReconnected, subscribeChildActivity } from "@services/chat/v2Stream"

export function createChildActivity(selected: Accessor<PublicActorSnapshotNode | undefined>) {
  const scope = createMemo(() => {
    const node = selected()
    return node ? activityScope(node) : null
  })
  const [shown, setShown] = createSignal<{ scope: string; value: ChildActivity } | null>(null)
  const [disconnected, setDisconnected] = createSignal(false)

  createEffect(scope, key => {
    setShown(null)
    setDisconnected(false)
    const actor = selected()
    if (!actor || !key) return
    let live = true
    let pending: ChildActivity | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = -Infinity
    let previous = ""
    function cancel() {
      clearTimeout(timer)
      timer = undefined
      pending = null
    }
    const publish = () => {
      timer = undefined
      if (!live || scope() !== key || !pending) return
      const value = pending
      pending = null
      const identity = JSON.stringify(value)
      if (identity === previous) return
      previous = identity
      last = performance.now()
      setShown({ scope: key, value })
    }
    const subscription = subscribeChildActivity(actor.actor_id, key, value => {
      if (!live || scope() !== key) return
      if (!value) {
        cancel()
        previous = ""
        last = -Infinity
        setShown(null)
        setDisconnected(true)
        return
      }
      setDisconnected(false)
      pending = value
      if (timer !== undefined) return
      const remaining = last + 250 - performance.now()
      if (remaining > 0) timer = setTimeout(publish, remaining)
      else publish()
    })
    const off = onReconnected(() => { if (live) setDisconnected(false) })
    return () => {
      live = false
      cancel()
      off()
      subscription.close()
    }
  })

  return { value: createMemo(() => shown()?.scope === scope() ? shown()?.value : undefined), disconnected }
}
