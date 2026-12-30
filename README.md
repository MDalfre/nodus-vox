<div align="center">

<img src="app/src/logo.svg" alt="NodusV logo" width="96" height="96" />

# NodusV

**Voice, screen sharing and chat for small groups of friends, straight from one computer to another.**

No accounts. No company in the middle listening. Just you and your friends.

[![Latest release](https://img.shields.io/github/v/release/MDalfre/nodus-vox?label=download&color=2dd4bf&style=flat-square)](https://github.com/MDalfre/nodus-vox/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows-0f1416?style=flat-square&logo=windows)](https://github.com/MDalfre/nodus-vox/releases/latest)
[![Built with Rust](https://img.shields.io/badge/built%20with-Rust-0f1416?style=flat-square&logo=rust)](https://www.rust-lang.org)
[![Tauri](https://img.shields.io/badge/window-Tauri%202-0f1416?style=flat-square&logo=tauri)](https://tauri.app)
[![libp2p](https://img.shields.io/badge/network-libp2p-0f1416?style=flat-square)](https://libp2p.io)
[![License: MIT](https://img.shields.io/badge/license-MIT-0f1416?style=flat-square)](LICENSE)

[**Download**](https://github.com/MDalfre/nodus-vox/releases/latest) ·
[Website](https://mdalfre.github.io/nodus-vox/) ([português](https://mdalfre.github.io/nodus-vox/pt/)) ·
[How it works](#how-it-works) ·
[Privacy](#privacy) ·
[Roadmap](#roadmap) ·
[Build from source](#build-from-source)

<br />

<img src="docs/images/chat.png" alt="NodusV: a channel with friends online and in voice, a picture in the chat and one of them sharing their screen" width="860" />

</div>

<br />

## Why NodusV?

*Nodus* is Latin for "knot", *vox* for "voice": friends tied together, talking.

|     |     |
| --- | --- |
| 🔗 **Peer to peer** | Your voice and screen go straight to your friends and never pass through a server. Messages do too whenever a direct connection works. |
| 🔒 **Private by default** | Each channel has its own secret key. Only people with the invite can read it, and the meeting point only ever sees scrambled data. |
| 🪪 **No accounts** | No e-mail, no phone number, no sign-up. Your identity is a key that lives on your computer. |
| 🎙️ **Voice that sounds good** | Opus audio with echo cancellation and RNNoise noise suppression, so the keyboard stays out of the call. |
| 🖥️ **Share your screen** | 720p at 30 fps, with its sound if you want. Friends see a small preview of it and choose to watch; the video is only sent once someone clicks **Watch**. It is encoded only once, however many friends watch. |
| 🖼️ **Share pictures** | Paste, drop or pick an image in the chat. It goes straight to each friend, shrunk and without the photo's location data. |
| 🔄 **Updates itself** | New versions show up inside the app: one click to update. |

Made for groups of up to about **10 friends**: a game night, a study group, the family.

## Getting started

1. **Download** `NodusV_x.y.z_x64-setup.exe` from the [latest release](https://github.com/MDalfre/nodus-vox/releases/latest) and run it.

   > Windows may say the app is from an *unknown publisher*: the installer is not code-signed yet.
   > Click **More info**, then **Run anyway**.

2. **Pick a nickname** and **create a channel**. Keep the suggested **meeting point** (`Global SP #1`), add your own, or pick **None** if everyone is on the same network.
3. Click **Invite** to copy the channel's code (it starts with `nv3`) and send it to your friends however you like.
4. Your friends choose **Join with an invite** and paste the code. That's it: next time, everyone just clicks **Enter**.

<table>
  <tr>
    <td width="50%"><img src="docs/images/first-screen.png" alt="The first screen: nickname and Enter" /></td>
    <td width="50%"><img src="docs/images/collapsed-sidebar.png" alt="The sidebar folded to icons, leaving more room for a shared screen" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Your channels open with one click.</sub></td>
    <td align="center"><sub>Fold the sidebar (<kbd>Ctrl</kbd>+<kbd>B</kbd>) to give a shared screen more room.</sub></td>
  </tr>
</table>

## How it works

Most voice apps send everything through their own servers. NodusV connects friends **directly**.
A small helper server, called a **meeting point** in the app, only introduces them to each other,
like a friend who gives you someone's phone number and then leaves the conversation. Each channel
picks its meeting point when it is created, and the invite code carries it to your friends.

```mermaid
flowchart LR
    subgraph friends["Your group"]
        A(("Ana"))
        B(("Bruno"))
        C(("Carol"))
        D(("You"))
    end
    S[["Meeting point<br/>introductions only"]]

    A <==>|voice, screen, chat| B
    A <==> C
    A <==> D
    B <==> C
    B <==> D
    C <==> D

    S -. "who is online?" .- A
    S -.- B
    S -.- C
    S -.- D

    classDef friend fill:#2dd4bf,stroke:#0f1416,color:#06201c,font-weight:bold
    classDef server fill:#212b2f,stroke:#8a9ea3,color:#e6eeee,stroke-dasharray:4 3
    class A,B,C,D friend
    class S server
```

Getting two home computers to talk directly is the hard part, because routers block incoming
connections. NodusV tries several ways, in order, and uses the first one that works:

```mermaid
flowchart TD
    start(["You open NodusV"]) --> lan{"Friend on the<br/>same network?"}
    lan -- yes --> direct["Direct connection"]
    lan -- no --> known{"Seen them before?"}
    known -- yes --> retry["Try their last address"] --> direct
    known -- no --> server["Ask the meeting point<br/>who is in the channel"]
    retry -. fails .-> server
    server --> punch{"Hole punching:<br/>both routers open a door<br/>at the same moment"}
    punch -- works --> direct
    punch -- fails --> relay["Text through the server's relay<br/>(encrypted, small and slow on purpose)"]

    classDef good fill:#2dd4bf,stroke:#0f1416,color:#06201c
    classDef meh fill:#e5b84d,stroke:#0f1416,color:#1a1400
    class direct good
    class relay meh
```

Next to each friend, the app shows how you are connected: **directly**, or **through the relay**
(in yellow), which carries text only. Voice and screens always need a direct connection.

<details>
<summary><b>Under the hood</b></summary>

<br />

| Part | What it uses |
| --- | --- |
| Networking | [rust-libp2p](https://github.com/libp2p/rust-libp2p) over QUIC: mDNS on the local network, a private Kademlia DHT, rendezvous, identify, circuit relay v2 and DCUtR hole punching |
| Channels | A random 32-byte key; its hash is the meeting point. Messages are encrypted with XChaCha20-Poly1305 |
| Voice and screen | WebRTC inside the window (Opus at 48 kbps, H.264 for screens as a fallback), handshake carried over the encrypted channel |
| Screen sharing | WebCodecs: one H.264 encode (on the graphics card when there is one) with 3 temporal layers, sent over WebRTC data channels; a friend on a slow connection gets fewer frames per second, not a blurrier picture |
| Window | [Tauri 2](https://tauri.app) with React and TypeScript |
| Meeting point | [nodus-vox-server](https://github.com/MDalfre/nodus-vox-server): rendezvous, identify and a deliberately tiny relay (1 MiB per circuit) |

</details>

## Privacy

|  | Your friends | Meeting point | Anyone else |
| --- | :---: | :---: | :---: |
| Messages | ✅ | 🔒 encrypted | ❌ |
| Voice and screen | ✅ | ❌ never passes through it | ❌ |
| Channel names | ✅ | ❌ only a hash of the key | ❌ |
| Who is in a channel | ✅ | 🔸 anonymous IDs, no nicknames | ❌ |
| Your IP address | ✅ needed to connect | ✅ needed to introduce you | ❌ |

- The **invite code is the key** to the channel: share it only with the people you want in.
- Your identity, nickname and channels live in `%APPDATA%\nodusvox` on your computer.
- While you share your screen, everyone in that channel gets a small picture of it every 20
  seconds, so they can see what it is before clicking **Watch**.
- You decide which meeting point a channel uses: the built-in one, one you run yourself
  ([nodus-vox-server](https://github.com/MDalfre/nodus-vox-server)), or none at all.
- A public STUN server (Cloudflare) tells your computer its public address so friends can reach
  it. It sees your IP, nothing else.

## Roadmap

- [x] Encrypted P2P text chat with invite codes and saved channels
- [x] Meeting point, relay and hole punching to connect across the internet
- [x] Reconnecting to friends without any server (saved addresses and a private DHT)
- [x] Desktop app
- [x] Screen sharing for 2-3 friends *(being tested across real networks)*
- [x] Voice channels *(being tested across real networks)*
- [x] In-app updates
- [x] Choose a channel's meeting point, or none
- [x] Screen sharing that encodes the screen once for every friend, with its sound
- [ ] Bigger groups: let friends pass the shared screen along (a sharing tree)
- [ ] Route voice through a third friend when two cannot connect directly
- [x] Pictures in the chat
- [ ] Message history that survives a restart
- [ ] Signed installer and clickable `nodusvox://` invite links

## Build from source

You need [Rust](https://rustup.rs), [Node.js](https://nodejs.org) and, on Windows, the Visual Studio
C++ build tools.

```powershell
git clone https://github.com/MDalfre/nodus-vox.git
cd nodus-vox/app
npm install
npm run tauri dev
```

- [`app/README.md`](app/README.md): the desktop window, building the installer.
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md): the terminal client, the server and testing several
  instances on one PC.

## License

[MIT](LICENSE): use it, change it, share it.

<div align="center">
<br />
<sub>Made for friends, by friends. 🪢</sub>
</div>
