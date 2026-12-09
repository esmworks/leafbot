//! The way out to the web for a computer's browser. Some sites refuse a data centre's address outright, a person's
//! click included, and let the same browser in from a home connection; the bot's owner can offer their own computer
//! for that from the desktop app. Each sandbox's browser is given a SOCKS5 proxy on a port of its own here, carried
//! into the sandbox by pasta, so the port tells which computer a connection comes from. Each connection is asked of
//! the server, which carries it through the owner's computer when they offer one; otherwise it leaves from here, as it
//! did before.

use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UnixStream};
use tokio::task::JoinHandle;

/// The variable that tells a computer's browser where its proxy is.
pub const PROXY_ENV: &str = "ORB_BROWSER_PROXY";

const HANDSHAKE: Duration = Duration::from_secs(10);
/// The server waits up to half a minute for the owner's computer to connect.
const ASK: Duration = Duration::from_secs(35);
const CONNECT: Duration = Duration::from_secs(20);

/// SOCKS5 replies.
const OK: u8 = 0;
const UNREACHABLE: u8 = 4;
const REFUSED: u8 = 5;
const TIMED_OUT: u8 = 6;
const BAD_COMMAND: u8 = 7;
const BAD_ADDRESS: u8 = 8;

/// A computer's proxy, open while the computer runs.
pub struct Door {
    pub port: u16,
    task: JoinHandle<()>,
}

impl Drop for Door {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Door {
    /// Opens the proxy of the computer `name`, asking the server through `server`. None when no port could be had:
    /// the computer's browser then goes out from here directly.
    pub async fn open(name: &str, server: Option<PathBuf>) -> Option<Door> {
        let listener = TcpListener::bind("127.0.0.1:0").await.ok()?;
        let port = listener.local_addr().ok()?.port();
        let name = name.to_owned();
        let task = tokio::spawn(async move {
            loop {
                let Ok((client, _)) = listener.accept().await else {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    continue;
                };
                let (name, server) = (name.clone(), server.clone());
                tokio::spawn(async move { carry(client, &name, server.as_deref()).await });
            }
        });
        Some(Door { port, task })
    }

    pub fn address(&self) -> String {
        format!("socks5://127.0.0.1:{}", self.port)
    }
}

fn reply(code: u8) -> [u8; 10] {
    [5, code, 0, 1, 0, 0, 0, 0, 0, 0]
}

/// Greets a SOCKS5 client without sign-in and reads where it wants to connect; only CONNECT is served. None when the
/// client was refused and told so.
async fn greet<S: AsyncReadExt + AsyncWriteExt + Unpin>(s: &mut S) -> std::io::Result<Option<(String, u16)>> {
    let mut head = [0u8; 2];
    s.read_exact(&mut head).await?;
    let [version, count] = head;
    if version != 5 {
        return Err(std::io::Error::other("not SOCKS5"));
    }
    let mut methods = vec![0u8; count as usize];
    s.read_exact(&mut methods).await?;
    if !methods.contains(&0) {
        s.write_all(&[5, 0xff]).await?;
        return Ok(None);
    }
    s.write_all(&[5, 0]).await?;
    let mut request = [0u8; 4];
    s.read_exact(&mut request).await?;
    let [version, command, _, kind] = request;
    if version != 5 {
        return Err(std::io::Error::other("not SOCKS5"));
    }
    let host = match kind {
        1 => {
            let mut a = [0u8; 4];
            s.read_exact(&mut a).await?;
            std::net::Ipv4Addr::from(a).to_string()
        }
        3 => {
            let len = s.read_u8().await?;
            let mut name = vec![0u8; len as usize];
            s.read_exact(&mut name).await?;
            String::from_utf8_lossy(&name).into_owned()
        }
        4 => {
            let mut a = [0u8; 16];
            s.read_exact(&mut a).await?;
            std::net::Ipv6Addr::from(a).to_string()
        }
        _ => {
            s.write_all(&reply(BAD_ADDRESS)).await?;
            return Ok(None);
        }
    };
    let port = s.read_u16().await?;
    if command != 1 {
        s.write_all(&reply(BAD_COMMAND)).await?;
        return Ok(None);
    }
    if host.is_empty() || port == 0 {
        s.write_all(&reply(BAD_ADDRESS)).await?;
        return Ok(None);
    }
    Ok(Some((host, port)))
}

/// What the server said about one connection.
enum Through {
    /// It carries the connection through the owner's computer.
    Owner(UnixStream),
    /// The owner's computer will not carry it, or there is none: it leaves from here.
    Here,
    /// The owner's computer tried and could not connect; that answer is the browser's.
    Failed(u8),
}

/// The time zone the server gives computer `name` as it starts (that of its owner's computer while that is the way out);
/// none when the server does not answer at once, and the computer keeps the zone it was made with.
pub async fn zone(server: &Path, name: &str) -> Option<String> {
    let asked = async {
        let mut s = UnixStream::connect(server).await.ok()?;
        let line = serde_json::json!({ "computer": name, "zone": true }).to_string() + "\n";
        s.write_all(line.as_bytes()).await.ok()?;
        let mut answer = String::new();
        (&mut s).take(64).read_to_string(&mut answer).await.ok()?;
        let zone = answer.lines().next()?.trim().to_owned();
        let named = !zone.is_empty() && !zone.starts_with(['/', '.']) && !zone.contains("..");
        // Only a zone this machine knows: an unknown name would leave the computer's clock on UTC without a word.
        let known = Path::new("/usr/share/zoneinfo").join(&zone).is_file();
        (named && known && zone.chars().all(|c| c.is_ascii_alphanumeric() || "/_+-".contains(c))).then_some(zone)
    };
    tokio::time::timeout(Duration::from_secs(3), asked).await.ok().flatten()
}

async fn ask_server(server: &Path, name: &str, host: &str, port: u16) -> Through {
    let asked = async {
        let mut s = UnixStream::connect(server).await.ok()?;
        let line = serde_json::json!({ "computer": name, "host": host, "port": port }).to_string() + "\n";
        s.write_all(line.as_bytes()).await.ok()?;
        // Read up to the line's end only: the connection's own bytes follow it.
        let mut answer = Vec::new();
        loop {
            let b = s.read_u8().await.ok()?;
            if b == b'\n' || answer.len() > 32 {
                break;
            }
            answer.push(b);
        }
        Some(match answer.as_slice() {
            b"ok" => Through::Owner(s),
            b"timeout" => Through::Failed(TIMED_OUT),
            b"failed" => Through::Failed(REFUSED),
            _ => Through::Here,
        })
    };
    tokio::time::timeout(ASK, asked).await.ok().flatten().unwrap_or(Through::Here)
}

async fn carry(mut client: TcpStream, name: &str, server: Option<&Path>) {
    let Ok(Ok(Some((host, port)))) = tokio::time::timeout(HANDSHAKE, greet(&mut client)).await else { return };
    let through = match server {
        Some(server) => ask_server(server, name, &host, port).await,
        None => Through::Here,
    };
    match through {
        Through::Owner(mut up) => {
            if client.write_all(&reply(OK)).await.is_ok() {
                let _ = tokio::io::copy_bidirectional(&mut client, &mut up).await;
            }
        }
        Through::Failed(code) => {
            let _ = client.write_all(&reply(code)).await;
        }
        Through::Here => match tokio::time::timeout(CONNECT, TcpStream::connect((host.as_str(), port))).await {
            Ok(Ok(mut up)) => {
                if client.write_all(&reply(OK)).await.is_ok() {
                    let _ = tokio::io::copy_bidirectional(&mut client, &mut up).await;
                }
            }
            Ok(Err(e)) => {
                let code = if e.kind() == std::io::ErrorKind::ConnectionRefused { REFUSED } else if e.kind() == std::io::ErrorKind::TimedOut { TIMED_OUT } else { UNREACHABLE };
                let _ = client.write_all(&reply(code)).await;
            }
            Err(_) => {
                let _ = client.write_all(&reply(TIMED_OUT)).await;
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::UnixListener;

    async fn echo_upper() -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 5];
                    s.read_exact(&mut buf).await.unwrap();
                    s.write_all(&buf.to_ascii_uppercase()).await.unwrap();
                });
            }
        });
        port
    }

    /// Connects through the door to `port` on this machine, by name, and sends `hello`.
    async fn through(door: &Door, port: u16) -> Vec<u8> {
        let mut s = TcpStream::connect(("127.0.0.1", door.port)).await.unwrap();
        s.write_all(&[5, 1, 0]).await.unwrap();
        let mut greeting = [0u8; 2];
        s.read_exact(&mut greeting).await.unwrap();
        assert_eq!(greeting, [5, 0]);
        let name = b"localhost";
        let mut ask = vec![5, 1, 0, 3, name.len() as u8];
        ask.extend_from_slice(name);
        ask.extend_from_slice(&port.to_be_bytes());
        s.write_all(&ask).await.unwrap();
        let mut answer = [0u8; 10];
        s.read_exact(&mut answer).await.unwrap();
        assert_eq!(answer[1], OK);
        s.write_all(b"hello").await.unwrap();
        let mut back = vec![0u8; 5];
        s.read_exact(&mut back).await.unwrap();
        back
    }

    #[tokio::test]
    async fn without_the_server_a_connection_leaves_from_here() {
        let port = echo_upper().await;
        let door = Door::open("openrustbot-b", Some(PathBuf::from("/nonexistent/egress"))).await.unwrap();
        assert_eq!(through(&door, port).await, b"HELLO");
    }

    #[tokio::test]
    async fn the_server_is_asked_with_the_computer_and_carries_the_bytes_when_it_says_ok() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("egress");
        let server = UnixListener::bind(&path).unwrap();
        tokio::spawn(async move {
            let (mut s, _) = server.accept().await.unwrap();
            let mut line = Vec::new();
            loop {
                let b = s.read_u8().await.unwrap();
                if b == b'\n' {
                    break;
                }
                line.push(b);
            }
            let asked: serde_json::Value = serde_json::from_slice(&line).unwrap();
            assert_eq!(asked["computer"], "openrustbot-b");
            assert_eq!(asked["host"], "localhost");
            s.write_all(b"ok\n").await.unwrap();
            let mut buf = [0u8; 5];
            s.read_exact(&mut buf).await.unwrap();
            s.write_all(b"OWNER").await.unwrap();
        });
        let door = Door::open("openrustbot-b", Some(path)).await.unwrap();
        assert_eq!(through(&door, 9).await, b"OWNER");
    }

    #[tokio::test]
    async fn a_server_without_the_owners_computer_sends_it_out_from_here() {
        let port = echo_upper().await;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("egress");
        let server = UnixListener::bind(&path).unwrap();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = server.accept().await {
                let _ = s.write_all(b"unavailable\n").await;
            }
        });
        let door = Door::open("openrustbot-b", Some(path)).await.unwrap();
        assert_eq!(through(&door, port).await, b"HELLO");
    }

    /// The server's answer becomes the computer's zone only when it is a zone's name; no server, no zone.
    #[tokio::test]
    async fn a_computer_takes_the_zone_the_server_names_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        for (said, kept) in [("Europe/Istanbul\n", Some("Europe/Istanbul")), ("../../etc/passwd\n", None), ("unknown\n", None), ("\n", None), ("a b\n", None)] {
            let path = dir.path().join("door");
            let _ = std::fs::remove_file(&path);
            let l = UnixListener::bind(&path).unwrap();
            let answer = said.to_owned();
            tokio::spawn(async move {
                let (mut s, _) = l.accept().await.unwrap();
                let mut line = [0u8; 1];
                while s.read_exact(&mut line).await.is_ok() && line[0] != b'\n' {}
                s.write_all(answer.as_bytes()).await.unwrap();
            });
            assert_eq!(zone(&path, "openrustbot-x").await.as_deref(), kept, "{said}");
        }
        assert_eq!(zone(&dir.path().join("none"), "openrustbot-x").await, None);
    }
}
