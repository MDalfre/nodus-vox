//! Everything about setting up the network: protocol configuration and how the swarms are built.

use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    time::Duration,
};

use anyhow::Result;
use libp2p::{
    Swarm, SwarmBuilder, gossipsub, identify, identity::Keypair, mdns, noise, ping, relay,
    rendezvous, swarm::NetworkBehaviour, tcp, yamux,
};

use crate::behaviour::{ClientBehaviour, ServerBehaviour};

const PROTOCOL_VERSION: &str = "/nodusvox/0.1.0";
/// How long a rendezvous registration lasts without being renewed, in seconds. Short, so that
/// closed clients disappear quickly (the protocol default minimum is 2 hours).
pub const REGISTRATION_TTL: u64 = 60;
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

type BuildError = Box<dyn std::error::Error + Send + Sync>;

pub fn build_client_swarm(use_mdns: bool) -> Result<Swarm<ClientBehaviour>> {
    // Clients get a fresh identity on every run.
    let swarm = SwarmBuilder::with_new_identity()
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
        .with_behaviour(|keypair, relay| client_behaviour(keypair, relay, use_mdns))?
        // Keeps the connection open even if nobody talks for a while.
        .with_swarm_config(|c| c.with_idle_connection_timeout(IDLE_TIMEOUT))
        .build();

    Ok(swarm)
}

pub fn build_server_swarm(keypair: Keypair) -> Result<Swarm<ServerBehaviour>> {
    let swarm = SwarmBuilder::with_existing_identity(keypair)
        .with_tokio()
        .with_tcp(
            tcp::Config::default(),
            noise::Config::new,
            yamux::Config::default,
        )?
        .with_quic()
        .with_behaviour(server_behaviour)?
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

    Ok(ClientBehaviour {
        gossipsub,
        mdns: mdns.into(),
        rendezvous: rendezvous::client::Behaviour::new(keypair.clone()),
        relay,
        identify: identify_behaviour(keypair),
        ping: ping::Behaviour::default(),
    })
}

fn server_behaviour(keypair: &Keypair) -> Result<ServerBehaviour, BuildError> {
    let config = rendezvous::server::Config::default().with_min_ttl(REGISTRATION_TTL);

    // The relay only carries what the chat needs: the small byte limit keeps voice and video out.
    let relay_config = relay::Config {
        max_circuit_duration: Duration::from_secs(60 * 60),
        max_circuit_bytes: 1024 * 1024,
        // A full mesh of 10 friends needs up to 9 circuits per peer, in each direction.
        max_circuits_per_peer: 20,
        max_circuits: 128,
        ..Default::default()
    };

    Ok(ServerBehaviour {
        rendezvous: rendezvous::server::Behaviour::new(config),
        relay: relay::Behaviour::new(keypair.public().to_peer_id(), relay_config),
        identify: identify_behaviour(keypair),
        ping: ping::Behaviour::default(),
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
