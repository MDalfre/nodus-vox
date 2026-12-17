//! The protocol structs live alone in this module only because of the `allow` below.

// The `NetworkBehaviour` macro generates a call that never runs for mDNS (its handler has an
// `Infallible` event, Kotlin's `Nothing`). The warning comes from generated code, not from ours.
#![allow(unreachable_code)]

use libp2p::{
    gossipsub, identify, mdns, ping, relay, rendezvous,
    swarm::{NetworkBehaviour, behaviour::toggle::Toggle},
};

/// The protocols a chat client speaks. The macro also generates the `ClientBehaviourEvent` enum,
/// with one variant per field.
#[derive(NetworkBehaviour)]
pub struct ClientBehaviour {
    pub gossipsub: gossipsub::Behaviour,
    /// `Toggle` is an optional protocol: it does nothing when built from `None`.
    pub mdns: Toggle<mdns::tokio::Behaviour>,
    pub rendezvous: rendezvous::client::Behaviour,
    /// Lets us reserve a slot on a relay and dial peers through it.
    pub relay: relay::client::Behaviour,
    pub identify: identify::Behaviour,
    pub ping: ping::Behaviour,
}

/// The server does not chat: it only helps clients find each other.
#[derive(NetworkBehaviour)]
pub struct ServerBehaviour {
    pub rendezvous: rendezvous::server::Behaviour,
    pub relay: relay::Behaviour,
    pub identify: identify::Behaviour,
    pub ping: ping::Behaviour,
}
