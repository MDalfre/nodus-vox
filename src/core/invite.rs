//! A room is just a secret key. The invite code carries it, plus the room name and the server.
//!
//! `nv3` + base58(seed, flags, [name length, name], [server])   (current, short)
//! `nv2` + base58(key, name length, name, server)               (older, still accepted)
//! `nv1` + base58(key, server)                                  (older, still accepted)
//!
//! `nv3` carries a 16-byte random seed instead of the 32-byte key; the key is a hash of it. The
//! server is 4 bytes for an IPv4 on the default port (6 with another port) and its PeerId is left
//! out: the client learns it on the first connection.

use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, SocketAddr},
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
const PREFIX_SHORT: &str = "nv3";
const KEY_LEN: usize = 32;
const SEED_LEN: usize = 16;

// Flags of an `nv3` code: bit 0 = has a name, bits 1-2 = how the server is written.
const HAS_NAME: u8 = 0b001;
const SERVER_SHIFT: u8 = 1;
const SERVER_NONE: u8 = 0;
const SERVER_IP: u8 = 1; // IPv4 on the default port: 4 bytes
const SERVER_IP_PORT: u8 = 2; // IPv4 and a port: 6 bytes
const SERVER_RAW: u8 = 3; // any other multiaddr, as is
const KNOWN_FLAGS: u8 = HAS_NAME | (0b11 << SERVER_SHIFT);

#[derive(Debug, Clone, PartialEq)]
pub struct Invite {
    pub key: [u8; KEY_LEN],
    /// What `key` was made from, for codes in the short format. Older rooms have none and keep
    /// their long code.
    seed: Option<[u8; SEED_LEN]>,
    pub server: Option<Multiaddr>,
    /// What whoever invites calls the room. Not part of its identity.
    pub name: Option<String>,
}

impl Invite {
    /// A new room with a random key from the operating system.
    pub fn generate(server: Option<Multiaddr>) -> Result<Self, getrandom::Error> {
        let mut seed = [0; SEED_LEN];
        getrandom::fill(&mut seed)?;
        Ok(Self::from_seed(seed, server, None))
    }

    fn from_seed(seed: [u8; SEED_LEN], server: Option<Multiaddr>, name: Option<String>) -> Self {
        let mut hash = Sha256::new();
        hash.update(b"nodusvox/key/1");
        hash.update(seed);
        Self {
            key: hash.finalize().into(),
            seed: Some(seed),
            server,
            name,
        }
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

impl Invite {
    /// The base58 part of an `nv3` code.
    fn short_code(&self, seed: [u8; SEED_LEN]) -> String {
        let (kind, server) = match self.server.as_ref().map(compact_server) {
            None => (SERVER_NONE, Vec::new()),
            Some(Some((ip, DEFAULT_SERVER_PORT))) => (SERVER_IP, ip.octets().to_vec()),
            Some(Some((ip, port))) => (
                SERVER_IP_PORT,
                [ip.octets().as_slice(), &port.to_be_bytes()].concat(),
            ),
            Some(None) => (SERVER_RAW, self.server.as_ref().unwrap().to_vec()),
        };
        let mut bytes = seed.to_vec();
        bytes.push(u8::from(self.name.is_some()) | (kind << SERVER_SHIFT));
        if let Some(name) = &self.name {
            bytes.push(name.len() as u8);
            bytes.extend_from_slice(name.as_bytes());
        }
        bytes.extend(server);
        bs58::encode(bytes).into_string()
    }

    /// Reads the bytes after the `nv3` prefix.
    fn from_short(bytes: &[u8]) -> Option<Self> {
        let (seed, rest) = bytes.split_first_chunk::<SEED_LEN>()?;
        let (flags, rest) = rest.split_first()?;
        if flags & !KNOWN_FLAGS != 0 {
            return None;
        }
        let (name, rest) = if flags & HAS_NAME != 0 {
            let (length, rest) = rest.split_first()?;
            let (name, rest) = rest.split_at_checked(usize::from(*length))?;
            (valid_nick(std::str::from_utf8(name).ok()?), rest)
        } else {
            (None, rest)
        };
        let ipv4 = |octets: &[u8]| Ipv4Addr::new(octets[0], octets[1], octets[2], octets[3]);
        let server = match (flags >> SERVER_SHIFT) & 0b11 {
            SERVER_NONE if rest.is_empty() => None,
            SERVER_IP if rest.len() == 4 => Some(quic_address(ipv4(rest), DEFAULT_SERVER_PORT)),
            SERVER_IP_PORT if rest.len() == 6 => Some(quic_address(
                ipv4(rest),
                u16::from_be_bytes([rest[4], rest[5]]),
            )),
            SERVER_RAW => Some(Multiaddr::try_from(rest.to_vec()).ok()?),
            _ => return None,
        };
        Some(Self::from_seed(*seed, server, name))
    }
}

fn quic_address(ip: Ipv4Addr, port: u16) -> Multiaddr {
    Multiaddr::from(ip)
        .with(Protocol::Udp(port))
        .with(Protocol::QuicV1)
}

/// The IPv4 and port of a server written as `/ip4/<ip>/udp/<port>/quic-v1`, with or without a
/// trailing `/p2p/<id>`; `None` for any other shape.
fn compact_server(server: &Multiaddr) -> Option<(Ipv4Addr, u16)> {
    let mut parts = server.iter();
    let (Some(Protocol::Ip4(ip)), Some(Protocol::Udp(port)), Some(Protocol::QuicV1)) =
        (parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    match (parts.next(), parts.next()) {
        (None, _) | (Some(Protocol::P2p(_)), None) => Some((ip, port)),
        _ => None,
    }
}

/// `Display` is Rust's `toString()`: here it produces the invite code.
impl fmt::Display for Invite {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if let Some(seed) = self.seed {
            return write!(f, "{PREFIX_SHORT}{}", self.short_code(seed));
        }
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
        if let Some(encoded) = code.strip_prefix(PREFIX_SHORT) {
            let bytes = bs58::decode(encoded).into_vec().map_err(|_| INVALID)?;
            return Self::from_short(&bytes).ok_or(INVALID);
        }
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
            seed: None,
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
        assert!(invite.to_string().starts_with("nv3"));
        assert_eq!(invite.to_string().parse(), Ok(invite));
    }

    #[test]
    fn the_short_code_is_short_and_round_trips() {
        let default = "/ip4/15.228.59.142/udp/4001/quic-v1";
        let servers = [
            None,
            Some(default),
            Some("/ip4/15.228.59.142/udp/5000/quic-v1"),
            Some("/ip6/::1/udp/4001/quic-v1"),
        ];
        for server in servers {
            for name in [None, Some("friends")] {
                let mut invite = Invite::generate(server.map(|s| s.parse().unwrap())).unwrap();
                if let Some(name) = name {
                    invite = invite.named(name);
                }
                let code = invite.to_string();
                assert!(code.starts_with("nv3"));
                assert_eq!(code.parse(), Ok(invite), "{code}");
            }
        }
        let invite = Invite::generate(Some(default.parse().unwrap()))
            .unwrap()
            .named("friends");
        assert!(invite.to_string().len() <= 44, "{invite}");
    }

    #[test]
    fn the_short_code_leaves_the_server_id_out() {
        let with_id = "/ip4/1.2.3.4/udp/4001/quic-v1/p2p/12D3KooWDo5ZXe7LyPRkJGKDRVTN7uBzQ8kW3ytpu4iwfQ2pHYrS";
        let invite = Invite::generate(Some(with_id.parse().unwrap())).unwrap();
        let parsed: Invite = invite.to_string().parse().unwrap();
        assert_eq!(
            parsed.server.unwrap().to_string(),
            "/ip4/1.2.3.4/udp/4001/quic-v1"
        );
        assert_eq!(parsed.key, invite.key);
    }

    #[test]
    fn older_codes_still_work_and_stay_as_they_were() {
        let key = [7u8; KEY_LEN];
        let code = format!("nv1{}", bs58::encode(key).into_string());
        let invite: Invite = code.parse().unwrap();
        assert_eq!(invite.key, key);
        assert_eq!(invite.to_string(), code);
        let named = invite.named("friends");
        assert!(named.to_string().starts_with("nv2"));
    }

    #[test]
    fn rejects_broken_codes() {
        for code in [
            "", "friends", "nv1", "nv1abc", "nv1!!!", "nv3", "nv3abc", "nv3!!!",
        ] {
            assert!(code.parse::<Invite>().is_err(), "accepted {code:?}");
        }
    }
}
