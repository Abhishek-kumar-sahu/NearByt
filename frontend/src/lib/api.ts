const BASE = import.meta.env.VITE_API_URL ?? ''
const TOKEN_KEY = 'nearbyt:token'
const LEGACY_TOKEN_KEY = 'vyntra:token'

export type User = { id: number; email: string; display_name: string }
export type Meeting = {
  code: string
  title: string
  host_name: string
  is_host: boolean
  created_at: string
  ended_at: string | null
  key_epoch: number
  is_locked?: boolean
}
export type JoinInfo = {
  livekit_url: string
  token: string
  identity: string
  is_host: boolean
  key_epoch: number
  host_identity: string
}
export type JoinRequest = {
  id: number
  meeting_code: string
  user_id: number
  display_name: string
  status: 'waiting' | 'admitted' | 'rejected' | 'cancelled'
  created_at: string
  updated_at: string
}
export type WaitingParticipant = {
  request_id: number
  user_id: number
  display_name: string
  status: 'waiting' | 'admitted' | 'rejected' | 'cancelled'
  created_at: string
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(LEGACY_TOKEN_KEY),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => {
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(LEGACY_TOKEN_KEY)
  },
}

const REQUEST_TIMEOUT_MS = 15_000
const RETRYABLE_STATUSES = new Set([502, 503, 504])

async function fetchWithTimeout(method: string, path: string, body?: unknown): Promise<Response> {
  const token = tokenStore.get()
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await fetch(`${BASE}/api${path}`, {
      method,
      signal: controller.signal,
      headers: {
        'ngrok-skip-browser-warning': 'true',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } finally {
    window.clearTimeout(timer)
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetchWithTimeout(method, path, body)
    // Retry idempotent GETs once after a short delay on transient gateway errors (502/503/504)
    if (method === 'GET' && RETRYABLE_STATUSES.has(res.status)) {
      await new Promise((r) => setTimeout(r, 400))
      res = await fetchWithTimeout(method, path, body)
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(0, 'NearByt took too long to respond. Check your connection and try again.')
    }
    if (method === 'GET') {
      try {
        await new Promise((r) => setTimeout(r, 400))
        res = await fetchWithTimeout(method, path, body)
      } catch {
        throw new ApiError(0, 'Can’t reach NearByt. Check your connection and try again.')
      }
    } else {
      throw new ApiError(0, 'Can’t reach NearByt. Check your connection and try again.')
    }
  }
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = data.detail
    // FastAPI validation errors arrive as a list; show the first readable message.
    const msg = Array.isArray(detail) ? detail[0]?.msg?.replace(/^Value error, /, '') : detail
    throw new ApiError(res.status, msg || `Request failed (${res.status})`)
  }
  return data as T
}

type AuthOut = { access_token: string; user: User }

export const api = {
  register: (email: string, display_name: string, password: string) =>
    request<AuthOut>('POST', '/auth/register', { email, display_name, password }),
  login: (email: string, password: string) => request<AuthOut>('POST', '/auth/login', { email, password }),
  me: () => request<User>('GET', '/users/me'),
  updateMe: (display_name: string) => request<User>('PATCH', '/users/me', { display_name }),
  deleteMe: () => request<void>('DELETE', '/users/me'),

  createMeeting: (title: string) => request<Meeting>('POST', '/meetings', { title }),
  myMeetings: () => request<Meeting[]>('GET', '/meetings'),
  meeting: (code: string) => request<Meeting>('GET', `/meetings/${code}`),
  join: (code: string) => request<JoinInfo>('POST', `/meetings/${code}/join`),
  remove: (code: string, identity: string) =>
    request<{ key_epoch: number }>('POST', `/meetings/${code}/participants/${identity}/remove`),
  mute: (code: string, identity: string, track_sid: string) =>
    request<void>('POST', `/meetings/${code}/participants/${identity}/mute`, { track_sid }),
  muteAll: (code: string) => request<{ muted: number }>('POST', `/meetings/${code}/mute-all`),
  setLock: (code: string, locked: boolean) => request<Meeting>('POST', `/meetings/${code}/lock`, { locked }),
  rotateKey: (code: string) => request<{ key_epoch: number }>('POST', `/meetings/${code}/rotate-key`),
  end: (code: string) => request<void>('POST', `/meetings/${code}/end`),
  requestToJoin: (code: string) => request<JoinRequest>('POST', `/meetings/${code}/requests`),
  myJoinRequest: (code: string) => request<JoinRequest>('GET', `/meetings/${code}/requests/me`),
  cancelJoinRequest: (code: string) => request<void>('DELETE', `/meetings/${code}/requests/me`),
  listWaiting: (code: string) => request<WaitingParticipant[]>('GET', `/meetings/${code}/waiting`),
  admitParticipant: (code: string, requestId: number) =>
    request<WaitingParticipant>('POST', `/meetings/${code}/waiting/${requestId}/admit`),
  rejectParticipant: (code: string, requestId: number) =>
    request<WaitingParticipant>('POST', `/meetings/${code}/waiting/${requestId}/reject`),
  admitAllWaiting: (code: string) => request<{ admitted: number }>('POST', `/meetings/${code}/waiting/admit-all`),
  rejectAllWaiting: (code: string) => request<{ rejected: number }>('POST', `/meetings/${code}/waiting/reject-all`),
}
