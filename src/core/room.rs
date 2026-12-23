//! A room we are in.

use std::{collections::HashMap, time::Instant};

use anyhow::{Context, Result};
use libp2p::{PeerId, gossipsub, rendezvous};

use super::{api::Friend, invite::Invite, message::RoomCipher};

pub struct Room {
    pub name: String,
    pub topic: gossipsub::IdentTopic,
    pub namespace: rendezvous::Namespace,
    pub cipher: RoomCipher,
    /// Where this room meets, if anywhere besides the local network.
    pub server: Option<usize>,
    /// Whether we are in it now: subscribed, visible to friends and receiving. A saved room that is
    /// not active is only a name in our list.
    pub active: bool,
    /// Only used to report "registered" once per connection.
    pub registered: bool,
    /// Nicknames of the friends who have said something (or hello).
    pub nicks: HashMap<PeerId, String>,
    /// When someone last came in, or we did: hellos are repeated for a while after it, since the
    /// first one can be lost while a relayed connection gives way to a direct one.
    pub arrival: Option<Instant>,
}

impl Room {
    pub fn new(name: String, invite: &Invite, server: Option<usize>) -> Result<Self> {
        let topic = invite.topic();
        Ok(Self {
            name,
            namespace: rendezvous::Namespace::new(topic.clone())
                .context("channel topic is too long")?,
            topic: gossipsub::IdentTopic::new(topic),
            cipher: RoomCipher::new(invite.key),
            server,
            active: false,
            registered: false,
            nicks: HashMap::new(),
            arrival: None,
        })
    }

    pub fn friend(&self, id: PeerId) -> Option<Friend> {
        let nick = self.nicks.get(&id)?.clone();
        Some(Friend { id, nick })
    }
}
