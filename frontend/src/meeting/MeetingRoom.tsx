import { useEffect, useRef, useState } from 'react'
import { RoomContext, useConnectionState, useLocalParticipant } from '@livekit/components-react'
import { ConnectionState, RoomEvent, type Participant, type Room } from 'livekit-client'
import { AnimatePresence, motion } from 'framer-motion'
import { Copy, Loader2, Lock, MessageSquare, Mic, MicOff, MonitorUp, PhoneOff, ShieldAlert, Users, Video, VideoOff, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api, type JoinInfo, type Meeting, type WaitingParticipant } from '@/lib/api'
import { inviteLink, secretFromHash, secretStore, type KeyStatus, type MeetingKeyManager } from '@/lib/e2ee'
import { cn } from '@/lib/utils'
import { SafeAudio, Stage } from '@/meeting/Tiles'
import { ChatPanel, ParticipantsPanel, useChat } from '@/meeting/Panels'
import type { Prefs } from '@/pages/MeetingPage'

// Hide this tab from the picker (sharing it causes an infinite mirror) and don't echo shared tab audio locally.
const SCREEN_SHARE_OPTIONS = { audio: true, selfBrowserSurface: 'exclude', surfaceSwitching: 'include', suppressLocalAudioPlayback: true } as const

type Props = { room: Room; km: MeetingKeyManager; info: JoinInfo; meeting: Meeting; status: KeyStatus; prefs: Prefs; onLeave: () => void }

export function MeetingRoom(props: Props) {
  return (
    <RoomContext.Provider value={props.room}>
      <RoomInner {...props} />
    </RoomContext.Provider>
  )
}

function RoomInner({ room, km, info, meeting, status, prefs, onLeave }: Props) {
  const connection = useConnectionState(room)
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant()
  const [panel, setPanel] = useState<'chat' | 'people' | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'end' } | { kind: 'remove'; p: Participant } | null>(null)
  const [decryptErrors, setDecryptErrors] = useState(0)
  const [waitingList, setWaitingList] = useState<WaitingParticipant[]>([])
  const prevWaitingIdsRef = useRef<Set<number>>(new Set())
  // room.isE2EEEnabled is a plain property; mirror it in state so the badge re-renders when LiveKit flips it.
  const [e2eeOn, setE2eeOn] = useState(room.isE2EEEnabled)
  const chat = useChat()
  const applied = useRef(false)

  const handleAdmit = async (requestId: number) => {
    try {
      await api.admitParticipant(meeting.code, requestId)
      setWaitingList((prev) => prev.filter((p) => p.request_id !== requestId))
      toast.success('Admitted participant')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const handleReject = async (requestId: number) => {
    try {
      await api.rejectParticipant(meeting.code, requestId)
      setWaitingList((prev) => prev.filter((p) => p.request_id !== requestId))
      toast.info('Request declined')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const handleAdmitAll = async () => {
    try {
      const res = await api.admitAllWaiting(meeting.code)
      setWaitingList([])
      toast.success(`Admitted ${res.admitted} participant${res.admitted === 1 ? '' : 's'}`)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  useEffect(() => {
    if (!info.is_host) return
    let active = true

    const fetchWaiting = async () => {
      try {
        const list = await api.listWaiting(meeting.code)
        if (!active) return
        setWaitingList(list)

        const prev = prevWaitingIdsRef.current
        const newArrivals = list.filter((p) => !prev.has(p.request_id))
        newArrivals.forEach((p) => {
          toast(`${p.display_name} wants to join`, {
            action: {
              label: 'Admit',
              onClick: () => {
                void handleAdmit(p.request_id)
              },
            },
          })
        })
        prevWaitingIdsRef.current = new Set(list.map((p) => p.request_id))
      } catch {
        // Polling errors ignored
      }
    }

    void fetchWaiting()
    const interval = setInterval(fetchWaiting, 3000)
    return () => {
      active = false
      clearInterval(interval)
    }
  }, [info.is_host, meeting.code])

  // Publish only once we hold the current epoch key, so nothing is ever sent under a stale key.
  useEffect(() => {
    if (!status.ready || applied.current) return
    applied.current = true
    if (prefs.mic) localParticipant.setMicrophoneEnabled(true).catch(() => toast.error('Couldn’t start your microphone'))
    if (prefs.cam) localParticipant.setCameraEnabled(true).catch(() => toast.error('Couldn’t start your camera'))
  }, [status.ready, prefs, localParticipant])

  useEffect(() => {
    const onErr = () => setDecryptErrors((n) => n + 1)
    const onReconnected = () => toast.success('Reconnected')
    const onEncStatus = () => setE2eeOn(room.isE2EEEnabled)
    onEncStatus()
    room.on(RoomEvent.EncryptionError, onErr).on(RoomEvent.Reconnected, onReconnected).on(RoomEvent.ParticipantEncryptionStatusChanged, onEncStatus)
    return () => void room.off(RoomEvent.EncryptionError, onErr).off(RoomEvent.Reconnected, onReconnected).off(RoomEvent.ParticipantEncryptionStatusChanged, onEncStatus)
  }, [room])

  useEffect(() => {
    if (panel === 'chat') chat.markRead()
  }, [panel, chat.messages.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const guard = async (fn: () => Promise<unknown>, failMsg: string) => {
    try {
      await fn()
    } catch (e) {
      const err = e as Error
      toast.error(err.name === 'NotAllowedError' ? 'Permission denied by your browser' : failMsg)
    }
  }

  const copyInvite = async () => {
    const secret = secretFromHash(location.hash)
    if (!secret) return
    await navigator.clipboard.writeText(inviteLink(meeting.code, secret))
    toast.success('Invite link copied — it contains the meeting key, share it privately.')
  }

  const remove = async (p: Participant) => {
    try {
      const { key_epoch } = await api.remove(meeting.code, p.identity)
      await km.rotateAfterRemoval(p.identity, key_epoch) // removed user's key copy is now useless
      toast.success(`${p.name} was removed. Meeting key rotated.`)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const endMeeting = async () => {
    try {
      await api.end(meeting.code)
      secretStore.remove(meeting.code)
      onLeave()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const reconnecting = connection === ConnectionState.Reconnecting || connection === ConnectionState.SignalReconnecting
  const keyMismatch = status.unverifiedPeers > 0 && status.verifiedPeers === 0
  const encrypted = e2eeOn && status.ready

  return (
    <div className="flex h-svh flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-3 px-4">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-medium">{meeting.title}</h1>
          <p className="font-mono text-xs text-muted-foreground">{meeting.code}</p>
        </div>
        <span
          className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs', encrypted ? 'border-primary/30 text-primary' : 'border-border text-muted-foreground')}
          data-testid="e2ee-badge"
          data-state={encrypted ? 'encrypted' : 'pending'}
        >
          {encrypted ? <Lock className="size-3.5" aria-hidden /> : <Loader2 className="size-3.5 animate-spin" aria-hidden />}
          {encrypted ? 'End-to-end encrypted' : 'Securing…'}
        </span>
        <Button variant="ghost" size="sm" onClick={copyInvite} className="hidden sm:inline-flex">
          <Copy aria-hidden /> Invite
        </Button>
      </header>

      <AnimatePresence>
        {(reconnecting || !status.ready || keyMismatch || decryptErrors > 0) && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="shrink-0 overflow-hidden px-4" role="status" aria-live="polite">
            <div className="mb-2 flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
              {reconnecting ? (
                <><WifiOff className="size-4 text-chart-3" aria-hidden /> Connection interrupted — reconnecting…</>
              ) : keyMismatch ? (
                <><ShieldAlert className="size-4 text-destructive" aria-hidden /> Your meeting key doesn’t match other participants’. Ask the host for the full invite link.</>
              ) : !status.ready ? (
                <><Loader2 className="size-4 animate-spin" aria-hidden /> Receiving the current meeting key from participants… Your camera and mic stay off until then.</>
              ) : (
                <><ShieldAlert className="size-4 text-chart-3" aria-hidden /> Some media couldn’t be decrypted and was dropped (often brief, during a key change).
                  <button className="ml-auto text-xs text-muted-foreground underline" onClick={() => setDecryptErrors(0)}>Dismiss</button></>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex min-h-0 flex-1 gap-3 px-3 pb-2 sm:px-4">
        <main className="min-h-0 min-w-0 flex-1" aria-label="Participants">
          <Stage />
        </main>
        {panel === 'chat' && <ChatPanel chat={chat} onClose={() => setPanel(null)} />}
        {panel === 'people' && (
          <ParticipantsPanel
            hostIdentity={info.host_identity}
            isHost={info.is_host}
            waitingList={waitingList}
            onAdmit={handleAdmit}
            onReject={handleReject}
            onAdmitAll={handleAdmitAll}
            onClose={() => setPanel(null)}
            onRemove={(p) => setConfirm({ kind: 'remove', p })}
            onMute={(p, sid) => api.mute(meeting.code, p.identity, sid).catch((e) => toast.error(e.message))}
          />
        )}
      </div>
      <SafeAudio />

      <nav className="flex shrink-0 items-center justify-center gap-2 px-3 py-3 sm:gap-3" aria-label="Meeting controls">
        <Control label={isMicrophoneEnabled ? 'Mute microphone' : 'Unmute microphone'} active={isMicrophoneEnabled} off={!isMicrophoneEnabled} disabled={!status.ready}
          onClick={() => guard(() => localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled), 'Microphone unavailable')}>
          {isMicrophoneEnabled ? <Mic /> : <MicOff />}
        </Control>
        <Control label={isCameraEnabled ? 'Turn camera off' : 'Turn camera on'} active={isCameraEnabled} off={!isCameraEnabled} disabled={!status.ready}
          onClick={() => guard(() => localParticipant.setCameraEnabled(!isCameraEnabled), 'Camera unavailable')}>
          {isCameraEnabled ? <Video /> : <VideoOff />}
        </Control>
        <Control label={isScreenShareEnabled ? 'Stop presenting' : 'Present screen'} active={isScreenShareEnabled} highlight={isScreenShareEnabled} disabled={!status.ready} className="hidden sm:grid"
          onClick={() => guard(() => localParticipant.setScreenShareEnabled(!isScreenShareEnabled, SCREEN_SHARE_OPTIONS), 'Screen sharing unavailable')}>
          <MonitorUp />
        </Control>
        <Control label="Chat" active={panel === 'chat'} badge={panel !== 'chat' ? chat.unread : 0} onClick={() => setPanel(panel === 'chat' ? null : 'chat')}>
          <MessageSquare />
        </Control>
        <Control label="People" active={panel === 'people'} badge={waitingList.length} onClick={() => setPanel(panel === 'people' ? null : 'people')}>
          <Users />
        </Control>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="destructive" className="h-12 rounded-full px-5" onClick={onLeave} aria-label="Leave meeting">
              <PhoneOff />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Leave meeting</TooltipContent>
        </Tooltip>
        {info.is_host && (
          <Button variant="outline" className="h-12 rounded-full border-destructive/40 text-destructive" onClick={() => setConfirm({ kind: 'end' })}>
            End for all
          </Button>
        )}
      </nav>

      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm?.kind === 'end' ? 'End the meeting for everyone?' : `Remove ${confirm?.kind === 'remove' ? confirm.p.name : ''}?`}</DialogTitle>
            <DialogDescription>
              {confirm?.kind === 'end'
                ? 'Everyone will be disconnected and the meeting link will stop working.'
                : 'They’ll be disconnected and can’t rejoin. The meeting key is rotated so their copy can’t decrypt anything new.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                const c = confirm
                setConfirm(null)
                if (c?.kind === 'end') void endMeeting()
                else if (c?.kind === 'remove') void remove(c.p)
              }}
            >
              {confirm?.kind === 'end' ? 'End meeting' : 'Remove'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function Control({
  label, active, off, highlight, badge = 0, disabled, className, onClick, children,
}: {
  label: string; active?: boolean; off?: boolean; highlight?: boolean; badge?: number; disabled?: boolean; className?: string; onClick: () => void; children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
          aria-pressed={active}
          className={cn(
            'relative grid size-12 place-items-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40 [&_svg]:size-5',
            off ? 'bg-destructive/90 text-white hover:bg-destructive' : highlight ? 'bg-primary text-primary-foreground' : active ? 'bg-accent text-foreground' : 'bg-secondary hover:bg-accent',
            className,
          )}
        >
          {children}
          {badge > 0 && (
            <span className="absolute -top-0.5 -right-0.5 grid min-w-5 place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
              {badge > 9 ? '9+' : badge}
            </span>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
