//! The bots' browsers can reach the web through the person's own computer, so sites see that computer's home
//! connection rather than the server's data-centre address, which some bot guards refuse outright. Connections travel
//! as numbered streams over one message channel (a WebSocket between the desktop app and the server) and leave from
//! the far end, the exit: the person's computer, which reaches only the public web (see [`public`]).
//!
//! A frame is one binary message: a kind byte, a big-endian 32-bit stream number and the payload. Each stream sends at
//! most [`WINDOW`] bytes the other end has not said it used, so a slow home upload holds back the connection it reads
//! from instead of filling memory with frames waiting to go out.

pub mod public;
pub mod socks;

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, DuplexStream};
use tokio::net::TcpStream;
use tokio::sync::{Semaphore, mpsc, oneshot};
use tokio::task::AbortHandle;

/// Asks the exit to connect; payload `{"host","port"}` as JSON. Only the entry side sends it.
const OPEN: u8 = 1;
/// The exit connected; data may flow.
const OPENED: u8 = 2;
/// Bytes of the stream.
const DATA: u8 = 3;
/// The sender will write no more; it still reads.
const END: u8 = 4;
/// The stream is over in both directions, cleanly or not.
const RESET: u8 = 5;
/// The open failed; payload is a [`Code`]'s word.
const ERROR: u8 = 6;
/// The receiver used this many more bytes (32-bit payload): the sender may send that many again.
const ACK: u8 = 7;

const HEADER: usize = 5;
/// Large reads are cut so one stream does not hold the channel for long.
const MAX_CHUNK: usize = 64 * 1024;
/// The most a stream sends before the other end says it used it.
pub const WINDOW: usize = 256 * 1024;
/// Longer than the exit's own wait for a site (see `public`), so its answer comes first; an exit that says nothing in
/// this time is not there (a computer asleep, a link gone silent), and the caller may go another way.
const OPEN_TIMEOUT: Duration = Duration::from_secs(25);
const MAX_STREAMS: usize = 512;

/// Why a connection could not be made: refused by the exit's rules (a private address, a port it does not serve),
/// unavailable because no exit is there, failed to connect, or timed out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    Refused,
    Unavailable,
    Failed,
    Timeout,
}

impl Code {
    pub fn word(self) -> &'static str {
        match self {
            Code::Refused => "refused",
            Code::Unavailable => "unavailable",
            Code::Failed => "failed",
            Code::Timeout => "timeout",
        }
    }

    pub fn from_word(word: &[u8]) -> Code {
        match word {
            b"refused" => Code::Refused,
            b"unavailable" => Code::Unavailable,
            b"timeout" => Code::Timeout,
            _ => Code::Failed,
        }
    }
}

/// What the exit side does with an open: connects to the host and port asked for, or says why not.
pub type Dialed = Pin<Box<dyn Future<Output = Result<TcpStream, Code>> + Send>>;
pub type Dial = Arc<dyn Fn(String, u16) -> Dialed + Send + Sync>;

fn frame(kind: u8, id: u32, payload: &[u8]) -> Vec<u8> {
    let mut f = Vec::with_capacity(HEADER + payload.len());
    f.push(kind);
    f.extend_from_slice(&id.to_be_bytes());
    f.extend_from_slice(payload);
    f
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

enum Arrived {
    Data(Vec<u8>),
    End,
}

struct Stream {
    arrived: mpsc::UnboundedSender<Arrived>,
    credit: Arc<Semaphore>,
    /// Arrived and not yet handed on; past twice the window the other end is not keeping to it.
    queued: Arc<AtomicUsize>,
    tasks: Vec<AbortHandle>,
}

/// A stream's ends before its tasks start: what arrives for it, and what it may still send.
struct Parts {
    arrived: mpsc::UnboundedReceiver<Arrived>,
    credit: Arc<Semaphore>,
    queued: Arc<AtomicUsize>,
}

struct Shared {
    out: mpsc::UnboundedSender<Vec<u8>>,
    streams: Mutex<HashMap<u32, Stream>>,
    opening: Mutex<HashMap<u32, oneshot::Sender<Result<(), Code>>>>,
    next: AtomicU32,
    closed: AtomicBool,
    dial: Option<Dial>,
}

/// The streams on one channel. The entry side opens them ([`Mux::open`]), the exit side makes the connections (its
/// [`Dial`]); each side hands [`Mux::receive`] every frame that arrives, sends on the channel every frame that comes
/// out of the receiver given to [`Mux::new`], and calls [`Mux::close`] when the channel goes away.
#[derive(Clone)]
pub struct Mux(Arc<Shared>);

impl Mux {
    /// A mux whose frames to send come out of the returned receiver. `dial` makes it an exit.
    pub fn new(dial: Option<Dial>) -> (Mux, mpsc::UnboundedReceiver<Vec<u8>>) {
        let (out, frames) = mpsc::unbounded_channel();
        let shared = Shared {
            out,
            streams: Mutex::new(HashMap::new()),
            opening: Mutex::new(HashMap::new()),
            next: AtomicU32::new(1),
            closed: AtomicBool::new(false),
            dial,
        };
        (Mux(Arc::new(shared)), frames)
    }

    fn send(&self, f: Vec<u8>) {
        if !self.is_closed() {
            let _ = self.0.out.send(f);
        }
    }

    pub fn is_closed(&self) -> bool {
        self.0.closed.load(Ordering::Acquire)
    }

    /// Opens a connection to `host:port` at the exit; what is written to the stream returned goes there, what it
    /// sends back can be read.
    pub async fn open(&self, host: &str, port: u16) -> Result<DuplexStream, Code> {
        if self.is_closed() {
            return Err(Code::Unavailable);
        }
        if lock(&self.0.streams).len() >= MAX_STREAMS {
            return Err(Code::Failed);
        }
        let id = self.fresh_id();
        let parts = self.add(id);
        let (told, answer) = oneshot::channel();
        lock(&self.0.opening).insert(id, told);
        // Should the caller give up while the exit connects, the stream is ended there too.
        let mut pending = Pending { mux: self.clone(), id, settled: false };
        self.send(frame(OPEN, id, serde_json::json!({ "host": host, "port": port }).to_string().as_bytes()));
        let answer = tokio::time::timeout(OPEN_TIMEOUT, answer).await;
        pending.settled = true;
        match answer {
            Ok(Ok(Ok(()))) => {
                let (ours, theirs) = tokio::io::duplex(MAX_CHUNK);
                self.run(id, ours, parts);
                Ok(theirs)
            }
            Ok(Ok(Err(code))) => {
                self.forget(id);
                Err(code)
            }
            Ok(Err(_)) => {
                self.forget(id);
                Err(Code::Unavailable)
            }
            Err(_) => {
                lock(&self.0.opening).remove(&id);
                self.reset(id);
                Err(Code::Unavailable)
            }
        }
    }

    /// Takes one frame from the channel.
    pub fn receive(&self, f: &[u8]) {
        if self.is_closed() {
            return;
        }
        let (Some(&kind), Some(id), Some(payload)) = (f.first(), f.get(1..HEADER), f.get(HEADER..)) else { return };
        let Ok(id) = <[u8; 4]>::try_from(id) else { return };
        let id = u32::from_be_bytes(id);
        match kind {
            OPEN => self.accept(id, payload),
            OPENED => {
                if let Some(told) = lock(&self.0.opening).remove(&id) {
                    let _ = told.send(Ok(()));
                }
            }
            ERROR => {
                if let Some(told) = lock(&self.0.opening).remove(&id) {
                    let _ = told.send(Err(Code::from_word(payload)));
                }
            }
            DATA => {
                let over = {
                    let streams = lock(&self.0.streams);
                    let Some(s) = streams.get(&id) else { return };
                    let queued = s.queued.fetch_add(payload.len(), Ordering::AcqRel) + payload.len();
                    queued > 2 * WINDOW || s.arrived.send(Arrived::Data(payload.to_vec())).is_err()
                };
                if over {
                    self.reset(id);
                }
            }
            END => {
                if let Some(s) = lock(&self.0.streams).get(&id) {
                    let _ = s.arrived.send(Arrived::End);
                }
            }
            RESET => {
                if let Some(told) = lock(&self.0.opening).remove(&id) {
                    let _ = told.send(Err(Code::Failed));
                }
                self.forget(id);
            }
            ACK => {
                let Ok(n) = <[u8; 4]>::try_from(payload) else { return };
                let n = u32::from_be_bytes(n) as usize;
                if let Some(s) = lock(&self.0.streams).get(&id) {
                    let room = WINDOW.saturating_sub(s.credit.available_permits());
                    s.credit.add_permits(n.min(room));
                }
            }
            _ => {}
        }
    }

    /// The channel is gone: every stream on it ends.
    pub fn close(&self) {
        if self.0.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        for (_, told) in lock(&self.0.opening).drain() {
            let _ = told.send(Err(Code::Unavailable));
        }
        let streams: Vec<Stream> = lock(&self.0.streams).drain().map(|(_, s)| s).collect();
        for s in streams {
            s.credit.close();
            for t in s.tasks {
                t.abort();
            }
        }
    }

    fn fresh_id(&self) -> u32 {
        loop {
            let id = self.0.next.fetch_add(1, Ordering::AcqRel);
            if id != 0 && !lock(&self.0.streams).contains_key(&id) {
                return id;
            }
        }
    }

    fn add(&self, id: u32) -> Parts {
        let (arrived, rx) = mpsc::unbounded_channel();
        let credit = Arc::new(Semaphore::new(WINDOW));
        let queued = Arc::new(AtomicUsize::new(0));
        let stream = Stream { arrived, credit: credit.clone(), queued: queued.clone(), tasks: Vec::new() };
        lock(&self.0.streams).insert(id, stream);
        Parts { arrived: rx, credit, queued }
    }

    /// Ends a stream here without telling the other end, which ended it or is gone.
    fn forget(&self, id: u32) {
        let gone = lock(&self.0.streams).remove(&id);
        if let Some(s) = gone {
            s.credit.close();
            for t in s.tasks {
                t.abort();
            }
        }
    }

    /// Ends a stream here and tells the other end.
    fn reset(&self, id: u32) {
        let had = lock(&self.0.streams).contains_key(&id);
        self.forget(id);
        if had {
            self.send(frame(RESET, id, &[]));
        }
    }

    fn keep_task(&self, id: u32, task: AbortHandle) {
        match lock(&self.0.streams).get_mut(&id) {
            Some(s) => s.tasks.push(task),
            None => task.abort(),
        }
    }

    /// Carries a stream between `io` and the channel until both directions have ended, or either breaks.
    fn run<S: AsyncRead + AsyncWrite + Send + 'static>(&self, id: u32, io: S, parts: Parts) {
        let Parts { mut arrived, credit, queued } = parts;
        let (mut r, mut w) = tokio::io::split(io);
        let left = Arc::new(AtomicU8::new(2));
        let (mux, still) = (self.clone(), left.clone());
        let reader = tokio::spawn(async move {
            let mut buf = vec![0u8; MAX_CHUNK];
            loop {
                match r.read(&mut buf).await {
                    Ok(0) => {
                        mux.send(frame(END, id, &[]));
                        break;
                    }
                    Ok(n) => {
                        let Ok(permit) = credit.acquire_many(n as u32).await else { return };
                        permit.forget();
                        mux.send(frame(DATA, id, buf.get(..n).unwrap_or_default()));
                    }
                    Err(_) => return mux.reset(id),
                }
            }
            mux.done(id, &still);
        });
        self.keep_task(id, reader.abort_handle());
        let mux = self.clone();
        let writer = tokio::spawn(async move {
            while let Some(a) = arrived.recv().await {
                match a {
                    Arrived::Data(bytes) => {
                        if w.write_all(&bytes).await.is_err() {
                            return mux.reset(id);
                        }
                        queued.fetch_sub(bytes.len(), Ordering::AcqRel);
                        mux.send(frame(ACK, id, &(bytes.len() as u32).to_be_bytes()));
                    }
                    Arrived::End => {
                        let _ = w.shutdown().await;
                        break;
                    }
                }
            }
            mux.done(id, &left);
        });
        self.keep_task(id, writer.abort_handle());
    }

    /// One direction of a stream ended cleanly; once both have, the stream is let go without a reset.
    fn done(&self, id: u32, left: &AtomicU8) {
        if left.fetch_sub(1, Ordering::AcqRel) == 1 {
            lock(&self.0.streams).remove(&id);
        }
    }

    fn accept(&self, id: u32, payload: &[u8]) {
        let fail = |code: Code| self.send(frame(ERROR, id, code.word().as_bytes()));
        let Some(dial) = self.0.dial.clone() else { return fail(Code::Unavailable) };
        let in_use = {
            let streams = lock(&self.0.streams);
            if streams.contains_key(&id) { Some(Code::Unavailable) } else if streams.len() >= MAX_STREAMS { Some(Code::Failed) } else { None }
        };
        if let Some(code) = in_use {
            return fail(code);
        }
        #[derive(serde::Deserialize)]
        struct Target {
            host: String,
            port: u16,
        }
        let target = serde_json::from_slice::<Target>(payload).ok().filter(|t| !t.host.is_empty() && t.host.len() <= 255 && t.port != 0);
        let Some(Target { host, port }) = target else { return fail(Code::Refused) };
        let parts = self.add(id);
        let mux = self.clone();
        let task = tokio::spawn(async move {
            let dialed = dial(host, port).await;
            // The entry gave up (a reset), or the channel went away, while this connected.
            let still = !mux.is_closed() && lock(&mux.0.streams).contains_key(&id);
            match dialed {
                Ok(conn) if still => {
                    mux.send(frame(OPENED, id, &[]));
                    mux.run(id, conn, parts);
                }
                Ok(_) => {}
                Err(code) if still => {
                    mux.forget(id);
                    mux.send(frame(ERROR, id, code.word().as_bytes()));
                }
                Err(_) => {}
            }
        });
        self.keep_task(id, task.abort_handle());
    }
}

/// An open still waiting for its answer; dropped before one came, it ends the stream at both ends.
struct Pending {
    mux: Mux,
    id: u32,
    settled: bool,
}

impl Drop for Pending {
    fn drop(&mut self) {
        if !self.settled {
            lock(&self.mux.0.opening).remove(&self.id);
            self.mux.reset(self.id);
        }
    }
}

#[cfg(test)]
mod tests;
