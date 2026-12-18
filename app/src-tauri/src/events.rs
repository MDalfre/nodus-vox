//! Turns core events into what the window receives, as JSON with a `type` field.

use nodus_vox::core::{Discovery, Event, short_id};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum UiEvent {
    RoomJoined {
        room: String,
        invite: String,
        new: bool,
    },
    RoomLeft {
        room: String,
    },
    FriendJoined {
        room: String,
        id: String,
        name: String,
    },
    FriendLeft {
        room: String,
        id: String,
        name: String,
    },
    Message {
        room: String,
        name: String,
        text: String,
    },
    NotSent {
        room: String,
        reason: String,
    },
    Signal {
        room: String,
        id: String,
        name: String,
        data: String,
    },
    /// A line for the network log.
    Log {
        text: String,
    },
}

impl From<Event> for UiEvent {
    fn from(event: Event) -> Self {
        let log = |text: String| UiEvent::Log { text };
        match event {
            Event::RoomJoined { room, invite, new } => UiEvent::RoomJoined {
                room,
                invite: invite.to_string(),
                new,
            },
            Event::RoomLeft { room } => UiEvent::RoomLeft { room },
            Event::FriendJoined { room, friend } => UiEvent::FriendJoined {
                room,
                id: friend.id.to_string(),
                name: friend.to_string(),
            },
            Event::FriendLeft { room, friend } => UiEvent::FriendLeft {
                room,
                id: friend.id.to_string(),
                name: friend.to_string(),
            },
            Event::Message { room, from, text } => UiEvent::Message {
                room,
                name: from.to_string(),
                text,
            },
            Event::Signal { room, from, data } => UiEvent::Signal {
                room,
                id: from.id.to_string(),
                name: from.to_string(),
                data,
            },
            Event::NotSent { room, reason } => UiEvent::NotSent { room, reason },
            Event::Listening { address } => log(format!("Listening on {address}")),
            Event::Connected {
                peer,
                relayed,
                address,
            } => {
                let kind = if relayed { "relayed" } else { "direct" };
                log(format!(
                    "Connected to {} ({kind}) via {address}",
                    short_id(&peer)
                ))
            }
            Event::Disconnected { peer, remaining } => log(format!(
                "Connection closed with {} ({remaining} left)",
                short_id(&peer)
            )),
            Event::Discovered { peer, via } => {
                let via = match via {
                    Discovery::LocalNetwork => "local network",
                    Discovery::Server => "server",
                    Discovery::Dht => "friends (DHT)",
                };
                log(format!("Found {} through the {via}", short_id(&peer)))
            }
            Event::Registered { room } => log(format!("Registered on the server: {room}")),
            Event::PublicAddress { address } => log(format!("The server sees you as {address}")),
            Event::RelayReady => log("Reachable through the server's relay".to_string()),
            Event::HolePunch { peer, error: None } => {
                log(format!("Hole punch with {} succeeded", short_id(&peer)))
            }
            Event::HolePunch {
                peer,
                error: Some(error),
            } => log(format!(
                "Hole punch with {} failed: {error}",
                short_id(&peer)
            )),
            Event::SlowPing { peer, millis } => {
                log(format!("High ping with {}: {millis} ms", short_id(&peer)))
            }
            Event::Warning(warning) => log(format!("Warning: {warning}")),
        }
    }
}
