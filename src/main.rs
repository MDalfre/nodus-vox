//! NodusVox: P2P chat. The same binary runs as a client or as a rendezvous server.

mod behaviour;
mod client;
mod identity;
mod network;
mod server;

use std::path::PathBuf;

use anyhow::Result;
use clap::Parser;
use libp2p::{Multiaddr, PeerId};

// Command line arguments. `clap` builds the parser and `--help` from this struct.
// (A `//` comment: a `///` one would become the `--help` description.)
#[derive(Parser)]
#[command(version, about = "100% P2P chat for small groups of friends")]
struct Cli {
    /// Room to join
    #[arg(required_unless_present = "server_mode")]
    room: Option<String>,

    /// Address of a friend to dial directly
    #[arg(value_parser = parse_address)]
    friend: Option<Multiaddr>,

    /// Run as a rendezvous server instead of a chat client
    #[arg(long, conflicts_with_all = ["room", "friend", "server", "no_mdns", "relay_only"])]
    server_mode: bool,

    /// Rendezvous server address, ending in /p2p/<PeerId>
    #[arg(long, value_name = "MULTIADDR", value_parser = parse_address)]
    server: Option<Multiaddr>,

    /// Disable local network discovery
    #[arg(long)]
    no_mdns: bool,

    /// Test option: only connect to peers through the server's relay
    #[arg(long, requires = "server")]
    relay_only: bool,

    /// Where the server keeps its identity (server mode only)
    #[arg(long, default_value = "server.key")]
    key_file: PathBuf,

    /// UDP (QUIC) and TCP port to listen on
    #[arg(long, env = "PORT", default_value_t = 4001)]
    port: u16,
}

/// Parses a multiaddr, explaining the most common way it gets broken on Windows.
fn parse_address(text: &str) -> Result<Multiaddr, String> {
    text.parse().map_err(|error| {
        // Git Bash mistakes "/ip4/..." for a file path and turns it into "C:/.../ip4/...".
        if !text.starts_with('/') && text.contains("/ip4/") {
            "Git Bash rewrote the address as a file path. \
             Put MSYS_NO_PATHCONV=1 before the command, or use PowerShell."
                .to_string()
        } else {
            format!("{error}")
        }
    })
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();

    match cli.room {
        Some(room) => {
            let options = client::Options {
                room,
                friend: cli.friend,
                server: cli.server,
                mdns: !cli.no_mdns && !cli.relay_only,
                relay_only: cli.relay_only,
                port: cli.port,
            };
            client::run(options).await
        }
        // clap guarantees that no room means `--server-mode`.
        None => server::run(cli.port, &cli.key_file).await,
    }
}

/// The last 6 characters of the PeerId, to tell who is who on screen.
fn short_id(peer: &PeerId) -> String {
    let id = peer.to_base58();
    id[id.len().saturating_sub(6)..].to_string()
}
