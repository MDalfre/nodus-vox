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
- It uses the same profile as the terminal client (`%APPDATA%\nodusvox`). `NODUSVOX_HOME` picks
  another folder and `PORT` another port, to run two instances on one PC.
- "Server IP" (asked when creating a channel, and carried inside the invite) accepts `1.2.3.4`, `1.2.3.4:4001` or a full multiaddr. If the address changes,
  type the new one under "Did the server address change?" on the first screen: it replaces the
  server of every channel.
- Messages are not saved yet: closing the app clears the history.
