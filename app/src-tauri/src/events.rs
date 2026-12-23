//! Turns core events into what the window receives, as JSON with a `type` field.
//!
//! Most network events only become lines of the log, but two summaries are kept here for the
//! window: how we reach the server (`ServerStatus`) and how we reach each friend (`PeerLink`).

use std::collections::{HashMap, HashSet};

use base64::{Engine, prelude::BASE64_STANDARD};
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
        id: String,
        name: String,
        text: String,
    },
    /// A friend's picture, ready for an `<img>`: `data:<mime>;base64,...`.
    Image {
        room: String,
        id: String,
        name: String,
        url: String,
    },
    /// A small picture of the screen a friend shares, as a `data:` URL, for the "live" card.
    ScreenPreview {
        room: String,
        id: String,
        url: String,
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
    /// Sent when either changes. `name` is what the server calls itself (`--name`), if it has one.
    ServerStatus {
        status: ServerStatus,
        name: Option<String>,
    },
    /// A meeting point that does not answer, by its IP, and the channels that use it.
    ServerUnreachable {
        ip: String,
        rooms: Vec<String>,
    },
    /// A channel moved to another meeting point: its invite code is new.
    InviteChanged {
        room: String,
        invite: String,
    },
    /// How we reach a friend now; sent when it changes. `id` is the same as in `FriendJoined`.
    PeerLink {
        id: String,
        kind: LinkKind,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ServerStatus {
    /// No room has a server: only the local network and saved addresses.
    None,
    /// There is a server, but we have not reached it yet.
    Connecting,
    Online,
    /// Online, and friends can also reach us through its relay.
    Relay,
    /// We were connected and lost it.
    Offline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkKind {
    Direct,
    Relayed,
    None,
}

/// Remembers what the summaries need. Like a small state machine fed one event at a time.
#[derive(Default)]
pub struct Translator {
    /// Server addresses as text, without their `/p2p/<id>` part.
    servers: HashSet<String>,
    /// PeerIds (as text) of the servers we connected to.
    server_peers: HashSet<String>,
    connected_servers: HashSet<String>,
    relay_ready: bool,
    was_online: bool,
    /// Server names by PeerId (as text), for the servers that have one.
    names: HashMap<String, String>,
    /// What the window was last told.
    status: Option<(ServerStatus, Option<String>)>,
    links: HashMap<String, LinkKind>,
}

/// "/ip4/1.2.3.4/udp/4001/quic-v1/p2p/12D3..." → "/ip4/1.2.3.4/udp/4001/quic-v1".
fn without_peer(address: &str) -> &str {
    address.find("/p2p/").map_or(address, |end| &address[..end])
}

/// "/ip4/1.2.3.4/udp/4001/quic-v1" to "1.2.3.4": what users type and see for a meeting point.
fn host_of(address: &str) -> &str {
    address.split('/').nth(2).unwrap_or(address)
}

impl Translator {
    /// `server` is the one that overrides every room's, if any.
    pub fn new(server: Option<String>) -> Self {
        let mut translator = Self::default();
        translator
            .servers
            .extend(server.as_deref().map(without_peer).map(str::to_string));
        translator
    }

    /// The first event to send: before any room is joined we only know about the override.
    pub fn start(&mut self) -> Vec<UiEvent> {
        self.status_change().into_iter().collect()
    }

    pub fn translate(&mut self, event: Event) -> Vec<UiEvent> {
        let mut out = Vec::new();
        match &event {
            Event::RoomJoined { invite, .. } | Event::InviteChanged { invite, .. } => {
                if let Some(server) = &invite.server {
                    self.servers
                        .insert(without_peer(&server.to_string()).to_string());
                }
            }
            Event::Connected {
                peer,
                relayed,
                address,
            } => {
                let peer = peer.to_string();
                let address = address.to_string();
                let is_server = !relayed && self.is_server_address(&address);
                if is_server || self.server_peers.contains(&peer) {
                    self.server_peers.insert(peer.clone());
                    self.connected_servers.insert(peer);
                } else {
                    let kind = if *relayed {
                        LinkKind::Relayed
                    } else {
                        LinkKind::Direct
                    };
                    // A direct connection is the one that matters while both are open.
                    if self.links.get(&peer) != Some(&LinkKind::Direct) {
                        out.extend(self.link(peer, kind));
                    }
                }
            }
            Event::Disconnected { peer, remaining } => {
                let peer = peer.to_string();
                if *remaining == 0 {
                    if self.server_peers.contains(&peer) {
                        self.connected_servers.remove(&peer);
                        if self.connected_servers.is_empty() {
                            self.relay_ready = false;
                        }
                    } else {
                        out.extend(self.link(peer, LinkKind::None));
                    }
                }
                // With some left, we cannot tell which one closed: after a hole punch it is the
                // relayed one, so the kind we have stays right.
            }
            Event::HolePunch { peer, error: None } => {
                out.extend(self.link(peer.to_string(), LinkKind::Direct));
            }
            Event::RelayReady => self.relay_ready = true,
            Event::ServerName { peer, name, .. } => {
                self.server_peers.insert(peer.to_string());
                self.names.insert(peer.to_string(), name.clone());
            }
            _ => {}
        }
        out.push(convert(event));
        out.extend(self.status_change());
        out
    }

    fn is_server_address(&self, address: &str) -> bool {
        let address = without_peer(address);
        self.servers.iter().any(|server| server == address)
    }

    fn link(&mut self, peer: String, kind: LinkKind) -> Option<UiEvent> {
        let old = self.links.insert(peer.clone(), kind);
        (old != Some(kind)).then_some(UiEvent::PeerLink { id: peer, kind })
    }

    fn status_change(&mut self) -> Option<UiEvent> {
        let status = if !self.connected_servers.is_empty() {
            self.was_online = true;
            if self.relay_ready {
                ServerStatus::Relay
            } else {
                ServerStatus::Online
            }
        } else if self.servers.is_empty() {
            ServerStatus::None
        } else if self.was_online {
            ServerStatus::Offline
        } else {
            ServerStatus::Connecting
        };
        let name = self.server_name();
        let shown = Some((status, name.clone()));
        if self.status == shown {
            return None;
        }
        self.status = shown;
        Some(UiEvent::ServerStatus { status, name })
    }

    /// The name of a server we are connected to; if none is, of one we knew (to say which was lost).
    /// With several, the smallest PeerId wins, so the name does not jump around.
    fn server_name(&self) -> Option<String> {
        let connected = self
            .connected_servers
            .iter()
            .filter_map(|peer| self.names.get(peer).map(|name| (peer, name)));
        connected
            .min()
            .or_else(|| self.names.iter().min())
            .map(|(_, name)| name.clone())
    }
}

/// The plain conversion: each core event becomes one window event.
fn convert(event: Event) -> UiEvent {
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
            id: from.id.to_string(),
            name: from.to_string(),
            text,
        },
        Event::Signal { room, from, data } => UiEvent::Signal {
            room,
            id: from.id.to_string(),
            name: from.to_string(),
            data,
        },
        Event::Image {
            room,
            from,
            mime,
            bytes,
        } => UiEvent::Image {
            room,
            id: from.id.to_string(),
            name: from.to_string(),
            url: format!("data:{mime};base64,{}", BASE64_STANDARD.encode(bytes)),
        },
        Event::ScreenPreview {
            room,
            from,
            mime,
            bytes,
        } => UiEvent::ScreenPreview {
            room,
            id: from.id.to_string(),
            url: format!("data:{mime};base64,{}", BASE64_STANDARD.encode(bytes)),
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
        Event::ServerName { address, name, .. } => {
            log(format!("The server at {address} is called \"{name}\""))
        }
        Event::ServerUnreachable { address, rooms } => UiEvent::ServerUnreachable {
            ip: host_of(&address.to_string()).to_string(),
            rooms,
        },
        Event::InviteChanged { room, invite } => UiEvent::InviteChanged {
            room,
            invite: invite.to_string(),
        },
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_the_peer_id() {
        assert_eq!(
            without_peer("/ip4/1.2.3.4/udp/4001/quic-v1/p2p/12D3KooW"),
            "/ip4/1.2.3.4/udp/4001/quic-v1"
        );
        assert_eq!(
            without_peer("/ip4/1.2.3.4/udp/4001/quic-v1"),
            "/ip4/1.2.3.4/udp/4001/quic-v1"
        );
    }

    #[test]
    fn host_is_the_ip() {
        assert_eq!(host_of("/ip4/1.2.3.4/udp/4001/quic-v1"), "1.2.3.4");
    }

    #[test]
    fn no_server_means_none() {
        let mut translator = Translator::new(None);
        assert!(matches!(
            translator.start()[..],
            [UiEvent::ServerStatus {
                status: ServerStatus::None,
                ..
            }]
        ));
    }

    #[test]
    fn a_server_starts_connecting() {
        let mut translator = Translator::new(Some("/ip4/1.2.3.4/udp/4001/quic-v1".into()));
        assert!(matches!(
            translator.start()[..],
            [UiEvent::ServerStatus {
                status: ServerStatus::Connecting,
                ..
            }]
        ));
    }

    #[test]
    fn a_connected_server_shows_its_name() {
        let address = "/ip4/1.2.3.4/udp/4001/quic-v1";
        let peer = "12D3KooWDo5ZXe7LyPRkJGKDRVTN7uBzQ8kW3ytpu4iwfQ2pHYrS";
        let mut translator = Translator::new(Some(address.into()));
        translator.start();
        translator.translate(Event::Connected {
            peer: peer.parse().unwrap(),
            relayed: false,
            address: format!("{address}/p2p/{peer}").parse().unwrap(),
        });
        let out = translator.translate(Event::ServerName {
            peer: peer.parse().unwrap(),
            address: address.parse().unwrap(),
            name: "Global SP #1".into(),
        });
        assert!(out.iter().any(|event| matches!(
            event,
            UiEvent::ServerStatus {
                status: ServerStatus::Online,
                name: Some(name),
            } if name == "Global SP #1"
        )));
    }
}
