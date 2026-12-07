//! A stream into a bot's computer, carried by `docker exec -i <container> orb-pipe <what>`: what is written goes to the
//! computer's screen or browser, what they send comes back. Nothing in the computer listens on a network port the
//! host or anyone else could reach, and a remote Docker context works as well as a local daemon.

use std::path::Path;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

/// What a pipe reaches.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    /// The screen: RFB, the VNC protocol.
    Screen,
    /// The browser's DevTools port: HTTP and its WebSocket.
    Browser,
    /// The browser's security-key requests, one JSON object a line (see `keys`).
    Key,
}

impl Part {
    fn word(self) -> &'static str {
        match self {
            Part::Screen => "vnc",
            Part::Browser => "cdp",
            Part::Key => "key",
        }
    }
}

/// Both ends of one `docker exec`; dropping it ends the command.
pub struct Pipe {
    _child: Child,
    out: ChildStdout,
    /// Taken away on shutdown: the command sees the end of its input only once this end is closed.
    input: Option<ChildStdin>,
}

impl Pipe {
    pub fn open(bin: &Path, container: &str, part: Part) -> anyhow::Result<Pipe> {
        Self::spawn(Command::new(bin).args(["exec", "-i", container, "orb-pipe", part.word()]))
    }

    fn spawn(command: &mut Command) -> anyhow::Result<Pipe> {
        let mut child = command
            .kill_on_drop(true)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()?;
        let out = child.stdout.take().ok_or_else(|| anyhow::anyhow!("no output"))?;
        let input = child.stdin.take().ok_or_else(|| anyhow::anyhow!("no input"))?;
        Ok(Pipe { _child: child, out, input: Some(input) })
    }
}

impl AsyncRead for Pipe {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.out).poll_read(cx, buf)
    }
}

impl AsyncWrite for Pipe {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        match self.input.as_mut() {
            Some(input) => Pin::new(input).poll_write(cx, buf),
            None => Poll::Ready(Err(std::io::ErrorKind::BrokenPipe.into())),
        }
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.input.as_mut() {
            Some(input) => Pin::new(input).poll_flush(cx),
            None => Poll::Ready(Ok(())),
        }
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        if let Some(input) = self.input.as_mut() {
            std::task::ready!(Pin::new(input).poll_flush(cx))?;
        }
        self.input = None;
        Poll::Ready(Ok(()))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn what_is_written_comes_back_through_the_command() {
        let mut pipe = Pipe::spawn(&mut Command::new("cat")).unwrap();
        pipe.write_all(b"hello").await.unwrap();
        pipe.shutdown().await.unwrap();
        let mut got = String::new();
        pipe.read_to_string(&mut got).await.unwrap();
        assert_eq!(got, "hello");
    }
}
