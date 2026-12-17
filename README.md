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

### Through a rendezvous server

Start the server, from the separate `nodus-vox-server` project (it prints addresses ending in
`/p2p/<PeerId>`):

```powershell
cargo run
```

Then point each client at it:

```powershell
$env:PORT="4002"; cargo run -- friends --server /ip4/127.0.0.1/udp/4001/quic-v1/p2p/<PeerId>
```

In Git Bash, addresses starting with `/` are rewritten as file paths. Prefix the command with
`MSYS_NO_PATHCONV=1`:

```bash
MSYS_NO_PATHCONV=1 cargo run -- friends --port 4002 --server /ip4/127.0.0.1/udp/4001/quic-v1/p2p/<PeerId>
```

When two peers cannot connect directly, the server relays the chat between them (up to 1 MiB per
connection; never voice or video) while they try to punch a hole through their routers (DCUtR). If
that works, they talk directly and the relayed connection is closed.

To watch this on a single PC, add `--relay-first`: the log shows `(relayed)`, then
`Hole punch ... succeeded`. With `--no-hole-punch` as well, they stay on the relay.

Type a line and press Enter to send. `Ctrl+C` quits.

Windows Firewall may ask for permission on the first run: allow it on private networks.
