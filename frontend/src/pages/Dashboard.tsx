import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import { CalendarClock, Copy, KeyRound, Loader2, Plus, Settings2, Video } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { SiteHeader } from '@/components/brand'
import { JoinByCode } from '@/components/JoinByCode'
import { api, type Meeting } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { invitePath, inviteLink, newMeetingSecret, secretStore } from '@/lib/e2ee'

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const asUtc = (s: string) => new Date(s.endsWith('Z') ? s : `${s}Z`)

export default function Dashboard() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [meetings, setMeetings] = useState<Meeting[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState('')

  useEffect(() => {
    api.myMeetings().then(setMeetings).catch((e) => setLoadError(e.message))
  }, [])

  const create = async (e: FormEvent) => {
    e.preventDefault()
    setCreating(true)
    try {
      const m = await api.createMeeting(title.trim() || 'Untitled meeting')
      const secret = newMeetingSecret() // generated here, never sent to the server
      secretStore.set(m.code, secret)
      navigate(invitePath(m.code, secret))
    } catch (err) {
      toast.error((err as Error).message)
      setCreating(false)
    }
  }

  const copy = async (code: string) => {
    const secret = secretStore.get(code)
    if (!secret) return toast.error('This meeting’s key isn’t stored on this device.')
    await navigator.clipboard.writeText(inviteLink(code, secret))
    toast.success('Invite link copied — share it only with attendees.')
  }

  return (
    <div className="vy-backdrop min-h-svh">
      <SiteHeader />
      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight">Hi, {user?.display_name.split(' ')[0]}</h1>
              <p className="mt-1 text-muted-foreground">Start a private meeting or join one with a link.</p>
            </div>
            <ProfileDialog />
          </div>

          <div className="mt-8 grid gap-4 md:grid-cols-2">
            <form onSubmit={create} className="rounded-2xl border border-border bg-card/70 p-6">
              <div className="mb-4 grid size-10 place-items-center rounded-xl bg-primary/15 text-primary">
                <Video className="size-5" aria-hidden />
              </div>
              <h2 className="font-medium">New meeting</h2>
              <p className="mt-1 text-sm text-muted-foreground">A fresh encryption key is generated in your browser.</p>
              <div className="mt-4 flex gap-2">
                <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Meeting title (optional)" aria-label="Meeting title" maxLength={120} className="h-10" />
                <Button type="submit" size="lg" disabled={creating}>
                  {creating ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />} Create
                </Button>
              </div>
            </form>
            <div className="rounded-2xl border border-border bg-card/70 p-6">
              <div className="mb-4 grid size-10 place-items-center rounded-xl bg-secondary">
                <KeyRound className="size-5" aria-hidden />
              </div>
              <h2 className="font-medium">Join a meeting</h2>
              <p className="mt-1 text-sm text-muted-foreground">Paste the full invite link — it contains the meeting key.</p>
              <JoinByCode className="mt-4" />
            </div>
          </div>

          <section className="mt-12" aria-labelledby="history-heading">
            <div className="flex items-center gap-2">
              <CalendarClock className="size-4 text-muted-foreground" aria-hidden />
              <h2 id="history-heading" className="font-medium">Your meetings</h2>
              <span className="text-xs text-muted-foreground">· kept for 30 days</span>
            </div>
            <div className="mt-4">
              {loadError ? (
                <p className="text-sm text-destructive" role="alert">{loadError}</p>
              ) : meetings === null ? (
                <div className="space-y-2" aria-busy>
                  {[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-card/60" />)}
                </div>
              ) : meetings.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
                  No meetings yet. Meetings you host will appear here.
                </div>
              ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card/60">
                  {meetings.map((m) => {
                    const secret = secretStore.get(m.code)
                    return (
                      <li key={m.code} className="flex flex-wrap items-center gap-3 px-4 py-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium">{m.title}</span>
                            {m.ended_at && <Badge variant="secondary">Ended</Badge>}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            <span className="font-mono">{m.code}</span> · {fmt.format(asUtc(m.created_at))}
                          </div>
                        </div>
                        {!m.ended_at && (
                          <div className="flex gap-2">
                            <Button variant="ghost" size="sm" onClick={() => copy(m.code)} disabled={!secret} title={secret ? 'Copy invite link' : 'Key not on this device'}>
                              <Copy aria-hidden /> Copy link
                            </Button>
                            <Button size="sm" variant="secondary" disabled={!secret} onClick={() => secret && navigate(invitePath(m.code, secret))}>
                              Rejoin
                            </Button>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </section>
        </motion.div>
      </main>
    </div>
  )
}

function ProfileDialog() {
  const { user, setUser, logout } = useAuth()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(user?.display_name ?? '')
  const [busy, setBusy] = useState(false)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      setUser(await api.updateMe(name))
      toast.success('Profile updated')
      setOpen(false)
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!confirm('Delete your account and all meetings you host? This cannot be undone.')) return
    await api.deleteMe()
    logout()
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Settings2 aria-hidden /> Profile
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={save}>
          <DialogHeader>
            <DialogTitle>Profile</DialogTitle>
            <DialogDescription>Your name is shown to other participants.</DialogDescription>
          </DialogHeader>
          <div className="my-6 space-y-1.5">
            <Label htmlFor="display-name">Display name</Label>
            <Input id="display-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
          </div>
          <DialogFooter className="sm:justify-between">
            <Button type="button" variant="ghost" className="text-destructive" onClick={remove}>
              Delete account
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
