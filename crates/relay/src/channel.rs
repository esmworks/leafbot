//! A data channel as a byte stream, so a TCP connection can be piped through it unchanged.

use bytes::BytesMut;
use std::sync::Arc;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _, DuplexStream};
use webrtc::data_channel::{DataChannel, DataChannelEvent};

/// The largest message sent at once: what the other end reads in one piece.
pub const CHUNK: usize = 16 * 1024;
/// What each direction holds in memory between the channel and the stream's reader.
const WINDOW: usize = 256 * 1024;

/// Waits until `channel` is open. False when it closed first.
pub async fn opened(channel: &Arc<dyn DataChannel>) -> bool {
    while let Some(event) = channel.poll().await {
        match event {
            DataChannelEvent::OnOpen => return true,
            DataChannelEvent::OnClose => return false,
            _ => {}
        }
    }
    false
}

/// The channel as a byte stream: what is written goes out in [`CHUNK`]-sized messages, and what arrives is read. The
/// channel closes when the stream's writer shuts down or is dropped, and the stream ends when the channel closes.
/// The channel must be open already, or `pending` must hold the messages that came with it.
pub fn stream(channel: Arc<dyn DataChannel>, pending: Vec<BytesMut>) -> DuplexStream {
    let (ours, theirs) = tokio::io::duplex(WINDOW);
    let (mut read_half, mut write_half) = tokio::io::split(ours);
    let inbound = channel.clone();
    let reader = tokio::spawn(async move {
        for data in pending {
            if write_half.write_all(&data).await.is_err() {
                return;
            }
        }
        while let Some(event) = inbound.poll().await {
            match event {
                DataChannelEvent::OnMessage(message) => {
                    if write_half.write_all(&message.data).await.is_err() {
                        break;
                    }
                }
                DataChannelEvent::OnClose => break,
                _ => {}
            }
        }
        let _ = write_half.shutdown().await;
    });
    tokio::spawn(async move {
        let mut buf = vec![0u8; CHUNK];
        loop {
            match read_half.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let Some(chunk) = buf.get(..n) else { break };
                    if channel.send(BytesMut::from(chunk)).await.is_err() {
                        break;
                    }
                }
            }
        }
        // Closing resets the channel's stream, which drops what SCTP has not sent yet: the end of a response would be
        // lost. So the channel closes once the other end has everything, or after a while if it never takes it.
        let drained = async {
            while channel.outstanding_bytes().await.is_ok_and(|n| n > 0) {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        };
        let _ = tokio::time::timeout(std::time::Duration::from_secs(30), drained).await;
        let _ = channel.close().await;
        reader.abort();
    });
    theirs
}
