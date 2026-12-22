//! What survives between runs: identity, nickname and the list of rooms.

use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};
use libp2p::{Multiaddr, identity::Keypair};
use serde::{Deserialize, Serialize};

use super::{api::ServerChoice, identity, invite::Invite};

/// How many friends we remember, most recently seen first.
const MAX_KNOWN_PEERS: usize = 32;
const MAX_ADDRESSES: usize = 8;

/// The content of `profile.json`. `serde` writes the (de)serializer for us, like Jackson.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Profile {
    pub nick: Option<String>,
    pub rooms: Vec<SavedRoom>,
    pub peers: Vec<KnownPeer>,
}

/// A friend we have seen, and where.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KnownPeer {
    pub id: String,
    pub addresses: Vec<String>,
    /// Topics of the rooms we met in. We only dial friends of rooms we are still in.
    pub rooms: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedRoom {
    /// Local name, only for us.
    pub name: String,
    /// The invite code: key and server. It is a secret.
    pub invite: String,
}

impl SavedRoom {
    pub fn invite(&self) -> Result<Invite> {
        self.invite
            .parse()
            .map_err(|error| anyhow::anyhow!("channel \"{}\": {error}", self.name))
    }
}

impl Profile {
    /// Adds a room. Joining the same room again only updates it.
    /// Returns the name it was saved under.
    pub fn add_room(&mut self, name: Option<String>, invite: &Invite) -> Result<String> {
        let existing = self
            .rooms
            .iter()
            .position(|room| room.invite().is_ok_and(|saved| saved.key == invite.key));
        // The name in the invite is a suggestion: skipped if another room already has it.
        let suggested = invite
            .name
            .clone()
            .filter(|name| !self.rooms.iter().any(|room| room.name == *name));
        let name = name
            .or_else(|| existing.map(|index| self.rooms[index].name.clone()))
            .or(suggested)
            .unwrap_or_else(|| invite.short_name());

        let taken = self
            .rooms
            .iter()
            .enumerate()
            .any(|(index, room)| room.name == name && Some(index) != existing);
        if taken {
            bail!("you already have another channel called \"{name}\": choose another --name");
        }

        let room = SavedRoom {
            name: name.clone(),
            invite: invite.clone().named(&name).to_string(),
        };
        match existing {
            Some(index) => self.rooms[index] = room,
            None => self.rooms.push(room),
        }
        Ok(name)
    }

    /// A new room with a random key.
    pub fn create_room(&mut self, name: String, server: ServerChoice) -> Result<(String, Invite)> {
        let server: Option<Multiaddr> = match server {
            ServerChoice::Same => self
                .rooms
                .iter()
                .find_map(|room| room.invite().ok()?.server),
            ServerChoice::NoServer => None,
            ServerChoice::Address(address) => Some(address),
        };
        let invite = Invite::generate(server)?;
        let name = self.add_room(Some(name), &invite)?;
        let invite = invite.named(&name);
        Ok((name, invite))
    }

    /// Puts the friend at the front of the list. `false` if nothing changed.
    pub fn remember_peer(&mut self, mut peer: KnownPeer) -> bool {
        peer.addresses.truncate(MAX_ADDRESSES);
        if self.peers.first() == Some(&peer) {
            return false;
        }
        self.peers.retain(|known| known.id != peer.id);
        self.peers.insert(0, peer);
        self.peers.truncate(MAX_KNOWN_PEERS);
        true
    }

    /// `false` if there is no room with that name.
    pub fn remove_room(&mut self, name: &str) -> bool {
        let before = self.rooms.len();
        self.rooms.retain(|room| room.name != name);
        self.rooms.len() < before
    }
}

/// The folder holding one profile.
pub struct Store {
    folder: PathBuf,
}

impl Store {
    /// Uses `folder`, or the user's data folder (`%APPDATA%\nodusvox` on Windows).
    pub fn open(folder: Option<PathBuf>) -> Result<Self> {
        let folder = match folder {
            Some(folder) => folder,
            None => dirs::data_dir()
                .context("could not find the user data folder")?
                .join("nodusvox"),
        };
        fs::create_dir_all(&folder)
            .with_context(|| format!("could not create {}", folder.display()))?;
        Ok(Self { folder })
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    pub fn identity(&self) -> Result<Keypair> {
        identity::load_or_create(&self.folder.join("identity.key"))
    }

    pub fn load(&self) -> Result<Profile> {
        let path = self.folder.join("profile.json");
        match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .with_context(|| format!("invalid profile: {}", path.display())),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(Profile::default()),
            Err(error) => Err(error).with_context(|| format!("could not read {}", path.display())),
        }
    }

    /// Writes to a temporary file and renames it, so a crash never leaves half a profile.
    pub fn save(&self, profile: &Profile) -> Result<()> {
        let temporary = self.folder.join("profile.json.tmp");
        fs::write(&temporary, serde_json::to_vec_pretty(profile)?)?;
        fs::rename(&temporary, self.folder.join("profile.json"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_loads_rooms_and_identity() {
        let folder = std::env::temp_dir().join(format!("nodusvox-test-{}", std::process::id()));
        let store = Store::open(Some(folder.clone())).unwrap();
        assert!(store.load().unwrap().rooms.is_empty());

        let invite = Invite::generate(None).unwrap();
        let mut profile = Profile::default();
        profile.add_room(Some("friends".into()), &invite).unwrap();
        store.save(&profile).unwrap();
        store.save(&profile).unwrap(); // overwriting must work too

        let saved = store.load().unwrap().rooms[0].invite().unwrap();
        assert_eq!(saved, invite.named("friends"));
        let first = store.identity().unwrap().public();
        assert_eq!(store.identity().unwrap().public(), first);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn known_peers_are_unique_and_most_recent_first() {
        let peer = |id: &str| KnownPeer {
            id: id.into(),
            addresses: vec!["/ip4/10.0.0.2/udp/4001/quic-v1".into()],
            rooms: vec!["room".into()],
        };
        let mut profile = Profile::default();
        assert!(profile.remember_peer(peer("a")));
        assert!(profile.remember_peer(peer("b")));
        assert!(!profile.remember_peer(peer("b")));
        assert!(profile.remember_peer(peer("a")));
        let ids: Vec<&str> = profile.peers.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["a", "b"]);
    }

    #[test]
    fn a_new_room_uses_the_server_that_was_chosen() {
        let address = |ip: &str| crate::core::parse_server(ip).unwrap();
        let mut profile = Profile::default();
        let mut server_of = |name: &str, choice| {
            let (_, invite) = profile.create_room(name.into(), choice).unwrap();
            invite.server
        };
        let first = address("203.0.113.7");
        let other = address("203.0.113.8");
        assert_eq!(
            server_of("a", ServerChoice::Address(first.clone())),
            Some(first.clone())
        );
        assert_eq!(server_of("b", ServerChoice::NoServer), None);
        assert_eq!(
            server_of("c", ServerChoice::Address(other.clone())),
            Some(other)
        );
        assert_eq!(server_of("d", ServerChoice::Same), Some(first));
    }

    #[test]
    fn same_key_updates_and_names_do_not_repeat() {
        let mut profile = Profile::default();
        let invite = Invite::generate(None).unwrap();
        profile.add_room(Some("friends".into()), &invite).unwrap();

        assert_eq!(profile.add_room(None, &invite).unwrap(), "friends");
        assert_eq!(profile.rooms.len(), 1);
        let other = Invite::generate(None).unwrap();
        assert!(profile.add_room(Some("friends".into()), &other).is_err());
        assert!(profile.remove_room("friends"));
        assert!(!profile.remove_room("friends"));
    }
}
