import { useCallback, useEffect, useState } from 'react'
import { Mic, SlidersHorizontal, Video, Volume2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import type { MediaSettingsPrefs } from '@/lib/mediaPrefs'

type DeviceLists = {
  mics: MediaDeviceInfo[]
  cams: MediaDeviceInfo[]
  speakers: MediaDeviceInfo[]
}

const supportsSpeakerSelection =
  typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype

/**
 * Audio/Video device & processing settings dialog usable in both pre-join Lobby and in-meeting Room.
 * Uses a real WebAudio AnalyserNode mic meter only while open.
 */
export function MediaSettingsDialog({
  prefs,
  onChange,
  compact = false,
}: {
  prefs: MediaSettingsPrefs
  onChange: (next: MediaSettingsPrefs) => void
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [devices, setDevices] = useState<DeviceLists>({ mics: [], cams: [], speakers: [] })
  const [micLevel, setMicLevel] = useState(0)
  const [permError, setPermError] = useState('')

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    try {
      const list = await navigator.mediaDevices.enumerateDevices()
      setDevices({
        mics: list.filter((d) => d.kind === 'audioinput'),
        cams: list.filter((d) => d.kind === 'videoinput'),
        speakers: list.filter((d) => d.kind === 'audiooutput'),
      })
    } catch {
      // Ignore enumerate failure
    }
  }, [])

  useEffect(() => {
    if (!open) return
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices)
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices)
    }
  }, [open, refreshDevices])

  // Real WebAudio microphone level meter while dialog is open
  useEffect(() => {
    if (!open || !navigator.mediaDevices?.getUserMedia) return
    let active = true
    let stream: MediaStream | null = null
    let ctx: AudioContext | null = null
    let raf = 0

    const startMeter = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...(prefs.audioDeviceId ? { deviceId: { exact: prefs.audioDeviceId } } : {}),
            noiseSuppression: prefs.noiseSuppression,
            echoCancellation: prefs.echoCancellation,
            autoGainControl: prefs.autoGainControl,
          },
        })
        if (!active) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        setPermError('')
        void refreshDevices()
        ctx = new AudioContext()
        const src = ctx.createMediaStreamSource(stream)
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 256
        src.connect(analyser)
        const data = new Uint8Array(analyser.frequencyBinCount)

        const tick = () => {
          if (!active) return
          analyser.getByteTimeDomainData(data)
          let sum = 0
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128
            sum += v * v
          }
          const rms = Math.sqrt(sum / data.length)
          setMicLevel(Math.min(100, Math.round(rms * 260)))
          raf = requestAnimationFrame(tick)
        }
        raf = requestAnimationFrame(tick)
      } catch {
        if (active) setPermError('Microphone access is blocked or unavailable.')
      }
    }

    void startMeter()
    return () => {
      active = false
      cancelAnimationFrame(raf)
      setMicLevel(0)
      stream?.getTracks().forEach((t) => t.stop())
      void ctx?.close().catch(() => {})
    }
  }, [open, prefs.audioDeviceId, prefs.noiseSuppression, prefs.echoCancellation, prefs.autoGainControl, refreshDevices])

  const update = <K extends keyof MediaSettingsPrefs>(key: K, value: MediaSettingsPrefs[K]) => {
    onChange({ ...prefs, [key]: value })
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant={compact ? 'secondary' : 'outline'}
          size={compact ? 'icon-lg' : 'sm'}
          className={compact ? 'rounded-full' : 'gap-1.5'}
          aria-label="Audio and video settings"
          title="Audio & video settings"
        >
          <SlidersHorizontal className="size-4" aria-hidden />
          {!compact && <span className="hidden sm:inline">Settings</span>}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Audio &amp; Video Settings</DialogTitle>
          <DialogDescription>Choose your devices, audio processing, and bandwidth preferences.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {permError && (
            <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
              {permError}
            </p>
          )}

          <div className="space-y-1.5">
            <label htmlFor="nb-mic-select" className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Mic className="size-3.5" aria-hidden /> Microphone
            </label>
            <select
              id="nb-mic-select"
              value={prefs.audioDeviceId}
              onChange={(e) => update('audioDeviceId', e.target.value)}
              className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <option value="">System default microphone</option>
              {devices.mics.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-2 pt-1" aria-label="Microphone input level">
              <span className="text-[11px] text-muted-foreground">Level</span>
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-75"
                  style={{ width: `${micLevel}%` }}
                />
              </div>
            </div>
          </div>

          {supportsSpeakerSelection && (
            <div className="space-y-1.5">
              <label htmlFor="nb-spk-select" className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Volume2 className="size-3.5" aria-hidden /> Speaker
              </label>
              <select
                id="nb-spk-select"
                value={prefs.speakerDeviceId}
                onChange={(e) => update('speakerDeviceId', e.target.value)}
                className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <option value="">System default speaker</option>
                {devices.speakers.map((d, i) => (
                  <option key={d.deviceId || i} value={d.deviceId}>
                    {d.label || `Speaker ${i + 1}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="nb-cam-select" className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Video className="size-3.5" aria-hidden /> Camera
            </label>
            <select
              id="nb-cam-select"
              value={prefs.videoDeviceId}
              onChange={(e) => update('videoDeviceId', e.target.value)}
              className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <option value="">System default camera</option>
              {devices.cams.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Camera ${i + 1}`}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2 rounded-xl border border-border bg-card/60 p-3">
            <ToggleRow
              label="Noise suppression"
              checked={prefs.noiseSuppression}
              onChange={(v) => update('noiseSuppression', v)}
            />
            <ToggleRow
              label="Echo cancellation"
              checked={prefs.echoCancellation}
              onChange={(v) => update('echoCancellation', v)}
            />
            <ToggleRow
              label="Automatic gain control"
              checked={prefs.autoGainControl}
              onChange={(v) => update('autoGainControl', v)}
            />
            <ToggleRow
              label="Low-bandwidth mode (360p video)"
              checked={prefs.lowBandwidth}
              onChange={(v) => update('lowBandwidth', v)}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3">
      <span className="text-xs sm:text-sm">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 accent-primary"
      />
    </label>
  )
}
