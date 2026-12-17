# NodusVox

100% P2P voice chat and screen sharing for small groups of friends (up to 10 people).
So far: **P2P text chat** over the local network or by direct address.

## Running

Requires [Rust](https://rustup.rs) (and, on Windows, the Visual Studio C++ build tools).

Create a room. It prints an invite code to send to your friends:

```powershell
cargo run -- create --server <server address>
```

Everyone, including you, joins with that code:

```powershell
cargo run -- join <invite> --nick Ana
```

Only people with the code can read the chat: messages are encrypted with the room key, which the
server never sees. Type a line and press Enter to send. `Ctrl+C` quits.

### The server

`--server` points to a [nodus-vox-server](../nodus-vox-server), an address ending in
`/p2p/<PeerId>`. It introduces the peers to each other; when two of them cannot connect directly, it
relays the (still encrypted) chat while they try to punch a hole through their routers. Without a
server, peers on the same local network still find each other (mDNS).

In Git Bash, addresses starting with `/` are rewritten as file paths: prefix such commands with
`MSYS_NO_PATHCONV=1`. Joining with a code does not need it.

### Testing on a single PC

Give each extra instance its own port with `--port 4002`. `--relay-first` starts through the server
and `--no-hole-punch` stays there.

Windows Firewall may ask for permission on the first run: allow it on private networks.
