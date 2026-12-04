//! Agent drivers. A chat owns one [`Driver`]; the driver keeps the agent process open between turns and
//! turns its output into [`Event`]s. Drivers are an enum rather than trait objects: there are few of them
//! and their methods are async.

pub mod claude;
pub mod script;

use std::path::PathBuf;

/// What a running turn reports.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// Text appended to the turn.
    Text(String),
    ToolStarted { id: String, name: String },
    ToolEnded { id: String, failed: bool },
    /// The turn is over; no more events follow for it.
    Ended(End),
}

#[derive(Debug, Clone, PartialEq)]
pub enum End {
    Done,
    Stopped,
    Failed(String),
}

/// Where and how a chat's agent runs.
#[derive(Debug, Clone, Default)]
pub struct ChatSetup {
    /// The agent's working folder.
    pub workdir: PathBuf,
    /// A folder only the server reads, for files the agent is started with (mode 0700).
    pub private_dir: PathBuf,
    /// The agent's own session id. The first turn creates it, later processes resume it.
    pub session_id: String,
    /// Whether a turn already ran in this session, so a new process must resume rather than create it.
    pub resume: bool,
    /// The bot's model; the engine's default when none.
    pub model: Option<String>,
    /// The bot's own instructions, added to the agent's system prompt.
    pub instructions: Option<String>,
    /// The server's tools for this process.
    pub mcp: Option<McpEndpoint>,
}

/// Where the agent reaches the server's MCP tools, and the key that names its chat.
#[derive(Debug, Clone)]
pub struct McpEndpoint {
    pub url: String,
    pub key: String,
}

/// The MCP server's name as the agents see it; tool names become `mcp__openrustbot__<tool>`.
pub const MCP_SERVER_NAME: &str = "openrustbot";

pub enum Driver {
    Claude(Box<claude::Claude>),
    Script(script::Script),
}

impl Driver {
    /// Starts a turn with a person's text. The process is started first if it is not running.
    pub async fn start_turn(&mut self, text: &str) -> anyhow::Result<()> {
        match self {
            Driver::Claude(d) => d.start_turn(text).await,
            Driver::Script(d) => d.start_turn(text).await,
        }
    }

    /// The next event of the running turn. `None` when no turn runs. Cancel-safe.
    pub async fn next_event(&mut self) -> Option<Event> {
        match self {
            Driver::Claude(d) => d.next_event().await,
            Driver::Script(d) => d.next_event().await,
        }
    }

    /// Asks the running turn to stop. The turn then ends with [`End::Stopped`].
    pub async fn stop(&mut self) -> anyhow::Result<()> {
        match self {
            Driver::Claude(d) => d.stop().await,
            Driver::Script(d) => d.stop().await,
        }
    }

    /// Closes the agent process, if any. The next turn starts it again and resumes the session.
    pub async fn close(&mut self) {
        match self {
            Driver::Claude(d) => d.close().await,
            Driver::Script(d) => d.close().await,
        }
    }

    /// Whether the agent's session exists, so a new process must resume it. A script has no session.
    pub fn session_started(&self) -> bool {
        match self {
            Driver::Claude(d) => d.session_started(),
            Driver::Script(_) => true,
        }
    }

    pub fn is_open(&self) -> bool {
        match self {
            Driver::Claude(d) => d.is_open(),
            Driver::Script(_) => false,
        }
    }
}
