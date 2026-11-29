import { AudioTrack, isTrackReference, useIsMuted, useIsSpeaking, useRoomContext, useTracks, VideoTrack, type TrackReference, type TrackReferenceOrPlaceholder } from '@livekit/components-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { RoomEvent, Track, type Participant, type Room } from 'livekit-client'
import { Hand, MicOff, MonitorUp, Pin, PinOff, ShieldAlert } from 'lucide-react'
import { useLocalParticipant } from '@livekit/components-react'
import { hueFor, initials } from '@/components/brand'
import { useVideoFit } from '@/lib/useVideoFit'
import { cn } from '@/lib/utils'

/**
 * Remote media is rendered only from E2EE tracks. LiveKit's worker passes through frames from
 * publishers the server marks as unencrypted; we refuse to play those. Checked per track.
 */
const isSafe = (t: TrackReferenceOrPlaceholder) => t.participant.isLocal || !t.publication || t.publication.isEncrypted

export function ParticipantTile({
  trackRef,
  className,
  featured,
  pinned,
  handRaised,
  onTogglePin,
  style,
}: {
  trackRef: TrackReferenceOrPlaceholder
  className?: string
  featured?: boolean
  pinned?: boolean
  handRaised?: boolean
  onTogglePin?: () => void
  style?: CSSProperties
}) {
  const p = trackRef.participant
  const isScreen = trackRef.source === Track.Source.ScreenShare
  const speaking = useIsSpeaking(p)
  const micMuted = useIsMuted({ participant: p, source: Track.Source.Microphone })
  const videoMuted = useIsMuted(trackRef)
  const safe = isSafe(trackRef)
  const name = (p.name || 'Guest') + (p.isLocal ? ' (you)' : '')
  // Like Meet: presenters don't see their own share (rendering it in a shared tab/window recurses endlessly).
  const ownScreen = isScreen && p.isLocal
  const showVideo = safe && isTrackReference(trackRef) && !videoMuted && !ownScreen
  const [setFitBox, containVideo, onVideoMetrics] = useVideoFit(isScreen || !!featured)

  return (
    <div
      ref={setFitBox}
      className={cn(
        'group relative isolate grid min-h-0 place-items-center overflow-hidden rounded-2xl bg-card transition-shadow duration-200 [container-type:size]',
        speaking && !isScreen && 'ring-2 ring-primary',
        className,
      )}
      style={style}
      data-testid={`tile-${p.identity}-${trackRef.source}`}
    >
      {ownScreen ? (
        <OwnScreenNotice />
      ) : showVideo ? (
        <VideoTrack
          trackRef={trackRef}
          onLoadedMetadata={onVideoMetrics}
          onResize={onVideoMetrics}
          className={cn(
            'size-full',
            containVideo ? 'object-contain' : 'object-cover object-[center_20%]',
            p.isLocal && !isScreen && '-scale-x-100',
          )}
        />
      ) : !safe ? (
        <div className="flex max-w-60 flex-col items-center gap-2 px-4 text-center text-sm text-muted-foreground">
          <ShieldAlert className="size-6 text-destructive" aria-hidden />
          Unencrypted media blocked
        </div>
      ) : (
        <div
          className="grid size-[clamp(2.5rem,38cqh,7rem)] place-items-center rounded-full text-[clamp(0.9rem,14cqh,2.25rem)] font-semibold"
          style={{ background: `oklch(0.42 0.08 ${hueFor(p.identity)})` }}
          aria-hidden
        >
          {initials(p.name || '?')}
        </div>
      )}
      {onTogglePin && (
        <button
          type="button"
          onClick={onTogglePin}
          aria-label={pinned ? `Unpin ${name}` : `Pin ${name}`}
          aria-pressed={pinned}
          title={pinned ? 'Unpin' : 'Pin to stage'}
          className={cn(
            'absolute top-2 right-2 grid size-8 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-opacity hover:bg-black/75 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            pinned ? 'opacity-100 ring-1 ring-primary/70' : 'opacity-80 md:opacity-0 md:group-hover:opacity-100',
          )}
        >
          {pinned ? <PinOff className="size-3.5 text-primary" aria-hidden /> : <Pin className="size-3.5" aria-hidden />}
        </button>
      )}
      {(pinned || (handRaised && !isScreen)) && (
        <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-1.5">
          {pinned && (
            <span className="inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-primary backdrop-blur-sm">
              <Pin className="size-3" aria-hidden /> Pinned
            </span>
          )}
          {handRaised && !isScreen && (
            <span className="inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-chart-3 backdrop-blur-sm" aria-label={`${name} raised hand`}>
              <Hand className="size-3" aria-hidden /> Hand
            </span>
          )}
        </div>
      )}
      <div className="absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-lg bg-black/55 px-2 py-1 text-xs backdrop-blur-sm">
        {isScreen ? (
          <MonitorUp className="size-3.5 shrink-0" aria-hidden />
        ) : micMuted ? (
          <MicOff className="size-3.5 shrink-0 text-destructive" aria-label="Muted" />
        ) : (
          speaking && <span className="size-2 shrink-0 animate-pulse rounded-full bg-primary" aria-label="Speaking" />
        )}
        <span className="truncate">{isScreen ? `${name} — screen` : name}</span>
      </div>
    </div>
  )
}

function OwnScreenNotice() {
  const { localParticipant } = useLocalParticipant()
  return (
    <div className="flex flex-col items-center gap-3 px-4 text-center">
      <MonitorUp className="size-8 text-primary" aria-hidden />
      <p className="font-medium">You’re presenting to everyone</p>
      <p className="max-w-xs text-sm text-muted-foreground">Your screen isn’t shown here to avoid a mirror effect.</p>
      <button
        type="button"
        onClick={() => void localParticipant.setScreenShareEnabled(false)}
        className="rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        Stop presenting
      </button>
    </div>
  )
}

/** Plays remote audio (mic + screen-share audio) from encrypted participants only. */
export function SafeAudio() {
  const tracks = useTracks([Track.Source.Microphone, Track.Source.ScreenShareAudio], { onlySubscribed: true })
  return (
    <div hidden>
      {tracks.filter((t) => !t.participant.isLocal).map((t) => (
        <SafeAudioTrack key={`${t.participant.identity}-${t.publication.trackSid}`} trackRef={t} />
      ))}
    </div>
  )
}

function SafeAudioTrack({ trackRef }: { trackRef: TrackReference }) {
  return isSafe(trackRef) ? <AudioTrack trackRef={trackRef} /> : null
}

const SPEAKER_HOLD_MS = 1500

/**
 * Tracks the primary active speaker via LiveKit's RoomEvent.ActiveSpeakersChanged with hysteresis
 * so brief interjections or rapid back-and-forth never cause constant layout jumping.
 */
function useActiveSpeakerId(room: Room): string | null {
  const [speakerId, setSpeakerId] = useState<string | null>(null)
  const lastSwitchRef = useRef(0)

  useEffect(() => {
    const onSpeakers = (speakers: Participant[]) => {
      const top = speakers.find((s) => !s.isLocal) ?? speakers[0]
      if (!top) return
      const now = performance.now()
      if (now - lastSwitchRef.current < SPEAKER_HOLD_MS) return
      setSpeakerId((prev) => {
        if (prev === top.identity) return prev
        lastSwitchRef.current = now
        return top.identity
      })
    }
    const onDisconnect = (p: { identity: string }) => {
      setSpeakerId((prev) => (prev === p.identity ? null : prev))
    }
    room.on(RoomEvent.ActiveSpeakersChanged, onSpeakers).on(RoomEvent.ParticipantDisconnected, onDisconnect)
    return () => {
      room.off(RoomEvent.ActiveSpeakersChanged, onSpeakers).off(RoomEvent.ParticipantDisconnected, onDisconnect)
    }
  }, [room])

  return speakerId
}

/** Promotes the active speaker only when they would otherwise be below the fold / off-strip. */
function orderWithActiveSpeaker(
  items: TrackReferenceOrPlaceholder[],
  speakerId: string | null,
  visibleThreshold: number,
): TrackReferenceOrPlaceholder[] {
  if (!speakerId || items.length <= visibleThreshold) return items
  const idx = items.findIndex((t) => t.participant.identity === speakerId)
  if (idx <= 0 || idx < visibleThreshold) return items
  const next = items.slice()
  const [speaker] = next.splice(idx, 1)
  next.unshift(speaker)
  return next
}

/** Responsive Meet-style grid; screen shares or pinned participants take the stage with a side/bottom strip. */
export function Stage({ mini = false, raisedHands }: { mini?: boolean; raisedHands?: Set<string> }) {
  const room = useRoomContext()
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  )
  const [pinKey, setPinKey] = useState<string | null>(null)
  const activeSpeakerId = useActiveSpeakerId(room)
  const screens = tracks.filter((t) => t.source === Track.Source.ScreenShare)
  const cams = tracks.filter((t) => t.source === Track.Source.Camera)
  const keyOf = (t: TrackReferenceOrPlaceholder) => `${t.participant.identity}-${t.source}`
  const allTiles = [...screens, ...cams]

  // Clear pin automatically if the pinned participant disconnects or stops sharing their screen
  useEffect(() => {
    const onDisconnect = (p: { identity: string }) => {
      setPinKey((prev) => (prev && prev.startsWith(`${p.identity}-`) ? null : prev))
    }
    const onUnpublished = (pub: { source?: Track.Source }, p: { identity: string }) => {
      if (pub.source === Track.Source.ScreenShare) {
        setPinKey((prev) => (prev === `${p.identity}-${Track.Source.ScreenShare}` ? null : prev))
      }
    }
    room.on(RoomEvent.ParticipantDisconnected, onDisconnect).on(RoomEvent.TrackUnpublished, onUnpublished)
    return () => {
      room.off(RoomEvent.ParticipantDisconnected, onDisconnect).off(RoomEvent.TrackUnpublished, onUnpublished)
    }
  }, [room])

  // Manual pin always overrides active speaker / screen-share auto-priority
  const pinnedTile = pinKey ? allTiles.find((t) => keyOf(t) === pinKey) ?? null : null
  const featuredTile = pinnedTile ?? (screens.length > 0 ? screens[0] : null)
  const isStageMode = mini || featuredTile !== null
  const [setGridEl, tile] = useMeetGrid(isStageMode ? 0 : cams.length)

  if (mini) {
    const speakerTile = activeSpeakerId ? cams.find((t) => t.participant.identity === activeSpeakerId) ?? null : null
    const remoteCam = cams.find((t) => !t.participant.isLocal) ?? null
    const primary = featuredTile ?? speakerTile ?? remoteCam ?? cams[0]
    return (
      <div
        className="size-full"
        data-testid="participant-mini"
        data-pinned-key={pinKey ?? ''}
        data-active-speaker={activeSpeakerId ?? ''}
      >
        {primary && (
          <ParticipantTile
            trackRef={primary}
            featured
            handRaised={raisedHands?.has(primary.participant.identity)}
            className="size-full"
          />
        )}
      </div>
    )
  }

  if (featuredTile) {
    const featuredKey = keyOf(featuredTile)
    const rawStrip = allTiles.filter((t) => keyOf(t) !== featuredKey)
    const strip = pinnedTile ? rawStrip : orderWithActiveSpeaker(rawStrip, activeSpeakerId, 3)
    const isPinned = pinnedTile !== null && keyOf(pinnedTile) === featuredKey
    return (
      <div
        className="flex h-full min-h-0 flex-col gap-3 lg:flex-row"
        data-testid="participant-stage"
        data-pinned-key={pinKey ?? ''}
        data-active-speaker={activeSpeakerId ?? ''}
      >
        <ParticipantTile
          trackRef={featuredTile}
          featured
          pinned={isPinned}
          handRaised={raisedHands?.has(featuredTile.participant.identity)}
          onTogglePin={() => setPinKey(isPinned ? null : featuredKey)}
          className="min-h-0 flex-1"
        />
        {strip.length > 0 && (
          <div className="flex shrink-0 gap-3 overflow-auto lg:w-52 lg:flex-col xl:w-64">
            {strip.map((t) => {
              const k = keyOf(t)
              return (
                <ParticipantTile
                  key={k}
                  trackRef={t}
                  pinned={pinKey === k}
                  handRaised={raisedHands?.has(t.participant.identity)}
                  onTogglePin={() => setPinKey(pinKey === k ? null : k)}
                  className="aspect-video w-44 shrink-0 sm:w-48 lg:w-full"
                />
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const orderedCams = orderWithActiveSpeaker(cams, activeSpeakerId, Math.max(4, tile.cols * 2))

  return (
    <div
      ref={setGridEl}
      className={cn(
        'flex h-full min-h-0 w-full min-w-0 flex-wrap items-center justify-center gap-3',
        // When tiles hit their minimum size, the grid scrolls instead of shrinking further.
        tile.overflow ? 'content-start overflow-y-auto' : 'content-center overflow-hidden',
      )}
      data-testid="participant-grid"
      data-cols={tile.cols}
      data-pinned-key={pinKey ?? ''}
      data-active-speaker={activeSpeakerId ?? ''}
    >
      {tile.width > 0 &&
        orderedCams.map((t) => {
          const k = keyOf(t)
          return (
            <ParticipantTile
              key={k}
              trackRef={t}
              pinned={false}
              handRaised={raisedHands?.has(t.participant.identity)}
              onTogglePin={() => setPinKey(k)}
              className="shrink-0"
              style={{ width: tile.width, height: tile.height }}
            />
          )
        })}
    </div>
  )
}

const GAP = 12 // matches gap-3
// Below this width names and faces become unreadable → scroll instead. Phones get a smaller floor so
// they can use 2 columns (like Meet) rather than one tall scrolling column.
const minTileWidth = (W: number) => (W < 640 ? 140 : 180)
// Tiles may flex between these aspect ratios to fill the canvas; video uses object-cover, so this
// trades a little cropping for far less empty space (Meet does the same).
const MAX_ASPECT = 16 / 9

type Tile = { width: number; height: number; cols: number; overflow: boolean }

/**
 * Meet-style layout: try every column count, size the tiles to the largest box that fits each cell
 * within the allowed aspect range, and keep whichever layout gives the biggest tiles.
 * Pure function of the participant count and canvas size.
 */
function computeGrid(count: number, W: number, H: number): Tile {
  if (count === 0 || W <= 0 || H <= 0) return { width: 0, height: 0, cols: 1, overflow: false }
  // Narrow (phone) canvases allow squarer tiles so stacked participants stay usable.
  const minAspect = W < 640 ? 1 : 4 / 3
  let best: Tile = { width: 0, height: 0, cols: 1, overflow: false }
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols)
    const cellW = (W - GAP * (cols - 1)) / cols
    const cellH = (H - GAP * (rows - 1)) / rows
    const aspect = Math.min(MAX_ASPECT, Math.max(minAspect, cellW / cellH))
    const width = Math.min(cellW, cellH * aspect)
    if (width * (width / aspect) > best.width * best.height) best = { width, height: width / aspect, cols, overflow: false }
  }
  const minW = minTileWidth(W)
  if (best.width < minW) {
    // Too many people to fit: keep a readable size and let the grid scroll vertically.
    const cols = Math.max(1, Math.floor((W + GAP) / (minW + GAP)))
    const width = (W - GAP * (cols - 1)) / cols
    best = { width, height: width / MAX_ASPECT, cols, overflow: true }
  }
  return { ...best, width: Math.floor(best.width), height: Math.floor(best.height) }
}

/** Measures the grid element and recomputes on resize (window, side panels) and on join/leave. */
function useMeetGrid(count: number) {
  // Callback ref: the grid element is re-created when leaving the screen-share layout.
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const [tile, setTile] = useState<Tile>({ width: 0, height: 0, cols: 1, overflow: false })
  useLayoutEffect(() => {
    if (!el) return
    const fit = () => {
      const next = computeGrid(count, el.clientWidth, el.clientHeight)
      setTile((t) => (t.width === next.width && t.height === next.height && t.cols === next.cols && t.overflow === next.overflow ? t : next))
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el, count])
  return [setEl, tile] as const
}
