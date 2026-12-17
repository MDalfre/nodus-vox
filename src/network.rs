//! Everything about setting up the network: protocol configuration and how the swarm is built.

use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    time::Duration,
};

use anyhow::Result;
use libp2p::{
    Swarm, SwarmBuilder, dcutr, gossipsub, identify, identity::Keypair, mdns, noise, ping, relay,
    rendezvous, swarm::NetworkBehaviour, tcp, yamux,
};

use crate::behaviour::ClientBehaviour;

// The server (nodus-vox-server) uses the same version and accepts this TTL: keep them compatible.
const PROTOCOL_VERSION: &str = "/nodusvox/0.1.0";
/// How long a rendezvous registration lasts without being renewed, in seconds. Short, so that
/// closed clients disappear quickly (the protocol default minimum is 2 hours).
pub const REGISTRATION_TTL: u64 = 60;
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

type BuildError = Box<dyn std::error::Error + Send + Sync>;

pub fn build_client_swarm(use_mdns: bool, hole_punch: bool) -> Result<Swarm<ClientBehaviour>> {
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

    Ok(ClientBehaviour {
        gossipsub,
        mdns: mdns.into(),
        rendezvous: rendezvous::client::Behaviour::new(keypair.clone()),
        relay,
        dcutr: hole_punch
            .then(|| dcutr::Behaviour::new(keypair.public().to_peer_id()))
            .into(),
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
