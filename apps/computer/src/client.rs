//! `orb-docker`: the program the server runs in place of docker. It hands its arguments to the computer service and
//! passes its input, output, errors and exit code through, so the server drives a sandbox as it would a container.

use crate::wire;
use std::path::PathBuf;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;

pub async fn run(args: Vec<String>) -> i32 {
    let socket = std::env::var_os(wire::SOCKET_ENV).map(PathBuf::from).unwrap_or_else(|| PathBuf::from(wire::DEFAULT_SOCKET));
    let stream = match UnixStream::connect(&socket).await {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Cannot connect to the computer service at {}: {e}. Is its container running?", socket.display());
            return 1;
        }
    };
    let (read, mut write) = stream.into_split();
    if let Err(e) = wire::write_request(&mut write, &wire::Request { args }).await {
        eprintln!("The computer service did not take the command: {e}");
        return 1;
    }
    tokio::spawn(async move {
        let mut stdin = tokio::io::stdin();
        let mut buf = vec![0u8; 32 * 1024];
        loop {
            match stdin.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if wire::write_frame(&mut write, wire::INPUT, &buf[..n]).await.is_err() {
                        return;
                    }
                }
            }
        }
        let _ = wire::write_frame(&mut write, wire::INPUT_END, b"").await;
        // The write half stays open: closing it would tell the service the client went away.
        std::future::pending::<()>().await;
    });
    let mut read = BufReader::new(read);
    let (mut out, mut err) = (tokio::io::stdout(), tokio::io::stderr());
    loop {
        match wire::read_frame(&mut read).await {
            Ok(Some((wire::OUT, data))) => {
                if out.write_all(&data).await.is_err() || out.flush().await.is_err() {
                    return 1;
                }
            }
            Ok(Some((wire::ERR, data))) => {
                let _ = err.write_all(&data).await;
                let _ = err.flush().await;
            }
            Ok(Some((wire::EXIT, data))) if data.len() == 4 => return i32::from_be_bytes([data[0], data[1], data[2], data[3]]),
            Ok(Some(_)) => {}
            Ok(None) | Err(_) => {
                eprintln!("The computer service closed the connection before the command ended.");
                return 1;
            }
        }
    }
}
