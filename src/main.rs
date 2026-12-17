//! NodusVox: the P2P chat client. The server lives in the nodus-vox-server project.

mod behaviour;
mod client;
mod invite;
mod message;
mod network;

use anyhow::Result;
use clap::{Args, Parser, Subcommand};
use libp2p::{Multiaddr, PeerId};

use crate::invite::Invite;

// Command line arguments. `clap` builds the parser and `--help` from these types.
// (A `//` comment: a `///` one would become the `--help` description.)
#[derive(Parser)]
#[command(version, about = "100% P2P chat for small groups of friends")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

// Like a Kotlin `sealed class`: each variant carries its own arguments.
#[derive(Subcommand)]
enum Command {
    /// Create a room and print its invite code
    Create {
        /// Rendezvous server the invite points to, ending in /p2p/<PeerId>
        #[arg(long, value_name = "MULTIADDR", value_parser = parse_address)]
        server: Option<Multiaddr>,
    },
    /// Join a room using an invite code
    Join(JoinArgs),
}

#[derive(Args)]
struct JoinArgs {
    /// Invite code received from a friend
    invite: Invite,

    /// Your nickname (asked if omitted)
    #[arg(long)]
    nick: Option<String>,

    /// Use this server instead of the one in the invite
    #[arg(long, value_name = "MULTIADDR", value_parser = parse_address)]
    server: Option<Multiaddr>,

    /// Address of a friend to dial directly
    #[arg(long, value_name = "MULTIADDR", value_parser = parse_address)]
    friend: Option<Multiaddr>,

    /// Disable local network discovery
    #[arg(long)]
    no_mdns: bool,

    /// Test option: start connections through the server's relay, even when a direct one works
    #[arg(long)]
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
    match Cli::parse().command {
        Command::Create { server } => {
            let invite = Invite::generate(server)?;
            println!("Room created. Send this invite code to your friends:\n\n{invite}\n");
            println!("Join it yourself with:\n\nnodusvox join {invite}");
            Ok(())
        }
        Command::Join(args) => {
            let options = client::Options {
                server: args.server.or_else(|| args.invite.server.clone()),
                invite: args.invite,
                nick: args.nick,
                friend: args.friend,
                mdns: !args.no_mdns && !args.relay_first,
                relay_first: args.relay_first,
                hole_punch: !args.no_hole_punch,
                port: args.port,
            };
            client::run(options).await
        }
    }
}

/// The last 6 characters of the PeerId, to tell who is who on screen.
fn short_id(peer: &PeerId) -> String {
    let id = peer.to_base58();
    id[id.len().saturating_sub(6)..].to_string()
}
