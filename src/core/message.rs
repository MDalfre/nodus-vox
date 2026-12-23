//! What travels inside the room, encrypted with the room key.

use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce, aead::Aead};
use libp2p::PeerId;

const NONCE_LEN: usize = 24;
pub const MAX_NICK_CHARS: usize = 24;

#[derive(Debug, PartialEq)]
pub enum Content {
    /// "I am here", sent when someone joins, so that they learn our nickname.
    Hello,
    Text(String),
    /// Data for one member's app, such as a video connection offer. The core does not read it.
    Signal {
        to: PeerId,
        data: String,
    },
    /// A picture for the chat. Only sent straight to each friend (`image.rs`), never published.
    Image(Vec<u8>),
    /// A small picture of the screen we share, for the "live" card. Sent like `Image`.
    Preview(Vec<u8>),
}

#[derive(Debug, PartialEq)]
pub struct Message {
    pub nick: String,
    pub content: Content,
}

/// Encrypts and decrypts the messages of one room.
pub struct RoomCipher(XChaCha20Poly1305);

impl RoomCipher {
    pub fn new(key: [u8; 32]) -> Self {
        Self(XChaCha20Poly1305::new(&key.into()))
    }

    /// Output: random nonce + encrypted message. The nonce also makes every payload unique, so two
    /// identical "hi" are not dropped as duplicates.
    pub fn seal(&self, message: &Message) -> Option<Vec<u8>> {
        let mut nonce = [0; NONCE_LEN];
        getrandom::fill(&mut nonce).ok()?;
        let encrypted = self
            .0
            .encrypt(&XNonce::from(nonce), encode(message).as_slice())
            .ok()?;
        Some([nonce.as_slice(), &encrypted].concat())
    }

    /// `None` if it was not encrypted with this room's key, or was tampered with.
    pub fn open(&self, payload: &[u8]) -> Option<Message> {
        let (nonce, encrypted) = payload.split_first_chunk::<NONCE_LEN>()?;
        let plain = self.0.decrypt(&XNonce::from(*nonce), encrypted).ok()?;
        decode(&plain)
    }
}

/// Removes control characters: a friend must not be able to mess with our terminal.
fn clean(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).collect()
}

/// A nickname as typed, cleaned up. `None` if nothing is left or it is too long.
pub fn valid_nick(text: &str) -> Option<String> {
    let nick = clean(text.trim());
    (1..=MAX_NICK_CHARS)
        .contains(&nick.chars().count())
        .then_some(nick)
}

/// Layout: kind (1 byte), nickname length (1 byte), nickname, body.
/// The body of a signal is: recipient length (1 byte), recipient PeerId, data.
fn encode(message: &Message) -> Vec<u8> {
    let (kind, body) = match &message.content {
        Content::Hello => (0, Vec::new()),
        Content::Text(text) => (1, text.as_bytes().to_vec()),
        Content::Signal { to, data } => {
            let to = to.to_bytes();
            let mut body = vec![to.len() as u8];
            body.extend_from_slice(&to);
            body.extend_from_slice(data.as_bytes());
            (2, body)
        }
        Content::Image(bytes) => (3, bytes.clone()),
        Content::Preview(bytes) => (4, bytes.clone()),
    };
    let mut bytes = vec![kind, message.nick.len() as u8];
    bytes.extend_from_slice(message.nick.as_bytes());
    bytes.extend_from_slice(&body);
    bytes
}

fn decode(bytes: &[u8]) -> Option<Message> {
    let [kind, nick_len, rest @ ..] = bytes else {
        return None;
    };
    let (nick, text) = rest.split_at_checked(usize::from(*nick_len))?;
    let content = match kind {
        0 => Content::Hello,
        1 => Content::Text(clean(&String::from_utf8_lossy(text))),
        2 => {
            let (to_len, rest) = text.split_first()?;
            let (to, data) = rest.split_at_checked(usize::from(*to_len))?;
            Content::Signal {
                to: PeerId::from_bytes(to).ok()?,
                data: String::from_utf8(data.to_vec()).ok()?,
            }
        }
        3 => Content::Image(text.to_vec()),
        4 => Content::Preview(text.to_vec()),
        _ => return None,
    };
    Some(Message {
        nick: valid_nick(std::str::from_utf8(nick).ok()?)?,
        content,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hi() -> Message {
        Message {
            nick: "Márcio".to_string(),
            content: Content::Text("oi, ação!".to_string()),
        }
    }

    #[test]
    fn opens_what_was_sealed_with_the_same_key() {
        let cipher = RoomCipher::new([7; 32]);
        let payload = cipher.seal(&hi()).unwrap();
        assert_eq!(cipher.open(&payload), Some(hi()));
    }

    #[test]
    fn another_key_cannot_read_and_payloads_never_repeat() {
        let cipher = RoomCipher::new([7; 32]);
        let first = cipher.seal(&hi()).unwrap();
        assert_ne!(first, cipher.seal(&hi()).unwrap());
        assert_eq!(RoomCipher::new([8; 32]).open(&first), None);
        assert_eq!(cipher.open(b"short"), None);
    }

    #[test]
    fn a_signal_keeps_its_line_breaks() {
        let cipher = RoomCipher::new([7; 32]);
        let message = Message {
            content: Content::Signal {
                to: PeerId::random(),
                data: "v=0\r\no=- 1\r\n".to_string(),
            },
            ..hi()
        };
        let payload = cipher.seal(&message).unwrap();
        assert_eq!(cipher.open(&payload), Some(message));
    }

    #[test]
    fn an_image_keeps_every_byte() {
        let cipher = RoomCipher::new([7; 32]);
        let message = Message {
            content: Content::Image((0..=255).collect()),
            ..hi()
        };
        let payload = cipher.seal(&message).unwrap();
        assert_eq!(cipher.open(&payload), Some(message));
    }

    #[test]
    fn control_characters_are_removed() {
        assert_eq!(valid_nick("  \x1b[2Jbob \n"), Some("[2Jbob".to_string()));
        assert_eq!(valid_nick("   "), None);
    }
}
