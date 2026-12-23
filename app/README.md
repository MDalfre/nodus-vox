# NodusVox app

The desktop window of [NodusVox](..): peer-to-peer chat for small groups of friends.
Tauri (Rust) + React + TypeScript. It depends on the `nodus-vox` library at the root of this repository.
Run the commands below from this `app` folder.

## Develop

Needs Rust, Node.js and, on Windows, WebView2 (part of Windows 11).

```powershell
npm install
npm run tauri dev
```

## Build the executable to share

```powershell
npm run tauri build -- --no-bundle
```

The result is `src-tauri\target\release\NodusV.exe`; friends need nothing else installed.
Without `--no-bundle` it also builds an installer.

## Notes

- You are only "in" the channel you have open (plus the one with your voice or screen sharing):
  friends in other channels do not see you online there, and you do not receive what they say.
- **Join voice** enters the voice channel of the channel: everyone in it hears each other (direct
  connections). Pick the microphone in Settings (the gear at the bottom left); click or right click a
  friend in voice to change their volume (0-200%, only for you). Mute and Deafen sit next to the
  gear. Use headphones for the best result.
- **Share screen** tells the channel you are live; whoever clicks **Watch** receives your screen
  (720p30), one upload per viewer.
  Tick "share audio" in the system picker to send the sound too. Double click a video for full
  screen. The connection is direct; finding each side's public address uses Cloudflare's STUN server.
- The arrow beside **Share screen** offers **Share screen (beta)**: the screen is encoded once
  (WebCodecs, H.264 with 3 temporal layers) and the same frames go to every viewer over a data
  channel, with the sound as a usual WebRTC track. A yellow BETA tag marks it. Friends on an older
  version see the usual video. See `src/encodeOnce.ts`.
- It uses the same profile as the terminal client (`%APPDATA%\nodusvox`). `NODUSVOX_HOME` picks
  another folder and `PORT` another port, to run two instances on one PC.
- The **meeting point** (the server, picked when creating a channel and carried inside the invite)
  is one of the built-in ones (`Global SP #1`), one the user added ("+ Add…", an IPv4 address,
  port 4001), or None (only friends on the same network or at saved addresses). If a meeting point
  stops answering, a bar offers to move those channels to another one (their invite codes change).
  "Did the meeting point's address change?" on the first screen replaces it for every channel.
- Messages are not saved yet: closing the app clears the history.
