import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Keyboard } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

const CODE_RE = /([a-z]{3}-[a-z]{4}-[a-z]{3})/i

/** Accepts a bare code (abc-defg-hij) or a full invite link (keeps the #k= key fragment). */
export function parseJoinInput(value: string): string | null {
  const v = value.trim()
  const m = v.match(CODE_RE)
  if (!m) return null
  const hash = v.includes('#') ? v.slice(v.indexOf('#')) : ''
  return `/m/${m[1].toLowerCase()}${hash}`
}

export function JoinByCode({ className }: { className?: string }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const navigate = useNavigate()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const target = parseJoinInput(value)
    if (!target) return setError('Enter a code like abc-defg-hij or paste an invite link')
    navigate(target)
  }

  return (
    <form onSubmit={submit} className={cn('flex flex-col gap-1.5', className)} noValidate>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Keyboard className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setError('')
            }}
            placeholder="Code or invite link"
            aria-label="Meeting code or invite link"
            aria-invalid={!!error}
            aria-describedby={error ? 'join-error' : undefined}
            className="h-10 pl-9"
          />
        </div>
        <Button type="submit" variant="secondary" size="lg" disabled={!value.trim()}>
          Join
        </Button>
      </div>
      {error && (
        <p id="join-error" className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
