# NodusVox app

The desktop window of NodusVox. Read `../CLAUDE.md` first: goals, architecture, roadmap
and working rules live there (English project, conversations in Portuguese).

This is only an adapter over the `nodus_vox::core` library: networking and rooms belong there.

- `src-tauri/src/lib.rs`: `#[tauri::command]` functions, each one turned into a core `Command`.
- `src-tauri/src/events.rs`: core `Event` → JSON emitted to the window as `node-event`. A small
  `Translator` also derives `serverStatus` and `peerLink` (direct / relayed / none) from the
  network events; servers are recognised by the addresses in the invites. `serverStatus` also
  carries the server's `name` (core `Event::ServerName`), shown next to the status in the sidebar.
- `src/version.tsx`: the app version ("NodusV 0.3.0") at the bottom of the first screen and Settings.
- `src/state.ts`: screen state, built only from those events (plus our own sent messages). Every
  action carries `at` (stamped in `App.tsx`), so the reducer stays pure.
- `src/image.ts`: a pasted, dropped or picked picture is redrawn as WebP (longest side 1920 px, which
  also drops photo metadata); GIFs go as they are. Sent with `send_image` (base64), received as a
  `data:` URL in the `image` event. A channel keeps its last 40 pictures in memory.
- `src/Lines.tsx`: chat lines (grouping, merged join/leave notices, links via the opener plugin, pictures and their full-size viewer);
  `src/colors.ts`: one colour per PeerId, kept at 4.5:1 on `--bg`.
- `src/toasts.tsx` (toasts through a React context), `src/errors.ts` (errors → toasts with a hint),
  `src/menu.tsx` (pop-up menu and confirmation dialog).
- `src/UserBar.tsx` (Mute, Deafen, settings) and `src/Settings.tsx` (microphone, nick, network log).
- `src/microphone.ts`: capture and noise filter; `src/playback.ts`: a friend's voice and its volume.
- `src/Members.tsx`, `src/VoicePanel.tsx`: the sidebar. Colours are the variables in `App.css`; fonts (Inter, Space Grotesk) are bundled with `@fontsource`.
- `src/voice.ts`: the voice channel of a room; `src/rtc.ts`: what it shares with the screen.
- `src/netinfo.ts`: tests our connection (public IPv4, IPv6, easy or hard NAT, via the same STUN
  server on ports 3478 and 53) and sends friends an `n-info` signal with yes/no and the NAT kind,
  never addresses. Shown as a `v6`/`v4` tag next to each name and in Settings > Your connection.
- `src/share.ts`: screen sharing (WebRTC); `src/Video.tsx` shows a friend's screen.
- `src/preview.ts`: while we share, grabs a frame (`ImageCapture`) every 20 s and sends it with
  `send_preview`; friends get `screenPreview` events (`state.previews`, by PeerId) and show it on
  the "LIVE" card in `Chat.tsx`.
- Theme "Grafite" (`App.css`): near-black greys, `--accent` light grey for what you click or
  choose, `--you` lavender for your own avatar and name, `--online`
  green only for live states (online, talking, voice, mic level), red to leave or stop. Most icons
  in `src/icons.tsx` are copied from Lucide (ISC). `colors.ts` keeps names at 4.5:1 on `--bg`, so
  its `BACKGROUND` must follow `--bg`.
- `src/encodeOnce.ts`: the beta share (see "Beta screen sharing" in `../CLAUDE.md`): `FrameEncoder`
  (one per share), `ViewerFeed` (per viewer, picks layers), `FrameDecoder` + `Reassembler` (viewer).
  `share.ts` uses it when the sharer chose the beta and the viewer's `watch` says `beta`.
- `src/Setup.tsx` (first screen), `src/Chat.tsx`, `src/RoomForm.tsx`.
- Users read "meeting point" for the server (nodus-vox-server); code keeps `server`.
  `src/meetingPoints.ts`: the built-in ones (`BUILT_IN`, name + fixed IPv4: update it when the server
  moves) and the user's own, added with "+ Add…" on the Create tab and kept in `localStorage`.
- `src/MeetingPointBar.tsx`: a bar at the top when a channel's meeting point does not answer (an old
  IP in an invite, usually); "Use it" calls `change_server` and the channel's invite code changes.

Check with `npm test` (Vitest; `src/fakes.ts` stands in for WebRTC), `npm run build` and, in `src-tauri`, `cargo clippy --all-targets -- -D warnings`.

## Releases and updates

- `src/Updater.tsx` checks `latest.json` on GitHub Releases (5 s after opening, then every 6 h, never in
  `npm run dev`) and shows a bar with "Update and restart" / "Later". Plugins: `updater`, `process`.
- Updates are signed with the key in the GitHub secrets `TAURI_SIGNING_PRIVATE_KEY` (and
  `..._PASSWORD`); the public half is `plugins.updater.pubkey` in `tauri.conf.json`. Losing the private
  key means installed apps can no longer update: keep a copy outside the PC.
- To publish: raise `version` in `tauri.conf.json`, commit, `git tag v<version>`, push the tag.
  `.github/workflows/release.yml` builds with `tauri.release.conf.json` (adds the updater artifacts,
  so local `npm run tauri build` needs no key) and fails if the tag and the version differ.
