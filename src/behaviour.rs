//! The protocol struct lives alone in this module only because of the `allow` below.

// The `NetworkBehaviour` macro generates a call that never runs for mDNS (its handler has an
// `Infallible` event, Kotlin's `Nothing`). The warning comes from generated code, not from ours.
#![allow(unreachable_code)]

use libp2p::{gossipsub, identify, mdns, ping, swarm::NetworkBehaviour};

/// The protocols our node speaks. The macro also generates the `NodeBehaviourEvent` enum, with one
/// variant per field.
#[derive(NetworkBehaviour)]
pub struct NodeBehaviour {
    pub gossipsub: gossipsub::Behaviour,
    pub mdns: mdns::tokio::Behaviour,
    pub identify: identify::Behaviour,
    pub ping: ping::Behaviour,
}
