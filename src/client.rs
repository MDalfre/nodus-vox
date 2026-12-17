//! Client mode: the chat itself.

use std::{
    collections::HashMap,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result};
use libp2p::{
    Multiaddr, PeerId, Swarm,
    core::transport::ListenerId,
    dcutr,
    futures::StreamExt,
    gossipsub, identify, mdns,
    multiaddr::Protocol,
    ping, relay, rendezvous,
    swarm::{ConnectionId, SwarmEvent, dial_opts::DialOpts},
};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::{
    behaviour::{ClientBehaviour, ClientBehaviourEvent},
    network, short_id,
};

const SLOW_PING: Duration = Duration::from_millis(150);
/// How often we renew the registration and ask the server for new peers.
const RENDEZVOUS_INTERVAL: Duration = Duration::from_secs(15);
/// How long a direct connection must have lasted before we drop the relayed one. Closing right
/// away can leave the other side, which may not have the direct one yet, with no connection at all.
const RELAY_GRACE: Duration = Duration::from_secs(5);
/// How many timestamp bytes go in front of the text of each message.
const TIMESTAMP_LEN: usize = 8;

pub struct Options {
    pub room: String,
    pub friend: Option<Multiaddr>,
    pub server: Option<Multiaddr>,
    pub mdns: bool,
    pub relay_first: bool,
    pub hole_punch: bool,
    pub port: u16,
}

struct Server {
    id: PeerId,
    address: Multiaddr,
    /// Only used to print "registered" once per connection.
    registered: bool,
    /// The "listener" that represents our reservation on the server's relay.
    relay_listener: Option<ListenerId>,
}

/// One open connection to a friend.
struct Link {
    peer: PeerId,
    relayed: bool,
    since: Instant,
}

/// The client state. An `impl` block gives it methods, like a Kotlin class.
struct Client {
    swarm: Swarm<ClientBehaviour>,
    topic: gossipsub::IdentTopic,
    namespace: rendezvous::Namespace,
    server: Option<Server>,
    relay_first: bool,
    /// Open connections, to know when a relayed one is no longer needed.
    links: HashMap<ConnectionId, Link>,
}

pub async fn run(options: Options) -> Result<()> {
    let mut client = Client::new(&options)?;
    println!("My PeerId: {}", client.swarm.local_peer_id());

    if let Some(address) = options.friend {
        println!("Connecting to {address}...");
        client.swarm.dial(address)?;
    }

    println!(
        "Room \"{}\". Type and press Enter (Ctrl+C quits).",
        options.room
    );
    let mut keyboard = BufReader::new(tokio::io::stdin()).lines();
    // The first tick fires immediately, which connects us to the server.
    let mut timer = tokio::time::interval(RENDEZVOUS_INTERVAL);

    loop {
        // Waits for whatever happens first: a typed line, a network event or the timer.
        tokio::select! {
            line = keyboard.next_line() => {
                match line? {
                    Some(text) => client.publish(text.trim()),
                    None => break, // input was closed
                }
            }
            event = client.swarm.select_next_some() => client.handle_event(event),
            _ = timer.tick() => {
                client.drop_redundant_relays();
                client.refresh_rendezvous();
            }
        }
    }

    Ok(())
}

impl Client {
    fn new(options: &Options) -> Result<Self> {
        let server = options
            .server
            .clone()
            .map(|address| {
                let id = address
                    .iter()
                    .find_map(|part| match part {
                        Protocol::P2p(id) => Some(id),
                        _ => None,
                    })
                    .context("the server address must end in /p2p/<PeerId>")?;
                anyhow::Ok(Server {
                    id,
                    address,
                    registered: false,
                    relay_listener: None,
                })
            })
            .transpose()?;

        let room = format!("nodusvox/room/{}", options.room);
        let topic = gossipsub::IdentTopic::new(room.clone());
        let namespace = rendezvous::Namespace::new(room).context("room name is too long")?;

        let mut swarm = network::build_client_swarm(options.mdns, options.hole_punch)?;
        swarm.behaviour_mut().gossipsub.subscribe(&topic)?;
        network::listen(&mut swarm, options.port)?;

        Ok(Self {
            swarm,
            topic,
            namespace,
            server,
            relay_first: options.relay_first,
            links: HashMap::new(),
        })
    }

    fn publish(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let result = self
            .swarm
            .behaviour_mut()
            .gossipsub
            .publish(self.topic.clone(), encode(text));

        match result {
            Ok(_) => {}
            Err(gossipsub::PublishError::NoPeersSubscribedToTopic) => {
                println!("(nobody in the room yet, message not sent)");
            }
            Err(error) => println!("Failed to send: {error}"),
        }
    }

    /// Connects to the server if needed; otherwise renews our registration and asks who is there.
    fn refresh_rendezvous(&mut self) {
        let Some(server) = &self.server else {
            return;
        };

        if !self.swarm.is_connected(&server.id) {
            let dial = DialOpts::peer_id(server.id)
                .addresses(vec![server.address.clone()])
                .build();
            // An error here only means a dial is already in progress; failures arrive as events.
            let _ = self.swarm.dial(dial);
            return;
        }

        let rendezvous = &mut self.swarm.behaviour_mut().rendezvous;
        match rendezvous.register(
            self.namespace.clone(),
            server.id,
            Some(network::REGISTRATION_TTL),
        ) {
            // No address to publish yet: the next call, or the next tick, will register.
            Ok(()) | Err(rendezvous::client::RegisterError::NoExternalAddresses) => {}
            Err(error) => println!("Could not register: {error}"),
        }
        rendezvous.discover(Some(self.namespace.clone()), None, None, server.id);
    }

    /// Asks the server for a relay slot, so that others can reach us through it.
    fn reserve_relay_slot(&mut self) {
        let Some(server) = &mut self.server else {
            return;
        };
        if server.relay_listener.is_some() {
            return;
        }
        // "<server address>/p2p-circuit" means "listen through this server".
        let circuit = server.address.clone().with(Protocol::P2pCircuit);
        match self.swarm.listen_on(circuit) {
            Ok(listener) => server.relay_listener = Some(listener),
            Err(error) => println!("Could not use the relay: {error}"),
        }
    }

    /// Keeps the traffic off the server: closes relayed connections to friends we already reach
    /// directly.
    fn drop_redundant_relays(&mut self) {
        let reached_directly = |peer: PeerId| {
            self.links.values().any(|link| {
                link.peer == peer && !link.relayed && link.since.elapsed() >= RELAY_GRACE
            })
        };
        let redundant: Vec<ConnectionId> = self
            .links
            .iter()
            .filter(|(_, link)| link.relayed && reached_directly(link.peer))
            .map(|(id, _)| *id)
            .collect();
        for id in redundant {
            self.swarm.close_connection(id);
        }
    }

    fn handle_event(&mut self, event: SwarmEvent<ClientBehaviourEvent>) {
        match event {
            SwarmEvent::NewListenAddr { address, .. } => {
                // Relay addresses are published by the relay protocol itself. Direct ones we
                // publish on the rendezvous server here.
                if !is_relayed(&address) {
                    println!("Listening on {address}/p2p/{}", self.swarm.local_peer_id());
                    if !self.relay_first && !is_loopback(&address) {
                        self.swarm.add_external_address(address);
                    }
                }
            }
            SwarmEvent::ListenerClosed {
                listener_id,
                reason,
                ..
            } => {
                if let Err(error) = reason {
                    println!("Stopped listening: {error}");
                }
                // Lost the reservation: forget it, so that we ask again later.
                if let Some(server) = &mut self.server
                    && server.relay_listener == Some(listener_id)
                {
                    server.relay_listener = None;
                }
            }
            SwarmEvent::ConnectionEstablished {
                peer_id,
                connection_id,
                endpoint,
                ..
            } => {
                let kind = if endpoint.is_relayed() {
                    "relayed"
                } else {
                    "direct"
                };
                println!(
                    "Connection opened with {} ({kind}) via {}",
                    short_id(&peer_id),
                    endpoint.get_remote_address()
                );
                let link = Link {
                    peer: peer_id,
                    relayed: endpoint.is_relayed(),
                    since: Instant::now(),
                };
                self.links.insert(connection_id, link);
            }
            SwarmEvent::ConnectionClosed {
                peer_id,
                connection_id,
                num_established,
                ..
            } => {
                println!(
                    "Connection closed with {} ({num_established} left)",
                    short_id(&peer_id)
                );
                self.links.remove(&connection_id);
                if let Some(server) = &mut self.server
                    && server.id == peer_id
                    && num_established == 0
                {
                    server.registered = false;
                }
            }
            SwarmEvent::OutgoingConnectionError { peer_id, error, .. } => {
                let who = peer_id.map_or_else(|| "?".to_string(), |p| short_id(&p));
                println!("Failed to connect to {who}: {error}");
            }
            SwarmEvent::IncomingConnectionError { error, .. } => {
                println!("Incoming connection failed: {error}");
            }
            SwarmEvent::Behaviour(event) => self.handle_protocol_event(event),
            // Other events don't matter for now.
            _ => {}
        }
    }

    fn handle_protocol_event(&mut self, event: ClientBehaviourEvent) {
        match event {
            ClientBehaviourEvent::Mdns(mdns::Event::Discovered(peers)) => {
                for (peer, address) in peers {
                    println!("mDNS: found {} at {address}", short_id(&peer));
                    self.swarm
                        .behaviour_mut()
                        .gossipsub
                        .add_explicit_peer(&peer);
                }
            }
            ClientBehaviourEvent::Mdns(mdns::Event::Expired(peers)) => {
                for (peer, _) in peers {
                    self.swarm
                        .behaviour_mut()
                        .gossipsub
                        .remove_explicit_peer(&peer);
                }
            }
            // The server tells us how it sees us. Behind a router, that is the public address.
            ClientBehaviourEvent::Identify(identify::Event::Received { peer_id, info, .. })
                if self.server.as_ref().is_some_and(|s| s.id == peer_id) =>
            {
                if !self.relay_first && !is_loopback(&info.observed_addr) {
                    self.swarm.add_external_address(info.observed_addr);
                }
                self.reserve_relay_slot();
                self.refresh_rendezvous();
            }
            // Register again right away, now including the relay address.
            ClientBehaviourEvent::Relay(relay::client::Event::ReservationReqAccepted {
                renewal: false,
                ..
            }) => {
                println!("Reachable through the server's relay");
                self.refresh_rendezvous();
            }
            ClientBehaviourEvent::Dcutr(dcutr::Event {
                remote_peer_id,
                result,
            }) => match result {
                Ok(_) => println!("Hole punch with {} succeeded", short_id(&remote_peer_id)),
                Err(error) => println!(
                    "Hole punch with {} failed, staying on the relay: {error}",
                    short_id(&remote_peer_id)
                ),
            },
            ClientBehaviourEvent::Rendezvous(event) => self.handle_rendezvous_event(event),
            ClientBehaviourEvent::Gossipsub(gossipsub::Event::Subscribed { peer_id, topic }) => {
                println!("{} joined topic {topic}", short_id(&peer_id));
            }
            ClientBehaviourEvent::Gossipsub(gossipsub::Event::Message { message, .. }) => {
                // `source` is who signed the message, even if another peer relayed it.
                if let (Some(author), Some(text)) = (message.source, decode(&message.data)) {
                    println!("[{}] {text}", short_id(&author));
                }
            }
            ClientBehaviourEvent::Ping(ping::Event {
                peer,
                result: Ok(rtt),
                ..
            }) if rtt > SLOW_PING => {
                println!("High ping with {}: {} ms", short_id(&peer), rtt.as_millis());
            }
            _ => {}
        }
    }

    fn handle_rendezvous_event(&mut self, event: rendezvous::client::Event) {
        match event {
            rendezvous::client::Event::Registered { namespace, .. } => {
                if let Some(server) = &mut self.server
                    && !server.registered
                {
                    server.registered = true;
                    println!("Registered on the server, room {namespace}");
                }
            }
            rendezvous::client::Event::Discovered { registrations, .. } => {
                for registration in registrations {
                    let peer = registration.record.peer_id();
                    if peer == *self.swarm.local_peer_id() || self.swarm.is_connected(&peer) {
                        continue;
                    }
                    let mut addresses = registration.record.addresses().to_vec();
                    if self.relay_first {
                        addresses.retain(is_relayed);
                    }
                    if addresses.is_empty() {
                        continue;
                    }
                    println!("Rendezvous: found {}", short_id(&peer));
                    // All addresses are tried at once and the first one to answer wins. On a
                    // local network that is normally a direct one.
                    let dial = DialOpts::peer_id(peer).addresses(addresses).build();
                    // Same as for the server: only fails if already dialing.
                    let _ = self.swarm.dial(dial);
                }
            }
            rendezvous::client::Event::RegisterFailed { error, .. } => {
                println!("The server refused our registration: {error:?}");
            }
            rendezvous::client::Event::DiscoverFailed { error, .. } => {
                println!("The server could not list the room: {error:?}");
            }
            rendezvous::client::Event::Expired { .. } => {}
        }
    }
}

/// `true` for addresses that go through a relay.
fn is_relayed(address: &Multiaddr) -> bool {
    address
        .iter()
        .any(|part| matches!(part, Protocol::P2pCircuit))
}

/// `true` for 127.0.0.1 addresses, which are useless to other machines.
fn is_loopback(address: &Multiaddr) -> bool {
    address
        .iter()
        .any(|part| matches!(part, Protocol::Ip4(ip) if ip.is_loopback()))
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
