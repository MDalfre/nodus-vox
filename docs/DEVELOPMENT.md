# NodusVox: development notes

The terminal client, the server and testing tips. For what NodusVox is, see the
[README](../README.md); for the desktop window, [`app/README.md`](../app/README.md).

This repository holds the core library and terminal client (root) and the desktop window
([`app/`](../app/README.md)). The server lives in its own repository,
[nodus-vox-server](https://github.com/MDalfre/nodus-vox-server).

## Running

Requires [Rust](https://rustup.rs) (and, on Windows, the Visual Studio C++ build tools).

Create a channel. It is saved, and an invite code to send to your friends is printed:

```powershell
cargo run -- create friends --server <server address>
```

A friend joins with that code, only the first time:

```powershell
cargo run -- join <invite> --name friends
```

From then on, just open the app: it joins all your saved channels.

```powershell
cargo run
```

In the chat, `/channel <name>` chooses where you type and `/channels` lists them. `/create <name>`,
`/join <invite> [name]` and `/leave <name>` manage channels without restarting. `cargo run -- channels`
shows the invite codes again.

Only people with the code can read the chat: messages are encrypted with the channel key, which the
server never sees.

Your identity, nickname and channels are saved in `%APPDATA%\nodusvox`. Keep it private.

### The server

`--server` points to a [nodus-vox-server](https://github.com/MDalfre/nodus-vox-server), an address ending in
`/p2p/<PeerId>`. It introduces the peers to each other; when two of them cannot connect directly, it
relays the (still encrypted) chat while they try to punch a hole through their routers. Without a
server, peers on the same local network still find each other (mDNS).

In Git Bash, addresses starting with `/` are rewritten as file paths: prefix such commands with
`MSYS_NO_PATHCONV=1`. Joining with a code does not need it.

### Testing on a single PC

Each extra instance needs its own profile and port: `--profile ../ana --port 4002`. `--relay-first` starts through the server
and `--no-hole-punch` stays there.

Windows Firewall may ask for permission on the first run: allow it on private networks.
