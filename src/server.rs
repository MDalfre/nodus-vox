//! Server mode: a rendezvous point where clients register and find each other. It never sees the
//! chat messages and stores nothing on disk besides its own key.

use std::{collections::HashSet, path::Path};

use anyhow::Result;
use libp2p::{futures::StreamExt, relay, rendezvous::server::Event, swarm::SwarmEvent};

use crate::{behaviour::ServerBehaviourEvent, identity, network, short_id};

pub async fn run(port: u16, key_file: &Path) -> Result<()> {
    let keypair = identity::load_or_create(key_file)?;
    let mut swarm = network::build_server_swarm(keypair)?;
    let my_id = *swarm.local_peer_id();
    network::listen(&mut swarm, port)?;

    println!("Server mode. PeerId: {my_id}");

    // Clients renew their registration all the time; only the first one is worth printing.
    let mut registered = HashSet::new();

    loop {
        match swarm.select_next_some().await {
            SwarmEvent::NewListenAddr { address, .. } => {
                println!("Listening on {address}/p2p/{my_id}");
                // The relay refuses reservations until it has an external address.
                swarm.add_external_address(address);
            }
            SwarmEvent::ListenerClosed {
                reason: Err(error), ..
            } => {
                println!("Stopped listening (is the port in use?): {error}");
            }
            SwarmEvent::ConnectionEstablished { peer_id, .. } => {
                println!("Client connected: {}", short_id(&peer_id));
            }
            SwarmEvent::Behaviour(ServerBehaviourEvent::Rendezvous(Event::PeerRegistered {
                peer,
                registration,
            })) => {
                if registered.insert(peer) {
                    println!(
                        "{} registered in {}",
                        short_id(&peer),
                        registration.namespace
                    );
                }
            }
            SwarmEvent::Behaviour(ServerBehaviourEvent::Rendezvous(Event::PeerNotRegistered {
                peer,
                error,
                ..
            })) => {
                println!("Refused registration from {}: {error:?}", short_id(&peer));
            }
            SwarmEvent::Behaviour(ServerBehaviourEvent::Relay(
                relay::Event::ReservationReqAccepted {
                    src_peer_id,
                    renewed: false,
                },
            )) => {
                println!("{} reserved a relay slot", short_id(&src_peer_id));
            }
            SwarmEvent::Behaviour(ServerBehaviourEvent::Relay(
                relay::Event::CircuitReqAccepted {
                    src_peer_id,
                    dst_peer_id,
                },
            )) => {
                println!(
                    "Relaying {} -> {}",
                    short_id(&src_peer_id),
                    short_id(&dst_peer_id)
                );
            }
            _ => {}
        }
    }
}
