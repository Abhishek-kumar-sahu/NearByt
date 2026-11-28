import { AudioTrack, isTrackReference, useIsMuted, useIsSpeaking, useTracks, VideoTrack, type TrackReference, type TrackReferenceOrPlaceholder } from '@livekit/components-react'
import { useLayoutEffect, useState, type CSSProperties } from 'react'
import { Track } from 'livekit-client'
import { MicOff, MonitorUp, ShieldAlert } from 'lucide-react'
import { useLocalParticipant } from '@livekit/components-react'
import { hueFor, initials } from '@/components/brand'
import { cn } from '@/lib/utils'

/**
 * Remote media is rendered only from E2EE tracks. LiveKit's worker passes through frames from
 * publishers the server marks as unencrypted; we refuse to play those. Checked per track.
 */
const isSafe = (t: TrackReferenceOrPlaceholder) => t.participant.isLocal || !t.publication || t.publication.isEncrypted

export function ParticipantTile({ trackRef, className, featured, style }: { trackRef: TrackReferenceOrPlaceholder; className?: string; featured?: boolean; style?: CSSProperties }) {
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

  return (
    <div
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
          className={cn('size-full', isScreen || featured ? 'object-contain' : 'object-cover', p.isLocal && !isScreen && '-scale-x-100')}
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
      <div className="absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-lg bg-black/55 px-2 py-1 text-xs backdrop-blur-sm">
        {isScreen ? <MonitorUp className="size-3.5 shrink-0" aria-hidden /> : micMuted && <MicOff className="size-3.5 shrink-0 text-destructive" aria-label="Muted" />}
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

/** Responsive grid; when someone shares a screen, it takes the stage and cameras move to a strip. */
export function Stage() {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  )
  const screens = tracks.filter((t) => t.source === Track.Source.ScreenShare)
  const cams = tracks.filter((t) => t.source === Track.Source.Camera)
  const key = (t: TrackReferenceOrPlaceholder) => `${t.participant.identity}-${t.source}`
  const [setGridEl, tile] = useMeetGrid(cams.length)

  if (screens.length) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-3 lg:flex-row">
        <ParticipantTile trackRef={screens[0]} featured className="min-h-0 flex-1" />
        <div className="flex shrink-0 gap-3 overflow-auto lg:w-64 lg:flex-col">
          {[...screens.slice(1), ...cams].map((t) => (
            <ParticipantTile key={key(t)} trackRef={t} className="aspect-video w-48 shrink-0 lg:w-full" />
          ))}
        </div>
      </div>
    )
  }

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
    >
      {tile.width > 0 &&
        cams.map((t) => (
          <ParticipantTile key={key(t)} trackRef={t} className="shrink-0" style={{ width: tile.width, height: tile.height }} />
        ))}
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
