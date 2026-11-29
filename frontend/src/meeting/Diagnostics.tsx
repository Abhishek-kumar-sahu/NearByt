import { useEffect, useState } from 'react'
import { useConnectionState, useLocalParticipant, useRoomContext } from '@livekit/components-react'
import { ConnectionQuality, ConnectionState, RoomEvent } from 'livekit-client'
import { Activity, ShieldCheck, Wifi } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import type { KeyStatus } from '@/lib/e2ee'
import { cn } from '@/lib/utils'

type MediaStats = {
  rttMs: number | null
  packetLossPct: number | null
  icePath: 'Direct' | 'STUN (NAT)' | 'TURN Relay' | 'Unknown'
  bitrateKbps: number | null
}

function qualityLabel(q: ConnectionQuality, connection?: ConnectionState) {
  if (connection === ConnectionState.Reconnecting || connection === ConnectionState.SignalReconnecting) {
    return { text: 'Unstable', tone: 'text-chart-3' }
  }
  switch (q) {
    case ConnectionQuality.Excellent:
      return { text: 'Excellent', tone: 'text-primary' }
    case ConnectionQuality.Good:
      return { text: 'Good', tone: 'text-primary' }
    case ConnectionQuality.Poor:
      return { text: 'Poor', tone: 'text-destructive' }
    case ConnectionQuality.Lost:
      return { text: 'Unstable', tone: 'text-chart-3' }
    default:
      return { text: 'Checking…', tone: 'text-muted-foreground' }
  }
}

/**
 * Privacy-safe WebRTC & LiveKit media diagnostics.
 * Polls RTCPeerConnection.getStats() only while the dialog is open and never exposes IPs or ICE credentials.
 */
export function MediaDiagnosticsDialog({ status, e2eeOn }: { status: KeyStatus; e2eeOn: boolean }) {
  const room = useRoomContext()
  const connection = useConnectionState(room)
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant()
  const [open, setOpen] = useState(false)
  const [quality, setQuality] = useState<ConnectionQuality>(localParticipant.connectionQuality)
  const [stats, setStats] = useState<MediaStats>({ rttMs: null, packetLossPct: null, icePath: 'Unknown', bitrateKbps: null })

  useEffect(() => {
    const onQuality = (q: ConnectionQuality, p: { identity: string }) => {
      if (p.identity === localParticipant.identity) setQuality(q)
    }
    room.on(RoomEvent.ConnectionQualityChanged, onQuality)
    return () => {
      room.off(RoomEvent.ConnectionQualityChanged, onQuality)
    }
  }, [room, localParticipant])

  useEffect(() => {
    if (!open) return
    let active = true
    let prevBytes = 0
    let prevTs = 0

    const collect = async () => {
      try {
        // Access LiveKit's active subscriber/publisher RTCPeerConnection stats safely
        const engine = (room as unknown as { engine?: { pcManager?: { publisher?: { getStats?: () => Promise<RTCStatsReport> }; subscriber?: { getStats?: () => Promise<RTCStatsReport> } } } }).engine
        const pubPc = engine?.pcManager?.publisher
        const subPc = engine?.pcManager?.subscriber
        const [pubReport, subReport] = await Promise.all([
          pubPc?.getStats ? pubPc.getStats().catch(() => null) : Promise.resolve(null),
          subPc?.getStats ? subPc.getStats().catch(() => null) : Promise.resolve(null),
        ])
        if (!active) return

        let rttMs: number | null = null
        let icePath: MediaStats['icePath'] = 'Unknown'
        let packetsLost = 0
        let packetsTotal = 0
        let totalBytes = 0
        let sampleTs = 0

        const inspectReport = (report: RTCStatsReport | null) => {
          if (!report) return
          const localCandidates = new Map<string, string>()
          const remoteCandidates = new Map<string, string>()

          report.forEach((s) => {
            if (s.type === 'local-candidate' && 'candidateType' in s) {
              localCandidates.set(s.id, String((s as { candidateType?: string }).candidateType ?? ''))
            } else if (s.type === 'remote-candidate' && 'candidateType' in s) {
              remoteCandidates.set(s.id, String((s as { candidateType?: string }).candidateType ?? ''))
            }
          })

          report.forEach((s) => {
            if (s.type === 'candidate-pair') {
              const pair = s as { nominated?: boolean; state?: string; currentRoundTripTime?: number; localCandidateId?: string; remoteCandidateId?: string }
              if (pair.nominated || pair.state === 'succeeded') {
                if (typeof pair.currentRoundTripTime === 'number' && rttMs === null) {
                  rttMs = Math.round(pair.currentRoundTripTime * 1000)
                }
                const lc = pair.localCandidateId ? localCandidates.get(pair.localCandidateId) : undefined
                const rc = pair.remoteCandidateId ? remoteCandidates.get(pair.remoteCandidateId) : undefined
                if (lc === 'relay' || rc === 'relay') icePath = 'TURN Relay'
                else if (lc === 'srflx' || lc === 'prflx' || rc === 'srflx') icePath = 'STUN (NAT)'
                else if (lc === 'host' && icePath === 'Unknown') icePath = 'Direct'
              }
            } else if (s.type === 'inbound-rtp') {
              const rtp = s as { packetsLost?: number; packetsReceived?: number; bytesReceived?: number; timestamp?: number }
              packetsLost += Math.max(0, rtp.packetsLost ?? 0)
              packetsTotal += Math.max(0, (rtp.packetsReceived ?? 0) + (rtp.packetsLost ?? 0))
              totalBytes += rtp.bytesReceived ?? 0
              if (rtp.timestamp) sampleTs = Math.max(sampleTs, rtp.timestamp)
            } else if (s.type === 'outbound-rtp') {
              const rtp = s as { bytesSent?: number; timestamp?: number }
              totalBytes += rtp.bytesSent ?? 0
              if (rtp.timestamp) sampleTs = Math.max(sampleTs, rtp.timestamp)
            }
          })
        }

        inspectReport(pubReport)
        inspectReport(subReport)

        let bitrateKbps: number | null = null
        if (prevTs > 0 && sampleTs > prevTs && totalBytes >= prevBytes) {
          const dtSec = (sampleTs - prevTs) / 1000
          if (dtSec > 0) bitrateKbps = Math.round(((totalBytes - prevBytes) * 8) / dtSec / 1000)
        }
        prevBytes = totalBytes
        prevTs = sampleTs

        const packetLossPct = packetsTotal > 0 ? Number(((packetsLost / packetsTotal) * 100).toFixed(2)) : 0
        setStats({ rttMs, packetLossPct, icePath, bitrateKbps })
      } catch {
        // Ignore transient stats errors
      }
    }

    void collect()
    const timer = setInterval(collect, 2000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [open, room])

  const qInfo = qualityLabel(quality, connection)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn('gap-1.5 px-2 text-xs', qInfo.tone)}
          aria-label="Connection and media diagnostics"
          title="Connection & media diagnostics"
        >
          <Wifi className="size-3.5" aria-hidden />
          <span className="hidden md:inline">{qInfo.text}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Activity className="size-4 text-primary" aria-hidden />
            Connection &amp; Media Diagnostics
          </DialogTitle>
          <DialogDescription>
            Live WebRTC transport metrics for this session. No IP addresses or credentials are exposed.
          </DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <StatItem label="Room state" value={connection === ConnectionState.Connected ? 'Connected' : connection} />
          <StatItem label="Signal quality" value={qInfo.text} valueClass={qInfo.tone} />
          <StatItem label="Round-trip time (RTT)" value={stats.rttMs !== null ? `${stats.rttMs} ms` : '—'} />
          <StatItem label="Packet loss" value={stats.packetLossPct !== null ? `${stats.packetLossPct}%` : '—'} />
          <StatItem label="ICE connection path" value={stats.icePath} />
          <StatItem label="Media bitrate" value={stats.bitrateKbps !== null ? `${stats.bitrateKbps} kbps` : '—'} />
          <StatItem label="Remote participants" value={String(room.remoteParticipants.size)} />
          <StatItem label="Local tracks" value={[isMicrophoneEnabled && 'Mic', isCameraEnabled && 'Cam', isScreenShareEnabled && 'Screen'].filter(Boolean).join(', ') || 'None'} />
        </dl>
        <div className="flex items-center justify-between rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
          <span className="flex items-center gap-1.5 font-medium">
            <ShieldCheck className="size-4 text-primary" aria-hidden />
            E2EE Epoch {status.epoch}
          </span>
          <span className="text-muted-foreground">
            {e2eeOn && status.ready ? `${status.verifiedPeers} verified peer${status.verifiedPeers === 1 ? '' : 's'}` : 'Securing…'}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function StatItem({ label, value, valueClass }: { label: string; value: string; valueClass?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card/70 px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('mt-0.5 font-medium', valueClass)}>{value}</dd>
    </div>
  )
}
