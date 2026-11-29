import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useParticipants, useRoomContext } from '@livekit/components-react'
import { Track, type Participant } from 'livekit-client'
import { Check, Copy, Crown, Hand, Lock, LockOpen, MicOff, MoreVertical, SendHorizontal, UserMinus, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { hueFor, initials } from '@/components/brand'
import type { WaitingParticipant } from '@/lib/api'
import type { RaisedHand } from '@/meeting/Interactions'

export const CHAT_TOPIC = 'nearbyt-chat'
const MAX_CHAT = 2000

export type ChatMessage = { id: string; from: string; fromName: string; text: string; at: number; mine: boolean }

/**
 * Chat is transient by design: messages travel over LiveKit data streams (E2EE-encrypted with the
 * meeting key), live only in this tab's memory, and vanish when you leave. Nothing is stored server-side.
 */
export function useChat() {
  const room = useRoomContext()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [unread, setUnread] = useState(0)

  useEffect(() => {
    room.registerTextStreamHandler(CHAT_TOPIC, async (reader, { identity }) => {
      const text = (await reader.readAll()).slice(0, MAX_CHAT)
      const fromName = room.remoteParticipants.get(identity)?.name || 'Guest'
      setMessages((m) => [...m, { id: reader.info.id, from: identity, fromName, text, at: Date.now(), mine: false }])
      setUnread((n) => n + 1)
    })
    return () => room.unregisterTextStreamHandler(CHAT_TOPIC)
  }, [room])

  const send = async (text: string) => {
    const info = await room.localParticipant.sendText(text, { topic: CHAT_TOPIC })
    const me = room.localParticipant
    setMessages((m) => [...m, { id: info.id, from: me.identity, fromName: me.name || 'You', text, at: Date.now(), mine: true }])
  }
  return { messages, send, unread, markRead: () => setUnread(0) }
}

function PanelShell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <aside
      className="fixed inset-0 z-50 flex flex-col bg-card md:static md:z-auto md:w-80 md:shrink-0 md:rounded-2xl md:border md:border-border"
      aria-label={title}
    >
      <div className="flex h-14 items-center justify-between border-b border-border px-4">
        <h2 className="font-medium">{title}</h2>
        <Button size="icon-sm" variant="ghost" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`}>
          <X />
        </Button>
      </div>
      {children}
    </aside>
  )
}

const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

const URL_RE = /(https?:\/\/[^\s<>"']+)/g

function renderMessageText(text: string, mine: boolean) {
  const parts = text.split(URL_RE)
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className={`underline underline-offset-2 ${mine ? 'text-primary-foreground' : 'text-primary hover:opacity-85'}`}
      >
        {part}
      </a>
    ) : (
      part
    ),
  )
}

export function ChatPanel({ chat, onClose }: { chat: ReturnType<typeof useChat>; onClose: () => void }) {
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  // Braces matter: newer Chrome returns a Promise from scrollIntoView, and an effect must not return one.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [chat.messages.length])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const text = draft.trim()
    if (!text) return
    setSending(true)
    try {
      await chat.send(text)
      setDraft('')
    } catch {
      toast.error('Message not sent. Waiting for the meeting key?')
    } finally {
      setSending(false)
    }
  }

  const copyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500)
    } catch {
      toast.error('Could not copy message')
    }
  }

  return (
    <PanelShell title="Chat" onClose={onClose}>
      <p className="flex items-center gap-1.5 border-b border-border px-4 py-2 text-xs text-muted-foreground">
        <Lock className="size-3 text-primary" aria-hidden /> Encrypted. Not saved — gone when you leave.
      </p>
      <div className="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite" aria-relevant="additions">
        {chat.messages.length === 0 && (
          <div className="flex flex-col items-center gap-2 pt-12 text-center text-sm text-muted-foreground">
            <Lock className="size-5 text-primary/70" aria-hidden />
            <p className="font-medium text-foreground/80">No messages yet</p>
            <p className="max-w-52 text-xs">Messages are end-to-end encrypted and disappear when you leave.</p>
          </div>
        )}
        {chat.messages.map((m) => (
          <div key={m.id} className={`group ${m.mine ? 'text-right' : ''}`}>
            <div className={`mb-0.5 flex items-center gap-1.5 text-xs text-muted-foreground ${m.mine ? 'justify-end' : ''}`}>
              <span>{m.mine ? 'You' : m.fromName} · {time.format(m.at)}</span>
              <button
                type="button"
                onClick={() => void copyMessage(m.id, m.text)}
                aria-label="Copy message"
                title="Copy message"
                className="rounded p-0.5 opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
              >
                {copiedId === m.id ? <Check className="size-3 text-primary" aria-hidden /> : <Copy className="size-3" aria-hidden />}
              </button>
            </div>
            <p className={`inline-block max-w-[90%] rounded-2xl px-3 py-2 text-left text-sm break-words whitespace-pre-wrap ${m.mine ? 'bg-primary text-primary-foreground' : 'bg-secondary'}`}>
              {renderMessageText(m.text, m.mine)}
            </p>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form onSubmit={submit} className="flex gap-2 border-t border-border p-3">
        <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Send a message" aria-label="Chat message" maxLength={MAX_CHAT} />
        <Button type="submit" size="icon" disabled={sending || !draft.trim()} aria-label="Send message">
          <SendHorizontal />
        </Button>
      </form>
    </PanelShell>
  )
}

export function ParticipantsPanel({
  hostIdentity,
  isHost,
  isLocked = false,
  waitingList = [],
  raisedList = [],
  pendingRequestIds,
  admittingAll = false,
  onAdmit,
  onReject,
  onAdmitAll,
  onLowerHand,
  onMuteAll,
  onToggleLock,
  onClose,
  onRemove,
  onMute,
}: {
  hostIdentity: string
  isHost: boolean
  isLocked?: boolean
  waitingList?: WaitingParticipant[]
  raisedList?: RaisedHand[]
  pendingRequestIds?: Set<number>
  admittingAll?: boolean
  onAdmit?: (requestId: number) => void
  onReject?: (requestId: number) => void
  onAdmitAll?: () => void
  onLowerHand?: (identity: string) => void
  onMuteAll?: () => void
  onToggleLock?: () => void
  onClose: () => void
  onRemove: (p: Participant) => void
  onMute: (p: Participant, trackSid: string) => void
}) {
  const participants = useParticipants()
  const raisedIds = new Set(raisedList.map((r) => r.identity))
  return (
    <PanelShell title={`People (${participants.length})`} onClose={onClose}>
      <div className="flex-1 overflow-y-auto">
        {isHost && (onMuteAll || onToggleLock) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
            {onMuteAll && participants.length > 1 && (
              <Button size="sm" variant="secondary" className="h-7 flex-1 text-xs" onClick={onMuteAll}>
                <MicOff className="mr-1 size-3.5" aria-hidden /> Mute all
              </Button>
            )}
            {onToggleLock && (
              <Button
                size="sm"
                variant={isLocked ? 'destructive' : 'outline'}
                className="h-7 flex-1 text-xs"
                onClick={onToggleLock}
                aria-pressed={isLocked}
              >
                {isLocked ? <LockOpen className="mr-1 size-3.5" aria-hidden /> : <Lock className="mr-1 size-3.5" aria-hidden />}
                {isLocked ? 'Unlock meeting' : 'Lock meeting'}
              </Button>
            )}
          </div>
        )}
        {raisedList.length > 0 && (
          <div className="border-b border-border bg-secondary/15 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              <Hand className="size-3.5 text-chart-3" aria-hidden />
              Raised hands ({raisedList.length})
            </div>
            <ul className="space-y-1.5">
              {raisedList.map((rh) => (
                <li key={rh.identity} className="flex items-center gap-2.5 rounded-lg bg-card/70 px-2.5 py-1.5 text-sm">
                  <span
                    className="grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold"
                    style={{ background: `oklch(0.42 0.08 ${hueFor(rh.identity)})` }}
                    aria-hidden
                  >
                    {initials(rh.name)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium">{rh.name}</p>
                    <p className="text-[11px] text-muted-foreground">{time.format(rh.at)}</p>
                  </div>
                  {(isHost || rh.identity === participants.find((p) => p.isLocal)?.identity) && onLowerHand && (
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onLowerHand(rh.identity)}>
                      Lower
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {isHost && waitingList.length > 0 && (
          <div className="border-b border-border bg-secondary/20 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Waiting room ({waitingList.length})
              </span>
              {waitingList.length > 1 && onAdmitAll && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs font-medium text-primary hover:text-primary"
                  disabled={admittingAll}
                  onClick={onAdmitAll}
                >
                  {admittingAll ? 'Admitting…' : 'Admit all'}
                </Button>
              )}
            </div>
            <ul className="space-y-2">
              {waitingList.map((wp) => {
                const isBusy = admittingAll || (pendingRequestIds?.has(wp.request_id) ?? false)
                return (
                <li
                  key={wp.request_id}
                  className="flex items-center gap-2.5 rounded-lg border border-border/50 bg-card/80 p-2 text-sm"
                >
                  <span
                    className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold"
                    style={{ background: `oklch(0.42 0.08 ${hueFor(String(wp.user_id))})` }}
                    aria-hidden
                  >
                    {initials(wp.display_name)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium sm:text-sm">{wp.display_name}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {new Date(wp.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2.5 text-xs font-medium"
                      disabled={isBusy}
                      onClick={() => onAdmit?.(wp.request_id)}
                      aria-label={`Admit ${wp.display_name}`}
                    >
                      Admit
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      className="size-7 text-muted-foreground hover:text-destructive"
                      disabled={isBusy}
                      onClick={() => onReject?.(wp.request_id)}
                      aria-label={`Decline ${wp.display_name}`}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </li>
                )
              })}
            </ul>
          </div>
        )}

        <ul className="p-2">
          {participants.map((p) => {
            const mic = p.getTrackPublication(Track.Source.Microphone)
            const micOn = !!mic && !mic.isMuted
            return (
              <li key={p.identity} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-secondary/60">
                <span className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold" style={{ background: `oklch(0.42 0.08 ${hueFor(p.identity)})` }} aria-hidden>
                  {initials(p.name || '?')}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">
                    {p.name || 'Guest'}
                    {p.isLocal && <span className="text-muted-foreground"> (you)</span>}
                  </div>
                  {p.identity === hostIdentity && (
                    <div className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Crown className="size-3" aria-hidden /> Host
                    </div>
                  )}
                </div>
                {raisedIds.has(p.identity) && <Hand className="size-4 text-chart-3" aria-label="Hand raised" />}
                {!micOn && <MicOff className="size-4 text-muted-foreground" aria-label="Muted" />}
                {isHost && !p.isLocal && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${p.name}`}>
                        <MoreVertical />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem disabled={!micOn} onSelect={() => mic && onMute(p, mic.trackSid)}>
                        <MicOff /> Mute microphone
                      </DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onSelect={() => onRemove(p)}>
                        <UserMinus /> Remove from meeting
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            )
          })}
        </ul>
      </div>
    </PanelShell>
  )
}
