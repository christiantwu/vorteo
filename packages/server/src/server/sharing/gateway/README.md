# Share gateway

The gateway is the only Vorteo process on the public share hostname. It runs the Google sign-in redirect, keeps the browser's cookies and relays session frames between a signed-in person's browser and the daemon. The daemon decides everything about people: it issues the sign-in nonce, verifies Google's ID token, creates the session and admits each channel. See [Sharing](../../../../../../docs/sharing.md#gateway).

Status: `link-protocol.ts` and `gateway-server.ts` are built and unit tested with fakes. Nothing runs them. The process entrypoint, the daemon's end of the link, the Cloudflare Access verifier and serving the interface are not built.

## How it is meant to run

- **Its own account.** Run it under a separate OS account or in a container. The daemon's account can read the owner credential; the gateway's must not.
- **Its own hostname.** One HTTPS origin, such as `https://share.example.com`, that serves nothing else. Session cookies carry the `__Host-` prefix, so they stay on that exact host. Widgets and other untrusted content go on a different hostname.
- **Behind TLS.** The gateway speaks plain HTTP to one trusted front (a tunnel or reverse proxy) that terminates TLS and passes the original `Host` and `Origin` unchanged.
- **One way to the daemon.** It dials the daemon's link endpoint and nothing else.

It is given exactly these, and they are its only secrets:

| Setting                  | Secret | Notes                                                          |
| ------------------------ | ------ | -------------------------------------------------------------- |
| Public origin            | No     | Scheme and host only. Must be HTTPS.                           |
| Google client ID         | No     | The daemon is configured with the same value.                  |
| Google client secret     | Yes    | Sent only to Google's token endpoint.                          |
| Link credential          | Yes    | Sent only in `link.hello`.                                     |
| Cloudflare Access values | No     | Team domain and audience tag, when the extra gate is required. |

It must never be given:

- The daemon password, the owner password or its file, the `local-credential` file or an agent token.
- Read access to the daemon home, the installation state or the sharing store.
- A route to the daemon's owner listener or to the coordinator.
- Any signing key. It signs nothing; the state cookie needs no signature because every value in it is checked by Google or the daemon.

## What the entrypoint must do

`GatewayServer` takes requests and returns responses as plain values, so the entrypoint is a thin adapter:

1. Create a `GatewayLinkClient` with a `connect` function that opens the WebSocket to the daemon's link endpoint, and call `start()`.
2. For each HTTP request, build a `GatewayRequest` and write the `GatewayResponse` back. Send every header in the list, including both `Set-Cookie` entries.
3. Set `clientAddress` from the peer address, or from the forwarding header of the one front it trusts (for Cloudflare, `CF-Connecting-IP`). Never read a forwarding header from an untrusted peer.
4. For each upgrade request, call `handleUpgrade`. On refusal, write the response as plain HTTP and close. On acceptance, complete the WebSocket handshake and call `attach`, or call `abandon` if the handshake fails.
5. Wrap the browser socket as a `BrowserSocket`: text messages as strings, a binary message as `null`. Cap incoming messages at 64 KiB in the WebSocket library as well.
6. Answer any error thrown by `handleRequest` with a bare 500 and log only the error's name. An error can quote a request, and the token request holds the client secret.

Routes: `GET /auth/start` (optionally `?invite=<token>`, the invitation link), `GET /auth/callback`, `POST /auth/sign-out`, and the WebSocket at `/ws`. Everything else is 404. A successful sign-in redirects to `/`, which serves nothing until the interface is served here.

## Daemon-side link endpoint

To be added by the wiring builder. The schemas in `link-protocol.ts` are the contract; `gateway-server.test.ts` has a `FakeDaemon` that answers as specified here.

**Where.** A WebSocket endpoint that carries only this protocol, preferably on its own loopback listener or Unix socket so the gateway account can be denied the owner listener entirely. Do not add it as a `hello.auth` kind on `/ws`: the link is not a session and must not be able to send a session message. The credential travels in the first frame, never in a header or URL. Disable compression. An incoming message limit of 256 KiB is enough; outgoing messages can reach `GATEWAY_LINK_MESSAGE_BYTES_LIMIT`.

**Parsing.** Every incoming message is one JSON text frame parsed with `GatewayToDaemonFrameSchema`. A binary message, invalid JSON, a frame that fails the schema, or any frame other than `link.hello` before the hello closes the connection.

**Frame sequence.**

1. Connection opens. The daemon names it with a fresh random `linkId` of its own. No value from a frame ever becomes the link ID.
2. `link.hello { protocolVersion, credential }` must arrive within 10 seconds. The daemon looks the credential up by hash. Match: reply `link.ready { protocolVersion }`. Anything else: close without a frame.
3. `sign_in.begin { requestId, bucket }`: call `admission.beginSignIn({ linkId, bucket })` and reply `sign_in.begin.result` with `{ status: "issued", nonce, expiresAt }` or `{ status: "busy" }`.
4. `sign_in.complete { requestId, nonce, idToken, inviteToken? }`: call `admission.completeSignIn({ linkId, nonce, idToken, inviteToken })`. On `signed_in` reply with `sessionToken` and `expiresAt` only. Drop `personId`, `principalId`, `signedInAt` and `redeemedInvite`: the gateway never learns who signed in. Every other outcome, a thrown error included, replies `{ status: "refused" }`.
5. `channel.open { requestId, channelId, sessionToken }`: call `admission.resolveSession({ linkId, token })`. When active, and the `channelId` is not already open on this link, create a virtual socket, admit it as `person:<personId>` with no permissions and the session's sign-in time, and reply `channel.open.result { status: "open" }`. Otherwise reply `"refused"`. The reply carries no reason.
6. `channel.data { channelId, data }` from the gateway: deliver `data` to that virtual socket as one text message. The first is the browser's hello; the gateway removes `auth`, and the daemon must ignore any `auth` regardless, because admission was decided in step 5. Ignore data for an unknown channel.
7. Each text frame the session writes goes out as `channel.data`. A frame longer than `CHANNEL_DATA_TO_GATEWAY_LIMIT` closes the channel with reason `limit`. Person sockets carry no binary frame.
8. `channel.close { channelId, reason }` in either direction ends the channel. The daemon sends it with reason `ended` when the session stops being valid, and the gateway then closes the browser socket.
9. `session.end { sessionToken }`: call `admission.endSession(token)` and close every channel opened with that token. No reply.
10. `link.ping`: reply `link.pong`. The gateway pings every 20 seconds and drops a link silent for 50; the daemon should close a link silent for 60.
11. Connection closes for any reason: call `admission.dropLink(linkId)` and close every virtual socket of the link.

**The daemon must also:**

- Close a person's channels at once when they are disabled, their sign-ins are ended, their capabilities become empty or their session expires. `resolveSession` reports no expiry today, so either expose it or resolve again on a timer.
- Cap channels per link and per session, and count refused `channel.open` attempts per link.
- Give the link no session and no principal that can send session messages. It can do nothing beyond these frames.
- Refuse to start the endpoint when no gateway credential exists, and store only the credential's hash.

## Limits the gateway applies

| What                                | Default                                   |
| ----------------------------------- | ----------------------------------------- |
| Sign-in starts per client network   | 10 per minute                             |
| Callbacks per client network        | 20 per minute                             |
| Browser message size                | 64 KiB, text only                         |
| Browser messages per connection     | 240 per 10 seconds                        |
| Bytes waiting for a slow browser    | 16 MiB                                    |
| Open sockets, total and per session | 256 and 8                                 |
| Link request without an answer      | 15 seconds, then the request fails closed |

A client network is the IPv4 address or the IPv6 /64. The daemon receives only a salted hash of it as the sign-in bucket.
