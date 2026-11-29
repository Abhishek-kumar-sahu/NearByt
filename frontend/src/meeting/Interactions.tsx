import { useCallback, useEffect, useRef, useState } from 'react'
import { useRoomContext } from '@livekit/components-react'
import { RoomEvent } from 'livekit-client'
import { toast } from 'sonner'

export const INTERACT_TOPIC = 'nearbyt-interact'

export const REACTIONS = [
  { emoji: '👍', label: 'Thumbs up' },
  { emoji: '👏', label: 'Clap' },
  { emoji: '😂', label: 'Laugh' },
  { emoji: '❤️', label: 'Heart' },
  { emoji: '🎉', label: 'Celebrate' },
] as const

export type RaisedHand = { identity: string; name: string; at: number }
export type FloatingReaction = { id: string; identity: string; name: string; emoji: string }

type InteractPayload =
  | { type: 'hand'; raised: boolean; at: number }
  | { type: 'lower-hand'; target: string }
  | { type: 'reaction'; emoji: string }

const MAX_REACTIONS = 8
const REACTION_TTL_MS = 2800
const REACTION_COOLDOWN_MS = 350

/**
 * E2EE-encrypted meeting interactions (Raise Hand queue + temporary Reactions)
 * transported over LiveKit's encrypted text stream.
 */
export function useInteractions(isHost: boolean, hostIdentity: string) {
  const room = useRoomContext()
  const [raisedHands, setRaisedHands] = useState<Map<string, RaisedHand>>(() => new Map())
  const [reactions, setReactions] = useState<FloatingReaction[]>([])
  const [handRaised, setHandRaised] = useState(false)
  const handRaisedRef = useRef(false)
  const lastReactionAtRef = useRef(0)
  const timersRef = useRef<number[]>([])

  const pushReaction = useCallback((identity: string, name: string, emoji: string) => {
    const id = `${identity}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setReactions((prev) => [...prev.slice(-(MAX_REACTIONS - 1)), { id, identity, name, emoji }])
    const t = window.setTimeout(() => {
      setReactions((prev) => prev.filter((r) => r.id !== id))
    }, REACTION_TTL_MS)
    timersRef.current.push(t)
  }, [])

  useEffect(() => {
    room.registerTextStreamHandler(INTERACT_TOPIC, async (reader, { identity }) => {
      try {
        const raw = await reader.readAll()
        const msg = JSON.parse(raw) as InteractPayload
        const name = room.remoteParticipants.get(identity)?.name || 'Participant'

        if (msg.type === 'hand') {
          setRaisedHands((prev) => {
            const next = new Map(prev)
            if (msg.raised) {
              const isNew = !next.has(identity)
              next.set(identity, { identity, name, at: typeof msg.at === 'number' ? msg.at : Date.now() })
              if (isNew && isHost) {
                toast(`${name} raised their hand`)
              }
            } else {
              next.delete(identity)
            }
            return next
          })
        } else if (msg.type === 'lower-hand' && identity === hostIdentity && msg.target === room.localParticipant.identity) {
          handRaisedRef.current = false
          setHandRaised(false)
          setRaisedHands((prev) => {
            if (!prev.has(msg.target)) return prev
            const next = new Map(prev)
            next.delete(msg.target)
            return next
          })
          toast.info('The host lowered your hand')
        } else if (msg.type === 'reaction' && REACTIONS.some((r) => r.emoji === msg.emoji)) {
          pushReaction(identity, name, msg.emoji)
        }
      } catch {
        // Ignore malformed interaction payloads
      }
    })

    const onDisconnected = (p: { identity: string }) => {
      setRaisedHands((prev) => {
        if (!prev.has(p.identity)) return prev
        const next = new Map(prev)
        next.delete(p.identity)
        return next
      })
    }

    const onConnected = () => {
      // Re-announce our raised hand so latecomers see it
      if (handRaisedRef.current) {
        const payload: InteractPayload = { type: 'hand', raised: true, at: Date.now() }
        void room.localParticipant.sendText(JSON.stringify(payload), { topic: INTERACT_TOPIC }).catch(() => {})
      }
    }

    room.on(RoomEvent.ParticipantDisconnected, onDisconnected).on(RoomEvent.ParticipantConnected, onConnected)
    return () => {
      room.unregisterTextStreamHandler(INTERACT_TOPIC)
      room.off(RoomEvent.ParticipantDisconnected, onDisconnected).off(RoomEvent.ParticipantConnected, onConnected)
      timersRef.current.forEach((t) => window.clearTimeout(t))
      timersRef.current = []
    }
  }, [room, isHost, hostIdentity, pushReaction])

  const toggleHand = useCallback(async () => {
    const next = !handRaisedRef.current
    const at = Date.now()
    handRaisedRef.current = next
    setHandRaised(next)
    const me = room.localParticipant
    setRaisedHands((prev) => {
      const m = new Map(prev)
      if (next) m.set(me.identity, { identity: me.identity, name: me.name || 'You', at })
      else m.delete(me.identity)
      return m
    })
    try {
      await me.sendText(JSON.stringify({ type: 'hand', raised: next, at } satisfies InteractPayload), { topic: INTERACT_TOPIC })
    } catch {
      // Hand state still updates locally; E2EE key might still be syncing
    }
  }, [room])

  const lowerParticipantHand = useCallback(
    async (identity: string) => {
      if (identity === room.localParticipant.identity) {
        if (handRaisedRef.current) await toggleHand()
        return
      }
      setRaisedHands((prev) => {
        if (!prev.has(identity)) return prev
        const next = new Map(prev)
        next.delete(identity)
        return next
      })
      try {
        await room.localParticipant.sendText(JSON.stringify({ type: 'lower-hand', target: identity } satisfies InteractPayload), {
          topic: INTERACT_TOPIC,
        })
      } catch {
        // ignore
      }
    },
    [room, toggleHand],
  )

  const sendReaction = useCallback(
    async (emoji: string) => {
      const now = performance.now()
      if (now - lastReactionAtRef.current < REACTION_COOLDOWN_MS) return
      lastReactionAtRef.current = now
      const me = room.localParticipant
      pushReaction(me.identity, me.name || 'You', emoji)
      try {
        await me.sendText(JSON.stringify({ type: 'reaction', emoji } satisfies InteractPayload), { topic: INTERACT_TOPIC })
      } catch {
        // ignore
      }
    },
    [room, pushReaction],
  )

  const raisedList = [...raisedHands.values()].sort((a, b) => a.at - b.at)
  const raisedSet = new Set(raisedHands.keys())

  return {
    handRaised,
    raisedList,
    raisedSet,
    reactions,
    toggleHand,
    lowerParticipantHand,
    sendReaction,
  }
}

/** Lightweight, non-blocking overlay showing temporary incoming reactions. */
export function ReactionOverlay({ reactions }: { reactions: FloatingReaction[] }) {
  if (reactions.length === 0) return null
  return (
    <div
      className="pointer-events-none fixed bottom-20 left-4 z-30 flex flex-col gap-1.5"
      aria-live="polite"
      aria-label="Meeting reactions"
    >
      {reactions.map((r) => (
        <div
          key={r.id}
          className="inline-flex items-center gap-2 rounded-full border border-border bg-card/90 px-3 py-1.5 text-sm shadow-lg backdrop-blur-sm animate-in fade-in slide-in-from-bottom-2 duration-200"
        >
          <span className="text-base leading-none" aria-hidden>{r.emoji}</span>
          <span className="max-w-36 truncate text-xs font-medium">{r.name}</span>
        </div>
      ))}
    </div>
  )
}
