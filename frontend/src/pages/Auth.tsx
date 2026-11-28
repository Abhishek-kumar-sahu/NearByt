import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Logo } from '@/components/brand'
import { useAuth } from '@/lib/auth'

export default function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { user, login, register } = useAuth()
  const navigate = useNavigate()
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/app'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const isLogin = mode === 'login'

  if (user) return <Navigate to={from} replace />

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const email = String(f.get('email'))
    const password = String(f.get('password'))
    setBusy(true)
    setError('')
    try {
      if (isLogin) await login(email, password)
      else await register(email, String(f.get('name')), password)
      navigate(from, { replace: true })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="vy-backdrop grid min-h-svh place-items-center px-4 py-10">
      <main className="w-full max-w-sm">
        <Link to="/" className="mb-8 inline-block rounded-md focus-visible:ring-2 focus-visible:ring-ring">
          <Logo />
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{isLogin ? 'Welcome back' : 'Create your account'}</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {isLogin ? 'Sign in to start or join a meeting.' : 'It takes less than a minute.'}
        </p>
        <form onSubmit={submit} className="mt-8 space-y-4">
          {!isLogin && (
            <div className="space-y-1.5">
              <Label htmlFor="name">Name</Label>
              <Input id="name" name="name" autoComplete="name" required maxLength={80} />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" autoComplete="email" required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete={isLogin ? 'current-password' : 'new-password'}
              required
              minLength={isLogin ? 1 : 10}
              maxLength={128}
              aria-describedby={isLogin ? undefined : 'pw-hint'}
            />
            {!isLogin && (
              <p id="pw-hint" className="text-xs text-muted-foreground">
                At least 10 characters.
              </p>
            )}
          </div>
          {error && (
            <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <Button type="submit" size="lg" className="w-full" disabled={busy}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {isLogin ? 'Sign in' : 'Create account'}
          </Button>
        </form>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          {isLogin ? 'New to NearByt? ' : 'Already have an account? '}
          <Link to={isLogin ? '/register' : '/login'} state={{ from }} className="font-medium text-foreground underline-offset-4 hover:underline">
            {isLogin ? 'Create an account' : 'Sign in'}
          </Link>
        </p>
      </main>
    </div>
  )
}
