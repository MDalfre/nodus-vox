//! The protocol struct lives alone in this module only because of the `allow` below.

// The `NetworkBehaviour` macro generates a call that never runs for mDNS (its handler has an
// `Infallible` event, Kotlin's `Nothing`). The warning comes from generated code, not from ours.
#![allow(unreachable_code)]

use super::image::ImageCodec;
use libp2p::{
    dcutr, gossipsub, identify, kad, mdns, ping, relay, rendezvous, request_response,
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
    /// Hole punching: turns a relayed connection into a direct one.
    pub dcutr: Toggle<dcutr::Behaviour>,
    /// Distributed hash table shared by NodusVox clients: "who is in this room?"
    pub kad: kad::Behaviour<kad::store::MemoryStore>,
    pub identify: identify::Behaviour,
    pub ping: ping::Behaviour,
    /// Chat images, sent straight to each friend (`image.rs`).
    pub images: request_response::Behaviour<ImageCodec>,
}
