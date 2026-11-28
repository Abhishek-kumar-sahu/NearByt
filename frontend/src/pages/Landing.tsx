import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import { ArrowRight, EyeOff, KeyRound, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SiteHeader } from '@/components/brand'
import { MeetingPreview } from '@/components/MeetingPreview'
import { JoinByCode } from '@/components/JoinByCode'
import { useAuth } from '@/lib/auth'

const FEATURES = [
  {
    icon: ShieldCheck,
    title: 'Encrypted on your device',
    body: 'Audio, video, screen shares and chat are encrypted in the browser before they leave it. Our media servers forward ciphertext only.',
  },
  {
    icon: KeyRound,
    title: 'The link is the key',
    body: 'Each meeting key lives in the invite link’s fragment — a part of the URL browsers never send to a server.',
  },
  {
    icon: EyeOff,
    title: 'Nothing recorded',
    body: 'No recordings, no transcripts, no stored chat. Meeting history expires automatically after 30 days.',
  },
]

export default function Landing() {
  const { user } = useAuth()
  return (
    <div className="vy-backdrop min-h-svh">
      <SiteHeader />
      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 pt-14 pb-20 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:pt-24">
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: 'easeOut' }}>
            <p className="mb-5 inline-flex items-center gap-2 rounded-full border border-border bg-card/60 px-3 py-1 text-xs text-muted-foreground">
              <span className="size-1.5 rounded-full bg-primary" aria-hidden /> End-to-end encrypted video meetings
            </p>
            <h1 className="text-4xl leading-[1.05] font-semibold tracking-tight text-balance sm:text-5xl lg:text-6xl">
              Meetings that stay <span className="text-primary">between you.</span>
            </h1>
            <p className="mt-5 max-w-xl text-lg text-pretty text-muted-foreground">
              NearByt is a calm, fast place to meet face to face — with encryption keys that never leave the people in the room.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button size="lg" asChild>
                <Link to={user ? '/app' : '/register'}>
                  {user ? 'Open dashboard' : 'Start a meeting'} <ArrowRight />
                </Link>
              </Button>
              <JoinByCode className="sm:w-80" />
            </div>
          </motion.div>
          <motion.div initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.6, ease: 'easeOut', delay: 0.1 }}>
            <MeetingPreview />
          </motion.div>
        </section>

        <section className="border-t border-border/60" aria-labelledby="privacy-heading">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <h2 id="privacy-heading" className="text-2xl font-semibold tracking-tight">
              Privacy is the product
            </h2>
            <div className="mt-8 grid gap-4 md:grid-cols-3">
              {FEATURES.map(({ icon: Icon, title, body }) => (
                <article key={title} className="rounded-xl border border-border bg-card/60 p-6">
                  <Icon className="size-5 text-primary" aria-hidden />
                  <h3 className="mt-4 font-medium">{title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      </main>
      <footer className="border-t border-border/60 py-8 text-center text-sm text-muted-foreground">
        © {new Date().getFullYear()} NearByt
      </footer>
    </div>
  )
}
