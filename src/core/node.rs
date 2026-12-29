//! The running node: owns the network and reacts to commands, network events and a timer.

use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use libp2p::{
    Multiaddr, PeerId, Swarm,
    core::{ConnectedPoint, transport::ListenerId},
    dcutr,
    futures::StreamExt,
    gossipsub, identify, kad, mdns,
    multiaddr::Protocol,
    ping, relay, rendezvous, request_response,
    swarm::{
        ConnectionId, FromSwarm, NetworkBehaviour, SwarmEvent,
        behaviour::ConnectionEstablished,
        behaviour::NewExternalAddrCandidate,
        dial_opts::{DialOpts, PeerCondition},
    },
};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use super::{
    api::{Command, Discovery, Event, Friend, ServerChoice, short_id},
    behaviour::{ClientBehaviour, ClientBehaviourEvent},
    image::{self, ImageRequest, MAX_IMAGE_BYTES, MAX_PREVIEW_BYTES, image_type},
    invite::Invite,
    message::{Content, MAX_NICK_CHARS, Message, valid_nick},
    network,
    room::Room,
    store::{KnownPeer, Profile, SavedRoom, Store},
};

const SLOW_PING: Duration = Duration::from_millis(150);
/// How often we renew the registration and ask the server for new peers.
const RENDEZVOUS_INTERVAL: Duration = Duration::from_secs(15);
/// How long a direct connection must have lasted before we drop the relayed one. Closing right
/// away can leave the other side, which may not have the direct one yet, with no connection at all.
const RELAY_GRACE: Duration = Duration::from_secs(5);
/// Two connections to a friend this close in time are both of us dialing at once, not a restart.
const DIAL_GRACE: Duration = Duration::from_secs(2);
/// How long after an arrival in a room we keep saying hello (on each rendezvous tick). A friend
/// whose only hello was lost would otherwise stay invisible until someone restarts; repeating it
/// forever would eat the relay circuit's 1 MiB.
const HELLO_REPEAT_FOR: Duration = Duration::from_secs(120);
/// Once `HELLO_REPEAT_FOR` is over, a connected friend we still do not see in a room is told about
/// our rooms only on every so many ticks (2 minutes): they are most likely in another room.
const SLOW_ANNOUNCE_TICKS: u32 = 8;
/// Right after we connect to a friend or enter a room, a friend we do not see there is asked again
/// this often, instead of on the next rendezvous tick: the first messages do get lost now and then,
/// and up to 15 s alone in a room looks like a bug.
const QUICK_ANNOUNCE_INTERVAL: Duration = Duration::from_secs(1);
const QUICK_ANNOUNCE_FOR: Duration = Duration::from_secs(15);

pub struct Config {
    pub nick: String,
    /// Overrides the server of every room.
    pub server: Option<Multiaddr>,
    pub friend: Option<Multiaddr>,
    pub mdns: bool,
    pub relay_first: bool,
    pub hole_punch: bool,
    pub port: u16,
    /// Enter every saved room at once. Otherwise they wait for `Command::SetActive`.
    pub join_all: bool,
}

/// What an adapter holds. Dropping `commands` shuts the node down.
pub struct Node {
    pub id: PeerId,
    pub commands: UnboundedSender<Command>,
    pub events: UnboundedReceiver<Event>,
}

struct Server {
    /// Unknown until the first connection when only the IP was given.
    id: Option<PeerId>,
    address: Multiaddr,
    /// The dial in progress, to recognise its outcome.
    dialing: Option<ConnectionId>,
    /// The "listener" that represents our reservation on the server's relay.
    relay_listener: Option<ListenerId>,
    /// What it calls itself (`--name` on the server), once identify tells us.
    name: Option<String>,
    /// We already said it cannot be reached: a dial fails every 15 s, one event is enough.
    reported_unreachable: bool,
}

/// One open connection to a friend.
struct Link {
    peer: PeerId,
    relayed: bool,
    since: Instant,
}

/// The node state. An `impl` block gives it methods, like a Kotlin class.
struct Worker {
    swarm: Swarm<ClientBehaviour>,
    rooms: Vec<Room>,
    servers: Vec<Server>,
    nick: String,
    server_override: Option<Multiaddr>,
    relay_first: bool,
    join_all: bool,
    /// Open connections, to know when a relayed one is no longer needed.
    links: HashMap<ConnectionId, Link>,
    /// Timer ticks so far, for what is not done on every one.
    ticks: u32,
    /// Direct addresses of the peers we are connected to, to be remembered if they are friends.
    addresses: HashMap<PeerId, Vec<Multiaddr>>,
    /// How the server last saw us, to report only changes.
    public_address: Option<Multiaddr>,
    /// Friends the DHT found that we are still trying to reach, to report each only once.
    searching: HashSet<PeerId>,
    /// Dials in progress to friends the server listed, to have only one at a time for each.
    server_dials: HashMap<PeerId, ConnectionId>,
    /// Images on their way, to say who did not get theirs.
    images_out: HashMap<request_response::OutboundRequestId, (String, Friend)>,
    store: Store,
    profile: Profile,
    events: UnboundedSender<Event>,
}

/// Goes online, enters every saved room and keeps running in a background task (a coroutine).
pub fn start(config: Config, store: Store, profile: Profile) -> Result<Node> {
    let (worker, events) = build(config, store, profile)?;
    let id = *worker.swarm.local_peer_id();
    let (commands, command_receiver) = unbounded_channel();
    tokio::spawn(worker.run(command_receiver));

    Ok(Node {
        id,
        commands,
        events,
    })
}

/// Everything `start` does before the background task.
fn build(
    config: Config,
    store: Store,
    mut profile: Profile,
) -> Result<(Worker, UnboundedReceiver<Event>)> {
    let nick = valid_nick(&config.nick)
        .with_context(|| format!("the nickname needs 1 to {MAX_NICK_CHARS} characters"))?;
    if profile.nick.as_ref() != Some(&nick) {
        profile.nick = Some(nick.clone());
        store.save(&profile)?;
    }

    let mut swarm = network::build_client_swarm(store.identity()?, config.mdns, config.hole_punch)?;
    network::listen(&mut swarm, config.port)?;

    let (event_sender, events) = unbounded_channel();
    let mut worker = Worker {
        swarm,
        rooms: Vec::new(),
        servers: Vec::new(),
        nick,
        server_override: config.server,
        relay_first: config.relay_first,
        join_all: config.join_all,
        links: HashMap::new(),
        ticks: 0,
        addresses: HashMap::new(),
        public_address: None,
        searching: HashSet::new(),
        server_dials: HashMap::new(),
        images_out: HashMap::new(),
        store,
        profile,
        events: event_sender,
    };
    for saved in worker.profile.rooms.clone() {
        let server = worker.server_for(&saved.invite()?);
        worker.enter(&saved, server, false)?;
    }
    if let Some(address) = config.friend {
        worker.swarm.dial(address)?;
    }
    Ok((worker, events))
}

impl Worker {
    async fn run(mut self, mut commands: UnboundedReceiver<Command>) {
        // The first tick fires immediately, which connects us to the server.
        let mut timer = tokio::time::interval(RENDEZVOUS_INTERVAL);
        let mut quick_timer = tokio::time::interval(QUICK_ANNOUNCE_INTERVAL);
        loop {
            // Waits for whatever happens first: a command, a network event or the timer.
            tokio::select! {
                command = commands.recv() => match command {
                    Some(command) => self.handle_command(command),
                    None => break, // the adapter is gone
                },
                event = self.swarm.select_next_some() => self.handle_event(event),
                _ = timer.tick() => self.tick(),
                _ = quick_timer.tick() => self.announce_to_missing(QUICK_ANNOUNCE_FOR, false),
            }
        }
    }

    fn tick(&mut self) {
        self.ticks = self.ticks.wrapping_add(1);
        self.drop_redundant_relays();
        self.dial_known_peers();
        self.refresh_rendezvous();
        self.search_dht();
        let slow_tick = self.ticks.is_multiple_of(SLOW_ANNOUNCE_TICKS);
        self.announce_to_missing(HELLO_REPEAT_FOR, slow_tick);
        self.repeat_hellos();
    }

    fn emit(&self, event: Event) {
        // Fails only if the adapter stopped listening, and then there is nobody to tell.
        let _ = self.events.send(event);
    }

    fn warn(&self, warning: String) {
        self.emit(Event::Warning(warning));
    }

    /// The server to use for a saved room: the one in its invite, unless all were overridden.
    fn server_for(&self, invite: &Invite) -> Option<Multiaddr> {
        self.server_override.clone().or(invite.server.clone())
    }

    /// Starts taking part in a saved room.
    fn enter(&mut self, saved: &SavedRoom, server: Option<Multiaddr>, new: bool) -> Result<()> {
        let invite = saved.invite()?.named(&saved.name);
        let server = server.map(|address| self.add_server(address));
        let room = Room::new(saved.name.clone(), &invite, server)?;
        self.rooms.push(room);
        let index = self.rooms.len() - 1;
        self.emit(Event::RoomJoined {
            room: saved.name.clone(),
            invite,
            new,
        });
        if self.join_all {
            self.activate(index)?;
        }
        Ok(())
    }

    /// Becomes visible in a room: subscribes, says hello to whoever is already there and looks
    /// for the others.
    fn activate(&mut self, index: usize) -> Result<()> {
        let room = &mut self.rooms[index];
        if room.active {
            return Ok(());
        }
        room.active = true;
        room.arrival = Some(Instant::now());
        let topic = room.topic.clone();
        self.swarm.behaviour_mut().gossipsub.subscribe(&topic)?;
        // Fails when nobody is there yet; whoever arrives later asks for it.
        let _ = self.publish(index, Content::Hello);
        self.refresh_rendezvous();
        self.search_dht();
        Ok(())
    }

    /// Says hello again in the rooms someone came into lately, in case the first hello was lost:
    /// friends already know us, so only one who missed it sees anything (`FriendJoined`).
    fn repeat_hellos(&mut self) {
        for index in 0..self.rooms.len() {
            let room = &self.rooms[index];
            if room.active
                && room
                    .arrival
                    .is_some_and(|at| at.elapsed() < HELLO_REPEAT_FOR)
            {
                // Fails when nobody is there, which is fine.
                let _ = self.publish(index, Content::Hello);
            }
        }
    }

    /// Tells a connected friend again which rooms we are in. gossipsub does it only once, on the
    /// first connection to each peer: if that connection dies with the message on its way (several
    /// addresses are dialed at once, or a relayed connection gives way to a direct one), the friend
    /// never sends us anything and stays invisible to us, until one of us leaves and comes back.
    ///
    /// It has no function for this, so we replay the "first connection" notice, which only sends
    /// the subscriptions. The friend gets a `Subscribed` even if they knew, and answers with a hello.
    fn announce_rooms(&mut self, peer: PeerId) {
        let endpoint = ConnectedPoint::Listener {
            local_addr: Multiaddr::empty(),
            send_back_addr: Multiaddr::empty(),
        };
        self.swarm
            .behaviour_mut()
            .gossipsub
            .on_swarm_event(FromSwarm::ConnectionEstablished(ConnectionEstablished {
                peer_id: peer,
                connection_id: ConnectionId::new_unchecked(0),
                endpoint: &endpoint,
                failed_addresses: &[],
                other_established: 0,
            }));
    }

    /// Announces our rooms to the friends we are connected to but do not see in one of them, if the
    /// connection or the last arrival in the room is newer than `window`, or to all of them with
    /// `always`. Not all the time, since they may simply not be in that room.
    fn announce_to_missing(&mut self, window: Duration, always: bool) {
        let recent = |at: Instant| at.elapsed() < window;
        let missing: HashSet<PeerId> = self
            .links
            .values()
            .filter(|link| !self.is_server(&link.peer))
            .filter(|link| {
                self.rooms.iter().any(|room| {
                    room.active
                        && !room.nicks.contains_key(&link.peer)
                        && (always || recent(link.since) || room.arrival.is_some_and(recent))
                })
            })
            .map(|link| link.peer)
            .collect();
        for peer in missing {
            self.announce_rooms(peer);
        }
    }

    /// Leaves a room without forgetting it: friends see us go and we stop hearing from it.
    fn deactivate(&mut self, index: usize) {
        let room = &mut self.rooms[index];
        if !room.active {
            return;
        }
        room.active = false;
        room.registered = false;
        let topic = room.topic.clone();
        let namespace = room.namespace.clone();
        let members = std::mem::take(&mut room.nicks);
        let name = room.name.clone();
        let server = room.server.and_then(|server| self.servers[server].id);

        let behaviour = self.swarm.behaviour_mut();
        behaviour.gossipsub.unsubscribe(&topic);
        behaviour
            .kad
            .stop_providing(&kad::RecordKey::new(&topic.to_string()));
        if let Some(server) = server {
            behaviour.rendezvous.unregister(namespace, server);
        }
        for (id, nick) in members {
            self.emit(Event::FriendLeft {
                room: name.clone(),
                friend: Friend { id, nick },
            });
        }
    }

    fn set_active(&mut self, wanted: &[String]) -> Result<()> {
        for index in 0..self.rooms.len() {
            if wanted.contains(&self.rooms[index].name) {
                self.activate(index)?;
            } else {
                self.deactivate(index);
            }
        }
        Ok(())
    }

    /// Rooms often share a server: each one is kept only once. Returns its index.
    fn add_server(&mut self, mut address: Multiaddr) -> usize {
        let id = match address.iter().last() {
            Some(Protocol::P2p(id)) => {
                address.pop();
                Some(id)
            }
            _ => None,
        };
        let existing = self
            .servers
            .iter()
            .position(|server| server.address == address || (id.is_some() && server.id == id));
        existing.unwrap_or_else(|| {
            self.servers.push(Server {
                id,
                address,
                dialing: None,
                relay_listener: None,
                name: None,
                reported_unreachable: false,
            });
            self.servers.len() - 1
        })
    }

    fn is_server(&self, peer: &PeerId) -> bool {
        self.servers.iter().any(|server| server.id == Some(*peer))
    }

    /// Identify repeats itself on every connection: only a new name becomes an event.
    fn learn_server_name(&mut self, peer: PeerId, agent_version: &str) {
        let Some(name) = network::server_name(agent_version) else {
            return;
        };
        let Some(server) = self.servers.iter_mut().find(|s| s.id == Some(peer)) else {
            return;
        };
        if server.name.as_ref() == Some(&name) {
            return;
        }
        server.name = Some(name.clone());
        let address = server.address.clone();
        self.emit(Event::ServerName {
            peer,
            address,
            name,
        });
    }

    /// A dial to a server failed: a line for the log each time, an event only the first time.
    fn server_unreachable(&mut self, index: usize) {
        let server = &mut self.servers[index];
        server.dialing = None;
        let address = server.address.clone();
        let first = !std::mem::replace(&mut server.reported_unreachable, true);
        self.warn(format!("cannot reach the server at {address}"));
        if first {
            let rooms = self
                .rooms
                .iter()
                .filter(|room| room.server == Some(index))
                .map(|room| room.name.clone())
                .collect();
            self.emit(Event::ServerUnreachable { address, rooms });
        }
    }

    /// Points rooms at another server: rewrites their saved invites and dials it.
    fn change_server(&mut self, names: &[String], address: Multiaddr) -> Result<()> {
        let index = self.add_server(address.clone());
        let mut changed = Vec::new();
        for name in names {
            let saved = self
                .profile
                .rooms
                .iter_mut()
                .find(|saved| &saved.name == name)
                .with_context(|| format!("no channel named {name}"))?;
            let mut invite = saved.invite()?;
            invite.server = Some(address.clone());
            saved.invite = invite.to_string();
            changed.push((name.clone(), invite.named(name)));
        }
        self.store.save(&self.profile)?;
        for (name, invite) in changed {
            if let Some(room) = self.rooms.iter_mut().find(|room| room.name == name) {
                room.server = Some(index);
                room.registered = false;
            }
            self.emit(Event::InviteChanged { room: name, invite });
        }
        self.refresh_rendezvous();
        Ok(())
    }

    fn handle_command(&mut self, command: Command) {
        let result = match command {
            Command::Say { room, text } => {
                self.send(room, Content::Text(text));
                Ok(())
            }
            Command::SendImage { room, bytes } => {
                self.send_image(room, bytes, false);
                Ok(())
            }
            Command::SendPreview { room, bytes } => {
                self.send_image(room, bytes, true);
                Ok(())
            }
            Command::Signal { room, to, data } => {
                self.send(room, Content::Signal { to, data });
                Ok(())
            }
            Command::CreateRoom { name, server } => self.create(name, server),
            Command::Join { invite, name } => self.join(&invite, name),
            Command::SetActive { rooms } => self.set_active(&rooms),
            Command::Leave { room } => self.leave(&room),
            Command::ChangeServer { rooms, server } => self.change_server(&rooms, server),
        };
        if let Err(error) = result {
            self.warn(format!("{error:#}"));
        }
    }

    fn create(&mut self, name: String, server: ServerChoice) -> Result<()> {
        let server = match (server, &self.server_override) {
            (ServerChoice::Same, Some(address)) => ServerChoice::Address(address.clone()),
            (server, _) => server,
        };
        let (name, invite) = self.profile.create_room(name, server)?;
        self.store.save(&self.profile)?;
        let saved = SavedRoom {
            name,
            invite: invite.to_string(),
        };
        // What was chosen for this room wins over the override.
        self.enter(&saved, invite.server, true)?;
        self.refresh_rendezvous();
        Ok(())
    }

    fn join(&mut self, invite: &Invite, name: Option<String>) -> Result<()> {
        let topic = gossipsub::IdentTopic::new(invite.topic()).hash();
        if let Some(index) = self.room_with_topic(&topic) {
            anyhow::bail!(
                "you are already in that channel: {}",
                self.rooms[index].name
            );
        }
        let name = self.profile.add_room(name, invite)?;
        self.store.save(&self.profile)?;
        let saved = SavedRoom {
            name,
            invite: invite.to_string(),
        };
        self.enter(&saved, self.server_for(invite), true)?;
        self.refresh_rendezvous();
        Ok(())
    }

    fn leave(&mut self, name: &str) -> Result<()> {
        let index = self
            .rooms
            .iter()
            .position(|room| room.name == name)
            .with_context(|| format!("you have no channel called \"{name}\""))?;
        let room = self.rooms.remove(index);
        let behaviour = self.swarm.behaviour_mut();
        behaviour.gossipsub.unsubscribe(&room.topic);
        behaviour
            .kad
            .stop_providing(&kad::RecordKey::new(&room.topic.to_string()));
        if let Some(server) = room.server.and_then(|index| self.servers[index].id) {
            behaviour.rendezvous.unregister(room.namespace, server);
        }
        self.profile.remove_room(name);
        self.store.save(&self.profile)?;
        self.emit(Event::RoomLeft { room: room.name });
        Ok(())
    }

    fn send(&mut self, room: String, content: Content) {
        let result = match self.rooms.iter().position(|r| r.name == room) {
            Some(index) if !self.rooms[index].active => {
                Err("you are not in that channel".to_string())
            }
            Some(index) => self.publish(index, content).map_err(|error| match error {
                gossipsub::PublishError::NoPeersSubscribedToTopic => {
                    "nobody in the channel yet".to_string()
                }
                other => other.to_string(),
            }),
            None => Err("no such channel".to_string()),
        };
        if let Err(reason) = result {
            self.emit(Event::NotSent { room, reason });
        }
    }

    fn publish(&mut self, room: usize, content: Content) -> Result<(), gossipsub::PublishError> {
        let room = &self.rooms[room];
        let message = Message {
            nick: self.nick.clone(),
            content,
        };
        let Some(payload) = room.cipher.seal(&message) else {
            self.warn("could not encrypt the message".to_string());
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
        let room = &mut self.rooms[index];
        if !room.active {
            return;
        }
        // Ignores whatever was not encrypted with the room key.
        let Some(message) = room.cipher.open(payload) else {
            return;
        };
        let is_new = room.nicks.insert(author, message.nick.clone()).is_none();
        let name = room.name.clone();
        let from = Friend {
            id: author,
            nick: message.nick,
        };
        if is_new {
            // They may not see us yet, even if they have been here for long: say hello now, and
            // again on the next ticks.
            room.arrival = Some(Instant::now());
            self.emit(Event::FriendJoined {
                room: name.clone(),
                friend: from.clone(),
            });
            let _ = self.publish(index, Content::Hello);
        }
        match message.content {
            Content::Text(text) => self.emit(Event::Message {
                room: name,
                from,
                text,
            }),
            // Everyone in the room gets it, only the recipient cares.
            Content::Signal { to, data } if to == *self.swarm.local_peer_id() => {
                self.emit(Event::Signal {
                    room: name,
                    from,
                    data,
                });
            }
            // Images never come through gossipsub; one that does is ignored.
            Content::Signal { .. } | Content::Hello | Content::Image(_) | Content::Preview(_) => {}
        }
        self.remember(author);
    }

    /// How we are connected to a peer: (direct, relayed).
    fn link_kinds(&self, peer: PeerId) -> (bool, bool) {
        let links = self.links.values().filter(|link| link.peer == peer);
        let (direct, relayed): (Vec<_>, Vec<_>) = links.partition(|link| !link.relayed);
        (!direct.is_empty(), !relayed.is_empty())
    }

    /// Says why a picture did not go, unless it was a screen preview: those come every few seconds
    /// and are not worth a notice.
    fn image_not_sent(&self, room: &str, reason: String, preview: bool) {
        if !preview {
            self.emit(Event::NotSent {
                room: room.to_string(),
                reason,
            });
        }
    }

    /// Sends a chat picture, or a preview of the screen we share (`preview`), to each friend in the
    /// room, one by one, over a direct connection only: the server's relay is too small for
    /// pictures (and would close the friend's text chat with it).
    fn send_image(&mut self, room: String, bytes: Vec<u8>, preview: bool) {
        let Some(index) = self.rooms.iter().position(|r| r.name == room && r.active) else {
            return self.image_not_sent(&room, "you are not in that channel".into(), preview);
        };
        if image_type(&bytes).is_none() {
            let reason = "only PNG, JPEG, GIF and WebP images can be sent".into();
            return self.image_not_sent(&room, reason, preview);
        }
        let limit = if preview {
            MAX_PREVIEW_BYTES
        } else {
            MAX_IMAGE_BYTES
        };
        if bytes.len() > limit {
            return self.image_not_sent(&room, "the image is too big".into(), preview);
        }
        let message = Message {
            nick: self.nick.clone(),
            content: if preview {
                Content::Preview(bytes)
            } else {
                Content::Image(bytes)
            },
        };
        let Some(payload) = self.rooms[index].cipher.seal(&message) else {
            return self.warn("could not encrypt the image".to_string());
        };
        let mut friends: Vec<Friend> = (self.rooms[index].nicks.iter())
            .map(|(id, nick)| Friend {
                id: *id,
                nick: nick.clone(),
            })
            .collect();
        if friends.is_empty() {
            return self.image_not_sent(&room, "nobody in the channel yet".into(), preview);
        }
        friends.sort_by(|a, b| a.nick.cmp(&b.nick));
        let topic = self.rooms[index].topic.hash().into_string();
        for friend in friends {
            // While a hole punch replaces the relayed connection, both exist for a few seconds
            // and the request could take either one.
            let reason = match self.link_kinds(friend.id) {
                (true, false) => None,
                (true, true) => {
                    Some("still switching to a direct connection, try again in a moment")
                }
                (false, _) => Some("only reachable through the meeting point's relay"),
            };
            if let Some(reason) = reason {
                let reason = format!("the image to {}: {reason}", friend.nick);
                self.image_not_sent(&room, reason, preview);
                continue;
            }
            let request = ImageRequest {
                topic: topic.clone(),
                payload: payload.clone(),
            };
            let id = self
                .swarm
                .behaviour_mut()
                .images
                .send_request(&friend.id, request);
            if !preview {
                self.images_out.insert(id, (room.clone(), friend));
            }
        }
    }

    fn handle_image_event(&mut self, event: request_response::Event<ImageRequest, u8>) {
        match event {
            request_response::Event::Message {
                peer,
                connection_id,
                message:
                    request_response::Message::Request {
                        request, channel, ..
                    },
            } => {
                let answer = if self.receive_image(peer, connection_id, request) {
                    image::ACCEPTED
                } else {
                    image::REFUSED
                };
                // Fails only if the friend already gave up waiting.
                let _ = self
                    .swarm
                    .behaviour_mut()
                    .images
                    .send_response(channel, answer);
            }
            request_response::Event::Message {
                message:
                    request_response::Message::Response {
                        request_id,
                        response,
                    },
                ..
            } => {
                if let Some((room, friend)) = self.images_out.remove(&request_id)
                    && response != image::ACCEPTED
                {
                    let reason = format!("the image to {}: they refused it", friend.nick);
                    self.emit(Event::NotSent { room, reason });
                }
            }
            request_response::Event::OutboundFailure {
                request_id, error, ..
            } => {
                if let Some((room, friend)) = self.images_out.remove(&request_id) {
                    let reason = match error {
                        request_response::OutboundFailure::UnsupportedProtocols => {
                            format!(
                                "the image to {}: their app is too old for images",
                                friend.nick
                            )
                        }
                        error => format!("the image to {}: {error}", friend.nick),
                    };
                    self.emit(Event::NotSent { room, reason });
                }
            }
            request_response::Event::InboundFailure { .. }
            | request_response::Event::ResponseSent { .. } => {}
        }
    }

    /// Whether an image a friend sent is for a room we are in, readable with its key and a real
    /// picture. Through the relay it is refused, whatever it holds.
    fn receive_image(
        &mut self,
        peer: PeerId,
        connection: ConnectionId,
        request: ImageRequest,
    ) -> bool {
        if self.links.get(&connection).is_none_or(|link| link.relayed) {
            return false;
        }
        let Some(room) = (self.rooms.iter())
            .find(|room| room.active && room.topic.hash().as_str() == request.topic)
        else {
            return false;
        };
        let Some(Message { nick, content }) = room.cipher.open(&request.payload) else {
            return false;
        };
        let (bytes, limit, preview) = match content {
            Content::Image(bytes) => (bytes, MAX_IMAGE_BYTES, false),
            Content::Preview(bytes) => (bytes, MAX_PREVIEW_BYTES, true),
            _ => return false,
        };
        let Some(mime) = image_type(&bytes).filter(|_| bytes.len() <= limit) else {
            return false;
        };
        let (room, from) = (room.name.clone(), Friend { id: peer, nick });
        self.emit(if preview {
            Event::ScreenPreview {
                room,
                from,
                mime,
                bytes,
            }
        } else {
            Event::Image {
                room,
                from,
                mime,
                bytes,
            }
        });
        true
    }

    fn friend_left(&mut self, room: usize, peer: PeerId) {
        let room = &mut self.rooms[room];
        let Some(friend) = room.friend(peer) else {
            return;
        };
        room.nicks.remove(&peer);
        let name = room.name.clone();
        self.emit(Event::FriendLeft { room: name, friend });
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
            self.warn(format!("could not save the profile: {error}"));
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

    /// Connects to a friend the server listed, at the addresses they registered.
    ///
    /// Not held back by a dial to the addresses we remember (`dial_known_peers`). That one starts
    /// first on every tick and, when they no longer answer, takes 10 s to fail: waiting for it meant
    /// never using what the server said, and an empty room until the user changed channels.
    fn dial_found(&mut self, peer: PeerId, mut addresses: Vec<Multiaddr>) {
        if self.relay_first {
            addresses.retain(is_relayed);
        }
        // Often listed twice in a row: by several rooms, or by two requests.
        if addresses.is_empty() || self.server_dials.contains_key(&peer) {
            return;
        }
        // All addresses are tried at once and the first one to answer wins. On a local network
        // that is normally a direct one.
        let dial = DialOpts::peer_id(peer)
            .condition(PeerCondition::Disconnected)
            .addresses(addresses)
            .build();
        let connection = dial.connection_id();
        if self.swarm.dial(dial).is_ok() {
            self.server_dials.insert(peer, connection);
            self.emit(Event::Discovered {
                peer,
                via: Discovery::Server,
            });
        }
    }

    /// Plan B to find a room without the server: announce ourselves on the DHT and ask the
    /// friends we are connected to who else is there.
    fn search_dht(&mut self) {
        if self.relay_first {
            return;
        }
        let kad = &mut self.swarm.behaviour_mut().kad;
        for room in self.rooms.iter().filter(|room| room.active) {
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
            if self.swarm.dial(DialOpts::peer_id(peer).build()).is_ok()
                && self.searching.insert(peer)
            {
                self.emit(Event::Discovered {
                    peer,
                    via: Discovery::Dht,
                });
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
        for (index, server) in self.servers.iter_mut().enumerate() {
            let connected = server.id.is_some_and(|id| self.swarm.is_connected(&id));
            // A server no room uses any more (`Command::ChangeServer`) is left alone.
            let used = self.rooms.iter().any(|room| room.server == Some(index));
            if connected || server.dialing.is_some() || !used {
                continue;
            }
            let dial = match server.id {
                Some(id) => DialOpts::peer_id(id)
                    .addresses(vec![server.address.clone()])
                    .build(),
                None => DialOpts::unknown_peer_id()
                    .address(server.address.clone())
                    .build(),
            };
            let connection = dial.connection_id();
            // An error here only means a dial is already in progress.
            if self.swarm.dial(dial).is_ok() {
                server.dialing = Some(connection);
            }
        }

        for room in self.rooms.iter().filter(|room| room.active) {
            let Some(server) = room.server.and_then(|index| self.servers[index].id) else {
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
                Err(error) => {
                    let _ = self
                        .events
                        .send(Event::Warning(format!("could not register: {error}")));
                }
            }
            rendezvous.discover(Some(room.namespace.clone()), None, None, server);
        }
    }

    /// Gives hole punching the address the server sees us at, which is what friends must aim at.
    ///
    /// libp2p does it by itself, but wrongly for us. It skips an address we already claimed as ours,
    /// and we claim this one to publish it on the rendezvous server: with nothing to offer, the
    /// friend's side ended in "Protocol error". And when the router changed the port, it offers our
    /// local port instead of the router's.
    fn offer_for_hole_punching(&mut self, address: &Multiaddr) {
        self.swarm
            .behaviour_mut()
            .dcutr
            .on_swarm_event(FromSwarm::NewExternalAddrCandidate(
                NewExternalAddrCandidate { addr: address },
            ));
    }

    /// Asks each server for a relay slot, so that others can reach us through it.
    fn reserve_relay_slots(&mut self) {
        for server in &mut self.servers {
            let Some(id) = server.id else {
                continue;
            };
            if server.relay_listener.is_some() || !self.swarm.is_connected(&id) {
                continue;
            }
            // "<server address>/p2p-circuit" means "listen through this server".
            let circuit = server
                .address
                .clone()
                .with(Protocol::P2p(id))
                .with(Protocol::P2pCircuit);
            match self.swarm.listen_on(circuit) {
                Ok(listener) => server.relay_listener = Some(listener),
                Err(error) => {
                    let _ = self
                        .events
                        .send(Event::Warning(format!("could not use the relay: {error}")));
                }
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

    /// A friend just connected to us (`relayed` or not) although we thought we were connected. Apps
    /// only dial friends they have no connection to, so theirs is gone: they restarted, and QUIC
    /// takes about 10 s to notice. Until then gossipsub would share the messages to them between
    /// both connections and lose those given to the dead one.
    ///
    /// Two cases are not that: a hole punch opens a direct connection beside the relayed one, and
    /// two friends may dial each other at the same moment (hence the grace time).
    fn drop_dead_links(&mut self, peer: PeerId, relayed: bool) {
        let dead: Vec<ConnectionId> = self
            .links
            .iter()
            .filter(|(_, link)| {
                link.peer == peer
                    && link.since.elapsed() >= DIAL_GRACE
                    && (relayed || !link.relayed)
            })
            .map(|(id, _)| *id)
            .collect();
        for id in dead {
            self.swarm.close_connection(id);
        }
    }

    fn handle_event(&mut self, event: SwarmEvent<ClientBehaviourEvent>) {
        match event {
            SwarmEvent::NewListenAddr { address, .. } => {
                // Relay addresses are published by the relay protocol itself. Direct ones we
                // publish on the rendezvous server here.
                if !is_relayed(&address) {
                    self.emit(Event::Listening {
                        address: address.clone(),
                    });
                    // A public-looking address on one of our own interfaces (a VPN, or no router
                    // in between) is left for the server to confirm: libp2p only reports what the
                    // server sees as a hole punching candidate if we have not claimed it already,
                    // and with no candidates the other side refuses the hole punch.
                    if !self.relay_first && !is_loopback(&address) && !is_public_ipv4(&address) {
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
                    self.warn(format!("stopped listening: {error}"));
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
                self.searching.remove(&peer_id);
                self.server_dials.retain(|_, dial| *dial != connection_id);
                self.emit(Event::Connected {
                    peer: peer_id,
                    relayed: endpoint.is_relayed(),
                    address: endpoint.get_remote_address().clone(),
                });
                for server in &mut self.servers {
                    if server.dialing == Some(connection_id) {
                        server.dialing = None;
                        server.id = Some(peer_id);
                        server.reported_unreachable = false;
                    }
                }
                // An address we dialed successfully is worth remembering.
                if endpoint.is_dialer() {
                    self.add_address(peer_id, endpoint.get_remote_address().clone());
                }
                let link = Link {
                    peer: peer_id,
                    relayed: endpoint.is_relayed(),
                    since: Instant::now(),
                };
                if endpoint.is_listener() {
                    self.drop_dead_links(peer_id, endpoint.is_relayed());
                }
                let another = self.links.values().any(|link| link.peer == peer_id);
                self.links.insert(connection_id, link);
                if another && !self.is_server(&peer_id) {
                    self.announce_rooms(peer_id);
                }
            }
            SwarmEvent::ConnectionClosed {
                peer_id,
                connection_id,
                num_established,
                ..
            } => {
                self.emit(Event::Disconnected {
                    peer: peer_id,
                    remaining: num_established,
                });
                self.links.remove(&connection_id);
                if num_established == 0 {
                    for index in 0..self.rooms.len() {
                        let server = self.rooms[index].server;
                        if server.is_some_and(|i| self.servers[i].id == Some(peer_id)) {
                            self.rooms[index].registered = false;
                        }
                        self.friend_left(index, peer_id);
                    }
                } else if !self.is_server(&peer_id) {
                    // What was on its way through the closed connection is lost.
                    self.announce_rooms(peer_id);
                }
            }
            SwarmEvent::OutgoingConnectionError {
                peer_id,
                connection_id,
                error,
            } => {
                self.server_dials.retain(|_, dial| *dial != connection_id);
                if let Some(index) = self
                    .servers
                    .iter()
                    .position(|server| server.dialing == Some(connection_id))
                {
                    self.server_unreachable(index);
                    return;
                }
                // Remembered friends are often just offline: not worth a line every 15 s.
                if !peer_id.is_some_and(|peer| self.is_known(&peer)) {
                    let who = peer_id.map_or_else(|| "?".to_string(), |p| short_id(&p));
                    self.warn(format!("failed to connect to {who}: {error}"));
                }
            }
            SwarmEvent::IncomingConnectionError { error, .. } => {
                // A friend's loopback address (127.0.0.1) sent us to ourselves: harmless noise.
                if !error.to_string().contains("Local peer ID") {
                    self.warn(format!("incoming connection failed: {error}"));
                }
            }
            SwarmEvent::Behaviour(event) => self.handle_protocol_event(event),
            // Other events don't matter for now.
            _ => {}
        }
    }

    fn handle_protocol_event(&mut self, event: ClientBehaviourEvent) {
        match event {
            ClientBehaviourEvent::Mdns(mdns::Event::Discovered(peers)) => {
                for (peer, _) in peers {
                    self.emit(Event::Discovered {
                        peer,
                        via: Discovery::LocalNetwork,
                    });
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
                if self.is_server(&peer_id) =>
            {
                if self.public_address.as_ref() != Some(&info.observed_addr) {
                    self.public_address = Some(info.observed_addr.clone());
                    self.emit(Event::PublicAddress {
                        address: info.observed_addr.clone(),
                    });
                }
                self.learn_server_name(peer_id, &info.agent_version);
                self.offer_for_hole_punching(&info.observed_addr);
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
                self.emit(Event::RelayReady);
                self.refresh_rendezvous();
            }
            ClientBehaviourEvent::Dcutr(dcutr::Event {
                remote_peer_id,
                result,
            }) => {
                let error = result.err().map(|error| error.to_string());
                if error.is_some() {
                    // What we offered the other side to punch towards.
                    let ours: Vec<String> = self
                        .swarm
                        .external_addresses()
                        .map(ToString::to_string)
                        .collect();
                    self.warn(format!("our addresses at the time: {}", ours.join(", ")));
                }
                self.emit(Event::HolePunch {
                    peer: remote_peer_id,
                    error,
                });
            }
            ClientBehaviourEvent::Kad(kad::Event::OutboundQueryProgressed {
                result:
                    kad::QueryResult::GetProviders(Ok(kad::GetProvidersOk::FoundProviders {
                        providers,
                        ..
                    })),
                ..
            }) => self.dial_providers(providers),
            ClientBehaviourEvent::Rendezvous(event) => self.handle_rendezvous_event(event),
            // Someone arrived, or does not see us (`announce_rooms`): introduce ourselves.
            ClientBehaviourEvent::Gossipsub(gossipsub::Event::Subscribed { peer_id, topic }) => {
                if let Some(room) = self.room_with_topic(&topic)
                    && self.rooms[room].active
                {
                    // A friend we already see repeats it until they see us: one hello each time
                    // is enough.
                    if !self.rooms[room].nicks.contains_key(&peer_id) {
                        self.rooms[room].arrival = Some(Instant::now());
                    }
                    if let Err(error) = self.publish(room, Content::Hello) {
                        self.warn(format!("could not say hello: {error}"));
                    }
                }
            }
            ClientBehaviourEvent::Gossipsub(gossipsub::Event::Unsubscribed { peer_id, topic }) => {
                if let Some(room) = self.room_with_topic(&topic) {
                    self.friend_left(room, peer_id);
                }
            }
            ClientBehaviourEvent::Gossipsub(gossipsub::Event::Message { message, .. }) => {
                // `source` is who signed the message, even if another peer relayed it.
                if let Some(author) = message.source {
                    self.receive(author, &message.topic, &message.data);
                }
            }
            ClientBehaviourEvent::Images(event) => self.handle_image_event(event),
            ClientBehaviourEvent::Ping(ping::Event {
                peer,
                result: Ok(rtt),
                ..
            }) if rtt > SLOW_PING => {
                self.emit(Event::SlowPing {
                    peer,
                    millis: rtt.as_millis(),
                });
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
                    let room = room.name.clone();
                    self.emit(Event::Registered { room });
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
                    self.dial_found(peer, registration.record.addresses().to_vec());
                }
            }
            rendezvous::client::Event::RegisterFailed { error, .. } => {
                self.warn(format!("the server refused our registration: {error:?}"));
            }
            rendezvous::client::Event::DiscoverFailed { error, .. } => {
                self.warn(format!("the server could not list the channel: {error:?}"));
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

/// `true` for an IPv4 address that is not private, loopback or link-local.
fn is_public_ipv4(address: &Multiaddr) -> bool {
    address.iter().any(|part| {
        matches!(part, Protocol::Ip4(ip)
            if !(ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified()))
    })
}

/// `true` for 127.0.0.1 addresses, which are useless to other machines.
fn is_loopback(address: &Multiaddr) -> bool {
    address
        .iter()
        .any(|part| matches!(part, Protocol::Ip4(ip) if ip.is_loopback()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATIENCE: Duration = Duration::from_secs(10);

    fn worker(
        nick: &str,
        invite: &Invite,
        friend: Option<Multiaddr>,
    ) -> (Worker, UnboundedReceiver<Event>, std::path::PathBuf) {
        worker_with(nick, invite, friend, false)
    }

    fn punching_worker(
        nick: &str,
        invite: &Invite,
    ) -> (Worker, UnboundedReceiver<Event>, std::path::PathBuf) {
        worker_with(nick, invite, None, true)
    }

    fn worker_with(
        nick: &str,
        invite: &Invite,
        friend: Option<Multiaddr>,
        hole_punch: bool,
    ) -> (Worker, UnboundedReceiver<Event>, std::path::PathBuf) {
        let folder =
            std::env::temp_dir().join(format!("nodusvox-node-{nick}-{}", std::process::id()));
        let store = Store::open(Some(folder.clone())).unwrap();
        let mut profile = Profile::default();
        profile.add_room(Some("room".into()), invite).unwrap();
        let config = Config {
            nick: nick.into(),
            server: None,
            friend,
            mdns: false,
            relay_first: false,
            hole_punch,
            port: 0,
            join_all: true,
        };
        let (worker, events) = build(config, store, profile).unwrap();
        (worker, events, folder)
    }

    fn sees_someone(worker: &Worker) -> bool {
        !worker.rooms[0].nicks.is_empty()
    }

    /// Runs both nodes for up to `limit`, until `done`. `lost` says which events never arrive.
    async fn run_both(
        a: &mut Worker,
        b: &mut Worker,
        limit: Duration,
        lost: impl Fn(&SwarmEvent<ClientBehaviourEvent>) -> bool,
        done: impl Fn(&Worker, &Worker) -> bool,
    ) -> bool {
        let deadline = tokio::time::Instant::now() + limit;
        while !done(a, b) {
            tokio::select! {
                event = a.swarm.select_next_some() => if !lost(&event) { a.handle_event(event) },
                event = b.swarm.select_next_some() => if !lost(&event) { b.handle_event(event) },
                _ = tokio::time::sleep_until(deadline) => return false,
            }
        }
        true
    }

    async fn local_address(worker: &mut Worker) -> Multiaddr {
        loop {
            if let SwarmEvent::NewListenAddr { address, .. } = worker.swarm.select_next_some().await
                && is_loopback(&address)
            {
                return address;
            }
        }
    }

    /// Remembered addresses that no longer answer keep a dial busy for 10 s, and it starts again on
    /// each tick: what the server says must not wait for it.
    #[tokio::test]
    async fn stale_remembered_addresses_do_not_hide_what_the_server_found() {
        let invite = Invite::generate(None).unwrap();
        let (mut a, _a_events, a_folder) = worker("e", &invite, None);
        let address = local_address(&mut a).await;
        let (mut b, _b_events, b_folder) = worker("f", &invite, None);
        let a_id = *a.swarm.local_peer_id();
        // A socket that never answers, like a router that drops what it does not expect.
        let silent = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = silent.local_addr().unwrap().port();
        b.profile.remember_peer(KnownPeer {
            id: a_id.to_base58(),
            addresses: vec![format!("/ip4/127.0.0.1/udp/{port}/quic-v1")],
            rooms: vec![b.rooms[0].topic.to_string()],
        });

        b.dial_known_peers();
        b.dial_found(a_id, vec![address.clone()]);
        // Listed again (another room): one dial at a time is enough.
        b.dial_found(a_id, vec![address]);
        let both = |a: &Worker, b: &Worker| sees_someone(a) && sees_someone(b);
        // Under the 5 s the silent address takes to fail.
        let quick = Duration::from_secs(3);
        let done = run_both(&mut a, &mut b, quick, |_| false, both).await;
        let links = b.links.len();
        let _ = std::fs::remove_dir_all(a_folder);
        let _ = std::fs::remove_dir_all(b_folder);
        assert!(done, "still waiting for the remembered address");
        assert_eq!(links, 1);
    }

    #[derive(NetworkBehaviour)]
    struct RelayServer {
        relay: relay::Behaviour,
        identify: identify::Behaviour,
    }

    /// Two friends who met through the relay move to a direct connection. Not over 127.0.0.1, which
    /// is treated apart: it needs a network interface, and passes without testing if there is none.
    #[tokio::test]
    async fn a_relayed_connection_becomes_direct() {
        let mut server = libp2p::SwarmBuilder::with_new_identity()
            .with_tokio()
            .with_quic()
            .with_behaviour(|key| RelayServer {
                relay: relay::Behaviour::new(key.public().to_peer_id(), Default::default()),
                identify: identify::Behaviour::new(identify::Config::new(
                    "/nodusvox/0.1.0".into(),
                    key.public(),
                )),
            })
            .unwrap()
            .build();
        let any = "/ip4/0.0.0.0/udp/0/quic-v1".parse().unwrap();
        server.listen_on(any).unwrap();
        let find = async {
            loop {
                if let SwarmEvent::NewListenAddr { address, .. } = server.select_next_some().await
                    && !is_loopback(&address)
                {
                    return address;
                }
            }
        };
        let Ok(address) = tokio::time::timeout(Duration::from_secs(2), find).await else {
            return;
        };
        server.add_external_address(address.clone());

        let invite = Invite::generate(Some(address.clone())).unwrap();
        let (mut a, _a_events, a_folder) = punching_worker("g", &invite);
        let (mut b, _b_events, b_folder) = punching_worker("h", &invite);
        let (a_id, b_id) = (*a.swarm.local_peer_id(), *b.swarm.local_peer_id());
        a.tick();
        b.tick();

        let circuit = address
            .with(Protocol::P2p(*server.local_peer_id()))
            .with(Protocol::P2pCircuit)
            .with(Protocol::P2p(a_id));
        let (mut a_ready, mut b_ready, mut dialed) = (false, false, false);
        let deadline = tokio::time::Instant::now() + PATIENCE;
        let accepted = |event: &SwarmEvent<ClientBehaviourEvent>| {
            matches!(
                event,
                SwarmEvent::Behaviour(ClientBehaviourEvent::Relay(
                    relay::client::Event::ReservationReqAccepted { .. }
                ))
            )
        };
        let done = loop {
            // Only the relayed address is dialed: a direct connection can only be a hole punch.
            if a_ready && b_ready && !dialed {
                b.swarm.dial(circuit.clone()).unwrap();
                dialed = true;
            }
            if a.link_kinds(b_id).0 && b.link_kinds(a_id).0 {
                break true;
            }
            tokio::select! {
                _ = server.select_next_some() => {}
                event = a.swarm.select_next_some() => {
                    a_ready |= accepted(&event);
                    a.handle_event(event);
                }
                event = b.swarm.select_next_some() => {
                    b_ready |= accepted(&event);
                    b.handle_event(event);
                }
                _ = tokio::time::sleep_until(deadline) => break false,
            }
        };
        let relayed = b.link_kinds(a_id).1;
        let _ = std::fs::remove_dir_all(a_folder);
        let _ = std::fs::remove_dir_all(b_folder);
        assert!(done, "no direct connection (relayed: {relayed})");
    }

    /// A friend whose app was closed and opened again comes back while we still hold the old
    /// connection, which would swallow part of what we send them.
    #[tokio::test]
    async fn a_friend_who_restarts_replaces_the_dead_connection() {
        let invite = Invite::generate(None).unwrap();
        let (mut a, _a_events, a_folder) = worker("c", &invite, None);
        let address = local_address(&mut a).await;
        let (mut before, _before_events, b_folder) = worker("d", &invite, Some(address.clone()));
        let both = |a: &Worker, b: &Worker| sees_someone(a) && sees_someone(b);
        assert!(run_both(&mut a, &mut before, PATIENCE, |_| false, both).await);
        tokio::time::sleep(DIAL_GRACE).await;

        // `before` is never run again, like a killed app, but does not say goodbye either.
        let old: Vec<ConnectionId> = a.links.keys().copied().collect();
        // The same profile folder, so the same identity.
        let (mut after, _after_events, _) = worker("d", &invite, Some(address));
        let replaced = |a: &Worker, b: &Worker| {
            sees_someone(b) && !a.links.is_empty() && old.iter().all(|id| !a.links.contains_key(id))
        };
        // Well under the time QUIC takes to give up on the old one.
        let quick = Duration::from_secs(5);
        let done = run_both(&mut a, &mut after, quick, |_| false, replaced).await;
        let _ = std::fs::remove_dir_all(a_folder);
        let _ = std::fs::remove_dir_all(b_folder);
        assert!(done, "the old connection is still there");
    }

    /// Two friends connected for long, whose first subscriptions and hellos were all lost, used to
    /// stay invisible to each other until one left the room and came back.
    #[tokio::test]
    async fn friends_whose_first_messages_were_lost_still_meet() {
        let invite = Invite::generate(None).unwrap();
        let (mut a, _a_events, a_folder) = worker("a", &invite, None);
        let address = local_address(&mut a).await;
        let (mut b, _b_events, b_folder) = worker("b", &invite, Some(address));

        let gossip = |event: &SwarmEvent<ClientBehaviourEvent>| {
            matches!(
                event,
                SwarmEvent::Behaviour(ClientBehaviourEvent::Gossipsub(_))
            )
        };
        run_both(&mut a, &mut b, Duration::from_secs(2), gossip, |_, _| false).await;
        assert!(!a.links.is_empty() && !b.links.is_empty(), "not connected");
        assert!(!sees_someone(&a) && !sees_someone(&b));

        // Long after the arrival, when hellos are no longer repeated.
        for worker in [&mut a, &mut b] {
            worker.rooms[0].arrival = None;
        }
        // Only b notices, as if a had an older app: b sees a, and its next hello reaches a.
        b.tick();
        let b_sees = run_both(&mut a, &mut b, PATIENCE, |_| false, |_, b| sees_someone(b)).await;
        b.tick();
        let a_sees = run_both(&mut a, &mut b, PATIENCE, |_| false, |a, _| sees_someone(a)).await;
        let _ = std::fs::remove_dir_all(a_folder);
        let _ = std::fs::remove_dir_all(b_folder);
        assert!(b_sees && a_sees, "b sees a: {b_sees}, a sees b: {a_sees}");
    }
}
