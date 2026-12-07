//! The stream between `orb-docker` and the computer service, over a Unix socket. The client's first line is the docker
//! command's arguments as JSON; after it both sides send frames: a kind byte, a big-endian length and that many bytes.
//! The client sends its input and then its end; the service sends the output, the errors and, last, the exit code.

use serde::{Deserialize, Serialize};
use std::io;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// Where the socket is, unless `OPENRUSTBOT_COMPUTER_SOCKET` says otherwise. The server's container and the computer
/// service's share the folder; nothing else reaches it, and a sandbox's `/run` is a folder of its own.
pub const DEFAULT_SOCKET: &str = "/run/orb-computer/sock";
pub const SOCKET_ENV: &str = "OPENRUSTBOT_COMPUTER_SOCKET";

/// Client to service.
pub const INPUT: u8 = 0;
pub const INPUT_END: u8 = 1;
/// Service to client.
pub const OUT: u8 = 1;
pub const ERR: u8 = 2;
pub const EXIT: u8 = 3;

/// A frame larger than this is no frame of ours.
const MAX_FRAME: usize = 4 << 20;

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct Request {
    pub args: Vec<String>,
}

pub async fn write_request<W: AsyncWrite + Unpin>(w: &mut W, request: &Request) -> io::Result<()> {
    let mut line = serde_json::to_vec(request).map_err(io::Error::other)?;
    line.push(b'\n');
    w.write_all(&line).await?;
    w.flush().await
}

pub async fn read_request<R: AsyncBufReadExt + Unpin>(r: &mut R) -> io::Result<Request> {
    let mut line = String::new();
    // The arguments of one command: a file's content goes in frames, never here.
    let read = (&mut *r).take(1 << 20).read_line(&mut line).await?;
    if read == 0 || !line.ends_with('\n') {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "no request"));
    }
    serde_json::from_str(&line).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

pub async fn write_frame<W: AsyncWrite + Unpin>(w: &mut W, kind: u8, data: &[u8]) -> io::Result<()> {
    let mut head = [0u8; 5];
    head[0] = kind;
    head[1..].copy_from_slice(&(data.len() as u32).to_be_bytes());
    w.write_all(&head).await?;
    w.write_all(data).await?;
    w.flush().await
}

/// The next frame; none when the other side closed between frames.
pub async fn read_frame<R: AsyncRead + Unpin>(r: &mut R) -> io::Result<Option<(u8, Vec<u8>)>> {
    let mut head = [0u8; 5];
    match r.read_exact(&mut head).await {
        Ok(_) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let len = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
    if len > MAX_FRAME {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "frame too large"));
    }
    let mut data = vec![0u8; len];
    r.read_exact(&mut data).await?;
    Ok(Some((head[0], data)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_request_and_its_frames_come_through_as_sent() {
        let (a, b) = tokio::io::duplex(1024);
        let (mut a, mut b) = (a, tokio::io::BufReader::new(b));
        let request = Request { args: vec!["exec".into(), "-i".into(), "x".into(), "cat".into()] };
        write_request(&mut a, &request).await.unwrap();
        write_frame(&mut a, INPUT, b"hello").await.unwrap();
        write_frame(&mut a, INPUT_END, b"").await.unwrap();
        drop(a);
        assert_eq!(read_request(&mut b).await.unwrap(), request);
        assert_eq!(read_frame(&mut b).await.unwrap(), Some((INPUT, b"hello".to_vec())));
        assert_eq!(read_frame(&mut b).await.unwrap(), Some((INPUT_END, vec![])));
        assert_eq!(read_frame(&mut b).await.unwrap(), None);
    }
}
