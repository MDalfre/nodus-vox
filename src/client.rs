//! Client mode: the chat itself.

use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use libp2p::{
    Multiaddr, PeerId, Swarm,
    core::transport::ListenerId,
    dcutr,
    futures::StreamExt,
    gossipsub, identify, kad, mdns,
    multiaddr::Protocol,
    ping, relay, rendezvous,
    swarm::{ConnectionId, SwarmEvent, dial_opts::DialOpts},
};
use tokio::io::{AsyncBufReadExt, BufReader, Lines, Stdin};

use crate::{
    behaviour::{ClientBehaviour, ClientBehaviourEvent},
    message::{Content, MAX_NICK_CHARS, Message, RoomCipher, valid_nick},
    network, short_id,
    store::{KnownPeer, Profile, SavedRoom, Store},
};

const SLOW_PING: Duration = Duration::from_millis(150);
/// How often we renew the registration and ask the server for new peers.
const RENDEZVOUS_INTERVAL: Duration = Duration::from_secs(15);
/// How long a direct connection must have lasted before we drop the relayed one. Closing right
/// away can leave the other side, which may not have the direct one yet, with no connection at all.
const RELAY_GRACE: Duration = Duration::from_secs(5);

pub struct Options {
    /// Room to type into at the start (default: the first one).
    pub current: Option<String>,
    pub nick: Option<String>,
    /// Overrides the server of every room.
    pub server: Option<Multiaddr>,
    pub friend: Option<Multiaddr>,
    pub mdns: bool,
    pub relay_first: bool,
    pub hole_punch: bool,
    pub port: u16,
}

struct Server {
    id: PeerId,
    address: Multiaddr,
    /// The "listener" that represents our reservation on the server's relay.
    relay_listener: Option<ListenerId>,
}

/// A room we are in.
struct Room {
    name: String,
    topic: gossipsub::IdentTopic,
    namespace: rendezvous::Namespace,
    cipher: RoomCipher,
    /// Where this room meets, if anywhere besides the local network.
    server: Option<PeerId>,
    /// Only used to print "registered" once per connection.
    registered: bool,
    /// Nicknames of the friends who have said something (or hello).
    nicks: HashMap<PeerId, String>,
}

impl Room {
    fn new(saved: &SavedRoom, server: Option<PeerId>) -> Result<Self> {
        let invite = saved.invite()?;
        let topic = invite.topic();
        Ok(Self {
            name: saved.name.clone(),
            namespace: rendezvous::Namespace::new(topic.clone())
                .context("room topic is too long")?,
            topic: gossipsub::IdentTopic::new(topic),
            cipher: RoomCipher::new(invite.key),
            server,
            registered: false,
            nicks: HashMap::new(),
        })
    }

    /// "Nick (short id)": nicknames are chosen freely, the id tells apart two equal ones.
    fn name_of(&self, peer: &PeerId) -> String {
        match self.nicks.get(peer) {
            Some(nick) => format!("{nick} ({})", short_id(peer)),
            None => short_id(peer),
        }
    }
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
    rooms: Vec<Room>,
    /// Index in `rooms` of the one we are typing into.
    current: usize,
    servers: Vec<Server>,
    nick: String,
    relay_first: bool,
    /// Open connections, to know when a relayed one is no longer needed.
    links: HashMap<ConnectionId, Link>,
    /// Direct addresses of the peers we are connected to, to be remembered if they are friends.
    addresses: HashMap<PeerId, Vec<Multiaddr>>,
    store: Store,
    profile: Profile,
}

pub async fn run(options: Options, store: Store, mut profile: Profile) -> Result<()> {
    let mut keyboard = BufReader::new(tokio::io::stdin()).lines();
    // Asked before going online, so that nobody sees us without a name.
    let nick = match options.nick.as_deref().or(profile.nick.as_deref()) {
        Some(nick) => valid_nick(nick)
            .with_context(|| format!("the nickname needs 1 to {MAX_NICK_CHARS} characters"))?,
        None => ask_nick(&mut keyboard).await?,
    };
    if profile.nick.as_ref() != Some(&nick) {
        profile.nick = Some(nick.clone());
        store.save(&profile)?;
    }

    let mut client = Client::new(&options, store, profile, nick)?;
    println!("My PeerId: {}", client.swarm.local_peer_id());

    if let Some(address) = options.friend {
        println!("Connecting to {address}...");
        client.swarm.dial(address)?;
    }

    println!(
        "You are {}. Type and press Enter (/help for commands, Ctrl+C quits).",
        client.nick
    );
    client.show_rooms();
    // The first tick fires immediately, which connects us to the server.
    let mut timer = tokio::time::interval(RENDEZVOUS_INTERVAL);

    loop {
        // Waits for whatever happens first: a typed line, a network event or the timer.
        tokio::select! {
            line = keyboard.next_line() => {
                match line? {
                    Some(text) => client.typed(text.trim()),
                    None => break, // input was closed
                }
            }
            event = client.swarm.select_next_some() => client.handle_event(event),
            _ = timer.tick() => {
                client.drop_redundant_relays();
                client.dial_known_peers();
                client.refresh_rendezvous();
                client.search_dht();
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
    fn new(options: &Options, store: Store, profile: Profile, nick: String) -> Result<Self> {
        let mut servers: Vec<Server> = Vec::new();
        let mut rooms = Vec::new();

        for saved in &profile.rooms {
            let address = match &options.server {
                Some(address) => Some(address.clone()),
                None => saved.invite()?.server,
            };
            let server = address
                .map(|address| {
                    let id = address
                        .iter()
                        .find_map(|part| match part {
                            Protocol::P2p(id) => Some(id),
                            _ => None,
                        })
                        .context("the server address must end in /p2p/<PeerId>")?;
                    // Rooms often share a server: keep it only once.
                    if !servers.iter().any(|server| server.id == id) {
                        servers.push(Server {
                            id,
                            address,
                            relay_listener: None,
                        });
                    }
                    anyhow::Ok(id)
                })
                .transpose()?;
            rooms.push(Room::new(saved, server)?);
        }

        let current = match &options.current {
            Some(name) => rooms
                .iter()
                .position(|room| room.name == *name)
                .unwrap_or(0),
            None => 0,
        };

        let mut swarm =
            network::build_client_swarm(store.identity()?, options.mdns, options.hole_punch)?;
        for room in &rooms {
            swarm.behaviour_mut().gossipsub.subscribe(&room.topic)?;
        }
        network::listen(&mut swarm, options.port)?;

        Ok(Self {
            swarm,
            rooms,
            current,
            servers,
            nick,
            relay_first: options.relay_first,
            links: HashMap::new(),
            addresses: HashMap::new(),
            store,
            profile,
        })
    }

    /// A line from the keyboard: a command or a message to the current room.
    fn typed(&mut self, line: &str) {
        match line.split_once(' ').unwrap_or((line, "")) {
            ("", _) => {}
            ("/help", _) => println!(
                "/rooms          list your rooms\n\
                 /room <name>    type into another room\n\
                 To create, join or leave rooms, quit and use `nodusvox --help`."
            ),
            ("/rooms", _) => self.show_rooms(),
            ("/room", name) => match self.rooms.iter().position(|r| r.name == name.trim()) {
                Some(index) => {
                    self.current = index;
                    println!("Now typing into \"{}\"", self.rooms[index].name);
                }
                None => println!("No room called \"{}\"", name.trim()),
            },
            (command, _) if command.starts_with('/') => println!("Unknown command: {command}"),
            _ => match self.publish(self.current, Content::Text(line.to_string())) {
                Ok(()) => {}
                Err(gossipsub::PublishError::NoPeersSubscribedToTopic) => {
                    println!("(nobody in the room yet, message not sent)");
                }
                Err(error) => println!("Failed to send: {error}"),
            },
        }
    }

    fn show_rooms(&self) {
        for (index, room) in self.rooms.iter().enumerate() {
            let marker = if index == self.current { ">" } else { " " };
            println!("{marker} {} ({} online)", room.name, room.nicks.len());
        }
    }

    fn publish(&mut self, room: usize, content: Content) -> Result<(), gossipsub::PublishError> {
        let room = &self.rooms[room];
        let message = Message {
            nick: self.nick.clone(),
            content,
        };
        let Some(payload) = room.cipher.seal(&message) else {
            println!("Could not encrypt the message");
            return Ok(());
        };
        self.swarm
            .behaviour_mut()
            .gossipsub
            .publish(room.topic.clone(), payload)?;
        Ok(())
    }

    fn room_with_topic(&self, topic: &gossipsub::TopicHash) -> Option<usize> {
        self.rooms
            .iter()
            .position(|room| room.topic.hash() == *topic)
    }

    fn receive(&mut self, author: PeerId, topic: &gossipsub::TopicHash, payload: &[u8]) {
        let Some(index) = self.room_with_topic(topic) else {
            return;
        };
        // The room name is only worth showing when there is more than one.
        let label = if self.rooms.len() > 1 {
            format!("#{} ", self.rooms[index].name)
        } else {
            String::new()
        };
        let room = &mut self.rooms[index];
        // Ignores whatever was not encrypted with the room key.
        let Some(message) = room.cipher.open(payload) else {
            return;
        };
        if room.nicks.insert(author, message.nick).is_none() {
            println!("{label}* {} is in the room", room.name_of(&author));
        }
        if let Content::Text(text) = message.content {
            println!("{label}[{}] {text}", room.name_of(&author));
        }
        self.remember(author);
    }

    /// Keeps a connection address that works from our side.
    fn add_address(&mut self, peer: PeerId, address: Multiaddr) {
        let mut address = address;
        // Stored without the trailing /p2p/<id>: the id is kept next to it.
        if matches!(address.iter().last(), Some(Protocol::P2p(_))) {
            address.pop();
        }
        if is_relayed(&address) || is_loopback(&address) {
            return;
        }
        let known = self.addresses.entry(peer).or_default();
        if !known.contains(&address) {
            known.push(address);
        }
    }

    /// Saves where a friend (someone who spoke in one of our rooms) can be found.
    fn remember(&mut self, peer: PeerId) {
        let rooms: Vec<String> = self
            .rooms
            .iter()
            .filter(|room| room.nicks.contains_key(&peer))
            .map(|room| room.topic.to_string())
            .collect();
        let Some(addresses) = self.addresses.get(&peer) else {
            return;
        };
        if rooms.is_empty() || addresses.is_empty() {
            return;
        }
        let known = KnownPeer {
            id: peer.to_base58(),
            addresses: addresses.iter().map(ToString::to_string).collect(),
            rooms,
        };
        if self.profile.remember_peer(known)
            && let Err(error) = self.store.save(&self.profile)
        {
            println!("Could not save the profile: {error}");
        }
    }

    /// Tries the friends we saw before, without asking any server.
    fn dial_known_peers(&mut self) {
        // `--relay-first` is a test of the server path: skip the shortcut.
        if self.relay_first {
            return;
        }
        for known in &self.profile.peers {
            let shares_a_room = self
                .rooms
                .iter()
                .any(|room| known.rooms.contains(&room.topic.to_string()));
            let Ok(id) = known.id.parse::<PeerId>() else {
                continue;
            };
            if !shares_a_room || self.swarm.is_connected(&id) {
                continue;
            }
            let addresses = known
                .addresses
                .iter()
                .filter_map(|address| address.parse().ok())
                .collect();
            let dial = DialOpts::peer_id(id).addresses(addresses).build();
            // Only fails if already dialing; a friend who is offline fails later, silently.
            let _ = self.swarm.dial(dial);
        }
    }

    /// Plan B to find a room without the server: announce ourselves on the DHT and ask the
    /// friends we are connected to who else is there.
    fn search_dht(&mut self) {
        if self.relay_first {
            return;
        }
        let kad = &mut self.swarm.behaviour_mut().kad;
        for room in &self.rooms {
            let key = kad::RecordKey::new(&room.topic.to_string());
            // Fails only when the local store is full, far beyond a handful of rooms.
            let _ = kad.start_providing(key.clone());
            kad.get_providers(key);
        }
    }

    /// The DHT found people in one of our rooms: connect to the ones we do not have yet.
    fn dial_providers(&mut self, providers: impl IntoIterator<Item = PeerId>) {
        for peer in providers {
            if peer == *self.swarm.local_peer_id() || self.swarm.is_connected(&peer) {
                continue;
            }
            // No addresses here: the `kad` behaviour supplies the ones it learned.
            if self.swarm.dial(DialOpts::peer_id(peer).build()).is_ok() {
                println!("DHT: found {}", short_id(&peer));
            }
        }
    }

    fn is_known(&self, peer: &PeerId) -> bool {
        let id = peer.to_base58();
        self.profile.peers.iter().any(|known| known.id == id)
    }

    /// For each room: connects to its server if needed; otherwise renews our registration and
    /// asks who is there.
    fn refresh_rendezvous(&mut self) {
        for server in &self.servers {
            if !self.swarm.is_connected(&server.id) {
                let dial = DialOpts::peer_id(server.id)
                    .addresses(vec![server.address.clone()])
                    .build();
                // An error here only means a dial is already in progress.
                let _ = self.swarm.dial(dial);
            }
        }

        for room in &self.rooms {
            let Some(server) = room.server else {
                continue;
            };
            if !self.swarm.is_connected(&server) {
                continue;
            }
            let rendezvous = &mut self.swarm.behaviour_mut().rendezvous;
            match rendezvous.register(
                room.namespace.clone(),
                server,
                Some(network::REGISTRATION_TTL),
            ) {
                // No address to publish yet: the next call, or the next tick, will register.
                Ok(()) | Err(rendezvous::client::RegisterError::NoExternalAddresses) => {}
                Err(error) => println!("Could not register: {error}"),
            }
            rendezvous.discover(Some(room.namespace.clone()), None, None, server);
        }
    }

    /// Asks each server for a relay slot, so that others can reach us through it.
    fn reserve_relay_slots(&mut self) {
        for server in &mut self.servers {
            if server.relay_listener.is_some() || !self.swarm.is_connected(&server.id) {
                continue;
            }
            // "<server address>/p2p-circuit" means "listen through this server".
            let circuit = server.address.clone().with(Protocol::P2pCircuit);
            match self.swarm.listen_on(circuit) {
                Ok(listener) => server.relay_listener = Some(listener),
                Err(error) => println!("Could not use the relay: {error}"),
            }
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
                for server in &mut self.servers {
                    if server.relay_listener == Some(listener_id) {
                        server.relay_listener = None;
                    }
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
                // An address we dialed successfully is worth remembering.
                if endpoint.is_dialer() {
                    self.add_address(peer_id, endpoint.get_remote_address().clone());
                }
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
                if num_established == 0 {
                    for room in &mut self.rooms {
                        if room.server == Some(peer_id) {
                            room.registered = false;
                        }
                        if room.nicks.contains_key(&peer_id) {
                            println!("* {} left {}", room.name_of(&peer_id), room.name);
                            room.nicks.remove(&peer_id);
                        }
                    }
                }
            }
            SwarmEvent::OutgoingConnectionError { peer_id, error, .. } => {
                // Remembered friends are often just offline: not worth a line every 15 s.
                if !peer_id.is_some_and(|peer| self.is_known(&peer)) {
                    let who = peer_id.map_or_else(|| "?".to_string(), |p| short_id(&p));
                    println!("Failed to connect to {who}: {error}");
                }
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
                if self.servers.iter().any(|server| server.id == peer_id) =>
            {
                if !self.relay_first && !is_loopback(&info.observed_addr) {
                    self.swarm.add_external_address(info.observed_addr);
                }
                self.reserve_relay_slots();
                self.refresh_rendezvous();
            }
            // A friend tells us the addresses it listens on.
            ClientBehaviourEvent::Identify(identify::Event::Received { peer_id, info, .. }) => {
                // Only peers that speak our DHT go into its routing table.
                let speaks_dht = info.protocols.contains(&network::DHT_PROTOCOL);
                for address in info.listen_addrs {
                    if speaks_dht && !is_loopback(&address) {
                        let kad = &mut self.swarm.behaviour_mut().kad;
                        kad.add_address(&peer_id, address.clone());
                    }
                    self.add_address(peer_id, address);
                }
                self.remember(peer_id);
                if speaks_dht {
                    self.search_dht();
                }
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
            ClientBehaviourEvent::Kad(kad::Event::OutboundQueryProgressed {
                result:
                    kad::QueryResult::GetProviders(Ok(kad::GetProvidersOk::FoundProviders {
                        providers,
                        ..
                    })),
                ..
            }) => self.dial_providers(providers),
            ClientBehaviourEvent::Rendezvous(event) => self.handle_rendezvous_event(event),
            // Someone arrived: introduce ourselves.
            ClientBehaviourEvent::Gossipsub(gossipsub::Event::Subscribed { topic, .. }) => {
                if let Some(room) = self.room_with_topic(&topic)
                    && let Err(error) = self.publish(room, Content::Hello)
                {
                    println!("Could not say hello: {error}");
                }
            }
            ClientBehaviourEvent::Gossipsub(gossipsub::Event::Message { message, .. }) => {
                // `source` is who signed the message, even if another peer relayed it.
                if let Some(author) = message.source {
                    self.receive(author, &message.topic, &message.data);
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
                if let Some(room) = self.rooms.iter_mut().find(|r| r.namespace == namespace)
                    && !room.registered
                {
                    room.registered = true;
                    println!("Registered on the server: {}", room.name);
                }
            }
            rendezvous::client::Event::Discovered { registrations, .. } => {
                let mut seen = HashSet::new();
                for registration in registrations {
                    let peer = registration.record.peer_id();
                    if !seen.insert(peer)
                        || peer == *self.swarm.local_peer_id()
                        || self.swarm.is_connected(&peer)
                    {
                        continue;
                    }
                    let mut addresses = registration.record.addresses().to_vec();
                    if self.relay_first {
                        addresses.retain(is_relayed);
                    }
                    if addresses.is_empty() {
                        continue;
                    }
                    // All addresses are tried at once and the first one to answer wins. On a
                    // local network that is normally a direct one.
                    let dial = DialOpts::peer_id(peer).addresses(addresses).build();
                    // Fails if we are already dialing (found through another room).
                    if self.swarm.dial(dial).is_ok() {
                        println!("Rendezvous: found {}", short_id(&peer));
                    }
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
