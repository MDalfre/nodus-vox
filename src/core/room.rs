//! A room we are in.

use std::collections::HashMap;

use anyhow::{Context, Result};
use libp2p::{PeerId, gossipsub, rendezvous};

use super::{api::Friend, invite::Invite, message::RoomCipher};

pub struct Room {
    pub name: String,
    pub topic: gossipsub::IdentTopic,
    pub namespace: rendezvous::Namespace,
    pub cipher: RoomCipher,
    /// Where this room meets, if anywhere besides the local network.
    pub server: Option<PeerId>,
    /// Only used to report "registered" once per connection.
    pub registered: bool,
    /// Nicknames of the friends who have said something (or hello).
    pub nicks: HashMap<PeerId, String>,
}

impl Room {
    pub fn new(name: String, invite: &Invite, server: Option<PeerId>) -> Result<Self> {
        let topic = invite.topic();
        Ok(Self {
            name,
            namespace: rendezvous::Namespace::new(topic.clone())
                .context("room topic is too long")?,
            topic: gossipsub::IdentTopic::new(topic),
            cipher: RoomCipher::new(invite.key),
            server,
            registered: false,
            nicks: HashMap::new(),
        })
    }

    pub fn friend(&self, id: PeerId) -> Option<Friend> {
        let nick = self.nicks.get(&id)?.clone();
        Some(Friend { id, nick })
    }
}
