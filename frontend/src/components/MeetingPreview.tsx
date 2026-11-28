import { motion } from 'framer-motion'
import { Lock, MessageSquare, Mic, MicOff, MonitorUp, PhoneOff, Users, Video } from 'lucide-react'
import { hueFor, initials } from '@/components/brand'

const MOCK = [
  { name: 'Amara Okafor', speaking: true, muted: false },
  { name: 'Lucas Brandt', speaking: false, muted: true },
  { name: 'Priya Raman', speaking: false, muted: false },
  { name: 'You', speaking: false, muted: false },
]

/** Static, non-interactive illustration of the meeting room. No media, no network. */
export function MeetingPreview() {
  return (
    <figure
      className="relative overflow-hidden rounded-2xl border border-border bg-card/80 p-3 shadow-2xl shadow-black/40 ring-1 ring-white/5"
      aria-label="Illustration of a NearByt meeting room (preview, not a live meeting)"
    >
      <div className="mb-3 flex items-center justify-between px-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Lock className="size-3.5 text-primary" aria-hidden /> End-to-end encrypted
        </span>
        <span className="rounded-full border border-border px-2 py-0.5 font-medium tracking-wide uppercase">Preview</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {MOCK.map((p, i) => (
          <motion.div
            key={p.name}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.15 + i * 0.07, duration: 0.4, ease: 'easeOut' }}
            className={`relative grid aspect-video place-items-center rounded-xl bg-secondary ${p.speaking ? 'ring-2 ring-primary' : ''}`}
          >
            <div
              className="grid size-12 place-items-center rounded-full text-sm font-semibold sm:size-14"
              style={{ background: `oklch(0.42 0.08 ${hueFor(p.name)})` }}
              aria-hidden
            >
              {initials(p.name)}
            </div>
            <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-black/45 px-1.5 py-0.5 text-[11px]">
              {p.muted && <MicOff className="size-3 text-destructive" aria-hidden />}
              {p.name}
            </span>
          </motion.div>
        ))}
      </div>
      <div className="mt-3 flex items-center justify-center gap-2" aria-hidden>
        {[Mic, Video, MonitorUp, MessageSquare, Users].map((Icon, i) => (
          <span key={i} className="grid size-9 place-items-center rounded-full bg-secondary text-muted-foreground">
            <Icon className="size-4" />
          </span>
        ))}
        <span className="grid h-9 w-12 place-items-center rounded-full bg-destructive/90">
          <PhoneOff className="size-4" />
        </span>
      </div>
      <figcaption className="sr-only">Preview only. Controls in this illustration are not functional.</figcaption>
    </figure>
  )
}
