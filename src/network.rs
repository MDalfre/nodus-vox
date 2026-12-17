//! Everything about setting up the network: protocol configuration and how the swarm is built.

use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    time::Duration,
};

use anyhow::Result;
use libp2p::{
    Swarm, SwarmBuilder, gossipsub, identify, identity::Keypair, mdns, noise, ping, tcp, yamux,
};

use crate::behaviour::NodeBehaviour;

const PROTOCOL_VERSION: &str = "/nodusvox/0.1.0";

/// Creates the libp2p node with a fresh identity, speaking TCP and QUIC.
pub fn build_swarm() -> Result<Swarm<NodeBehaviour>> {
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
        .with_behaviour(build_behaviour)?
        // Keeps the connection open even if nobody talks for a while.
        .with_swarm_config(|c| c.with_idle_connection_timeout(Duration::from_secs(60)))
        .build();

    Ok(swarm)
}

fn build_behaviour(
    keypair: &Keypair,
) -> Result<NodeBehaviour, Box<dyn std::error::Error + Send + Sync>> {
    let gossipsub_config = gossipsub::ConfigBuilder::default()
        // Only accepts signed messages with a valid signature.
        .validation_mode(gossipsub::ValidationMode::Strict)
        .message_id_fn(message_id)
        .build()?;

    let gossipsub = gossipsub::Behaviour::new(
        gossipsub::MessageAuthenticity::Signed(keypair.clone()),
        gossipsub_config,
    )?;

    let peer_id = keypair.public().to_peer_id();
    let mdns = mdns::tokio::Behaviour::new(mdns::Config::default(), peer_id)?;

    let identify = identify::Behaviour::new(identify::Config::new(
        PROTOCOL_VERSION.to_string(),
        keypair.public(),
    ));

    Ok(NodeBehaviour {
        gossipsub,
        mdns,
        identify,
        ping: ping::Behaviour::default(),
    })
}

/// A message id is the hash of its content: repeated content = repeated message.
fn message_id(message: &gossipsub::Message) -> gossipsub::MessageId {
    let mut hasher = DefaultHasher::new();
    message.data.hash(&mut hasher);
    gossipsub::MessageId::from(hasher.finish().to_string())
}
