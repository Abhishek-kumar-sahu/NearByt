import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import { AlertTriangle, KeyRound, Loader2, Lock, Mic, MicOff, ShieldAlert, Video, VideoOff } from 'lucide-react'
import {
  createLocalVideoTrack,
  DisconnectReason,
  isE2EESupported,
  Room,
  RoomEvent,
  VideoPresets,
  type LocalVideoTrack,
} from 'livekit-client'
import E2EEWorker from 'livekit-client/e2ee-worker?worker'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Logo, hueFor, initials } from '@/components/brand'
import { FullPageSpinner, useAuth } from '@/lib/auth'
import { api, ApiError, type JoinInfo, type Meeting } from '@/lib/api'
import { MeetingKeyManager, secretFromHash, secretStore, type KeyStatus } from '@/lib/e2ee'
import { loadMediaPrefs, saveMediaPrefs, type MediaSettingsPrefs } from '@/lib/mediaPrefs'
import { useVideoFit } from '@/lib/useVideoFit'
import { MediaSettingsDialog } from '@/meeting/MediaSettings'
import { MeetingRoom } from '@/meeting/MeetingRoom'

export type Prefs = { mic: boolean; cam: boolean }
type Session = { room: Room; km: MeetingKeyManager; info: JoinInfo; prefs: Prefs }
type Ended = { title: string; body: string; canRejoin: boolean }

export default function MeetingPage() {
  const { code = '' } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const secret = secretFromHash(location.hash) ?? secretStore.get(code)
  const [meeting, setMeeting] = useState<Meeting | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [status, setStatus] = useState<KeyStatus | null>(null)
  const [ended, setEnded] = useState<Ended | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [rejected, setRejected] = useState(false)
  const [savedPrefs, setSavedPrefs] = useState<Prefs | null>(null)

  // Host arriving from the dashboard without the fragment: restore it so the URL stays a valid invite.
  useEffect(() => {
    if (secret && !secretFromHash(location.hash)) navigate({ hash: `k=${secret}` }, { replace: true })
  }, [secret, location.hash, navigate])

  useEffect(() => {
    api.meeting(code).then(setMeeting).catch(setError)
  }, [code])

  // Tear down on unmount / navigation away.
  const sessionRef = useRef<Session | null>(null)
  useEffect(() => {
    sessionRef.current = session
  }, [session])
  useEffect(() => () => {
    sessionRef.current?.km.stop()
    void sessionRef.current?.room.disconnect()
  }, [])

  const joiningRef = useRef(false)

  const join = async (prefs: Prefs) => {
    if (joiningRef.current) return
    joiningRef.current = true
    try {
      const km = new MeetingKeyManager({
        code, secret: secret!, isHost: meeting?.is_host ?? false, onStatus: setStatus,
      })
      // Derive epoch-0 / ECDH keys in parallel with the backend /join token request
      const [info] = await Promise.all([api.join(code), km.init()])
      km.setRequiredEpoch(info.key_epoch)
      // A loopback LiveKit URL only works on the machine running the server; say so instead of a vague failure.
      const isLoopback = (h: string) => ['localhost', '127.0.0.1', '[::1]'].includes(h)
      if (isLoopback(new URL(info.livekit_url).hostname) && !isLoopback(window.location.hostname)) {
        throw new ApiError(0, 'This NearByt server’s meeting media service (LiveKit) is only reachable from the host computer. The host needs to configure a public LiveKit URL (e.g. LiveKit Cloud) before others can join.')
      }
      const mp = loadMediaPrefs()
      const room = new Room({
        // Pick the received video layer by real device pixels, so HiDPI screens get sharp video.
        adaptiveStream: { pixelDensity: 'screen' },
        dynacast: true,
        audioCaptureDefaults: {
          ...(mp.audioDeviceId ? { deviceId: mp.audioDeviceId } : {}),
          noiseSuppression: mp.noiseSuppression,
          echoCancellation: mp.echoCancellation,
          autoGainControl: mp.autoGainControl,
        },
        videoCaptureDefaults: {
          ...(mp.videoDeviceId ? { deviceId: mp.videoDeviceId } : {}),
          resolution: mp.lowBandwidth ? VideoPresets.h360.resolution : VideoPresets.h1080.resolution,
        },
        publishDefaults: {
          videoEncoding: mp.lowBandwidth ? VideoPresets.h360.encoding : VideoPresets.h1080.encoding,
          videoSimulcastLayers: mp.lowBandwidth ? [VideoPresets.h180, VideoPresets.h360] : [VideoPresets.h360, VideoPresets.h720],
        },
        // `encryption` (not the deprecated `e2ee`) also encrypts data-channel messages such as chat.
        encryption: { keyProvider: km.keyProvider, worker: new E2EEWorker() },
      })
      if (mp.speakerDeviceId) {
        void room.switchActiveDevice('audiooutput', mp.speakerDeviceId).catch(() => {})
      }
      await room.setE2EEEnabled(true)
      room.on(RoomEvent.Disconnected, (reason) => {
        km.stop()
        setSession(null)
        setEnded(describeDisconnect(reason))
      })
      const livekitUrl =
        window.location.protocol === 'https:' &&
        (info.livekit_url.includes('127.0.0.1') || info.livekit_url.includes('localhost'))
          ? `wss://${window.location.host}`
          : info.livekit_url
      await room.connect(livekitUrl, info.token)
      await km.start(room)
      Object.assign(window, { __nearbyt: { room, km }, __vyntra: { room, km } })
      setEnded(null)
      setSession({ room, km, info, prefs }) // prefs are applied once the meeting key is ready
    } finally {
      joiningRef.current = false
    }
  }

  const joinRef = useRef(join)
  useEffect(() => {
    joinRef.current = join
  })

  const handleStartJoin = async (prefs: Prefs) => {
    if (meeting?.is_host) {
      await join(prefs)
      return
    }
    const req = await api.requestToJoin(code)
    if (req.status === 'admitted') {
      await join(prefs)
    } else if (req.status === 'rejected') {
      setRejected(true)
    } else {
      setSavedPrefs(prefs)
      setWaiting(true)
    }
  }

  const cancelRequest = async () => {
    try {
      await api.cancelJoinRequest(code)
    } catch {
      // ignore
    }
    setWaiting(false)
    setSavedPrefs(null)
  }

  useEffect(() => {
    if (!waiting || !savedPrefs) return
    let active = true
    let inFlight = false

    const poll = async () => {
      if (!active || inFlight || document.hidden) return
      inFlight = true
      try {
        const req = await api.myJoinRequest(code)
        if (!active) return
        if (req.status === 'admitted') {
          active = false
          setWaiting(false)
          try {
            await joinRef.current(savedPrefs)
          } catch (joinErr) {
            setError(joinErr instanceof ApiError ? joinErr : new ApiError(0, 'Couldn’t connect to the meeting server. Please try again.'))
          }
        } else if (req.status === 'rejected') {
          active = false
          setWaiting(false)
          setRejected(true)
        }
      } catch (e) {
        if (!active) return
        if (e instanceof ApiError && (e.status === 404 || e.status === 410)) {
          active = false
          setWaiting(false)
          setError(e)
        }
      } finally {
        inFlight = false
      }
    }

    const onVisibility = () => {
      if (!document.hidden) void poll()
    }
    document.addEventListener('visibilitychange', onVisibility)
    const timer = setInterval(poll, 2000)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisibility)
      clearInterval(timer)
    }
  }, [waiting, savedPrefs, code])

  if (!isE2EESupported()) {
    return (
      <Notice icon={ShieldAlert} title="This browser can’t join encrypted meetings">
        NearByt only runs meetings end-to-end encrypted and never falls back to unencrypted media. Use a current version of Chrome, Edge, Firefox or Safari.
      </Notice>
    )
  }
  if (error) {
    const title = error.status === 404 ? 'Meeting not found' : error.status === 403 ? 'You can’t join this meeting' : 'Something went wrong'
    return <Notice icon={AlertTriangle} title={title}>{error.message}</Notice>
  }
  if (!secret) {
    return (
      <Notice icon={KeyRound} title="This link is missing its key">
        NearByt meeting links include an encryption key after the <code className="font-mono">#</code>. Ask the host for the complete invite link — the code alone isn’t enough to decrypt the meeting.
      </Notice>
    )
  }
  if (!meeting) return <FullPageSpinner label="Loading meeting" />
  if (meeting.ended_at) return <Notice icon={AlertTriangle} title="This meeting has ended">The host ended this meeting.</Notice>

  if (session && status) {
    return (
      <MeetingRoom
        room={session.room}
        km={session.km}
        info={session.info}
        meeting={meeting}
        status={status}
        prefs={session.prefs}
        onLeave={() => {
          void session.room.disconnect()
          navigate('/app')
        }}
      />
    )
  }

  if (rejected) {
    return (
      <Notice icon={ShieldAlert} title="Host did not admit you">
        Your request to join this meeting was declined by the host.
      </Notice>
    )
  }

  if (waiting && meeting) {
    return <WaitingRoomScreen meeting={meeting} onCancel={cancelRequest} />
  }

  return <Lobby meeting={meeting} ended={ended} onJoin={handleStartJoin} />
}

function WaitingRoomScreen({ meeting, onCancel }: { meeting: Meeting; onCancel: () => void }) {
  const { user } = useAuth()
  return (
    <div className="vy-backdrop min-h-svh">
      <header className="mx-auto flex h-16 max-w-6xl items-center px-4 sm:px-6">
        <Link to="/app" className="rounded-md focus-visible:ring-2 focus-visible:ring-ring">
          <Logo />
        </Link>
      </header>
      <main className="mx-auto flex min-h-[calc(100svh-4rem)] max-w-lg flex-col items-center justify-center px-4 py-12 text-center">
        <div className="relative mb-6">
          <div className="grid size-20 place-items-center rounded-full border border-border bg-card text-primary shadow-sm">
            <Loader2 className="size-8 animate-spin text-primary" aria-hidden />
          </div>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Waiting for host to admit you</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          You've asked to join <span className="font-medium text-foreground">{meeting.title}</span>
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          Hosted by <span className="font-medium text-foreground">{meeting.host_name}</span>
        </p>

        <div className="mt-6 w-full rounded-xl border border-border bg-card/60 p-4 text-left">
          <div className="flex items-center gap-3">
            <span
              className="grid size-10 shrink-0 place-items-center rounded-full text-sm font-semibold"
              style={{ background: `oklch(0.42 0.08 ${hueFor(String(user?.id ?? '0'))})` }}
              aria-hidden
            >
              {initials(user?.display_name || '?')}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{user?.display_name}</p>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-2 animate-pulse rounded-full bg-amber-500" />
                Waiting in lobby…
              </p>
            </div>
          </div>
        </div>

        <p className="mt-6 flex max-w-sm items-start gap-2 text-left text-xs text-muted-foreground">
          <Lock className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
          Your camera and microphone are off. Meeting media will remain end-to-end encrypted once admitted.
        </p>

        <div className="mt-8 flex gap-3">
          <Button variant="outline" onClick={onCancel}>
            Cancel request
          </Button>
          <Button asChild variant="ghost">
            <Link to="/app">Back to dashboard</Link>
          </Button>
        </div>
      </main>
    </div>
  )
}

function describeDisconnect(reason?: DisconnectReason): Ended {
  switch (reason) {
    case DisconnectReason.PARTICIPANT_REMOVED:
      return { title: 'You were removed from the meeting', body: 'The host removed you. You can’t rejoin this meeting.', canRejoin: false }
    case DisconnectReason.ROOM_DELETED:
      return { title: 'The host ended the meeting', body: 'Thanks for joining.', canRejoin: false }
    case DisconnectReason.CLIENT_INITIATED:
      return { title: 'You left the meeting', body: '', canRejoin: true }
    case DisconnectReason.DUPLICATE_IDENTITY:
      return { title: 'Joined from another tab', body: 'You joined this meeting somewhere else.', canRejoin: true }
    default:
      return { title: 'Connection lost', body: 'We couldn’t reconnect automatically.', canRejoin: true }
  }
}

function Lobby({ meeting, ended, onJoin }: { meeting: Meeting; ended: Ended | null; onJoin: (p: Prefs) => Promise<unknown> }) {
  const { user, setUser } = useAuth()
  const [nameDraft, setNameDraft] = useState(user?.display_name ?? '')
  const [prefs, setPrefs] = useState<Prefs>({ mic: false, cam: false }) // devices stay off until the user opts in
  const [mediaPrefs, setMediaPrefs] = useState<MediaSettingsPrefs>(() => loadMediaPrefs())
  const [preview, setPreview] = useState<LocalVideoTrack | null>(null)
  const [deviceError, setDeviceError] = useState('')
  const [joining, setJoining] = useState(false)
  const [acquiring, setAcquiring] = useState(false) // waiting on a camera/mic permission prompt
  const [joinError, setJoinError] = useState('')
  const videoRef = useRef<HTMLVideoElement>(null)
  const [setPreviewBox, containPreview, onPreviewMetrics] = useVideoFit(false)

  useEffect(() => {
    if (preview && videoRef.current) preview.attach(videoRef.current)
    return () => void preview?.stop()
  }, [preview])

  const handleMediaPrefsChange = async (next: MediaSettingsPrefs) => {
    const camChanged = next.videoDeviceId !== mediaPrefs.videoDeviceId || next.lowBandwidth !== mediaPrefs.lowBandwidth
    setMediaPrefs(next)
    saveMediaPrefs(next)
    if (preview && camChanged) {
      preview.stop()
      try {
        setPreview(
          await createLocalVideoTrack({
            ...(next.videoDeviceId ? { deviceId: next.videoDeviceId } : {}),
            resolution: next.lowBandwidth ? VideoPresets.h360.resolution : VideoPresets.h1080.resolution,
          }),
        )
      } catch {
        setPreview(null)
        setPrefs((p) => ({ ...p, cam: false }))
      }
    }
  }

  const toggleCam = async () => {
    setDeviceError('')
    if (preview) {
      preview.stop()
      setPreview(null)
      return setPrefs((p) => ({ ...p, cam: false }))
    }
    setAcquiring(true)
    try {
      setPreview(
        await createLocalVideoTrack({
          ...(mediaPrefs.videoDeviceId ? { deviceId: mediaPrefs.videoDeviceId } : {}),
          resolution: mediaPrefs.lowBandwidth ? VideoPresets.h360.resolution : VideoPresets.h1080.resolution,
        }),
      )
      setPrefs((p) => ({ ...p, cam: true }))
    } catch {
      setDeviceError('Camera unavailable or permission denied. You can still join without video.')
    } finally {
      setAcquiring(false)
    }
  }

  const toggleMic = async () => {
    setDeviceError('')
    if (prefs.mic) return setPrefs((p) => ({ ...p, mic: false }))
    setAcquiring(true)
    try {
      // Ask permission now (user-initiated); the stream itself is published only after joining.
      const s = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(mediaPrefs.audioDeviceId ? { deviceId: { exact: mediaPrefs.audioDeviceId } } : {}),
          noiseSuppression: mediaPrefs.noiseSuppression,
          echoCancellation: mediaPrefs.echoCancellation,
          autoGainControl: mediaPrefs.autoGainControl,
        },
      })
      s.getTracks().forEach((t) => t.stop())
      setPrefs((p) => ({ ...p, mic: true }))
    } catch {
      setDeviceError('Microphone unavailable or permission denied.')
    } finally {
      setAcquiring(false)
    }
  }

  const join = async () => {
    setJoining(true)
    setJoinError('')
    preview?.stop()
    setPreview(null)
    try {
      const trimmed = nameDraft.trim()
      if (trimmed && user && trimmed !== user.display_name) {
        setUser(await api.updateMe(trimmed))
      }
      await onJoin(prefs)
    } catch (e) {
      setJoinError(e instanceof ApiError ? e.message : 'Couldn’t connect to the meeting server. Please try again.')
      setJoining(false)
    }
  }

  return (
    <div className="vy-backdrop min-h-svh">
      <header className="mx-auto flex h-16 max-w-6xl items-center px-4 sm:px-6">
        <Link to="/app" className="rounded-md focus-visible:ring-2 focus-visible:ring-ring">
          <Logo />
        </Link>
      </header>
      <main className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-8 sm:px-6 lg:grid-cols-[1.4fr_1fr]">
        <motion.div
          ref={setPreviewBox}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="relative aspect-video overflow-hidden rounded-2xl border border-border bg-card"
        >
          {preview ? (
            <video
              ref={videoRef}
              onLoadedMetadata={onPreviewMetrics}
              onResize={onPreviewMetrics}
              className={`size-full -scale-x-100 ${containPreview ? 'object-contain' : 'object-cover object-[center_20%]'}`}
              muted
              playsInline
              aria-label="Your camera preview"
            />
          ) : (
            <div className="grid size-full place-items-center">
              <div className="flex flex-col items-center gap-3">
                <span
                  className="grid size-20 place-items-center rounded-full text-2xl font-semibold"
                  style={{ background: `oklch(0.42 0.08 ${hueFor(String(user?.id ?? '0'))})` }}
                  aria-hidden
                >
                  {initials(user?.display_name || '?')}
                </span>
                <span className="text-sm text-muted-foreground">Camera is off</span>
              </div>
            </div>
          )}
          <div className="absolute inset-x-0 bottom-4 flex justify-center gap-3">
            <Button size="icon-lg" variant={prefs.mic ? 'secondary' : 'destructive'} className="rounded-full" onClick={toggleMic} aria-pressed={prefs.mic} aria-label={prefs.mic ? 'Turn microphone off' : 'Turn microphone on'}>
              {prefs.mic ? <Mic /> : <MicOff />}
            </Button>
            <Button size="icon-lg" variant={prefs.cam ? 'secondary' : 'destructive'} className="rounded-full" onClick={toggleCam} aria-pressed={prefs.cam} aria-label={prefs.cam ? 'Turn camera off' : 'Turn camera on'}>
              {prefs.cam ? <Video /> : <VideoOff />}
            </Button>
            <MediaSettingsDialog compact prefs={mediaPrefs} onChange={(next) => void handleMediaPrefsChange(next)} />
          </div>
        </motion.div>

        <div>
          {ended && (
            <div className="mb-6 rounded-xl border border-border bg-card/70 p-4" role="status">
              <p className="font-medium">{ended.title}</p>
              {ended.body && <p className="mt-1 text-sm text-muted-foreground">{ended.body}</p>}
            </div>
          )}
          <p className="text-sm text-muted-foreground">Hosted by {meeting.host_name}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight text-balance">{meeting.title}</h1>
          <p className="mt-2 font-mono text-sm text-muted-foreground">{meeting.code}</p>
          <p className="mt-6 flex items-start gap-2 text-sm text-muted-foreground">
            <Lock className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            Audio, video and chat are end-to-end encrypted with a key from your invite link. It never leaves your device.
          </p>
          {deviceError && <p className="mt-4 text-sm text-destructive" role="alert">{deviceError}</p>}
          {joinError && <p className="mt-4 text-sm text-destructive" role="alert">{joinError}</p>}
          {(!ended || ended.canRejoin) ? (
            <div className="mt-6 space-y-4">
              <div>
                <label htmlFor="nb-display-name" className="mb-1.5 block text-xs font-medium text-muted-foreground">
                  Display name
                </label>
                <Input
                  id="nb-display-name"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  maxLength={80}
                  placeholder="Your name"
                  className="h-10 max-w-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button size="lg" className="w-full sm:w-auto" onClick={join} disabled={joining || acquiring || !nameDraft.trim()}>
                  {joining && <Loader2 className="animate-spin" aria-hidden />}
                  {joining ? 'Joining…' : ended ? 'Rejoin' : `Join as ${nameDraft.trim() || user?.display_name}`}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {prefs.mic ? 'Mic on' : 'Mic muted'} · {prefs.cam ? 'Camera on' : 'Camera off'}
                </span>
              </div>
            </div>
          ) : (
            <Button asChild variant="secondary" size="lg" className="mt-6">
              <Link to="/app">Back to dashboard</Link>
            </Button>
          )}
        </div>
      </main>
    </div>
  )
}

function Notice({ icon: Icon, title, children }: { icon: typeof Lock; title: string; children: React.ReactNode }) {
  return (
    <div className="vy-backdrop grid min-h-svh place-items-center px-4">
      <main className="max-w-md text-center">
        <div className="mx-auto mb-5 grid size-12 place-items-center rounded-2xl bg-card text-muted-foreground">
          <Icon className="size-6" aria-hidden />
        </div>
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{children}</p>
        <Button asChild variant="secondary" className="mt-6">
          <Link to="/app">Back to dashboard</Link>
        </Button>
      </main>
    </div>
  )
}
