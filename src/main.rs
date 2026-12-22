//! The `nodusvox` command line. It reads the arguments and hands over to the terminal adapter.

mod terminal;

use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use clap::{Args, Parser, Subcommand};
use libp2p::Multiaddr;
use nodus_vox::core::{self, Config, Invite, MAX_NICK_CHARS, ServerChoice, Store, valid_nick};

// Command line arguments. `clap` builds the parser and `--help` from these types.
// (A `//` comment: a `///` one would become the `--help` description.)
#[derive(Parser)]
#[command(version, about = "100% P2P chat for small groups of friends")]
struct Cli {
    /// Without a command, opens the chat with all your saved rooms
    #[command(subcommand)]
    command: Option<Command>,

    #[command(flatten)]
    chat: ChatArgs,

    /// Folder with your identity and channels (default: your user data folder)
    #[arg(long, global = true, env = "NODUSVOX_HOME", value_name = "FOLDER")]
    profile: Option<PathBuf>,
}

// Like a Kotlin `sealed class`: each variant carries its own arguments.
#[derive(Subcommand)]
enum Command {
    /// Create a channel, save it and print its invite code
    Create {
        /// Your local name for the channel
        name: String,
    },
    /// Save a channel from an invite code and open the chat
    Join {
        /// Invite code received from a friend
        invite: Invite,

        /// Your local name for the channel
        #[arg(long)]
        name: Option<String>,
    },
    /// List your channels and their invite codes
    #[command(alias = "rooms")]
    Channels,
    /// Remove a channel from your list
    Leave { name: String },
}

// `global = true`: these are accepted before or after the command.
#[derive(Args)]
struct ChatArgs {
    /// Your nickname (saved; asked on the first run)
    #[arg(long, global = true)]
    nick: Option<String>,

    /// Rendezvous server, ending in /p2p/<PeerId> (overrides the one in the invite)
    #[arg(long, global = true, value_name = "MULTIADDR", value_parser = parse_address)]
    server: Option<Multiaddr>,

    /// Address of a friend to dial directly
    #[arg(long, global = true, value_name = "MULTIADDR", value_parser = parse_address)]
    friend: Option<Multiaddr>,

    /// Disable local network discovery
    #[arg(long, global = true)]
    no_mdns: bool,

    /// Test option: start connections through the server's relay, even when a direct one works
    #[arg(long, global = true)]
    relay_first: bool,

    /// Test option: never upgrade a relayed connection to a direct one
    #[arg(long, global = true)]
    no_hole_punch: bool,

    /// UDP (QUIC) and TCP port to listen on
    #[arg(long, global = true, env = "PORT", default_value_t = 4001)]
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

/// Room names follow the same rules as nicknames.
fn room_name(text: &str) -> Result<String> {
    valid_nick(text)
        .with_context(|| format!("a channel name needs 1 to {MAX_NICK_CHARS} characters"))
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let store = Store::open(cli.profile)?;
    let mut profile = store.load()?;
    let chat = cli.chat;

    let current = match cli.command {
        None => None,
        Some(Command::Create { name }) => {
            let server = chat
                .server
                .map_or(ServerChoice::Same, ServerChoice::Address);
            let (name, invite) = profile.create_room(room_name(&name)?, server)?;
            if invite.server.is_none() {
                println!("No --server given: this channel only works on the local network.\n");
            }
            store.save(&profile)?;
            println!("Channel \"{name}\" saved. Invite code for your friends:\n\n{invite}");
            return Ok(());
        }
        Some(Command::Join { invite, name }) => {
            let name = name.as_deref().map(room_name).transpose()?;
            let name = profile.add_room(name, &invite)?;
            store.save(&profile)?;
            Some(name)
        }
        Some(Command::Channels) => {
            println!("Profile: {}", store.folder().display());
            for room in &profile.rooms {
                println!("\n{}\n{}", room.name, room.invite);
            }
            return Ok(());
        }
        Some(Command::Leave { name }) => {
            if !profile.remove_room(&name) {
                bail!("you have no channel called \"{name}\"");
            }
            store.save(&profile)?;
            println!("Removed \"{name}\".");
            return Ok(());
        }
    };

    if profile.rooms.is_empty() {
        bail!("no channels yet: use `nodusvox create <name>` or `nodusvox join <invite>`");
    }

    let mut keyboard = terminal::keyboard();
    // Asked before going online, so that nobody sees us without a name.
    let nick = match chat.nick.or_else(|| profile.nick.clone()) {
        Some(nick) => nick,
        None => terminal::ask_nick(&mut keyboard).await?,
    };
    let config = Config {
        nick,
        server: chat.server,
        friend: chat.friend,
        mdns: !chat.no_mdns && !chat.relay_first,
        relay_first: chat.relay_first,
        hole_punch: !chat.no_hole_punch,
        port: chat.port,
        join_all: true,
    };
    let node = core::start(config, store, profile)?;
    terminal::run(node, keyboard, current).await
}
