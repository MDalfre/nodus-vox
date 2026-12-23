//! The window adapter: each `#[tauri::command]` is called by the React code and becomes a core
//! `Command`; each core `Event` is emitted back to the window.

mod events;

use std::sync::Mutex;

use base64::{Engine, prelude::BASE64_STANDARD};
use events::Translator;
use nodus_vox::core::{
    self, Command, Config, Invite, MAX_NICK_CHARS, Node, ServerChoice, Store, parse_server,
    valid_nick,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::mpsc::UnboundedSender;

const DEFAULT_PORT: u16 = 4001;

/// Filled once the node is running.
#[derive(Default)]
struct App {
    commands: Mutex<Option<UnboundedSender<Command>>>,
}

/// What the first screen shows from the saved profile.
#[derive(Serialize)]
struct Saved {
    nick: String,
    rooms: Vec<SavedRoom>,
}

#[derive(Serialize)]
struct SavedRoom {
    name: String,
    invite: String,
}

fn text_of(error: impl std::fmt::Display) -> String {
    format!("{error:#}")
}

/// The profile folder is the same one the terminal client uses.
fn open_store() -> Result<Store, String> {
    let folder = std::env::var_os("NODUSVOX_HOME").map(Into::into);
    Store::open(folder).map_err(text_of)
}

#[tauri::command]
fn saved_profile() -> Result<Saved, String> {
    let profile = open_store()?.load().map_err(text_of)?;
    Ok(Saved {
        nick: profile.nick.unwrap_or_default(),
        rooms: profile
            .rooms
            .into_iter()
            .map(|room| SavedRoom {
                // Rooms saved before names travelled in the code get theirs added here.
                invite: room.invite().map_or_else(
                    |_| room.invite.clone(),
                    |invite| invite.named(&room.name).to_string(),
                ),
                name: room.name,
            })
            .collect(),
    })
}

/// The server that overrides every room's, if one was given.
fn server_of(text: &str) -> Result<Option<String>, String> {
    match text.trim() {
        "" => Ok(None),
        text => parse_server(text)
            .map(|address| Some(address.to_string()))
            .map_err(text_of),
    }
}

fn launch(nick: &str, server: &str, port: u16) -> Result<Node, String> {
    let server = match server.trim() {
        "" => None,
        text => Some(parse_server(text).map_err(text_of)?),
    };
    let store = open_store()?;
    let profile = store.load().map_err(text_of)?;
    let config = Config {
        nick: nick.to_string(),
        server,
        friend: None,
        mdns: true,
        relay_first: false,
        hole_punch: true,
        port,
        // The window decides which rooms to be in, so that friends only see us where we are.
        join_all: false,
    };
    core::start(config, store, profile).map_err(text_of)
}

/// Goes online. Async so that it runs inside Tauri's Tokio runtime, which the core needs.
#[tauri::command]
async fn start(
    window: AppHandle,
    app: State<'_, App>,
    nick: String,
    server: String,
) -> Result<(), String> {
    if valid_nick(&nick).is_none() {
        return Err(format!(
            "The nickname needs 1 to {MAX_NICK_CHARS} characters"
        ));
    }
    let mut commands = app.commands.lock().map_err(text_of)?;
    if commands.is_some() {
        return Ok(());
    }
    let port = std::env::var("PORT")
        .ok()
        .and_then(|port| port.parse().ok())
        .unwrap_or(DEFAULT_PORT);
    let mut translator = Translator::new(server_of(&server)?);
    // The usual port may be taken (the terminal client, say): then any free one will do.
    let mut node = launch(&nick, &server, port).or_else(|_| launch(&nick, &server, 0))?;
    *commands = Some(node.commands);

    tauri::async_runtime::spawn(async move {
        // Sending fails only if the window is already gone.
        for event in translator.start() {
            let _ = window.emit("node-event", event);
        }
        while let Some(event) = node.events.recv().await {
            for event in translator.translate(event) {
                let _ = window.emit("node-event", event);
            }
        }
    });
    Ok(())
}

fn send(app: &State<'_, App>, command: Command) -> Result<(), String> {
    let commands = app.commands.lock().map_err(text_of)?;
    let sender = commands.as_ref().ok_or("Not connected yet")?;
    sender.send(command).map_err(text_of)
}

#[tauri::command]
fn say(app: State<'_, App>, room: String, text: String) -> Result<(), String> {
    send(&app, Command::Say { room, text })
}

/// `image` is the file's bytes in base64; the core checks that it is a picture.
#[tauri::command]
fn send_image(app: State<'_, App>, room: String, image: String) -> Result<(), String> {
    let bytes = BASE64_STANDARD.decode(image).map_err(text_of)?;
    send(&app, Command::SendImage { room, bytes })
}

/// A small picture of the screen we share, in base64, for friends' "live" cards.
#[tauri::command]
fn send_preview(app: State<'_, App>, room: String, image: String) -> Result<(), String> {
    let bytes = BASE64_STANDARD.decode(image).map_err(text_of)?;
    send(&app, Command::SendPreview { room, bytes })
}

#[tauri::command]
fn signal(app: State<'_, App>, room: String, to: String, data: String) -> Result<(), String> {
    let to = to.parse().map_err(text_of)?;
    send(&app, Command::Signal { room, to, data })
}

/// `server` is just an IP, or empty for a channel without a meeting point.
#[tauri::command]
fn create_room(app: State<'_, App>, name: String, server: String) -> Result<(), String> {
    let name = valid_nick(&name).ok_or("Give the channel a name")?;
    let server = match server.trim() {
        "" => ServerChoice::NoServer,
        text => ServerChoice::Address(parse_server(text).map_err(text_of)?),
    };
    send(&app, Command::CreateRoom { name, server })
}

#[tauri::command]
fn join_room(app: State<'_, App>, invite: String, name: String) -> Result<(), String> {
    let invite: Invite = invite.trim().parse().map_err(text_of)?;
    let name = valid_nick(&name);
    send(&app, Command::Join { invite, name })
}

#[tauri::command]
fn set_active(app: State<'_, App>, rooms: Vec<String>) -> Result<(), String> {
    send(&app, Command::SetActive { rooms })
}

#[tauri::command]
fn leave_room(app: State<'_, App>, room: String) -> Result<(), String> {
    send(&app, Command::Leave { room })
}

/// Moves channels to another meeting point (just an IP, like the first screen takes).
#[tauri::command]
fn change_server(app: State<'_, App>, rooms: Vec<String>, server: String) -> Result<(), String> {
    let server = parse_server(server.trim()).map_err(text_of)?;
    send(&app, Command::ChangeServer { rooms, server })
}

/// Checks an invite before going online, so that a typo is reported on the first screen.
#[tauri::command]
fn check_invite(invite: String) -> Result<(), String> {
    invite.trim().parse::<Invite>().map(drop).map_err(text_of)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // Checks GitHub Releases for a newer signed version; the window decides when to install.
        .plugin(tauri_plugin_updater::Builder::new().build())
        // To restart the app after an update.
        .plugin(tauri_plugin_process::init())
        .manage(App::default())
        .invoke_handler(tauri::generate_handler![
            saved_profile,
            start,
            say,
            send_image,
            send_preview,
            signal,
            create_room,
            join_room,
            leave_room,
            set_active,
            change_server,
            check_invite
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
