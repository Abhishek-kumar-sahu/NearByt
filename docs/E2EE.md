# NearByt end-to-end encryption

This document describes what NearByt encrypts, how keys are created and shared, what the servers can
and cannot see, and the limits of the design. The tests in `tests/e2e/e2ee.spec.ts` check these
claims against a real LiveKit SFU.

## Two layers of encryption

| Layer | Protects against | Who can decrypt |
|---|---|---|
| **Transport** (WebRTC DTLS-SRTP, WSS/HTTPS) | Network eavesdroppers between a browser and a server | The LiveKit SFU and the NearByt API (they end the connection) |
| **End-to-end** (LiveKit E2EE, AES-GCM frame encryption) | The LiveKit SFU, the NearByt API, anyone with server access | Only participants who hold the meeting key |

Every NearByt meeting uses **both** layers. The client won't join a meeting unencrypted: if the
browser doesn't support E2EE (`isE2EESupported()` is false), joining is blocked.

## What is end-to-end encrypted

- Camera video, microphone audio, screen-share video and screen-share audio. Frames are encrypted
  in a Web Worker (`livekit-client/e2ee-worker`, insertable streams / `RTCRtpScriptTransform`)
  before they reach the network.
- **Chat.** NearByt uses the `encryption` room option (not the deprecated `e2ee` option), so LiveKit
  also encrypts data-channel packets and text streams with the meeting key.

### What is *not* end-to-end encrypted (metadata the servers can see)

- Who joins which meeting and when, display names, user IDs, and the meeting title and code.
- Track metadata: whether a participant has a camera or mic track, mute state, speaking
  indicators, rough bitrate and packet timing.
- Participant *attributes*. NearByt uses these for the key exchange, but they only hold public keys,
  HMAC tags and wrapped (encrypted) keys.

## Key management

### Meeting secret
When a host creates a meeting, **their browser** generates a 256-bit random secret
(`crypto.getRandomValues`). The secret is put in the invite link's URL **fragment**:

```
https://nearbyt.example/m/kqd-rtwp-mzx#k=<43 base64url chars>
```

Browsers never send the fragment in HTTP requests, and `Referrer-Policy: no-referrer` stops it
leaking through Referer headers. The NearByt API stores the meeting code but never sees the secret.
The host's browser also keeps the secret in `localStorage` so the host can rejoin from the
dashboard. Ending the meeting deletes it.

Everything else is derived with HKDF-SHA-256 (salt `nearbyt/v1/<code>`):

| Derived value | Info string | Use |
|---|---|---|
| Epoch-0 media key | `media-epoch-0` | Encrypts media and chat until the first rotation |
| Peer-auth key | `peer-auth` | HMAC-SHA-256 that authenticates each participant's public key |

### Key epochs and rotation
The backend stores a public counter, `key_epoch`, for each meeting. It never stores a key.

- **Epoch 0** comes from the meeting secret, so anyone with the full invite link can decrypt.
- **Removing a participant** makes the backend ban the user (no new tokens), kick them from LiveKit
  and increment `key_epoch`. The host's browser then generates a **fresh random 256-bit key** for
  the new epoch. That key is *not* derived from the meeting secret, so a removed user who still
  has the link can't compute it.
- Each epoch's key uses its own slot in LiveKit's keyring (`epoch mod 16`), and every frame carries
  its key index. Receivers can therefore still decrypt in-flight frames from the previous epoch
  while everyone switches over.
- Key ratcheting is turned off (`ratchetWindowSize: 0`). Epoch keys are independent random values.

### Distributing new keys (participant to participant)
Every participant, on every join:
1. Generates an **ephemeral P-256 ECDH key pair**. The private key can't be exported and lasts only
   for that session.
2. Publishes `vy.pub` (public key), `vy.tag` = HMAC(peer-auth key, `pub|code|identity|pubkey`) and
   `vy.epoch` (the newest epoch it holds) as LiveKit participant attributes.

The **distributor** is the participant with the lowest identity among those holding the newest
epoch. It checks each peer's tag, then for every peer on an older epoch it derives
`ECDH(own private key, peer public key)`, turns that into a wrapping key with
HKDF(`wrap|epoch|from|to`), and publishes `vy.w.<peer>` = AES-GCM(epoch key). The same string is
used as AAD. A wrap names the recipient's public key, so a participant who rejoins with a new key
pair gets a new wrap.

The client won't publish camera or mic until it holds the epoch the backend reports as current
(`JoinInfo.key_epoch`). This means nothing is ever sent under a stale key.

If nobody in the room holds the current epoch (for example, everyone left after a rotation), the
host's client calls `POST /rotate-key` after about 8 s and starts a new epoch. Non-hosts wait for
the host.

### Join / leave / rejoin summary
| Event | What happens to keys |
|---|---|
| Join with full link | Derive epoch 0. If the server epoch is higher, wait for a wrapped key from a peer, then publish |
| Join with code only (no `#k=`) | Blocked: "This link is missing its key" |
| Join with wrong key | Can connect (it's authorized by the backend) but decrypts nothing. Peers reject its public key. The UI shows a key-mismatch warning |
| Voluntary leave | No rotation. The person is still authorized and already has the link |
| Rejoin | New ECDH key pair, re-derive epoch 0, receive the current epoch key again |
| Removed by host | Banned server-side, kicked, epoch rotated to a fresh random key |
| Meeting ended | LiveKit room deleted, joins refused, host's local copy of the secret deleted |

## Threat model and limitations

**What it protects against:** a curious or compromised LiveKit SFU, the NearByt API or database,
TURN relays and network observers. None of them can decrypt media or chat. A malicious server also
can't swap in its own public keys, because it can't produce valid HMAC tags without the meeting
secret.

**Known limitations (read before relying on NearByt):**
1. **The invite link is the key.** Anyone who gets the full link (forwarded email, chat history,
   screenshots, browser sync) can decrypt epoch-0 media if the backend also lets them in. Share
   links like passwords.
2. **The web app itself is trusted.** As with any browser E2EE, whoever serves the JavaScript could
   ship code that leaks keys. Serve it from infrastructure you control, with HTTPS, a strict CSP
   and Subresource Integrity where possible.
3. **Peer authentication uses a shared secret.** HMAC tags prove that a peer knows the meeting
   secret, not who they are. Any holder of the secret could impersonate another identity's key *if*
   the SFU also helps them. Detecting this would need out-of-band verification such as safety
   numbers, which isn't implemented.
4. **A removed participant plus a malicious SFU.** Rotation protects new media from a removed user's
   old key, and the stale-key test checks this. But a removed user who still has the link and is
   working with a malicious SFU could join again under a fake identity, get a valid tag, and be sent
   the new key by the distributor. The backend ban alone stops this as long as the SFU is honest.
5. **Voluntary leavers aren't rotated out.** Someone who leaves keeps the link and can rejoin.
6. **No forward secrecy for epoch 0.** If the link leaks later, recorded epoch-0 ciphertext can be
   decrypted. Rotated epochs use random keys held only in memory.
7. **Metadata isn't hidden** (see above).
8. Display names come from the account but can be changed during the meeting by a client that has
   `canUpdateOwnMetadata` (NearByt needs this permission for the key exchange). Identity (user ID) is
   fixed by the server-signed token.
9. Unencrypted publishers: LiveKit's worker passes through frames from tracks the SFU marks as
   unencrypted. NearByt **refuses to render or play** any remote track that isn't E2EE and shows
   "Unencrypted media blocked" instead.

## Feature compatibility

| Feature | Works with E2EE? | Notes |
|---|---|---|
| Camera / microphone | ✅ | Verified by `tests/e2e/e2ee.spec.ts` |
| Screen share (+ tab audio) | ✅ | Same encrypted pipeline as the camera |
| Chat | ✅ | Encrypted data streams (`encryption` option) |
| Reconnection | ✅ | Keys live in the worker. LiveKit refreshes tokens on reconnect |
| Host mute / remove / end | ✅ | These are signaling actions and don't need media access |
| Server-side recording / egress | ❌ | The SFU only has ciphertext. **Not offered, and encryption is never turned off to make it work** |
| Transcription, captions, noise cancellation on the server | ❌ | Same reason. Not offered |
| SIP / phone dial-in | ❌ | Not offered |
| Simulcast / adaptive stream | ✅ | Only the payload is encrypted, so layer selection still works |

**Browsers:** current Chrome, Edge, Firefox and Safari (insertable streams or `RTCRtpScriptTransform`).
Older browsers are blocked at the lobby. Only Chromium was tested automatically.

## Verification

Run `npm test` in `tests/e2e` with the stack running. `e2ee.spec.ts` covers the four required
properties:

1. **Key holders decrypt.** `framesDecoded` for remote video grows in both directions, and the SFU
   reports the publications as encrypted.
2. **Non-holders can't.** A participant the backend lets in but who has a different secret decodes
   0 frames, and sees the key-mismatch warning.
3. **Servers never get the key.** Every HTTP request (URL, headers, body) and every WebSocket frame
   that every browser sends during the test is captured. The test checks that neither the secret
   (as text or raw bytes) nor the epoch-0 or rotated epoch-1 key bytes (raw or base64url) appear
   anywhere in it.
4. **Rejoin and key changes don't leak media.** After the host removes someone, the epoch moves to
   1. A participant stuck on the epoch-0 key decodes 0 new frames. The removed user's token request
   is refused (403). A newcomer and a reloading rejoiner both receive epoch 1 and decrypt.

### Manual check
1. Open a meeting in two browsers using the full invite link. The header badge reads
   **End-to-end encrypted**.
2. In a third browser, change one character after `#k=` and join. You'll see blocked or black tiles
   and the "key doesn't match" warning.
3. In DevTools → Network, search all requests and WS frames for the `#k=` value. It isn't there.
