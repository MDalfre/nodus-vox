//! A room is just a secret key. The invite code carries it, plus the room name and the server.
//!
//! `nv1` + base58(key, server)
//! `nv2` + base58(key, name length, name, server)

use std::{
    fmt,
    net::{IpAddr, SocketAddr},
    str::FromStr,
};

use anyhow::{Context, Result};
use libp2p::{Multiaddr, multiaddr::Protocol};
use sha2::{Digest, Sha256};

use super::message::valid_nick;

const DEFAULT_SERVER_PORT: u16 = 4001;

/// Marks the code as a NodusVox invite. Version 2 adds the room name.
const PREFIX: &str = "nv1";
const PREFIX_NAMED: &str = "nv2";
const KEY_LEN: usize = 32;

#[derive(Debug, Clone, PartialEq)]
pub struct Invite {
    pub key: [u8; KEY_LEN],
    pub server: Option<Multiaddr>,
    /// What whoever invites calls the room. Not part of its identity.
    pub name: Option<String>,
}

impl Invite {
    /// A new room with a random key from the operating system.
    pub fn generate(server: Option<Multiaddr>) -> Result<Self, getrandom::Error> {
        let mut key = [0; KEY_LEN];
        getrandom::fill(&mut key)?;
        Ok(Self {
            key,
            server,
            name: None,
        })
    }

    /// The same invite, telling friends the name we use. A default name is not worth passing on.
    pub fn named(mut self, name: &str) -> Self {
        if name != self.short_name() {
            self.name = Some(name.to_string());
        }
        self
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
        format!("channel-{}", &topic[topic.len() - 6..])
    }
}

/// `Display` is Rust's `toString()`: here it produces the invite code.
impl fmt::Display for Invite {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut bytes = self.key.to_vec();
        let prefix = match &self.name {
            Some(name) => {
                bytes.push(name.len() as u8);
                bytes.extend_from_slice(name.as_bytes());
                PREFIX_NAMED
            }
            None => PREFIX,
        };
        if let Some(server) = &self.server {
            bytes.extend(server.to_vec());
        }
        write!(f, "{prefix}{}", bs58::encode(bytes).into_string())
    }
}

/// `FromStr` is what makes `text.parse::<Invite>()` work, including in `clap`.
impl FromStr for Invite {
    type Err = &'static str;

    fn from_str(code: &str) -> Result<Self, Self::Err> {
        const INVALID: &str = "invalid invite code (was it copied completely?)";

        let code = code.trim();
        let (encoded, named) = match code.strip_prefix(PREFIX_NAMED) {
            Some(encoded) => (encoded, true),
            None => (code.strip_prefix(PREFIX).ok_or(INVALID)?, false),
        };
        let bytes = bs58::decode(encoded).into_vec().map_err(|_| INVALID)?;
        let (key, rest) = bytes.split_first_chunk::<KEY_LEN>().ok_or(INVALID)?;
        let (name, rest) = if named {
            let (length, rest) = rest.split_first().ok_or(INVALID)?;
            let (name, rest) = rest.split_at_checked(usize::from(*length)).ok_or(INVALID)?;
            let name = std::str::from_utf8(name).map_err(|_| INVALID)?;
            (valid_nick(name), rest)
        } else {
            (None, rest)
        };
        let server = if rest.is_empty() {
            None
        } else {
            Some(Multiaddr::try_from(rest.to_vec()).map_err(|_| INVALID)?)
        };
        Ok(Self {
            key: *key,
            server,
            name,
        })
    }
}

/// What a person types in the "server" field: an IP, `IP:port` or a full multiaddr.
pub fn parse_server(text: &str) -> Result<Multiaddr> {
    let text = text.trim();
    if text.starts_with('/') {
        return text.parse().context("invalid server address");
    }
    let socket = match text.parse::<IpAddr>() {
        Ok(ip) => SocketAddr::new(ip, DEFAULT_SERVER_PORT),
        Err(_) => text
            .parse::<SocketAddr>()
            .context("the server must be an IP, IP:port or a multiaddr")?,
    };
    Ok(Multiaddr::from(socket.ip())
        .with(Protocol::Udp(socket.port()))
        .with(Protocol::QuicV1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_can_be_typed_as_just_an_ip() {
        let parsed = |text| parse_server(text).unwrap().to_string();
        assert_eq!(parsed(" 1.2.3.4 "), "/ip4/1.2.3.4/udp/4001/quic-v1");
        assert_eq!(parsed("1.2.3.4:5000"), "/ip4/1.2.3.4/udp/5000/quic-v1");
        assert!(parse_server("my server").is_err());
    }

    #[test]
    fn code_round_trips_with_and_without_server() {
        let server = "/ip4/15.228.59.142/udp/4001/quic-v1".parse().unwrap();
        for server in [None, Some(server)] {
            let invite = Invite::generate(server).unwrap();
            assert_eq!(invite.to_string().parse(), Ok(invite));
        }
    }

    #[test]
    fn the_room_name_travels_in_the_code() {
        let invite = Invite::generate(None).unwrap().named("Sala do Márcio");
        assert!(invite.to_string().starts_with("nv2"));
        assert_eq!(invite.to_string().parse(), Ok(invite));
    }

    #[test]
    fn rejects_broken_codes() {
        for code in ["", "friends", "nv1", "nv1abc", "nv1!!!"] {
            assert!(code.parse::<Invite>().is_err(), "accepted {code:?}");
        }
    }
}
