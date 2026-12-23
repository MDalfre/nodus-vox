//! Everything about setting up the network: protocol configuration and how the swarm is built.

use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    time::Duration,
};

use anyhow::Result;
use libp2p::{
    StreamProtocol, Swarm, SwarmBuilder, dcutr, gossipsub, identify, identity::Keypair, kad, mdns,
    noise, ping, relay, rendezvous, request_response, swarm::NetworkBehaviour, tcp, yamux,
};

use super::{behaviour::ClientBehaviour, image};

// The server (nodus-vox-server) uses the same version and accepts this TTL: keep them compatible.
const PROTOCOL_VERSION: &str = "/nodusvox/0.1.0";
/// How long a rendezvous registration lasts without being renewed, in seconds. Short, so that
/// closed clients disappear quickly (the protocol default minimum is 2 hours).
pub const REGISTRATION_TTL: u64 = 60;
/// Our own DHT protocol name: we do not join the public IPFS network.
pub const DHT_PROTOCOL: StreamProtocol = StreamProtocol::new("/nodusvox/kad/1.0.0");
/// How long sending one image to one friend may take.
const IMAGE_TIMEOUT: Duration = Duration::from_secs(60);

/// Goes before the server's name in the agent version its identify sends (nodus-vox-server).
const SERVER_NAME_MARKER: &str = "; name=";
/// The server refuses longer names; a server that is not ours could send anything.
const MAX_SERVER_NAME_CHARS: usize = 32;

/// The name a server was started with, read from `nodus-vox-server/0.1.0; name=Global SP #1`.
/// `None` for servers without one: the app then shows their IP.
pub fn server_name(agent_version: &str) -> Option<String> {
    let (_, name) = agent_version.split_once(SERVER_NAME_MARKER)?;
    let name: String = name
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_SERVER_NAME_CHARS)
        .collect();
    (!name.is_empty()).then_some(name)
}
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

type BuildError = Box<dyn std::error::Error + Send + Sync>;

pub fn build_client_swarm(
    keypair: Keypair,
    use_mdns: bool,
    hole_punch: bool,
) -> Result<Swarm<ClientBehaviour>> {
    let swarm = SwarmBuilder::with_existing_identity(keypair)
        .with_tokio()
        // TCP needs encryption (noise) and multiplexing (yamux) on top.
        .with_tcp(
            tcp::Config::default(),
            noise::Config::new,
            yamux::Config::default,
        )?
        // QUIC is already encrypted and multiplexed.
        .with_quic()
        // Adds the "through a relay" transport, which also needs noise and yamux.
        .with_relay_client(noise::Config::new, yamux::Config::default)?
        .with_behaviour(|keypair, relay| client_behaviour(keypair, relay, use_mdns, hole_punch))?
        // Keeps the connection open even if nobody talks for a while.
        .with_swarm_config(|c| c.with_idle_connection_timeout(IDLE_TIMEOUT))
        .build();

    Ok(swarm)
}

/// Listens on all IPv4 interfaces, on QUIC and TCP.
pub fn listen<B: NetworkBehaviour>(swarm: &mut Swarm<B>, port: u16) -> Result<()> {
    swarm.listen_on(format!("/ip4/0.0.0.0/udp/{port}/quic-v1").parse()?)?;
    swarm.listen_on(format!("/ip4/0.0.0.0/tcp/{port}").parse()?)?;
    Ok(())
}

fn client_behaviour(
    keypair: &Keypair,
    relay: relay::client::Behaviour,
    use_mdns: bool,
    hole_punch: bool,
) -> Result<ClientBehaviour, BuildError> {
    let gossipsub_config = gossipsub::ConfigBuilder::default()
        // Only accepts signed messages with a valid signature.
        .validation_mode(gossipsub::ValidationMode::Strict)
        .message_id_fn(message_id)
        .build()?;

    let gossipsub = gossipsub::Behaviour::new(
        gossipsub::MessageAuthenticity::Signed(keypair.clone()),
        gossipsub_config,
    )?;

    let mdns = if use_mdns {
        let peer_id = keypair.public().to_peer_id();
        Some(mdns::tokio::Behaviour::new(
            mdns::Config::default(),
            peer_id,
        )?)
    } else {
        None
    };

    let peer_id = keypair.public().to_peer_id();
    let mut kad = kad::Behaviour::with_config(
        peer_id,
        kad::store::MemoryStore::new(peer_id),
        kad::Config::new(DHT_PROTOCOL),
    );
    // Answer queries from others, even behind a router: the network is only our friends.
    kad.set_mode(Some(kad::Mode::Server));

    Ok(ClientBehaviour {
        kad,
        gossipsub,
        mdns: mdns.into(),
        rendezvous: rendezvous::client::Behaviour::new(keypair.clone()),
        relay,
        dcutr: hole_punch
            .then(|| dcutr::Behaviour::new(keypair.public().to_peer_id()))
            .into(),
        identify: identify_behaviour(keypair),
        ping: ping::Behaviour::default(),
        images: request_response::Behaviour::new(
            [(image::PROTOCOL, request_response::ProtocolSupport::Full)],
            // A few MB to a friend with a slow upload can take a while.
            request_response::Config::default().with_request_timeout(IMAGE_TIMEOUT),
        ),
    })
}

fn identify_behaviour(keypair: &Keypair) -> identify::Behaviour {
    identify::Behaviour::new(identify::Config::new(
        PROTOCOL_VERSION.to_string(),
        keypair.public(),
    ))
}

/// A message id is the hash of its content: repeated content = repeated message.
fn message_id(message: &gossipsub::Message) -> gossipsub::MessageId {
    let mut hasher = DefaultHasher::new();
    message.data.hash(&mut hasher);
    gossipsub::MessageId::from(hasher.finish().to_string())
}

#[cfg(test)]
mod tests {
    use super::server_name;

    #[test]
    fn reads_the_server_name() {
        let agent = "nodus-vox-server/0.1.0; name=Global SP #1";
        assert_eq!(server_name(agent).as_deref(), Some("Global SP #1"));
    }

    #[test]
    fn no_name_from_older_or_odd_servers() {
        assert_eq!(server_name("nodus-vox-server/0.1.0"), None);
        assert_eq!(server_name("nodus-vox-server/0.1.0; name=  "), None);
    }

    #[test]
    fn cleans_what_a_foreign_server_sends() {
        let agent = format!("x; name=bad\nname{}", "a".repeat(40));
        let name = server_name(&agent).unwrap();
        assert!(!name.contains('\n'));
        assert_eq!(name.chars().count(), 32);
    }
}
