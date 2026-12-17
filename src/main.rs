//! NodusVox, milestone 1: P2P text chat.

mod behaviour;
mod network;

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use libp2p::{
    Multiaddr, PeerId, Swarm, futures::StreamExt, gossipsub, mdns, ping, swarm::SwarmEvent,
};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::behaviour::{NodeBehaviour, NodeBehaviourEvent};

const DEFAULT_PORT: u16 = 4001;
const SLOW_PING: Duration = Duration::from_millis(150);
/// How many timestamp bytes go in front of the text of each message.
const TIMESTAMP_LEN: usize = 8;

#[tokio::main]
async fn main() -> Result<()> {
    // skip(1): the first argument is the path of the executable itself.
    let mut args = std::env::args().skip(1);
    let Some(room) = args.next() else {
        bail!("usage: nodusvox <room> [friend-multiaddr]");
    };
    let friend: Option<Multiaddr> = args
        .next()
        .map(|text| text.parse())
        .transpose()
        .context("the friend's address is not a valid multiaddr")?;
    let port = read_port()?;

    let mut swarm = network::build_swarm()?;
    println!("My PeerId: {}", swarm.local_peer_id());

    let topic = gossipsub::IdentTopic::new(format!("nodusvox/room/{room}"));
    swarm.behaviour_mut().gossipsub.subscribe(&topic)?;

    swarm.listen_on(format!("/ip4/0.0.0.0/udp/{port}/quic-v1").parse()?)?;
    swarm.listen_on(format!("/ip4/0.0.0.0/tcp/{port}").parse()?)?;

    if let Some(address) = friend {
        println!("Connecting to {address}...");
        swarm.dial(address)?;
    }

    println!("Room \"{room}\". Type and press Enter (Ctrl+C quits).");
    let mut keyboard = BufReader::new(tokio::io::stdin()).lines();

    loop {
        // Waits for whatever happens first: a typed line or a network event.
        tokio::select! {
            line = keyboard.next_line() => {
                match line? {
                    Some(text) => publish(&mut swarm, &topic, text.trim()),
                    None => break, // input was closed
                }
            }
            event = swarm.select_next_some() => handle_event(&mut swarm, event),
        }
    }

    Ok(())
}

fn read_port() -> Result<u16> {
    match std::env::var("PORT") {
        Ok(value) => value
            .parse()
            .with_context(|| format!("invalid PORT: {value}")),
        Err(_) => Ok(DEFAULT_PORT),
    }
}

fn publish(swarm: &mut Swarm<NodeBehaviour>, topic: &gossipsub::IdentTopic, text: &str) {
    if text.is_empty() {
        return;
    }
    let result = swarm
        .behaviour_mut()
        .gossipsub
        .publish(topic.clone(), encode(text));

    match result {
        Ok(_) => {}
        Err(gossipsub::PublishError::NoPeersSubscribedToTopic) => {
            println!("(nobody in the room yet, message not sent)");
        }
        Err(error) => println!("Failed to send: {error}"),
    }
}

/// Message content = timestamp + text. Without the timestamp, two identical "hi" would have the
/// same id (content hash) and the second one would be dropped as a duplicate.
fn encode(text: &str) -> Vec<u8> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_nanos() as u64);

    let mut data = timestamp.to_be_bytes().to_vec();
    data.extend_from_slice(text.as_bytes());
    data
}

/// The reverse of `encode`. `None` if the message is too short.
fn decode(data: &[u8]) -> Option<String> {
    let text = data.get(TIMESTAMP_LEN..)?;
    Some(String::from_utf8_lossy(text).into_owned())
}

/// The last 6 characters of the PeerId, to tell who is who on screen.
fn short_id(peer: &PeerId) -> String {
    let id = peer.to_base58();
    id[id.len().saturating_sub(6)..].to_string()
}

fn handle_event(swarm: &mut Swarm<NodeBehaviour>, event: SwarmEvent<NodeBehaviourEvent>) {
    match event {
        SwarmEvent::NewListenAddr { address, .. } => {
            println!("Listening on {address}/p2p/{}", swarm.local_peer_id());
        }
        SwarmEvent::ListenerClosed {
            reason: Err(error), ..
        } => {
            println!("Stopped listening (is the port in use?): {error}");
        }
        SwarmEvent::ConnectionEstablished {
            peer_id, endpoint, ..
        } => {
            println!(
                "Connection opened with {} via {}",
                short_id(&peer_id),
                endpoint.get_remote_address()
            );
        }
        SwarmEvent::ConnectionClosed {
            peer_id,
            num_established,
            ..
        } => {
            println!(
                "Connection closed with {} ({num_established} left)",
                short_id(&peer_id)
            );
        }
        SwarmEvent::OutgoingConnectionError { peer_id, error, .. } => {
            let who = peer_id.map_or_else(|| "?".to_string(), |p| short_id(&p));
            println!("Failed to connect to {who}: {error}");
        }
        SwarmEvent::IncomingConnectionError { error, .. } => {
            println!("Incoming connection failed: {error}");
        }
        SwarmEvent::Behaviour(NodeBehaviourEvent::Mdns(mdns::Event::Discovered(peers))) => {
            for (peer, address) in peers {
                println!("mDNS: found {} at {address}", short_id(&peer));
                swarm.behaviour_mut().gossipsub.add_explicit_peer(&peer);
            }
        }
        SwarmEvent::Behaviour(NodeBehaviourEvent::Mdns(mdns::Event::Expired(peers))) => {
            for (peer, _) in peers {
                swarm.behaviour_mut().gossipsub.remove_explicit_peer(&peer);
            }
        }
        SwarmEvent::Behaviour(NodeBehaviourEvent::Gossipsub(gossipsub::Event::Subscribed {
            peer_id,
            topic,
        })) => {
            println!("{} joined topic {topic}", short_id(&peer_id));
        }
        SwarmEvent::Behaviour(NodeBehaviourEvent::Gossipsub(gossipsub::Event::Message {
            message,
            ..
        })) => {
            // `source` is who signed the message, even if it was relayed by another peer.
            if let (Some(author), Some(text)) = (message.source, decode(&message.data)) {
                println!("[{}] {text}", short_id(&author));
            }
        }
        SwarmEvent::Behaviour(NodeBehaviourEvent::Ping(ping::Event {
            peer,
            result: Ok(rtt),
            ..
        })) if rtt > SLOW_PING => {
            println!("High ping with {}: {} ms", short_id(&peer), rtt.as_millis());
        }
        // Other events don't matter for now.
        _ => {}
    }
}
