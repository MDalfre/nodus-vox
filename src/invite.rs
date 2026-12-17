//! A room is just a secret key. The invite code carries it, plus the server to meet at.

use std::{fmt, str::FromStr};

use libp2p::Multiaddr;
use sha2::{Digest, Sha256};

/// Marks the code as a NodusVox invite, version 1.
const PREFIX: &str = "nv1";
const KEY_LEN: usize = 32;

#[derive(Debug, Clone, PartialEq)]
pub struct Invite {
    pub key: [u8; KEY_LEN],
    pub server: Option<Multiaddr>,
}

impl Invite {
    /// A new room with a random key from the operating system.
    pub fn generate(server: Option<Multiaddr>) -> Result<Self, getrandom::Error> {
        let mut key = [0; KEY_LEN];
        getrandom::fill(&mut key)?;
        Ok(Self { key, server })
    }

    /// The public name of the room, used on gossipsub and on the server. It is a hash of the key,
    /// so knowing it does not reveal the key.
    pub fn topic(&self) -> String {
        let hash = Sha256::digest(self.key);
        format!("nodusvox/room/{}", bs58::encode(hash).into_string())
    }

    /// Default local name of a room, when the user does not choose one.
    pub fn short_name(&self) -> String {
        let topic = self.topic();
        format!("room-{}", &topic[topic.len() - 6..])
    }
}

/// `Display` is Rust's `toString()`: here it produces the invite code.
impl fmt::Display for Invite {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut bytes = self.key.to_vec();
        if let Some(server) = &self.server {
            bytes.extend(server.to_vec());
        }
        write!(f, "{PREFIX}{}", bs58::encode(bytes).into_string())
    }
}

/// `FromStr` is what makes `text.parse::<Invite>()` work, including in `clap`.
impl FromStr for Invite {
    type Err = &'static str;

    fn from_str(code: &str) -> Result<Self, Self::Err> {
        const INVALID: &str = "invalid invite code (was it copied completely?)";

        let encoded = code.trim().strip_prefix(PREFIX).ok_or(INVALID)?;
        let bytes = bs58::decode(encoded).into_vec().map_err(|_| INVALID)?;
        let (key, rest) = bytes.split_first_chunk::<KEY_LEN>().ok_or(INVALID)?;
        let server = if rest.is_empty() {
            None
        } else {
            Some(Multiaddr::try_from(rest.to_vec()).map_err(|_| INVALID)?)
        };
        Ok(Self { key: *key, server })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_round_trips_with_and_without_server() {
        let server = "/ip4/15.228.59.142/udp/4001/quic-v1".parse().unwrap();
        for server in [None, Some(server)] {
            let invite = Invite::generate(server).unwrap();
            assert_eq!(invite.to_string().parse(), Ok(invite));
        }
    }

    #[test]
    fn rejects_broken_codes() {
        for code in ["", "friends", "nv1", "nv1abc", "nv1!!!"] {
            assert!(code.parse::<Invite>().is_err(), "accepted {code:?}");
        }
    }
}
