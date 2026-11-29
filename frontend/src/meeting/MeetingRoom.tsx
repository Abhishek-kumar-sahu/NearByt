import { useEffect, useRef, useState } from 'react'
import { RoomContext, useConnectionState, useLocalParticipant, useParticipants } from '@livekit/components-react'
import { ConnectionState, RoomEvent, Track, VideoPresets, type Participant, type Room } from 'livekit-client'
import { AnimatePresence, motion } from 'framer-motion'
import { Copy, Hand, Loader2, Lock, Maximize, Maximize2, MessageSquare, Mic, MicOff, Minimize, Minimize2, MonitorUp, PhoneOff, PictureInPicture2, ShieldAlert, SmilePlus, Users, Video, VideoOff, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { api, type JoinInfo, type Meeting, type WaitingParticipant } from '@/lib/api'
import { inviteLink, secretFromHash, secretStore, type KeyStatus, type MeetingKeyManager } from '@/lib/e2ee'
import { loadMediaPrefs, saveMediaPrefs, type MediaSettingsPrefs } from '@/lib/mediaPrefs'
import { cn } from '@/lib/utils'
import { SafeAudio, Stage } from '@/meeting/Tiles'
import { ChatPanel, ParticipantsPanel, useChat } from '@/meeting/Panels'
import { MediaDiagnosticsDialog } from '@/meeting/Diagnostics'
import { MediaSettingsDialog } from '@/meeting/MediaSettings'
import { ReactionOverlay, REACTIONS, useInteractions } from '@/meeting/Interactions'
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
  const participants = useParticipants()
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant()
  const [panel, setPanel] = useState<'chat' | 'people' | null>(null)
  const [miniMode, setMiniMode] = useState(false)
  const [pipActive, setPipActive] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isLocked, setIsLocked] = useState(Boolean(meeting.is_locked))
  const [mediaPrefs, setMediaPrefs] = useState<MediaSettingsPrefs>(() => loadMediaPrefs())
  const [confirm, setConfirm] = useState<{ kind: 'end' } | { kind: 'leave' } | { kind: 'remove'; p: Participant } | null>(null)
  const stageWrapRef = useRef<HTMLDivElement>(null)
  const [decryptErrors, setDecryptErrors] = useState(0)
  const [waitingList, setWaitingList] = useState<WaitingParticipant[]>([])
  const [pendingRequestIds, setPendingRequestIds] = useState<Set<number>>(new Set())
  const [admittingAll, setAdmittingAll] = useState(false)
  const prevWaitingIdsRef = useRef<Set<number>>(new Set())
  // room.isE2EEEnabled is a plain property; mirror it in state so the badge re-renders when LiveKit flips it.
  const [e2eeOn, setE2eeOn] = useState(room.isE2EEEnabled)
  const chat = useChat()
  const interactions = useInteractions(info.is_host, info.host_identity)
  const applied = useRef(false)

  const handleAdmit = async (requestId: number) => {
    if (pendingRequestIds.has(requestId)) return
    setPendingRequestIds((prev) => new Set(prev).add(requestId))
    try {
      await api.admitParticipant(meeting.code, requestId)
      setWaitingList((prev) => prev.filter((p) => p.request_id !== requestId))
      toast.success('Admitted participant')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setPendingRequestIds((prev) => {
        const next = new Set(prev)
        next.delete(requestId)
        return next
      })
    }
  }

  const handleReject = async (requestId: number) => {
    if (pendingRequestIds.has(requestId)) return
    setPendingRequestIds((prev) => new Set(prev).add(requestId))
    try {
      await api.rejectParticipant(meeting.code, requestId)
      setWaitingList((prev) => prev.filter((p) => p.request_id !== requestId))
      toast.info('Request declined')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setPendingRequestIds((prev) => {
        const next = new Set(prev)
        next.delete(requestId)
        return next
      })
    }
  }

  const handleAdmitAll = async () => {
    if (admittingAll) return
    setAdmittingAll(true)
    try {
      const res = await api.admitAllWaiting(meeting.code)
      setWaitingList([])
      toast.success(`Admitted ${res.admitted} participant${res.admitted === 1 ? '' : 's'}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setAdmittingAll(false)
    }
  }

  const handleAdmitRef = useRef(handleAdmit)
  useEffect(() => {
    handleAdmitRef.current = handleAdmit
  })

  useEffect(() => {
    if (!info.is_host) return
    let active = true
    let inFlight = false

    const fetchWaiting = async () => {
      if (!active || inFlight || document.hidden) return
      inFlight = true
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
                void handleAdmitRef.current(p.request_id)
              },
            },
          })
        })
        prevWaitingIdsRef.current = new Set(list.map((p) => p.request_id))
      } catch {
        // Polling errors ignored
      } finally {
        inFlight = false
      }
    }

    const onVisibility = () => {
      if (!document.hidden) void fetchWaiting()
    }
    document.addEventListener('visibilitychange', onVisibility)
    void fetchWaiting()
    const interval = setInterval(fetchWaiting, 3000)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisibility)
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

  const toggleScreenShare = async () => {
    if (!isScreenShareEnabled && typeof navigator.mediaDevices?.getDisplayMedia !== 'function') {
      toast.error('Screen sharing is not supported in this browser')
      return
    }
    try {
      await localParticipant.setScreenShareEnabled(!isScreenShareEnabled, SCREEN_SHARE_OPTIONS)
    } catch (e) {
      const err = e as Error
      if (err.name === 'AbortError') return
      if (err.name === 'NotAllowedError') {
        if (err.message?.toLowerCase().includes('system')) {
          toast.error('Screen recording permission denied by your system settings')
        } else {
          toast.info('Screen sharing was cancelled')
        }
        return
      }
      toast.error('Screen sharing unavailable')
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

  const handleMuteAll = async () => {
    try {
      const res = await api.muteAll(meeting.code)
      toast.success(res.muted > 0 ? `Muted ${res.muted} microphone${res.muted === 1 ? '' : 's'}` : 'Everyone is already muted')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const handleToggleLock = async () => {
    try {
      const updated = await api.setLock(meeting.code, !isLocked)
      setIsLocked(Boolean(updated.is_locked))
      toast.success(updated.is_locked ? 'Meeting locked — new join requests blocked' : 'Meeting unlocked')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const handleMediaPrefsChange = async (next: MediaSettingsPrefs) => {
    const prev = mediaPrefs
    setMediaPrefs(next)
    saveMediaPrefs(next)
    try {
      if (next.audioDeviceId !== prev.audioDeviceId && next.audioDeviceId) {
        await room.switchActiveDevice('audioinput', next.audioDeviceId)
      }
      if (next.videoDeviceId !== prev.videoDeviceId && next.videoDeviceId) {
        await room.switchActiveDevice('videoinput', next.videoDeviceId)
      }
      if (next.speakerDeviceId !== prev.speakerDeviceId && next.speakerDeviceId) {
        await room.switchActiveDevice('audiooutput', next.speakerDeviceId)
      }
      if (
        next.noiseSuppression !== prev.noiseSuppression ||
        next.echoCancellation !== prev.echoCancellation ||
        next.autoGainControl !== prev.autoGainControl
      ) {
        const micTrack = localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack
        if (micTrack) {
          await micTrack.applyConstraints({
            noiseSuppression: next.noiseSuppression,
            echoCancellation: next.echoCancellation,
            autoGainControl: next.autoGainControl,
          })
        }
      }
      if (next.lowBandwidth !== prev.lowBandwidth && isCameraEnabled) {
        const res = next.lowBandwidth ? VideoPresets.h360.resolution : VideoPresets.h1080.resolution
        const camTrack = localParticipant.getTrackPublication(Track.Source.Camera)?.track?.mediaStreamTrack
        if (camTrack) {
          await camTrack.applyConstraints({ width: { ideal: res.width }, height: { ideal: res.height } })
        }
      }
    } catch {
      toast.error('Could not apply one or more device settings')
    }
  }

  const reconnecting = connection === ConnectionState.Reconnecting || connection === ConnectionState.SignalReconnecting
  const keyMismatch = status.unverifiedPeers > 0 && status.verifiedPeers === 0
  const encrypted = e2eeOn && status.ready
  const pipSupported =
    typeof document !== 'undefined' &&
    Boolean(document.pictureInPictureEnabled) &&
    typeof HTMLVideoElement !== 'undefined' &&
    typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function'

  useEffect(() => {
    const onEnter = () => setPipActive(true)
    const onLeave = () => setPipActive(false)
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('enterpictureinpicture', onEnter, true)
    document.addEventListener('leavepictureinpicture', onLeave, true)
    document.addEventListener('fullscreenchange', onFs)
    return () => {
      document.removeEventListener('enterpictureinpicture', onEnter, true)
      document.removeEventListener('leavepictureinpicture', onLeave, true)
      document.removeEventListener('fullscreenchange', onFs)
    }
  }, [])

  const fullscreenSupported = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled)
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      // Ignore fullscreen policy rejections
    }
  }

  // Keyboard shortcuts for fast in-call control (ignored while typing in form fields)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return

      if (e.key === 'Escape' && panel && !confirm) {
        setPanel(null)
        return
      }
      if (!status.ready) return
      switch (e.key.toLowerCase()) {
        case 'm':
          void guard(() => localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled), 'Microphone unavailable')
          break
        case 'v':
          void guard(() => localParticipant.setCameraEnabled(!isCameraEnabled), 'Camera unavailable')
          break
        case 'h':
          void interactions.toggleHand()
          break
        case 'c':
          setPanel((p) => (p === 'chat' ? null : 'chat'))
          break
        case 'p':
          setPanel((p) => (p === 'people' ? null : 'people'))
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panel, confirm, status.ready, isMicrophoneEnabled, isCameraEnabled, localParticipant, interactions])

  const selectPipVideo = (): HTMLVideoElement | null => {
    const root = stageWrapRef.current
    if (!root) return null
    const stageEl = root.querySelector<HTMLElement>('[data-pinned-key]')
    const pinnedKey = stageEl?.dataset.pinnedKey
    const speakerId = stageEl?.dataset.activeSpeaker
    const isPlayable = (v: HTMLVideoElement | null | undefined): v is HTMLVideoElement =>
      Boolean(v && v.readyState >= 1 && v.videoWidth > 0)

    if (pinnedKey) {
      const v = root.querySelector<HTMLVideoElement>(`[data-testid="tile-${pinnedKey}"] video`)
      if (isPlayable(v)) return v
    }
    const screenV = root.querySelector<HTMLVideoElement>('[data-testid$="-screen_share"] video')
    if (isPlayable(screenV)) return screenV
    if (speakerId) {
      const spkV = root.querySelector<HTMLVideoElement>(`[data-testid="tile-${speakerId}-camera"] video`)
      if (isPlayable(spkV)) return spkV
    }
    const allVideos = [...root.querySelectorAll<HTMLVideoElement>('video')]
    return allVideos.find((v) => isPlayable(v)) ?? null
  }

  const togglePip = async () => {
    if (document.pictureInPictureElement) {
      try {
        await document.exitPictureInPicture()
      } catch {
        // ignore exit error
      }
      return
    }
    if (!pipSupported) {
      setMiniMode((m) => !m)
      return
    }
    const target = selectPipVideo()
    if (!target) {
      setMiniMode(true)
      toast.info('No active video for floating Picture-in-Picture — switched to compact in-page view.')
      return
    }
    try {
      await target.requestPictureInPicture()
    } catch {
      setMiniMode(true)
      toast.info('Browser blocked floating Picture-in-Picture — switched to compact in-page view.')
    }
  }

  return (
    <div
      className={cn(
        miniMode
          ? 'fixed right-4 bottom-4 z-40 flex w-80 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl sm:w-96'
          : 'flex h-svh flex-col bg-background',
      )}
      data-testid={miniMode ? 'mini-meeting-view' : 'full-meeting-view'}
    >
      {miniMode ? (
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
          <Lock className={cn('size-3.5 shrink-0', encrypted ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{meeting.title}</span>
          <span className="text-[11px] text-muted-foreground">{room.remoteParticipants.size + 1} in call</span>
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={() => setMiniMode(false)}
            aria-label="Restore full meeting"
            title="Restore full meeting"
          >
            <Maximize2 className="size-3.5" />
          </Button>
        </header>
      ) : (
        <>
          <header className="flex h-14 shrink-0 items-center gap-3 px-4">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-medium">{meeting.title}</h1>
                {isLocked && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-destructive/30 px-2 py-0.5 text-[10px] font-medium text-destructive">
                    <Lock className="size-2.5" aria-hidden /> Locked
                  </span>
                )}
              </div>
              <p className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                <span>{meeting.code}</span>
                <span aria-hidden>·</span>
                <MeetingDuration startedAt={meeting.created_at} />
                <span aria-hidden>·</span>
                <span>{participants.length} in call</span>
              </p>
            </div>
            <MediaDiagnosticsDialog status={status} e2eeOn={e2eeOn} />
            <MediaSettingsDialog prefs={mediaPrefs} onChange={(next) => void handleMediaPrefsChange(next)} />
            <span
              className={cn('inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs sm:px-2.5', encrypted ? 'border-primary/30 text-primary' : 'border-border text-muted-foreground')}
              data-testid="e2ee-badge"
              data-state={encrypted ? 'encrypted' : 'pending'}
              aria-label={encrypted ? 'End-to-end encrypted' : 'Securing connection'}
              title={encrypted ? 'End-to-end encrypted' : 'Securing connection'}
            >
              {encrypted ? <Lock className="size-3.5" aria-hidden /> : <Loader2 className="size-3.5 animate-spin" aria-hidden />}
              <span className="hidden sm:inline">{encrypted ? 'End-to-end encrypted' : 'Securing…'}</span>
            </span>
            {fullscreenSupported && (
              <Button variant="ghost" size="icon-sm" onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'} title={isFullscreen ? 'Exit full screen' : 'Full screen'} className="hidden sm:inline-flex">
                {isFullscreen ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
              </Button>
            )}
            <Button variant="ghost" size="icon-sm" onClick={() => setMiniMode(true)} aria-label="Compact in-page view" title="Compact in-page view">
              <Minimize2 className="size-4" />
            </Button>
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
        </>
      )}

      <div className={cn(miniMode ? 'aspect-video w-full p-2' : 'flex min-h-0 flex-1 gap-3 px-3 pb-2 sm:px-4')}>
        <main ref={stageWrapRef} className={cn(miniMode ? 'size-full' : 'min-h-0 min-w-0 flex-1')} aria-label="Participants">
          <Stage mini={miniMode} raisedHands={interactions.raisedSet} />
        </main>
        {!miniMode && panel === 'chat' && <ChatPanel chat={chat} onClose={() => setPanel(null)} />}
        {!miniMode && panel === 'people' && (
          <ParticipantsPanel
            hostIdentity={info.host_identity}
            isHost={info.is_host}
            isLocked={isLocked}
            waitingList={waitingList}
            raisedList={interactions.raisedList}
            pendingRequestIds={pendingRequestIds}
            admittingAll={admittingAll}
            onAdmit={handleAdmit}
            onReject={handleReject}
            onAdmitAll={handleAdmitAll}
            onLowerHand={(id) => void interactions.lowerParticipantHand(id)}
            onMuteAll={() => void handleMuteAll()}
            onToggleLock={() => void handleToggleLock()}
            onClose={() => setPanel(null)}
            onRemove={(p) => setConfirm({ kind: 'remove', p })}
            onMute={(p, sid) => api.mute(meeting.code, p.identity, sid).catch((e) => toast.error(e.message))}
          />
        )}
      </div>
      {!miniMode && <ReactionOverlay reactions={interactions.reactions} />}
      <SafeAudio />

      {miniMode ? (
        <nav className="flex items-center justify-between gap-2 border-t border-border px-3 py-2" aria-label="Compact meeting controls">
          <div className="flex items-center gap-2">
            <Button
              size="icon-sm"
              variant={isMicrophoneEnabled ? 'secondary' : 'destructive'}
              className="rounded-full"
              disabled={!status.ready}
              onClick={() => guard(() => localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled), 'Microphone unavailable')}
              aria-label={isMicrophoneEnabled ? 'Mute microphone' : 'Unmute microphone'}
            >
              {isMicrophoneEnabled ? <Mic className="size-4" /> : <MicOff className="size-4" />}
            </Button>
            <Button
              size="icon-sm"
              variant={isCameraEnabled ? 'secondary' : 'destructive'}
              className="rounded-full"
              disabled={!status.ready}
              onClick={() => guard(() => localParticipant.setCameraEnabled(!isCameraEnabled), 'Camera unavailable')}
              aria-label={isCameraEnabled ? 'Turn camera off' : 'Turn camera on'}
            >
              {isCameraEnabled ? <Video className="size-4" /> : <VideoOff className="size-4" />}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" className="h-8 text-xs" onClick={() => setMiniMode(false)}>
              <Maximize2 className="mr-1 size-3.5" aria-hidden /> Restore
            </Button>
            <Button size="icon-sm" variant="destructive" className="rounded-full" onClick={onLeave} aria-label="Leave meeting">
              <PhoneOff className="size-4" />
            </Button>
          </div>
        </nav>
      ) : (
      <nav className="flex shrink-0 flex-wrap items-center justify-center gap-1.5 px-2 py-2.5 sm:gap-2.5 sm:px-3 sm:py-3" aria-label="Meeting controls">
        <Control label={isMicrophoneEnabled ? 'Mute microphone (M)' : 'Unmute microphone (M)'} active={isMicrophoneEnabled} off={!isMicrophoneEnabled} disabled={!status.ready}
          onClick={() => guard(() => localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled), 'Microphone unavailable')}>
          {isMicrophoneEnabled ? <Mic /> : <MicOff />}
        </Control>
        <Control label={isCameraEnabled ? 'Turn camera off (V)' : 'Turn camera on (V)'} active={isCameraEnabled} off={!isCameraEnabled} disabled={!status.ready}
          onClick={() => guard(() => localParticipant.setCameraEnabled(!isCameraEnabled), 'Camera unavailable')}>
          {isCameraEnabled ? <Video /> : <VideoOff />}
        </Control>
        <Control label={isScreenShareEnabled ? 'Stop presenting' : 'Present screen'} active={isScreenShareEnabled} highlight={isScreenShareEnabled} disabled={!status.ready} className="hidden sm:grid"
          onClick={() => void toggleScreenShare()}>
          <MonitorUp />
        </Control>
        <Control
          label={interactions.handRaised ? 'Lower hand (H)' : 'Raise hand (H)'}
          active={interactions.handRaised}
          highlight={interactions.handRaised}
          disabled={!status.ready}
          onClick={() => void interactions.toggleHand()}
        >
          <Hand />
        </Control>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={!status.ready}
                  aria-label="Send reaction"
                  className="relative grid size-11 place-items-center rounded-full bg-secondary transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40 sm:size-12 [&_svg]:size-5"
                >
                  <SmilePlus />
                </button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Send reaction</TooltipContent>
          </Tooltip>
          <DropdownMenuContent side="top" align="center" className="flex min-w-0 gap-1 p-1.5">
            {REACTIONS.map((r) => (
              <DropdownMenuItem
                key={r.emoji}
                onSelect={() => void interactions.sendReaction(r.emoji)}
                aria-label={r.label}
                title={r.label}
                className="cursor-pointer justify-center rounded-lg px-2.5 py-1.5 text-lg"
              >
                {r.emoji}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Control
          label={pipSupported ? (pipActive ? 'Exit Picture-in-Picture' : 'Picture-in-Picture') : 'Compact in-page view'}
          active={pipActive}
          onClick={() => void togglePip()}
        >
          <PictureInPicture2 />
        </Control>
        <Control label="Chat (C)" active={panel === 'chat'} badge={panel !== 'chat' ? chat.unread : 0} onClick={() => setPanel(panel === 'chat' ? null : 'chat')}>
          <MessageSquare />
        </Control>
        <Control label="People (P)" active={panel === 'people'} badge={waitingList.length + interactions.raisedList.length} onClick={() => setPanel(panel === 'people' ? null : 'people')}>
          <Users />
        </Control>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="destructive"
              className="h-11 rounded-full px-4 sm:h-12 sm:px-5"
              onClick={() => (info.is_host && participants.length > 1 ? setConfirm({ kind: 'leave' }) : onLeave())}
              aria-label="Leave meeting"
            >
              <PhoneOff />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Leave meeting</TooltipContent>
        </Tooltip>
        {info.is_host && (
          <Button variant="outline" className="h-11 rounded-full border-destructive/40 px-3 text-xs text-destructive sm:h-12 sm:px-4 sm:text-sm" onClick={() => setConfirm({ kind: 'end' })}>
            End for all
          </Button>
        )}
      </nav>
      )}

      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm?.kind === 'end'
                ? 'End the meeting for everyone?'
                : confirm?.kind === 'leave'
                  ? 'Leave meeting?'
                  : `Remove ${confirm?.kind === 'remove' ? confirm.p.name : ''}?`}
            </DialogTitle>
            <DialogDescription>
              {confirm?.kind === 'end'
                ? 'Everyone will be disconnected and the meeting link will stop working.'
                : confirm?.kind === 'leave'
                  ? 'Other participants are still in the call. You can leave and rejoin later, or end the meeting for everyone.'
                  : 'They’ll be disconnected and can’t rejoin. The meeting key is rotated so their copy can’t decrypt anything new.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
            {confirm?.kind === 'leave' && (
              <Button
                variant="outline"
                onClick={() => {
                  setConfirm(null)
                  void endMeeting()
                }}
              >
                End for all
              </Button>
            )}
            <Button
              variant="destructive"
              onClick={() => {
                const c = confirm
                setConfirm(null)
                if (c?.kind === 'end') void endMeeting()
                else if (c?.kind === 'leave') onLeave()
                else if (c?.kind === 'remove') void remove(c.p)
              }}
            >
              {confirm?.kind === 'end' ? 'End meeting' : confirm?.kind === 'leave' ? 'Leave meeting' : 'Remove'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function MeetingDuration({ startedAt }: { startedAt: string }) {
  const startMs = new Date(startedAt.endsWith('Z') ? startedAt : `${startedAt}Z`).getTime()
  const [elapsedSec, setElapsedSec] = useState(() => Math.max(0, Math.floor((Date.now() - startMs) / 1000)))

  useEffect(() => {
    const t = window.setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)))
    }, 1000)
    return () => window.clearInterval(t)
  }, [startMs])

  const h = Math.floor(elapsedSec / 3600)
  const m = Math.floor((elapsedSec % 3600) / 60)
  const s = elapsedSec % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return <span aria-label="Meeting duration">{h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`}</span>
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
            'relative grid size-11 place-items-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40 sm:size-12 [&_svg]:size-5',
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
