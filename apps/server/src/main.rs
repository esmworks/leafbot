//! Starts the server. The access key is kept in `<data-dir>/access-key` (made on first start).

use clap::{Parser, ValueEnum};
use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Parser)]
#[command(version, about = "The openrustbot server")]
struct Args {
    /// Folder for the database, the access key and the bots' workspaces.
    #[arg(long, env = "OPENRUSTBOT_DATA_DIR", default_value = "data")]
    data_dir: PathBuf,
    #[arg(long, env = "OPENRUSTBOT_LISTEN", default_value = "127.0.0.1:7420")]
    listen: SocketAddr,
    /// Which agent answers. `script` writes the text back and spends no real turns.
    #[arg(long, value_enum, default_value_t = EngineArg::Claude)]
    engine: EngineArg,
    /// The `claude` executable.
    #[arg(long, default_value = "claude")]
    claude_bin: PathBuf,
    #[arg(long)]
    model: Option<String>,
    /// The CLI's login folder; the person's own `~/.claude` when not given.
    #[arg(long)]
    claude_config_dir: Option<PathBuf>,
    /// Another host name clients may use, e.g. the Mac's address on the local network. Repeatable.
    #[arg(long = "allow-host")]
    allow_hosts: Vec<String>,
    /// Seconds an agent process may sit without a turn before it is closed.
    #[arg(long, default_value_t = 600)]
    idle_secs: u64,
}

#[derive(Clone, Copy, ValueEnum)]
enum EngineArg {
    Claude,
    Script,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,sqlx=warn".into()),
        )
        .init();
    let args = Args::parse();
    let engine = match args.engine {
        EngineArg::Script => server::EngineChoice::Script,
        EngineArg::Claude => server::EngineChoice::Claude(engine::claude::ClaudeConfig {
            bin: args.claude_bin,
            model: args.model,
            config_dir: args.claude_config_dir,
            transcript: None,
        }),
    };
    let app = server::open(server::Config {
        data_dir: args.data_dir.clone(),
        listen: args.listen,
        engine,
        extra_hosts: args.allow_hosts,
        idle_close: std::time::Duration::from_secs(args.idle_secs),
        access_key: None,
    })
    .await?;
    tracing::info!(file = %args.data_dir.join("access-key").display(), "access key");
    server::serve(app).await
}
