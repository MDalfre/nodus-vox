//! NodusVox: the P2P chat client. The server lives in the nodus-vox-server project.

mod behaviour;
mod client;
mod network;

use anyhow::Result;
use clap::Parser;
use libp2p::{Multiaddr, PeerId};

// Command line arguments. `clap` builds the parser and `--help` from this struct.
// (A `//` comment: a `///` one would become the `--help` description.)
#[derive(Parser)]
#[command(version, about = "100% P2P chat for small groups of friends")]
struct Cli {
    /// Room to join
    room: String,

    /// Address of a friend to dial directly
    #[arg(value_parser = parse_address)]
    friend: Option<Multiaddr>,

    /// Rendezvous server address, ending in /p2p/<PeerId>
    #[arg(long, value_name = "MULTIADDR", value_parser = parse_address)]
    server: Option<Multiaddr>,

    /// Disable local network discovery
    #[arg(long)]
    no_mdns: bool,

    /// Test option: start connections through the server's relay, even when a direct one works
    #[arg(long, requires = "server")]
    relay_first: bool,

    /// Test option: never upgrade a relayed connection to a direct one
    #[arg(long)]
    no_hole_punch: bool,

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

    let options = client::Options {
        room: cli.room,
        friend: cli.friend,
        server: cli.server,
        mdns: !cli.no_mdns && !cli.relay_first,
        relay_first: cli.relay_first,
        hole_punch: !cli.no_hole_punch,
        port: cli.port,
    };
    client::run(options).await
}

/// The last 6 characters of the PeerId, to tell who is who on screen.
fn short_id(peer: &PeerId) -> String {
    let id = peer.to_base58();
    id[id.len().saturating_sub(6)..].to_string()
}
