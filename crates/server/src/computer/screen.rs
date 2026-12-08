//! The owner's side of a bot's computer: its state, waking it, taking and giving back its mouse and keyboard, and its
//! live screen. The screen is the computer's RFB stream carried in WebSocket binary frames; what the viewer sends is
//! read here and its mouse, keyboard and clipboard dropped unless that viewer has control. Only the bot's owner reaches
//! any of it, since the screen shows the sites the bot is signed in to.

use super::pipe::{Part, Pipe};
use super::rfb_filter::RfbFilter;
use super::{Computers, container_name};
use crate::access::Caller;
use crate::api::{Failure, bad, own_bot};
use crate::App;
use axum::extract::ws::{Message as WsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use i18n::Key;
use protocol::{ComputerControl, ComputerPhase, ComputerState};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

type AppState = Arc<App>;

/// The bot's computer, when the bot is the caller's own; every bot has one.
pub(super) async fn own_computer(app: &App, caller: &Caller, bot: &str) -> Result<protocol::Bot, Failure> {
    own_bot(app, &caller.person, bot).await
}

/// `GET /api/bots/{bot}/computer`
pub async fn state(State(app): State<AppState>, axum::Extension(caller): axum::Extension<Caller>, Path(bot): Path<String>) -> Result<Json<ComputerState>, Failure> {
    own_computer(&app, &caller, &bot).await?;
    // An app asks after the screen dropped: a computer stopped behind the server's back is found here and shown asleep.
    if app.computers.is_running(&bot) {
        still_running(&app, &bot).await;
    }
    Ok(Json(app.computers.state(&bot)))
}

/// `POST /api/bots/{bot}/computer/wake`: starts it in the background; its state follows on the live feed.
pub async fn wake(State(app): State<AppState>, axum::Extension(caller): axum::Extension<Caller>, Path(bot): Path<String>) -> Result<Json<ComputerState>, Failure> {
    own_computer(&app, &caller, &bot).await?;
    Computers::wake(&app, &bot);
    Ok(Json(app.computers.state(&bot)))
}

/// `POST /api/bots/{bot}/computer/control`
pub async fn control(
    State(app): State<AppState>,
    axum::Extension(caller): axum::Extension<Caller>,
    Path(bot): Path<String>,
    body: Result<Json<ComputerControl>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<ComputerState>, Failure> {
    own_computer(&app, &caller, &bot).await?;
    let Json(change) = body.map_err(|e| bad(i18n::Text::Raw(e.body_text())))?;
    if !protocol::computer::valid_viewer(&change.viewer) {
        return Err(bad(Key::ComputerBadViewer));
    }
    app.computers.set_control(&app, &bot, &change.viewer, change.on).map_err(bad)?;
    Ok(Json(app.computers.state(&bot)))
}

#[derive(serde::Deserialize)]
pub struct Viewer {
    viewer: String,
}

/// `GET /api/bots/{bot}/computer/screen?viewer=…`: the live screen, as a WebSocket.
pub async fn screen(
    State(app): State<AppState>,
    axum::Extension(caller): axum::Extension<Caller>,
    Path(bot): Path<String>,
    Query(Viewer { viewer }): Query<Viewer>,
    upgrade: WebSocketUpgrade,
) -> Result<Response, Failure> {
    own_computer(&app, &caller, &bot).await?;
    if !protocol::computer::valid_viewer(&viewer) {
        return Err(bad(Key::ComputerBadViewer));
    }
    if !app.computers.is_running(&bot) {
        return Err(bad(Key::ComputerAsleep));
    }
    if !still_running(&app, &bot).await {
        // The person asked to see it: start it again, and the app opens the screen once it runs.
        Computers::wake(&app, &bot);
        return Err(bad(Key::ComputerAsleep));
    }
    if app.computers.with_desk(&bot, |d| d.desktop == Some(false)) {
        return Err(bad(Key::ComputerNoScreen));
    }
    let bin = app.computers.bin()?;
    let pipe = Pipe::open(&bin, &container_name(&bot)?, Part::Screen)?;
    Ok(upgrade
        .on_upgrade(move |socket| async move {
            app.computers.screen_opened(&bot, &viewer);
            if let Err(e) = bridge(&app, &caller, &bot, &viewer, socket, pipe).await {
                tracing::debug!(bot, "a computer's screen closed: {e:#}");
            }
            app.computers.screen_closed(&app, &bot, &viewer);
            still_running(&app, &bot).await;
        })
        .into_response())
}

/// Whether the container still runs. Docker restarted or quit stops it without the server hearing, and the screen of a
/// stopped one closes as soon as it opens; one found stopped is marked off, so the owner's app shows it asleep. A docker
/// that does not answer leaves the state as it was.
async fn still_running(app: &App, bot: &str) -> bool {
    let (Ok(bin), Ok(name)) = (app.computers.bin(), container_name(bot)) else { return true };
    let asked = super::Run::new(&bin, &["inspect", "--type", "container", "--format", "{{.State.Running}}", &name], super::QUICK).go().await;
    let stopped = asked.is_ok_and(|out| {
        if out.ok() { out.stdout.text().trim().starts_with("false") } else { out.stderr.text().contains("No such container") }
    });
    if stopped && app.computers.is_running(bot) {
        app.computers.set_status(app, bot, ComputerPhase::Off, None);
    }
    !stopped
}

/// Carries the screen both ways until either end closes, the computer stops, the server stops, or the caller may no
/// longer stay.
async fn bridge(app: &App, caller: &Caller, bot: &str, viewer: &str, mut socket: WebSocket, mut pipe: Pipe) -> anyhow::Result<()> {
    let mut filter = RfbFilter::default();
    let mut buf = vec![0u8; 64 * 1024];
    let mut stopping = app.stopping.subscribe();
    let mut access = app.access_changed.subscribe();
    let mut changed = app.computers.changed.subscribe();
    let lease = caller.expires_at.map(|at| Duration::from_millis((at - crate::now_ms()).max(0) as u64));
    let lease_end = tokio::time::sleep(lease.unwrap_or(Duration::from_secs(86_400 * 365)));
    tokio::pin!(lease_end);
    let mut ping = tokio::time::interval(Duration::from_secs(25));
    ping.tick().await;
    loop {
        tokio::select! {
            _ = async { stopping.wait_for(|s| *s).await.map(|_| ()) } => break,
            () = &mut lease_end, if lease.is_some() => break,
            Ok(()) = access.changed() => {
                if !crate::access::still_valid(app, caller).await? {
                    break;
                }
            }
            Ok(()) = changed.changed() => {
                if !app.computers.is_running(bot) {
                    break;
                }
            }
            read = pipe.read(&mut buf) => {
                let n = read?;
                if n == 0 {
                    break;
                }
                let chunk = buf.get(..n).ok_or_else(|| anyhow::anyhow!("the screen pipe read more than its buffer"))?;
                socket.send(WsMessage::Binary(chunk.to_vec().into())).await?;
            }
            incoming = socket.recv() => match incoming {
                Some(Ok(WsMessage::Binary(data))) => {
                    let may_input = app.computers.controlled_by(bot, viewer);
                    let pass = filter.push(&data, may_input).map_err(|e| anyhow::anyhow!("{e}"))?;
                    if !pass.is_empty() {
                        pipe.write_all(&pass).await?;
                        pipe.flush().await?;
                    }
                    if may_input {
                        app.computers.touch(bot);
                    }
                }
                Some(Ok(WsMessage::Close(_))) | None => break,
                Some(Err(e)) => return Err(e.into()),
                Some(Ok(_)) => {}
            },
            _ = ping.tick() => socket.send(WsMessage::Ping(Vec::new().into())).await?,
        }
    }
    let _ = socket.send(WsMessage::Close(None)).await;
    Ok(())
}
