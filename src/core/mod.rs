//! The application itself: networking, rooms and the saved profile. Nothing here prints or reads
//! the keyboard. The `pub use` lines are everything an adapter can see.

mod api;
mod behaviour;
mod identity;
mod image;
mod invite;
mod message;
mod network;
mod node;
mod room;
mod store;

pub use api::{Command, Discovery, Event, Friend, ServerChoice, short_id};
pub use image::{MAX_IMAGE_BYTES, image_type};
pub use invite::{Invite, parse_server};
pub use message::{MAX_NICK_CHARS, valid_nick};
pub use node::{Config, Node, start};
pub use store::{KnownPeer, Profile, SavedRoom, Store};
