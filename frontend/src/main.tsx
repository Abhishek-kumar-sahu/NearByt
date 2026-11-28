import { Component, StrictMode, lazy, Suspense, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom'
import '@/index.css'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { AuthProvider, FullPageSpinner, RequireAuth } from '@/lib/auth'
import Landing from '@/pages/Landing'
import AuthPage from '@/pages/Auth'

// Media/E2EE code is only loaded when someone opens a meeting.
const Dashboard = lazy(() => import('@/pages/Dashboard'))
const MeetingPage = lazy(() => import('@/pages/MeetingPage'))

function NotFound() {
  return (
    <main className="grid min-h-svh place-items-center text-center">
      <div>
        <p className="font-mono text-sm text-muted-foreground">404</p>
        <h1 className="mt-2 text-2xl font-semibold">Page not found</h1>
        <Button asChild variant="secondary" className="mt-6">
          <Link to="/">Go home</Link>
        </Button>
      </div>
    </main>
  )
}

/** Last-resort fallback so a render bug shows a recoverable screen instead of a blank page. */
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="grid min-h-svh place-items-center px-4 text-center">
        <div>
          <h1 className="text-xl font-semibold">Something went wrong</h1>
          <p className="mt-2 text-sm text-muted-foreground">Reload to rejoin — your invite link still works.</p>
          <Button className="mt-6" onClick={() => location.reload()}>Reload</Button>
        </div>
      </main>
    )
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
    <BrowserRouter>
      <AuthProvider>
        <TooltipProvider delayDuration={300}>
          <Suspense fallback={<FullPageSpinner />}>
            <Routes>
              <Route path="/" element={<Landing />} />
              <Route path="/login" element={<AuthPage mode="login" />} />
              <Route path="/register" element={<AuthPage mode="register" />} />
              <Route path="/app" element={<RequireAuth><Dashboard /></RequireAuth>} />
              <Route path="/m/:code" element={<RequireAuth><MeetingPage /></RequireAuth>} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
          <Toaster position="top-center" />
        </TooltipProvider>
      </AuthProvider>
    </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
)
