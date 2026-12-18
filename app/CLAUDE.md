# NodusVox app

The desktop window of NodusVox. Read `../CLAUDE.md` first: goals, architecture, roadmap
and working rules live there (English project, conversations in Portuguese).

This is only an adapter over the `nodus_vox::core` library: networking and rooms belong there.

- `src-tauri/src/lib.rs`: `#[tauri::command]` functions, each one turned into a core `Command`.
- `src-tauri/src/events.rs`: core `Event` → JSON emitted to the window as `node-event`.
- `src/state.ts`: screen state, built only from those events (plus our own sent messages).
- `src/microphone.ts`: capture and noise filter; `src/playback.ts`: a friend's voice and its volume.
- `src/Members.tsx`, `src/VoicePanel.tsx`: the sidebar. Colours are the variables in `App.css`; fonts (Inter, Space Grotesk) are bundled with `@fontsource`.
- `src/voice.ts`: the voice channel of a room; `src/rtc.ts`: what it shares with the screen.
- `src/share.ts`: screen sharing (WebRTC); `src/Video.tsx` shows a friend's screen.
- `src/Setup.tsx` (first screen), `src/Chat.tsx`, `src/RoomForm.tsx`.

Check with `npm run build` and, in `src-tauri`, `cargo clippy --all-targets -- -D warnings`.
