//! The contract between the core and its adapters: what can be asked and what can happen.

use std::fmt;

use libp2p::{Multiaddr, PeerId};

use super::invite::Invite;

/// Adapter → core. Like a Kotlin `sealed class`.
#[derive(Debug)]
pub enum Command {
    Say {
        room: String,
        text: String,
    },
    /// Sends a picture (PNG, JPEG, GIF or WebP, up to `MAX_IMAGE_BYTES`) straight to each friend
    /// in the room we have a direct connection with.
    SendImage {
        room: String,
        bytes: Vec<u8>,
    },
    /// Sends a small picture of the screen we share (up to 256 KiB) the same way, without any
    /// `NotSent` when it does not reach someone.
    SendPreview {
        room: String,
        bytes: Vec<u8>,
    },
    /// Sends app data to one member of a room.
    Signal {
        room: String,
        to: PeerId,
        data: String,
    },
    /// Creates a room, saves it and enters it.
    CreateRoom {
        name: String,
        server: ServerChoice,
    },
    Join {
        invite: Invite,
        name: Option<String>,
    },
    /// The rooms we want to be in. Every other saved room is left, without forgetting it, and
    /// friends see us go.
    SetActive {
        rooms: Vec<String>,
    },
    /// Leaves a room and forgets it.
    Leave {
        room: String,
    },
    /// Moves rooms to another server, for when theirs moved or is gone: their saved invites, and
    /// the codes shared from now on, carry the new address. The room key does not change, so
    /// friends with the old code still meet us there once they move too.
    ChangeServer {
        rooms: Vec<String>,
        server: Multiaddr,
    },
}

/// The server of a new room.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerChoice {
    /// Nothing was said: the one of a room we already have, if any.
    Same,
    /// On purpose without one: only the local network and saved friends.
    NoServer,
    Address(Multiaddr),
}

/// Core → adapter. Rooms are identified by their local name.
#[derive(Debug)]
pub enum Event {
    /// We are now in a room. `new` is true if it was just created or joined, not loaded.
    RoomJoined {
        room: String,
        invite: Invite,
        new: bool,
    },
    RoomLeft {
        room: String,
    },
    FriendJoined {
        room: String,
        friend: Friend,
    },
    FriendLeft {
        room: String,
        friend: Friend,
    },
    Message {
        room: String,
        from: Friend,
        text: String,
    },
    /// A picture a friend sent. `mime` comes from the bytes themselves (`image_type`).
    Image {
        room: String,
        from: Friend,
        mime: &'static str,
        bytes: Vec<u8>,
    },
    /// A small picture of the screen a friend is sharing (`Command::SendPreview`).
    ScreenPreview {
        room: String,
        from: Friend,
        mime: &'static str,
        bytes: Vec<u8>,
    },
    /// App data a member sent to us.
    Signal {
        room: String,
        from: Friend,
        data: String,
    },
    /// What we said could not be delivered.
    NotSent {
        room: String,
        reason: String,
    },

    // The rest is about the network, mostly of interest for diagnostics.
    Listening {
        address: Multiaddr,
    },
    Connected {
        peer: PeerId,
        relayed: bool,
        address: Multiaddr,
    },
    Disconnected {
        peer: PeerId,
        remaining: u32,
    },
    Discovered {
        peer: PeerId,
        via: Discovery,
    },
    Registered {
        room: String,
    },
    RelayReady,
    /// The name a server was started with (`--name`), sent when we first learn it or it changes.
    /// Servers without one never send this: show their address instead.
    ServerName {
        peer: PeerId,
        address: Multiaddr,
        name: String,
    },
    /// We could not connect to a server. Sent once, and again only after it has worked meanwhile.
    /// `rooms` are the ones using it: `Command::ChangeServer` can move them elsewhere.
    ServerUnreachable {
        address: Multiaddr,
        rooms: Vec<String>,
    },
    /// A room's invite changed (`Command::ChangeServer`): share this one from now on.
    InviteChanged {
        room: String,
        invite: Invite,
    },
    /// How the server sees us: our public address.
    PublicAddress {
        address: Multiaddr,
    },
    /// `error` is `None` when the hole punch worked.
    HolePunch {
        peer: PeerId,
        error: Option<String>,
    },
    SlowPing {
        peer: PeerId,
        millis: u128,
    },
    Warning(String),
}

/// How we heard about someone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Discovery {
    LocalNetwork,
    Server,
    Dht,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Friend {
    pub id: PeerId,
    pub nick: String,
}

/// "Nick (short id)": nicknames are chosen freely, the id tells apart two equal ones.
impl fmt::Display for Friend {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({})", self.nick, short_id(&self.id))
    }
}

/// The last 6 characters of the PeerId.
pub fn short_id(peer: &PeerId) -> String {
    let id = peer.to_base58();
    id[id.len().saturating_sub(6)..].to_string()
}
