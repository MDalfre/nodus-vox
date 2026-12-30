# NodusVox (nickname: NodusV)

Desktop app for **100% P2P** voice chat and screen sharing, for small groups of friends (up to 10
people). "Nodus" (knot/node) + "Vox" (voice), in Latin.

- Crate: `nodus-vox`. Binary: `nodusvox`. Edition 2024.
- The `AGENTS.md` in the parent folder (`C:\Users\marci\Github`) belongs to another project (csdle)
  and does not apply here.

## Language

- **The whole project is in English**: code, identifiers, comments, app messages, docs and commit
  messages.
- **Conversations with the developer are in Portuguese.**

## Working rules

- Run `cargo build` and `cargo clippy` after each change and fix the warnings.
- Say how to test what changed.
- Make a git commit at each finished milestone, with a descriptive message.

## Architecture decisions

### Network and connection

- rust-libp2p for networking, discovery and NAT traversal. Keypair identity, no accounts.
- Prefer QUIC (UDP), which succeeds more often at hole punching.
- Hole punching via AutoNAT + identify + relay (circuit relay v2) + DCUtR. No own TURN server.
- The server is a separate project, `../nodus-vox-server` (rendezvous + relay + identify), so that
  it stays small and free of audio/video dependencies. No workspace: the developer prefers separate
  simple projects. The contract (protocol version, registration TTL, libp2p version) is kept
  compatible by hand.
- There will be a "dumb server" in the cloud (an instance of `nodus-vox-server`, with a
  fixed address) only for bootstrap, rendezvous and hole punching coordination. It **NEVER** relays
  voice or video and stores nothing.
- The app must not depend on the dumb server: clients save the last seen peers and try to reconnect
  to them directly; the invite link may carry friends' addresses as extra entry points; friends with
  an open port/IPv6 can also run the server.
- When hole punching fails between two friends, media goes through a third reachable friend
  (peer-to-peer media relay), not through the server.

### Rooms (called "channels" in everything users read; code and protocol keep `room`)

- A room is a random 32-byte secret key. Its hash is the meeting topic (on rendezvous or the
  Kademlia DHT), and the key can also encrypt the room content.
- Invite code = `nv3` + base58(16-byte seed, flags, optional name, optional server), about 43
  characters: the 32-byte room key is a SHA-256 of the seed, the server is 4 bytes (IPv4 on port
  4001; its PeerId is left out, the client learns it on the first connection) and friends get the
  same room name. Older `nv1`/`nv2` codes (full 32-byte key) are still accepted and rooms made with
  them keep showing them. A plain code, not a URL: a
  `nodusvox://` link only makes sense once an installer registers the scheme (Tauri). Sent once to
  each friend; the app keeps the rooms in a local list and joins them automatically on startup, like
  Discord's server list. Nobody "hosts" the room.
- Room state (name, members, nicknames, text history): each member keeps a local copy and syncs with
  whoever is online. Start with "last write wins" by timestamp; CRDT later if needed.
- Removing someone = generate a new key and redistribute it to the remaining members.

### Sounds (`app/src/sounds.ts`)

- Made with Web Audio, no files. Two rising notes when a friend enters a channel we are in, two short
  quieter ones when a friend starts watching our screen. Not for friends already there when we enter
  (5 s), nor for who comes back within 30 s, nor while deafened. A checkbox in Settings turns them
  off (`nodusvox.sounds`). The capture leaves the app's own sound out, so viewers do not hear them.

### Voice

- Full mesh (everyone sends to everyone). Opus at ~32-48 kbps per stream.
- Planned libs: cpal (capture/playback) + opus, with a jitter buffer.

### Media today: WebRTC in the window (decided to get something usable soon)

- `app/src/share.ts` uses WebView2's WebRTC: capture, H.264, bandwidth control and playback.
- `app/src/voice.ts`: same idea for voice (Opus, 48 kbps, echo cancellation). `microphone.ts` runs
  RNNoise (WebAssembly) over the microphone instead of the browser's noise suppression.
  Open issue: a real user was only heard after Mute + Unmute; a workaround repeats that on connect. Signals start with
  `v-`. Of any two members, the one with the smaller random session makes the offer.
- The core only carries the handshake: `Command::Signal` / `Event::Signal`, encrypted with the room
  key and addressed to one member. Video goes directly between the two, never through the server.
- Opt-in: the sharer announces `live`, and only friends who click Watch get a connection.
- What goes on on our side (`live`, `v-join`, `n-info`) is told to a friend when we see them arrive
  (`FriendJoined`). Not enough alone: a friend who reopens the app quickly, or whose connection drops
  only on their side, never left in our eyes, so there is no arrival; and the message can be lost. So
  whoever sees a friend arrive also sends an `ask` (`app/src/ask.ts`; again after 5 s), answered with
  all of that, and the sharer repeats `live` every 60 s (which also reaches apps up to 0.5.3).
- While sharing, a small picture of the screen (640×360 WebP, every 20 s, first after 1 s) goes to
  everyone in the channel for their "LIVE" card (`app/src/preview.ts`): `Command::SendPreview`,
  the same direct path as chat images (`core/image.rs`, message kind 4, 256 KiB at most, no
  `NotSent`). So friends see what is shared before clicking Watch; the video itself still waits.
- One connection per viewer (the sharer encodes and uploads once **per viewer**), 720p30, up to
  4 Mbps each. Fine for 2-3 viewers. The tree below is still the plan for larger groups.
- The offer/answer carries the addresses found within 3 s; any found later follow as `candidate`
  (`v-candidate`) signals. A failed connection writes both sides' addresses and the attempts to the
  network log (`describeFailure` in `rtc.ts`, read from both descriptions plus the late addresses,
  since the browser forgets failed attempts).
- Each member tests its own connection (`app/src/netinfo.ts`) and tells friends whether it has IPv4,
  IPv6 and an easy or hard NAT (an `n-info` signal, no addresses): the `v6`/`v4` tag by each name.
- A public STUN server (Cloudflare) tells each side its public address; it sees IPs, nothing else.
  No TURN: if a direct connection is impossible, there is no video.
- Since 0.5.2 this usual WebRTC video is only the fallback of the way below.

### Screen sharing: encode once (`app/src/encodeOnce.ts`), the default since 0.5.2

- It was the "beta" share, and is still called `beta` in the signals (older apps know that name).
- Fallback to the usual WebRTC video: for a viewer whose app or window cannot decode it; for a viewer
  connected for 8 s with no picture, or whose decoder keeps failing (sends `watch` with
  `beta: false`); for everyone if our encoder fails (a new share whose `live` says which one it
  `replaces`: who was watching goes on without clicking); and by hand, with "Share screen
  (compatibility mode)" under the arrow beside "Share screen".
- A still screen gives no new frames: the encoder sends the last one again as a key frame when a
  friend needs it, and the viewer shows its last frame again every 0.5 s.
- WebCodecs in the window: the screen is encoded ONCE (H.264, graphics card when there is one,
  software otherwise; on the RTX 5070 it is NVENC) with 3 temporal layers (L1T3: 0 2 1 2 ...).
  Measured on the developer's PC: hardware H.264 with L1T3 works in WebView2.
- The same frames go to every such viewer over a WebRTC data channel (unordered, 300 ms lifetime),
  split into 16 KiB pieces with a 24-byte header (seq, the frame it refers to, layer, key flag).
- Per viewer, the sharer leaves upper layers out as that friend's channel backs up: everyone gets the
  same picture, a slower friend fewer frames per second. Never sends a frame the friend could not
  decode. A viewer decodes in order, always skipping to the newest frame it can show, and asks for a
  key frame (`{"kind":"key"}` on the channel) when it lost a layer 0 frame. Key frames every 4 s
  while the screen changes.
- The encoder starts with the first viewer who can decode it and stops with the last.
- The screen's sound goes as a usual WebRTC audio track on the same connection (Opus per viewer is
  cheap). Nothing aligns it with the video, which takes our own path: expected to be within ~100 ms,
  to be checked between real people.
- Not yet: forwarding by friends (the tree), any bitrate change (3 Mbps target).
  In a star the sharer still uploads one copy per viewer: what it saves is encoding work.

### Screen sharing (target design)

- Encode **ONCE** (hardware encoder, preferably NVENC; the developer has an RTX 5070) and forward the
  same packets. Like an SFU, but distributed among friends.
- Tree distribution: the sharer sends to 2-3 friends with good upload, and they forward to the rest.
  Forwarders are chosen by measuring upload/latency.
- Simulcast (e.g. 720p + 360p): each forwarder picks the layer per friend. Default quality 720p30.
  Some delay is acceptable.
- Aggregate keyframe requests (PLI/FIR) at forwarders, keep a "backup parent" for fast reconnection
  when a forwarder drops, and send the screen audio through the same tree with RTP timestamps to keep
  it in sync.
- Media path chosen for now: WebCodecs + data channels in the window (the one above), so that the
  browser's hardware encoder is used and nothing moves to Rust. str0m or RTP over libp2p QUIC stay
  options if the window proves too limited.

### Interface

- Tauri (Rust backend + web frontend), at the end of the roadmap.

## Roadmap

- [x] 1. P2P text chat (LAN + direct address)
- [ ] 2. Server (relay + rendezvous + identify) + hole punching (AutoNAT + DCUtR), to connect
      over the internet without opening router ports ← **in progress**
  - [x] 2.1 Server + rendezvous (clients find each other through the server)
  - [x] 2.2 Circuit relay v2 (fallback through the server)
  - [ ] 2.3 Hole punching with DCUtR: implemented, **pending a test between two real networks** (needs
        clients behind two different routers)
        Server "Global SP #1" on AWS Lightsail, `18.230.248.94` (see `../nodus-vox-server/CLAUDE.md`);
        relay over the internet works.
  - [ ] 2.4 AutoNAT (postponed: needed only to choose media forwarders)
- [x] 3. Rooms via invite code, saved room list, known-peer cache and Kademlia DHT as plan B
  - [x] 3.1 Secret key, invite code, encrypted messages and nicknames
  - [x] 3.2 Saved room list, persisted identity and nickname, several rooms at once
  - [x] 3.3 Known-peer cache: reconnects to friends without any server
  - [x] 3.4 Private Kademlia DHT (`/nodusvox/kad/1.0.0`), not the public IPFS one: joining that would
        publish the users' IPs to strangers
- [ ] 3.5 A first UI (moved ahead of voice to have something to show friends)
  - [x] 3.5.1 Core split from the terminal (commands in, events out)
  - [x] 3.5.2 Simple Tauri window in `app/`, depending on this library
- [ ] 6a. First screen sharing for 2-3 friends over WebRTC, moved ahead of voice (the group wants to
      try it): works between windows on one PC, **pending a test between two real networks**
- [ ] 4-5. Voice for the group over WebRTC (mesh, one channel per room): works between windows on one
      PC, **pending a test between real people** (echo, quality, networks). cpal + opus in Rust only
      if the browser audio proves insufficient
- [ ] 6. Screen sharing: capture + single encode (NVENC) + forwarding tree + simulcast
  - [ ] 6b. "Encode once" share, the default since 0.5.2, star only (no tree; sound as a WebRTC track): works between windows on one PC
        (one encoder feeding two viewers, plus a viewer without WebCodecs falling back to the usual
        video), **pending a test between real people**. Next: forwarding by friends
- [ ] 7. Tauri interface: polish, installer and clickable `nodusvox://` links

## Code status

The crate is a library (`src/lib.rs`, `src/core/`) with thin adapters on top. The core never prints
or reads the keyboard: adapters send `Command`s and receive `Event`s over channels (`core/api.rs`).
No ports/traits: the two enums are the contract. `core/mod.rs` lists all an adapter can see.

- `src/main.rs`: command line (`clap`). `src/terminal.rs`: terminal adapter.
- `core/node.rs`: the running node, a background task (`tokio::select!`: commands, swarm events,
  rendezvous timer). `core::start` returns the channel ends.
- `core/room.rs`: state of a room we are in.
- `core/invite.rs`: invite code (key + server) and room topic (`nodusvox/room/<sha256 of the key>`).
- `core/message.rs`: messages (hello, text, signal or image, with the sender's nickname),
  XChaCha20-Poly1305.
- `core/image.rs`: chat images and screen previews over their own request-response protocol (`/nodusvox/image/1`),
  sent straight to each friend in the room, never on gossipsub (64 KiB per message) nor through the
  server's relay (1 MiB per circuit): a friend reached only through the relay, or while both kinds of
  connection exist after a hole punch, is skipped with `Event::NotSent`. The request carries the
  room topic plus the image sealed with the room key; the receiver refuses it on a relayed
  connection. The type comes from the first bytes (PNG, JPEG, GIF, WebP; never SVG), 5 MiB at most,
  60 s timeout. Apps without the protocol fail to negotiate it ("their app is too old").
- `core/store.rs`: profile folder (`%APPDATA%\nodusvox`, or `--profile` / `NODUSVOX_HOME`) with
  `identity.key` and `profile.json` (nick, rooms with their invite codes: secrets).
- Finding friends, in order of independence: mDNS (LAN), cached addresses, private DHT (needs one
  connected friend), rendezvous server.
- `core/behaviour.rs`: `ClientBehaviour` struct.
- `core/network.rs`: protocol configuration and swarm setup.
- The content published on gossipsub is `24-byte random nonce + encrypted message`. The message id
  is the hash of that content; the random nonce keeps two identical "hi" from being dropped. The
  server and relay only ever see the topic hash and ciphertext.
- A saved room is either active (subscribed, visible to friends, receiving) or only in the list.
  `Config.join_all` (terminal: true) enters all of them; the window sends `Command::SetActive` so
  that we are only in the room being looked at, plus any with voice, a shared or a watched screen.
  Messages sent to a room we are not in are not received.
- Nicknames are self-declared and travel inside each encrypted message; shown as `nick (short id)`.
- A friend shows up in a room (`FriendJoined`) with their first message, normally the hello sent
  when each side sees the other subscribe. Both hellos go at the same moment; when both were lost,
  nobody saw anybody (nor their LIVE screen) until a restart. So for 2 minutes after anyone arrives
  (`HELLO_REPEAT_FOR`), the hello is repeated on each 15 s tick; never forever, which would eat the
  relay circuit's 1 MiB.
- gossipsub tells a peer our rooms only once, on the first connection. If that is lost (several
  addresses dialed at once, relayed connection replaced), that peer never sends us anything and we
  do not see them, however many hellos we send. `announce_rooms` repeats it: when a connection to a
  friend is added or closed while another remains, and on ticks for connected friends we do not see
  in a room (every second for 15 s, each tick for 2 minutes, then every 2 minutes). The friend
  answers with a hello, even in older apps. Whoever sees a friend for the first time also says hello
  at once.
- A friend who closes and reopens the app comes back while we still hold their old connection (QUIC
  takes about 10 s to give up on it), and gossipsub shares one send queue between both: part of what
  we send is lost. `drop_dead_links` closes the old one when a friend we thought connected dials us
  again (apps only dial who they are not connected to). Measured on one PC, reopening every few
  seconds: 6 of 35 entries took 7-12 s to show someone before, 0 of 54 after.
- One identity per profile: two instances on the same PC need different `--profile` and `--port`.
- A server started with `--name` sends it in identify's agent version
  (`nodus-vox-server/0.1.0; name=Global SP #1`); `network::server_name` reads it (cleaned, up to 32
  characters) and the core emits `Event::ServerName`. Servers without a name are shown by IP.
- A server that fails to connect becomes `Event::ServerUnreachable` (once, again only after it worked
  meanwhile) with the rooms using it. `Command::ChangeServer` moves rooms to another server: their
  saved invites are rewritten (`Event::InviteChanged`), the key stays, and a server no room uses is no
  longer dialed. The window shows a bar to pick a meeting point; the terminal has `/move <ip>`.
- Rendezvous registrations last 60 s and are renewed every 15 s. A client that just closed may
  still be listed for up to 60 s.
- Server relay limits: 1 h and 1 MiB per circuit (the libp2p default is 2 min / 128 KiB). Small on
  purpose, so media cannot go through the server. A closed circuit is redialed on the next tick.
- Dials to remembered addresses and to those the server lists run side by side (`dial_found`). They
  used to exclude each other: the remembered ones start first on every tick and take 10 s to fail, so
  the server's list was never used and the room stayed empty until the user changed channels.
- Clients dial direct and relayed addresses at once. After a hole punch, the relayed connection is
  closed only once the direct one is 5 s old: closing right away left one side with no connection,
  and gossipsub forgot the peer.
- DCUtR only punches towards the candidates each side offers. libp2p skips a candidate we already
  claimed as external (we claim what the server sees, to publish it on rendezvous), and swaps the
  router's port for our local one when they differ. So up to 0.5.2 a friend whose router kept the
  port offered nothing and the other side failed with "Protocol error" (an empty address list); the
  others offered a wrong port. `offer_for_hole_punching` now hands DCUtR the address the server sees.
  **Both friends need the fix**: the one who was dialed through the relay sends their list first.
  Test: `a_relayed_connection_becomes_direct`. The Network log shows "The server sees you as ..." and, on a
  failed punch, "our addresses at the time".
- Test flags: `--relay-first` (start through the relay) and `--no-hole-punch` (stay on it). On one
  PC, DCUtR works over 127.0.0.1, which checks the protocol but not real NAT traversal.

## Commands

```powershell
cargo build
```

```powershell
cargo clippy --all-targets -- -D warnings
```

```powershell
cargo run -- create <name> [--server <multiaddr>]
```

```powershell
cargo run -- join <invite> [--name <name>] [--nick <nick>]
```

```powershell
cargo run
```

Also: `rooms`, `leave <name>`; flags `--profile`, `--friend`, `--no-mdns`, `--relay-first`,
`--no-hole-punch`, `--port`.

```powershell
cargo test
```

```powershell
# in ../nodus-vox-server
cargo run
```

Default port is 4001; change it with the `PORT` environment variable.

## Desktop window

The app shows itself as **NodusV** (logo in `app/src/logo.svg`, icons made with `tauri icon`).

`app/` (Tauri + React) is the adapter friends use. It is its own Cargo project (no workspace). Changing `Command` or `Event` here
means updating it too (`src-tauri/src/events.rs`). The window calls the server a **meeting point**
and offers a list (built-in `Global SP #1`, the user's own, None, "+ Add…"); each is just an IP
(`core::parse_server`): the PeerId is learned on the first connection.

## Project page

`site/`: plain HTML and CSS, no build step, published by `.github/workflows/pages.yml` to
https://mdalfre.github.io/nodus-vox/ on each push to `main` that changes it. English at the root,
Brazilian Portuguese in `site/pt/`: **any change of text goes in both pages**. `site/assets/` is shared;
the texts of the interactive knot are in the `data-` attributes of each page. The page makes claims
about privacy and what works without a direct connection: keep them true when the app changes.
