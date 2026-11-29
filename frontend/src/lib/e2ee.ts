/**
 * NearByt end-to-end encryption key management (see docs/E2EE.md for the full design).
 *
 * - Every meeting has a 256-bit *meeting secret* generated in the host's browser. It travels only
 *   in the invite link's URL fragment (`#k=…`), which browsers never send to any server.
 * - Epoch 0 media key = HKDF(secret). Later epochs (after a host removes someone) use fresh random
 *   keys, delivered peer-to-peer: each participant publishes an ephemeral P-256 ECDH public key,
 *   authenticated with an HMAC keyed by the meeting secret, so neither LiveKit nor the NearByt API
 *   can substitute keys. The current key holder wraps the epoch key (AES-GCM) for each peer.
 * - Media frames and data-channel messages (chat) are encrypted by LiveKit's E2EE worker with the
 *   key we hand to the key provider. Only public keys and ciphertext ever leave the device.
 */
import {
  BaseKeyProvider,
  createKeyMaterialFromBuffer,
  RoomEvent,
  type RemoteParticipant,
  type Room,
} from 'livekit-client'
import { api } from '@/lib/api'

const KEYRING_SIZE = 16
const ATTR = { pub: 'vy.pub', tag: 'vy.tag', epoch: 'vy.epoch', wrapPrefix: 'vy.w.' } as const
const enc = new TextEncoder()

// ---------- encoding helpers ----------
export const b64u = {
  encode(buf: ArrayBuffer | Uint8Array): string {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  },
  decode(s: string): Uint8Array<ArrayBuffer> {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
    return Uint8Array.from(bin, (c) => c.charCodeAt(0))
  },
}

// ---------- meeting secret & invite links ----------
export const newMeetingSecret = () => b64u.encode(crypto.getRandomValues(new Uint8Array(32)))
export const isValidSecret = (s: string | null | undefined): s is string => !!s && /^[A-Za-z0-9_-]{43}$/.test(s)
export const secretFromHash = (hash: string) => {
  const s = new URLSearchParams(hash.replace(/^#/, '')).get('k')
  return isValidSecret(s) ? s : null
}
export const invitePath = (code: string, secret: string) => `/m/${code}#k=${secret}`
export const inviteLink = (code: string, secret: string) => `${location.origin}${invitePath(code, secret)}`

/** Secrets for meetings this device created, so hosts can rejoin from the dashboard. Device-local only. */
export const secretStore = {
  get: (code: string) => {
    const s = localStorage.getItem(`nearbyt:k:${code}`) ?? localStorage.getItem(`vyntra:k:${code}`)
    return isValidSecret(s) ? s : null
  },
  set: (code: string, s: string) => localStorage.setItem(`nearbyt:k:${code}`, s),
  remove: (code: string) => {
    localStorage.removeItem(`nearbyt:k:${code}`)
    localStorage.removeItem(`vyntra:k:${code}`)
  },
}

// ---------- primitives (WebCrypto only) ----------
async function hkdfBits(ikm: BufferSource, salt: string, info: string): Promise<ArrayBuffer> {
  const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(salt), info: enc.encode(info) }, base, 256)
}

async function wrapKeyFor(sharedBits: ArrayBuffer, salt: string, info: string) {
  const raw = await hkdfBits(sharedBits, salt, info)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/** LiveKit key provider in shared-key mode, where each key epoch occupies its own keyring slot. */
export class EpochKeyProvider extends BaseKeyProvider {
  constructor() {
    // No ratcheting: epochs are independent random keys, never derived from each other.
    super({ sharedKey: true, ratchetWindowSize: 0, keyringSize: KEYRING_SIZE })
  }
  async setEpochKey(raw: ArrayBuffer, epoch: number) {
    this.onSetEncryptionKey(await createKeyMaterialFromBuffer(raw), undefined, epoch % KEYRING_SIZE)
  }
}

export type KeyStatus = {
  epoch: number
  required: number
  /** We hold the key for the epoch the server says is current → safe to publish. */
  ready: boolean
  /** Peers we could not authenticate (their tag didn't verify under our secret). */
  unverifiedPeers: number
  verifiedPeers: number
}

type Peer = { identity: string; epoch: number; shared: ArrayBuffer; pubB64: string }
/** e: epoch, to: recipient public key it was wrapped for (re-wrap if they rejoined with a new key). */
type Wrap = { e: number; to: string; iv: string; ct: string }

export class MeetingKeyManager {
  readonly keyProvider = new EpochKeyProvider()
  private room?: Room
  private code: string
  private secretBytes: Uint8Array<ArrayBuffer>
  private isHost: boolean
  private onStatus: (s: KeyStatus) => void
  private salt: string
  private ecdh?: CryptoKeyPair
  private pubB64 = ''
  private authKey?: CryptoKey
  private epoch = -1
  private required: number
  private currentKey?: ArrayBuffer // raw key of the current epoch — memory only, needed to wrap for newcomers
  private peers = new Map<string, Peer>()
  private badPeers = new Set<string>()
  private removed = new Set<string>()
  private queue: Promise<void> = Promise.resolve()
  private fallbackTimer?: number
  private stopped = false
  /** Test hook (dev builds only): when true, ignore incoming key deliveries. */
  frozen = false

  constructor(opts: { code: string; secret: string; requiredEpoch?: number; isHost: boolean; onStatus: (s: KeyStatus) => void }) {
    this.code = opts.code
    this.secretBytes = b64u.decode(opts.secret)
    this.required = opts.requiredEpoch ?? 0
    this.isHost = opts.isHost
    this.onStatus = opts.onStatus
    this.salt = `nearbyt/v1/${opts.code}`
  }

  /** Update required epoch once server join info arrives (allows init() to run in parallel with api.join()). */
  setRequiredEpoch(epoch: number) {
    this.required = Math.max(this.required, epoch)
    this.emit()
  }

  /** Before connecting: derive epoch-0 key and our ephemeral ECDH identity. */
  async init() {
    this.authKey = await crypto.subtle.importKey(
      'raw', await hkdfBits(this.secretBytes, this.salt, 'peer-auth'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
    )
    // Private key is non-extractable and lives only for this session.
    this.ecdh = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    this.pubB64 = b64u.encode(await crypto.subtle.exportKey('raw', this.ecdh.publicKey))
    await this.setEpoch(0, await hkdfBits(this.secretBytes, this.salt, 'media-epoch-0'))
  }

  /** After connecting: advertise our public key and start syncing keys with peers. */
  async start(room: Room) {
    this.room = room
    const me = room.localParticipant.identity
    const tag = await crypto.subtle.sign('HMAC', this.authKey!, enc.encode(`pub|${this.code}|${me}|${this.pubB64}`))
    await room.localParticipant.setAttributes({ [ATTR.pub]: this.pubB64, [ATTR.tag]: b64u.encode(tag), [ATTR.epoch]: String(this.epoch) })
    room
      .on(RoomEvent.ParticipantAttributesChanged, this.schedule)
      .on(RoomEvent.ParticipantConnected, this.schedule)
      .on(RoomEvent.ParticipantDisconnected, this.onLeft)
    this.schedule()
    if (this.required > this.epoch) this.fallbackTimer = window.setTimeout(() => this.recoverIfKeyLost(), 8000)
  }

  stop() {
    this.stopped = true
    clearTimeout(this.fallbackTimer)
    this.room
      ?.off(RoomEvent.ParticipantAttributesChanged, this.schedule)
      .off(RoomEvent.ParticipantConnected, this.schedule)
      .off(RoomEvent.ParticipantDisconnected, this.onLeft)
    this.currentKey = undefined
  }

  /** Host only: after the API removed `identity` and advanced the epoch, switch everyone to a fresh key. */
  async rotateAfterRemoval(identity: string, newEpoch: number) {
    this.removed.add(identity)
    this.peers.delete(identity)
    await this.room!.localParticipant.setAttributes({ [ATTR.wrapPrefix + identity]: '' })
    await this.rotateTo(newEpoch)
  }

  private async rotateTo(newEpoch: number) {
    if (newEpoch <= this.epoch) return
    this.required = Math.max(this.required, newEpoch)
    await this.setEpoch(newEpoch, crypto.getRandomValues(new Uint8Array(32)).buffer)
    this.schedule()
  }

  /** If nobody in the room still holds the current epoch's key (e.g. everyone left), the host starts a new epoch. */
  private async recoverIfKeyLost() {
    if (this.stopped || this.epoch >= this.required) return
    const someoneHasIt = [...this.peers.values()].some((p) => p.epoch >= this.required)
    if (!someoneHasIt && this.isHost) {
      const { key_epoch } = await api.rotateKey(this.code)
      await this.rotateTo(key_epoch)
    }
  }

  private onLeft = (p: RemoteParticipant) => {
    this.peers.delete(p.identity)
    if (this.room!.localParticipant.attributes[ATTR.wrapPrefix + p.identity]) {
      void this.room!.localParticipant.setAttributes({ [ATTR.wrapPrefix + p.identity]: '' })
    }
    this.schedule()
  }

  private schedule = () => {
    // Serialize: attribute events can arrive in bursts.
    this.queue = this.queue.then(() => this.sync()).catch((e) => console.warn('[e2ee] key sync failed:', e?.name ?? 'error'))
  }

  private async setEpoch(epoch: number, raw: ArrayBuffer) {
    await this.keyProvider.setEpochKey(raw, epoch)
    this.epoch = epoch
    this.currentKey = raw
    if (this.room?.state === 'connected') {
      await this.room.localParticipant.setAttributes({ [ATTR.epoch]: String(epoch) })
    }
    this.emit()
  }

  private emit() {
    this.onStatus({
      epoch: this.epoch,
      required: this.required,
      ready: this.epoch >= this.required,
      unverifiedPeers: this.badPeers.size,
      verifiedPeers: this.peers.size,
    })
  }

  private async loadPeer(p: RemoteParticipant): Promise<Peer | null> {
    const pubB64 = p.attributes[ATTR.pub]
    const tag = p.attributes[ATTR.tag]
    if (!pubB64 || !tag || this.removed.has(p.identity)) return null
    const epoch = Number.parseInt(p.attributes[ATTR.epoch] ?? '-1', 10)
    const known = this.peers.get(p.identity)
    if (known?.pubB64 === pubB64) return Object.assign(known, { epoch })

    const ok = await crypto.subtle
      .verify('HMAC', this.authKey!, b64u.decode(tag), enc.encode(`pub|${this.code}|${p.identity}|${pubB64}`))
      .catch(() => false)
    if (!ok) {
      this.badPeers.add(p.identity)
      return null
    }
    this.badPeers.delete(p.identity)
    const theirPub = await crypto.subtle.importKey('raw', b64u.decode(pubB64), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirPub }, this.ecdh!.privateKey, 256)
    const peer = { identity: p.identity, epoch, shared, pubB64 }
    this.peers.set(p.identity, peer)
    return peer
  }

  private async sync() {
    if (this.stopped || !this.room) return
    const local = this.room.localParticipant
    const me = local.identity
    const peers: Peer[] = []
    for (const p of this.room.remoteParticipants.values()) {
      const peer = await this.loadPeer(p)
      if (!peer) continue
      peers.push(peer)

      // 1) Receive: a verified peer delivered a newer epoch key to us.
      const raw = p.attributes[ATTR.wrapPrefix + me]
      if (raw && !this.frozen) {
        try {
          const w = JSON.parse(raw) as Wrap
          if (Number.isInteger(w.e) && w.e > this.epoch && w.to === this.pubB64) {
            const info = `wrap|${w.e}|${peer.identity}|${me}`
            const key = await wrapKeyFor(peer.shared, this.salt, info)
            const plain = await crypto.subtle.decrypt(
              { name: 'AES-GCM', iv: b64u.decode(w.iv), additionalData: enc.encode(info) }, key, b64u.decode(w.ct),
            )
            await this.setEpoch(w.e, plain)
          }
        } catch {
          /* malformed or not for our key pair (e.g. stale wrap from before we rejoined) */
        }
      }
    }

    // 2) Distribute: the lowest identity among holders of the newest epoch wraps it for everyone behind.
    const maxEpoch = Math.max(this.epoch, ...peers.map((p) => p.epoch))
    const holders = [...(this.epoch === maxEpoch ? [me] : []), ...peers.filter((p) => p.epoch === maxEpoch).map((p) => p.identity)]
    holders.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    if (holders[0] === me && this.currentKey) {
      const updates: Record<string, string> = {}
      for (const peer of peers) {
        if (peer.epoch >= this.epoch || this.removed.has(peer.identity)) continue
        const existing = local.attributes[ATTR.wrapPrefix + peer.identity]
        if (existing) {
          try {
            const w = JSON.parse(existing) as Wrap
            if (w.e === this.epoch && w.to === peer.pubB64) continue
          } catch {
            /* overwrite malformed wrap attribute */
          }
        }
        const info = `wrap|${this.epoch}|${me}|${peer.identity}`
        const key = await wrapKeyFor(peer.shared, this.salt, info)
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(info) }, key, this.currentKey)
        updates[ATTR.wrapPrefix + peer.identity] = JSON.stringify({ e: this.epoch, to: peer.pubB64, iv: b64u.encode(iv), ct: b64u.encode(ct) } satisfies Wrap)
      }
      if (Object.keys(updates).length) await local.setAttributes(updates)
    }
    this.emit()
  }
}
