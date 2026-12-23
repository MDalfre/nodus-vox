//! The terminal adapter: keyboard lines become `Command`s, `Event`s become printed lines.

use std::collections::HashSet;

use anyhow::{Context, Result};
use libp2p::PeerId;
use nodus_vox::core::{
    Command, Discovery, Event, Invite, MAX_NICK_CHARS, Node, ServerChoice, short_id, valid_nick,
};
use tokio::io::{AsyncBufReadExt, BufReader, Lines, Stdin};

pub type Keyboard = Lines<BufReader<Stdin>>;

pub fn keyboard() -> Keyboard {
    BufReader::new(tokio::io::stdin()).lines()
}

pub async fn ask_nick(keyboard: &mut Keyboard) -> Result<String> {
    loop {
        println!("Your nickname:");
        let line = keyboard.next_line().await?.context("no nickname given")?;
        match valid_nick(&line) {
            Some(nick) => return Ok(nick),
            None => println!("Use 1 to {MAX_NICK_CHARS} characters."),
        }
    }
}

/// What the screen needs to remember. It is all built from the events.
#[derive(Default)]
struct Screen {
    rooms: Vec<RoomView>,
    /// Name of the room we are typing into.
    current: String,
    /// Room to switch to when it appears.
    wanted: Option<String>,
}

struct RoomView {
    name: String,
    online: HashSet<PeerId>,
}

pub async fn run(mut node: Node, mut keyboard: Keyboard, current: Option<String>) -> Result<()> {
    let mut screen = Screen {
        wanted: current,
        ..Screen::default()
    };
    println!("My PeerId: {}", node.id);
    println!("Type and press Enter (/help for commands, Ctrl+C quits).");
    let mut commands = Some(node.commands);
    // The saved rooms are already queued: take them in before reading the first line.
    while let Ok(event) = node.events.try_recv() {
        screen.show(event);
    }

    loop {
        tokio::select! {
            line = keyboard.next_line(), if commands.is_some() => {
                match (line?, &commands) {
                    (Some(line), Some(sender)) => {
                        if let Some(command) = screen.typed(line.trim()) {
                            sender.send(command).context("the network task stopped")?;
                        }
                    }
                    // Input closed: dropping the sender tells the node to finish.
                    _ => commands = None,
                }
            }
            event = node.events.recv() => match event {
                Some(event) => screen.show(event),
                None => break,
            },
        }
    }

    Ok(())
}

impl Screen {
    /// Returns the command to send to the core, if the line asks for one.
    fn typed(&mut self, line: &str) -> Option<Command> {
        let (word, rest) = line.split_once(' ').unwrap_or((line, ""));
        let rest = rest.trim();
        match word {
            "" => {}
            "/help" => println!(
                "/channels               list your channels
\
                 /channel <name>         type into another channel
\
                 /create <name>          create a channel
\
                 /join <invite> [name]   join a channel
\
                 /leave <name>           leave and forget a channel
\
                 /move <ip>              move this channel to another server"
            ),
            "/move" => match crate::core::parse_server(rest) {
                Ok(server) => {
                    return Some(Command::ChangeServer {
                        rooms: vec![self.current.clone()],
                        server,
                    });
                }
                Err(error) => println!("Usage: /move <ip> ({error:#})"),
            },
            "/channels" | "/rooms" => self.list(),
            "/channel" | "/room" => {
                if self.rooms.iter().any(|room| room.name == rest) {
                    self.current = rest.to_string();
                    println!("Now typing into \"{rest}\"");
                } else {
                    println!("No channel called \"{rest}\"");
                }
            }
            "/create" => match valid_nick(rest) {
                Some(name) => {
                    self.wanted = Some(name.clone());
                    return Some(Command::CreateRoom {
                        name,
                        server: ServerChoice::Same,
                    });
                }
                None => println!("Usage: /create <name>"),
            },
            "/join" => {
                let (code, name) = rest.split_once(' ').unwrap_or((rest, ""));
                match code.parse::<Invite>() {
                    Ok(invite) => {
                        return Some(Command::Join {
                            invite,
                            name: valid_nick(name),
                        });
                    }
                    Err(error) => println!("{error}"),
                }
            }
            "/leave" if !rest.is_empty() => {
                return Some(Command::Leave {
                    room: rest.to_string(),
                });
            }
            _ if word.starts_with('/') => println!("Unknown or incomplete command: {line}"),
            _ => {
                return Some(Command::Say {
                    room: self.current.clone(),
                    text: line.to_string(),
                });
            }
        }
        None
    }

    fn list(&self) {
        for room in &self.rooms {
            let marker = if room.name == self.current { ">" } else { " " };
            println!("{marker} {} ({} online)", room.name, room.online.len());
        }
    }

    /// The room name is only worth showing when there is more than one.
    fn label(&self, room: &str) -> String {
        if self.rooms.len() > 1 {
            format!("#{room} ")
        } else {
            String::new()
        }
    }

    fn online(&mut self, name: &str) -> Option<&mut HashSet<PeerId>> {
        self.rooms
            .iter_mut()
            .find(|room| room.name == name)
            .map(|room| &mut room.online)
    }

    fn show(&mut self, event: Event) {
        match event {
            Event::RoomJoined { room, invite, new } => {
                self.rooms.push(RoomView {
                    name: room.clone(),
                    online: HashSet::new(),
                });
                if self.current.is_empty() || self.wanted.as_ref() == Some(&room) {
                    self.current = room.clone();
                }
                println!("In channel \"{room}\"");
                if new {
                    println!("Invite code for your friends:\n\n{invite}\n");
                }
            }
            Event::RoomLeft { room } => {
                self.rooms.retain(|view| view.name != room);
                if self.current == room {
                    self.current = self
                        .rooms
                        .first()
                        .map_or_else(String::new, |view| view.name.clone());
                }
                println!("Left \"{room}\"");
            }
            Event::FriendJoined { room, friend } => {
                if let Some(online) = self.online(&room) {
                    online.insert(friend.id);
                }
                println!("{}* {friend} is in the channel", self.label(&room));
            }
            Event::FriendLeft { room, friend } => {
                if let Some(online) = self.online(&room) {
                    online.remove(&friend.id);
                }
                println!("{}* {friend} left", self.label(&room));
            }
            Event::Message { room, from, text } => println!("{}[{from}] {text}", self.label(&room)),
            // Screen sharing needs the window.
            // The terminal cannot show pictures: it only says one arrived.
            Event::Image {
                room, from, bytes, ..
            } => println!(
                "{}[{from}] sent an image ({} KB), shown only in the window",
                self.label(&room),
                bytes.len().div_ceil(1024)
            ),
            Event::Signal { .. } | Event::ScreenPreview { .. } => {}
            Event::NotSent { reason, .. } => println!("(message not sent: {reason})"),
            Event::Listening { address } => println!("Listening on {address}"),
            Event::Connected {
                peer,
                relayed,
                address,
            } => {
                let kind = if relayed { "relayed" } else { "direct" };
                println!(
                    "Connection opened with {} ({kind}) via {address}",
                    short_id(&peer)
                );
            }
            Event::Disconnected { peer, remaining } => println!(
                "Connection closed with {} ({remaining} left)",
                short_id(&peer)
            ),
            Event::Discovered { peer, via } => {
                let via = match via {
                    Discovery::LocalNetwork => "mDNS",
                    Discovery::Server => "Rendezvous",
                    Discovery::Dht => "DHT",
                };
                println!("{via}: found {}", short_id(&peer));
            }
            Event::Registered { room } => println!("Registered on the server: {room}"),
            Event::PublicAddress { address } => println!("The server sees you as {address}"),
            Event::RelayReady => println!("Reachable through the server's relay"),
            Event::ServerName { address, name, .. } => {
                println!("The server at {address} is called \"{name}\"")
            }
            Event::ServerUnreachable { address, rooms } => println!(
                "Cannot reach the server at {address} ({}). If it moved: /move <new ip>",
                rooms.join(", ")
            ),
            Event::InviteChanged { room, invite } => {
                println!("New invite code for {room}: {invite}")
            }
            Event::HolePunch { peer, error: None } => {
                println!("Hole punch with {} succeeded", short_id(&peer));
            }
            Event::HolePunch {
                peer,
                error: Some(error),
            } => println!(
                "Hole punch with {} failed, staying on the relay: {error}",
                short_id(&peer)
            ),
            Event::SlowPing { peer, millis } => {
                println!("High ping with {}: {millis} ms", short_id(&peer));
            }
            Event::Warning(warning) => println!("Warning: {warning}"),
        }
    }
}
