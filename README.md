# NodusVox

100% P2P voice chat and screen sharing for small groups of friends (up to 10 people).
So far: **P2P text chat** over the local network or by direct address.

## Running

Requires [Rust](https://rustup.rs) (and, on Windows, the Visual Studio C++ build tools).

```powershell
cargo run -- friends
```

Peers on the same local network find each other automatically (mDNS). To connect by direct address:

```powershell
cargo run -- friends /ip4/192.168.0.10/udp/4001/quic-v1
```

To run two instances on the same PC, use another port for the second one:

```powershell
$env:PORT="4002"; cargo run -- friends
```

Type a line and press Enter to send. `Ctrl+C` quits.

Windows Firewall may ask for permission on the first run: allow it on private networks.
