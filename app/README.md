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

The result is `src-tauri\target\release\NodusVox.exe`; friends need nothing else installed.
Without `--no-bundle` it also builds an installer.

## Notes

- **Share screen** sends your screen (720p30) to everyone online in the room, one upload per viewer.
  Tick "share audio" in the system picker to send the sound too. Double click a video for full
  screen. The connection is direct; finding each side's public address uses Cloudflare's STUN server.
- It uses the same profile as the terminal client (`%APPDATA%\nodusvox`). `NODUSVOX_HOME` picks
  another folder and `PORT` another port, to run two instances on one PC.
- "Server IP" accepts `1.2.3.4`, `1.2.3.4:4001` or a full multiaddr, and replaces the server of
  every room. Leave it empty to use the server in each invite.
- Messages are not saved yet: closing the app clears the history.
