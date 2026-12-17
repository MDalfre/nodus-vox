//! Client mode: the chat itself.

use std::{
    collections::HashMap,
    time::{Duration, Instant},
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
use tokio::io::{AsyncBufReadExt, BufReader, Lines, Stdin};

use crate::{
    behaviour::{ClientBehaviour, ClientBehaviourEvent},
    invite::Invite,
    message::{Content, MAX_NICK_CHARS, Message, RoomCipher, valid_nick},
    network, short_id,
};

const SLOW_PING: Duration = Duration::from_millis(150);
/// How often we renew the registration and ask the server for new peers.
const RENDEZVOUS_INTERVAL: Duration = Duration::from_secs(15);
/// How long a direct connection must have lasted before we drop the relayed one. Closing right
/// away can leave the other side, which may not have the direct one yet, with no connection at all.
const RELAY_GRACE: Duration = Duration::from_secs(5);

pub struct Options {
    pub invite: Invite,
    pub nick: Option<String>,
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
    cipher: RoomCipher,
    nick: String,
    /// Nicknames of the friends who have said something (or hello).
    nicks: HashMap<PeerId, String>,
}

pub async fn run(options: Options) -> Result<()> {
    let mut keyboard = BufReader::new(tokio::io::stdin()).lines();
    // Asked before going online, so that nobody sees us without a name.
    let nick = match &options.nick {
        Some(nick) => valid_nick(nick)
            .with_context(|| format!("the nickname needs 1 to {MAX_NICK_CHARS} characters"))?,
        None => ask_nick(&mut keyboard).await?,
    };
    let mut client = Client::new(&options, nick)?;
    println!("My PeerId: {}", client.swarm.local_peer_id());

    if let Some(address) = options.friend {
        println!("Connecting to {address}...");
        client.swarm.dial(address)?;
    }

    println!(
        "You are {}. Type and press Enter (Ctrl+C quits).",
        client.nick
    );
    // The first tick fires immediately, which connects us to the server.
    let mut timer = tokio::time::interval(RENDEZVOUS_INTERVAL);

    loop {
        // Waits for whatever happens first: a typed line, a network event or the timer.
        tokio::select! {
            line = keyboard.next_line() => {
                match line? {
                    Some(text) => client.say(text.trim()),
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

async fn ask_nick(keyboard: &mut Lines<BufReader<Stdin>>) -> Result<String> {
    loop {
        println!("Your nickname:");
        let line = keyboard.next_line().await?.context("no nickname given")?;
        match valid_nick(&line) {
            Some(nick) => return Ok(nick),
            None => println!("Use 1 to {MAX_NICK_CHARS} characters."),
        }
    }
}

impl Client {
    fn new(options: &Options, nick: String) -> Result<Self> {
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

        let room = options.invite.topic();
        let topic = gossipsub::IdentTopic::new(room.clone());
        let namespace = rendezvous::Namespace::new(room).context("room topic is too long")?;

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
            cipher: RoomCipher::new(options.invite.key),
            nick,
            nicks: HashMap::new(),
        })
    }

    fn say(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        match self.publish(Content::Text(text.to_string())) {
            Ok(()) => {}
            Err(gossipsub::PublishError::NoPeersSubscribedToTopic) => {
                println!("(nobody in the room yet, message not sent)");
            }
            Err(error) => println!("Failed to send: {error}"),
        }
    }

    fn publish(&mut self, content: Content) -> Result<(), gossipsub::PublishError> {
        let message = Message {
            nick: self.nick.clone(),
            content,
        };
        let Some(payload) = self.cipher.seal(&message) else {
            println!("Could not encrypt the message");
            return Ok(());
        };
        self.swarm
            .behaviour_mut()
            .gossipsub
            .publish(self.topic.clone(), payload)?;
        Ok(())
    }

    /// "Nick (short id)": nicknames are chosen freely, the id tells apart two equal ones.
    fn name(&self, peer: &PeerId) -> String {
        match self.nicks.get(peer) {
            Some(nick) => format!("{nick} ({})", short_id(peer)),
            None => short_id(peer),
        }
    }

    fn receive(&mut self, author: PeerId, payload: &[u8]) {
        // Ignores whatever was not encrypted with our room key.
        let Some(message) = self.cipher.open(payload) else {
            return;
        };
        let is_new = self.nicks.insert(author, message.nick).is_none();
        if is_new {
            println!("* {} is in the room", self.name(&author));
        }
        if let Content::Text(text) = message.content {
            println!("[{}] {text}", self.name(&author));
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
                if num_established == 0 && self.nicks.contains_key(&peer_id) {
                    println!("* {} left", self.name(&peer_id));
                    self.nicks.remove(&peer_id);
                }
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
            // Someone arrived: introduce ourselves.
            ClientBehaviourEvent::Gossipsub(gossipsub::Event::Subscribed { topic, .. })
                if topic == self.topic.hash() =>
            {
                if let Err(error) = self.publish(Content::Hello) {
                    println!("Could not say hello: {error}");
                }
            }
            ClientBehaviourEvent::Gossipsub(gossipsub::Event::Message { message, .. }) => {
                // `source` is who signed the message, even if another peer relayed it.
                if let Some(author) = message.source {
                    self.receive(author, &message.data);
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
