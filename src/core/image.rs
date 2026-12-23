//! Images in the chat: sent straight to each friend over the connection we already have, never
//! through gossipsub (64 KiB per message) nor the server's relay (1 MiB per circuit).
//!
//! A request is: topic length (2 bytes, big endian), the room's topic, then the image sealed with
//! the room key like any message. The answer is one byte (`ACCEPTED` or `REFUSED`). Apps without
//! the protocol simply do not negotiate it.

use std::io;

use libp2p::{
    StreamProtocol,
    futures::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    request_response,
};

pub const PROTOCOL: StreamProtocol = StreamProtocol::new("/nodusvox/image/1");

/// The largest image we send or accept. The window shrinks pictures well below this.
pub const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
/// A preview of a shared screen is a small picture sent every few seconds.
pub const MAX_PREVIEW_BYTES: usize = 256 * 1024;
/// Room for the topic, nickname, nonce and tag around the image.
const MAX_REQUEST_BYTES: u64 = MAX_IMAGE_BYTES as u64 + 64 * 1024;

pub const ACCEPTED: u8 = 0;
pub const REFUSED: u8 = 1;

/// What travels: the room's topic and the sealed message.
#[derive(Debug, Clone, PartialEq)]
pub struct ImageRequest {
    pub topic: String,
    pub payload: Vec<u8>,
}

/// The MIME type of an image we accept, read from its first bytes, never from what the sender
/// claims. SVG is left out on purpose: it can carry scripts.
pub fn image_type(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("image/webp"),
        _ => None,
    }
}

#[derive(Debug, Clone, Default)]
pub struct ImageCodec;

impl request_response::Codec for ImageCodec {
    type Protocol = StreamProtocol;
    type Request = ImageRequest;
    type Response = u8;

    async fn read_request<T>(&mut self, _: &StreamProtocol, io: &mut T) -> io::Result<ImageRequest>
    where
        T: AsyncRead + Unpin + Send,
    {
        let mut bytes = Vec::new();
        // One byte more than allowed tells a request that is too big from one that just fits.
        io.take(MAX_REQUEST_BYTES + 1)
            .read_to_end(&mut bytes)
            .await?;
        if bytes.len() as u64 > MAX_REQUEST_BYTES {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "image too big"));
        }
        decode(&bytes).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "bad request"))
    }

    async fn read_response<T>(&mut self, _: &StreamProtocol, io: &mut T) -> io::Result<u8>
    where
        T: AsyncRead + Unpin + Send,
    {
        let mut answer = [0];
        io.read_exact(&mut answer).await?;
        Ok(answer[0])
    }

    async fn write_request<T>(
        &mut self,
        _: &StreamProtocol,
        io: &mut T,
        request: ImageRequest,
    ) -> io::Result<()>
    where
        T: AsyncWrite + Unpin + Send,
    {
        io.write_all(&encode(&request)).await?;
        io.close().await
    }

    async fn write_response<T>(
        &mut self,
        _: &StreamProtocol,
        io: &mut T,
        answer: u8,
    ) -> io::Result<()>
    where
        T: AsyncWrite + Unpin + Send,
    {
        io.write_all(&[answer]).await?;
        io.close().await
    }
}

fn encode(request: &ImageRequest) -> Vec<u8> {
    let topic = request.topic.as_bytes();
    let mut bytes = Vec::with_capacity(2 + topic.len() + request.payload.len());
    bytes.extend_from_slice(&(topic.len() as u16).to_be_bytes());
    bytes.extend_from_slice(topic);
    bytes.extend_from_slice(&request.payload);
    bytes
}

fn decode(bytes: &[u8]) -> Option<ImageRequest> {
    let (length, rest) = bytes.split_first_chunk::<2>()?;
    let (topic, payload) = rest.split_at_checked(usize::from(u16::from_be_bytes(*length)))?;
    Some(ImageRequest {
        topic: String::from_utf8(topic.to_vec()).ok()?,
        payload: payload.to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_survives_the_trip() {
        let request = ImageRequest {
            topic: "nodusvox/room/abc".to_string(),
            payload: vec![1, 2, 3],
        };
        assert_eq!(decode(&encode(&request)), Some(request));
        assert_eq!(decode(&[0, 9, b'a']), None);
    }

    #[test]
    fn the_type_comes_from_the_bytes() {
        assert_eq!(image_type(b"\x89PNG\r\n\x1a\nrest"), Some("image/png"));
        assert_eq!(image_type(b"\xff\xd8\xff\xe0"), Some("image/jpeg"));
        assert_eq!(image_type(b"GIF89a..."), Some("image/gif"));
        assert_eq!(image_type(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(image_type(b"<svg onload=alert(1)>"), None);
        assert_eq!(image_type(b""), None);
    }
}
