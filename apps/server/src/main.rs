//! Starts the server. The access key is kept in `<data-dir>/access-key` (made on first start).
//!
//! `backup`, `verify` and `restore` handle the server's own backup of the whole data folder.

use clap::{Parser, Subcommand, ValueEnum};
use std::net::SocketAddr;
use std::path::PathBuf;

/// Tokio frees much of what one worker allocates on another, which glibc's malloc serialises on an arena lock.
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// `agent=path` for `--agent-bin`: the agent must be one the server runs.
fn agent_bin(text: &str) -> Result<(String, PathBuf), String> {
    let (agent, path) = text.split_once('=').ok_or("write it as agent=path")?;
    if engine::agents::spec(agent).is_none() {
        let known: Vec<_> = engine::agents::AGENTS.iter().map(|a| a.id).collect();
        return Err(format!("unknown agent {agent}; one of {}", known.join(", ")));
    }
    Ok((agent.to_owned(), PathBuf::from(path)))
}

#[derive(Parser)]
#[command(version, about = "The Leaf Bot server", args_conflicts_with_subcommands = true)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
    #[command(flatten)]
    serve: Args,
}

#[derive(Subcommand)]
enum Command {
    /// Write the whole data folder (keys and CLI logins included) to one archive, sealed with a password. Works while
    /// the server runs.
    Backup {
        #[arg(long, env = "OPENRUSTBOT_DATA_DIR", default_value = "data")]
        data_dir: PathBuf,
        /// The archive to write; it must not exist and must lie outside the data folder.
        #[arg(long)]
        out: PathBuf,
        #[command(flatten)]
        password: PasswordArgs,
        /// Write a plain `.tar.gz`. Anyone with the file then has the server's keys.
        #[arg(long)]
        no_seal: bool,
    },
    /// Read an archive through and check every file and the database.
    Verify {
        archive: PathBuf,
        #[command(flatten)]
        password: PasswordArgs,
    },
    /// Bring the owner's bots, groups, conversations and messages over from a backup of the earlier Leaf Bot app.
    /// Stop the server first. Running it again adds only what is new.
    ImportLeafbot(ImportArgs),
    /// Link the running server to an account: to leafbot.app with an install code from its "Add a server" page, or to
    /// the server's own account service with the token from its server list. People the owner invites can then sign
    /// in to this server.
    Link {
        #[arg(long, env = "OPENRUSTBOT_DATA_DIR", default_value = "data")]
        data_dir: PathBuf,
        /// The running server, as this machine reaches it.
        #[arg(long, default_value = "http://127.0.0.1:7420")]
        server: String,
        /// The account service. Left out with an install code, leafbot.app's (https://api.leafbot.app).
        #[arg(long, env = "OPENRUSTBOT_ACCOUNT_URL")]
        account: Option<String>,
        /// The install code or link token. Kept out of the command line when given as `OPENRUSTBOT_LINK_TOKEN`.
        #[arg(long, env = "OPENRUSTBOT_LINK_TOKEN", hide_env_values = true)]
        token: String,
    },
    /// Restore an archive into an empty or missing data folder. Stop the server first.
    Restore {
        archive: PathBuf,
        #[arg(long, env = "OPENRUSTBOT_DATA_DIR", default_value = "data")]
        data_dir: PathBuf,
        #[command(flatten)]
        password: PasswordArgs,
    },
}

#[derive(clap::Args)]
struct ImportArgs {
    /// The backup (`.ybk`), made in the earlier Leaf Bot app's settings.
    backup: PathBuf,
    #[arg(long, env = "OPENRUSTBOT_DATA_DIR", default_value = "data")]
    data_dir: PathBuf,
    /// A file whose first line is the backup's password. Without it: `OPENRUSTBOT_IMPORT_PASSWORD`.
    #[arg(long)]
    password_file: Option<PathBuf>,
}

#[derive(clap::Args)]
struct PasswordArgs {
    /// A file whose first line is the password. Without it the password comes from `OPENRUSTBOT_BACKUP_PASSWORD`.
    #[arg(long)]
    password_file: Option<PathBuf>,
}

impl PasswordArgs {
    fn get(&self) -> anyhow::Result<Option<String>> {
        if let Some(file) = &self.password_file {
            let text = std::fs::read_to_string(file)?;
            return Ok(Some(text.lines().next().unwrap_or_default().to_owned()));
        }
        Ok(std::env::var("OPENRUSTBOT_BACKUP_PASSWORD").ok().filter(|p| !p.is_empty()))
    }
}

#[derive(clap::Args)]
struct Args {
    /// Folder for the database, the access key and the bots' workspaces.
    #[arg(long, env = "OPENRUSTBOT_DATA_DIR", default_value = "data")]
    data_dir: PathBuf,
    /// Address to listen on. Without it: `0.0.0.0:$PORT` when `PORT` is set (Railway), else `127.0.0.1:7420`.
    #[arg(long, env = "OPENRUSTBOT_LISTEN")]
    listen: Option<SocketAddr>,
    /// Which agent answers. `script` writes the text back and spends no real turns.
    #[arg(long, value_enum, default_value_t = EngineArg::Claude)]
    engine: EngineArg,
    /// A `claude` executable installed here. Without it the server installs the version it was tested with into the
    /// data folder.
    #[arg(long, env = "OPENRUSTBOT_CLAUDE_BIN")]
    claude_bin: Option<PathBuf>,
    #[arg(long)]
    model: Option<String>,
    /// The CLI's login folder; the person's own `~/.claude` when not given.
    #[arg(long)]
    claude_config_dir: Option<PathBuf>,
    /// Whether Claude Code strips login secrets from the environment of the commands a bot runs. On Linux that
    /// needs bubblewrap, and Claude Code does not start without it; turn it off only where bubblewrap cannot run
    /// and something else is the boundary, as the container is in the Docker image. The server passes the CLI no
    /// secrets in its environment either way.
    #[arg(long, env = "OPENRUSTBOT_CLAUDE_ENV_SCRUB", default_value_t = true, action = clap::ArgAction::Set)]
    claude_env_scrub: bool,
    /// Another host name clients may use, e.g. the Mac's address on the local network. Repeatable.
    #[arg(long = "allow-host", env = "OPENRUSTBOT_ALLOW_HOSTS", value_delimiter = ',')]
    allow_hosts: Vec<String>,
    /// Seconds an agent process may sit without a turn before it is closed.
    #[arg(long, default_value_t = 600)]
    idle_secs: u64,
    /// A `codezal` executable installed here, for bots that use a model with an API key. Without it the server
    /// installs the version it was tested with into the data folder.
    #[arg(long, env = "OPENRUSTBOT_CODEZAL_BIN")]
    codezal_bin: Option<PathBuf>,
    /// The `codex` executable for bots on the Codex engine. Installed into the data folder at the pinned version when
    /// not given.
    #[arg(long, env = "OPENRUSTBOT_CODEX_BIN")]
    codex_bin: Option<PathBuf>,
    /// The folder holding Codex's login (`auth.json`); the server user's own `~/.codex` when not given. Bots do
    /// not run in it: only the login is taken from it.
    #[arg(long, env = "OPENRUSTBOT_CODEX_HOME")]
    codex_home: Option<PathBuf>,
    /// Whether Codex holds a bot's commands in its own sandbox, which on Linux needs bubblewrap. Turn it off only
    /// where bubblewrap cannot run and something else is the boundary, as the container is in the Docker image.
    #[arg(long, env = "OPENRUSTBOT_CODEX_SANDBOX", default_value_t = true, action = clap::ArgAction::Set)]
    codex_sandbox: bool,
    /// The executable of another coding agent (OpenCode, Gemini CLI, Kimi Code, Cursor, GitHub Copilot, Antigravity)
    /// as `agent=path`, repeatable. Without one the agent is looked up on the PATH, and is reported as not installed
    /// when it is not there; Antigravity alone is installed into the data folder at the pinned version instead.
    #[arg(long = "agent-bin", env = "OPENRUSTBOT_AGENT_BINS", value_name = "AGENT=PATH", value_delimiter = ',', value_parser = agent_bin)]
    agent_bins: Vec<(String, PathBuf)>,
    /// The key provider keys are sealed with (32 bytes, base64). Without it, `<data-dir>/secret-key`, made on first
    /// start.
    #[arg(long, env = "OPENRUSTBOT_SECRET_KEY", hide_env_values = true)]
    secret_key: Option<String>,
    /// Where phones reach this server, like `https://bots.example.com`; given in the QR code and to the account
    /// service. Its host name is accepted like `--allow-host`.
    #[arg(long, env = "OPENRUSTBOT_PUBLIC_URL")]
    public_url: Option<String>,
    /// The signalling relay devices reach this server through once it is linked to leafbot.app, like
    /// `wss://signal.example.com/v1/signal`. Without it, leafbot.app's own.
    #[arg(long, env = "OPENRUSTBOT_RELAY_URL")]
    relay_url: Option<String>,
    /// Stop once the data is open, with exit code 3, when nothing here runs on its own (no routine that is on, no
    /// follow-up, no chat app or leafbot.app link). The desktop app starts its server this way while its window
    /// shows another server.
    #[arg(long = "only-with-work")]
    only_with_work: bool,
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
    let cli = Cli::parse();
    match cli.command {
        None => serve(cli.serve).await,
        Some(Command::Backup { data_dir, out, password, no_seal }) => {
            let seal = match (no_seal, password.get()?) {
                (true, _) => server::backup::Seal::None,
                (false, Some(p)) => server::backup::Seal::Password(p),
                (false, None) => anyhow::bail!(
                    "give a password with --password-file or OPENRUSTBOT_BACKUP_PASSWORD, or pass --no-seal"
                ),
            };
            let summary = server::backup::backup(&data_dir, &out, seal).await?;
            println!("wrote {} ({} files, {} bytes before compression)", out.display(), summary.files, summary.bytes);
            Ok(())
        }
        Some(Command::Verify { archive, password }) => {
            let m = server::backup::verify(&archive, password.get()?).await?;
            println!("ok: {} files, database version {}, server {}", m.files.len(), m.migrations, m.server_version);
            Ok(())
        }
        Some(Command::ImportLeafbot(a)) => {
            let password = match &a.password_file {
                Some(f) => std::fs::read_to_string(f)?.lines().next().unwrap_or_default().to_owned(),
                None => std::env::var("OPENRUSTBOT_IMPORT_PASSWORD")
                    .map_err(|_| anyhow::anyhow!("give the backup's password with --password-file or OPENRUSTBOT_IMPORT_PASSWORD"))?,
            };
            let _lock = server::lock_data_dir(&a.data_dir)?;
            let app = server::open(server::Config {
                data_dir: a.data_dir.clone(),
                listen: SocketAddr::from(([127, 0, 0, 1], 0)),
                engine: server::EngineChoice::Claude(engine::claude::ClaudeConfig {
                    bin: "claude".into(),
                    model: None,
                    config_dir: None,
                    scrub_env: true,
                    transcript: None,
                }),
                extra_hosts: vec![],
                idle_close: std::time::Duration::from_secs(1),
                access_key: None,
                codezal: Default::default(),
                codex: Default::default(),
                agents: Default::default(),
                secret_key: std::env::var("OPENRUSTBOT_SECRET_KEY").ok(),
                public_url: None,
                access_poll: std::time::Duration::from_secs(60),
                card_waits: Default::default(),
                local: false,
                relay: None,
            })
            .await?;
            let r = server::leafbot::import(&app, &a.backup, &password).await?;
            println!(
                "imported {} groups, {} bots, {} chats, {} messages and {} files of the bots' folders",
                r.groups, r.bots, r.chats, r.messages, r.files
            );
            for (kind, n) in r.skipped_chats {
                println!("conversations left out ({kind}): {n}");
            }
            println!("imported {} notes, {} skills and {} routines (routines come in off)", r.notes, r.skills, r.routines);
            for (why, n) in r.skipped_notes {
                println!("notes left out ({why}): {n}");
            }
            if r.notes_unpinned > 0 {
                println!("{} notes were always given in the earlier Leaf Bot app; here they are found by search, for want of room", r.notes_unpinned);
            }
            for (name, lost) in r.routines_changed {
                println!("routine {name:?} comes without {}", lost.join(", "));
            }
            println!("imported {} tasks with {} comments, and {} apps", r.tasks, r.task_comments, r.apps);
            if r.task_files > 0 {
                println!("files on tasks left out: {}", r.task_files);
            }
            for name in r.apps_to_remake {
                println!("app {name:?} was a React page the earlier Leaf Bot app built; ask its bot to make it again as HTML");
            }
            println!("imported {} tables with {} rows, and {} dashboards with {} tiles", r.tables, r.table_rows, r.dashboards, r.tiles);
            if r.table_rows_left_out > 0 || r.table_cells_left_out > 0 {
                println!("left out of the tables: {} rows and {} cells a table here cannot hold", r.table_rows_left_out, r.table_cells_left_out);
            }
            for t in r.tiles_left_out {
                println!("tile {:?} on {:?} left out: {}", t.title, t.dashboard, t.why);
            }
            for t in r.tiles_changed {
                println!("tile {:?} on {:?} comes over, but {}", t.title, t.dashboard, t.why);
            }
            if r.people > 0 {
                println!("added {} people", r.people);
            }
            if !r.ids.is_empty() {
                println!("people from the backup; an invite that names someone's id gives them their records:");
                for (name, id, off) in r.ids {
                    println!("  {name}: {id}{}", if off { " (turned off in the earlier Leaf Bot app; an invite lets them in again)" } else { "" });
                }
            }
            Ok(())
        }
        Some(Command::Link { data_dir, server, account, token }) => {
            let key = std::fs::read_to_string(data_dir.join("access-key"))?;
            let response = reqwest::Client::new()
                .post(format!("{}/api/link", server.trim_end_matches('/')))
                .bearer_auth(key.trim())
                .json(&protocol::LinkAccount { service: account.unwrap_or_default(), token })
                .send()
                .await?;
            if !response.status().is_success() {
                let why = response.json::<protocol::ApiError>().await.map(|e| e.message).unwrap_or_else(|_| "the server refused".into());
                anyhow::bail!("{why}");
            }
            let status: protocol::LinkStatus = response.json().await?;
            println!("linked as server {}", status.server.unwrap_or_default());
            match status.url {
                Some(url) => println!("phones reach it at {url}"),
                None => println!("start the server with --public-url so phones can reach it"),
            }
            Ok(())
        }
        Some(Command::Restore { archive, data_dir, password }) => {
            let known = server::db::MIGRATOR.migrations.len();
            let m = server::backup::restore(&archive, password.get()?, &data_dir, known).await?;
            println!("restored {} files into {}", m.files.len(), data_dir.display());
            Ok(())
        }
    }
}

async fn serve(args: Args) -> anyhow::Result<()> {
    // Before anything is written or installed in the folder.
    let _lock = server::lock_data_dir(&args.data_dir)?;
    // The CLIs given are used as they are; the others are installed in the background, one after the other, so the
    // server answers meanwhile and a turn that needs one says it is not there yet.
    let mut install = vec![];
    let mut cli = |name: &str, given: Option<PathBuf>, wanted: bool| -> PathBuf {
        if let Some(bin) = given {
            if wanted {
                tokio::spawn(warn_if_blocked(name.to_owned(), bin.clone()));
            }
            return bin;
        }
        match runtimes::pinned(&args.data_dir, name) {
            Ok(pinned) => {
                let bin = pinned.executable();
                if wanted {
                    install.push(pinned);
                }
                bin
            }
            Err(e) => {
                tracing::warn!("{e:#}; using {name} from the PATH");
                PathBuf::from(name)
            }
        }
    };
    // The script engine is for trying the server out: it installs nothing.
    let real = matches!(args.engine, EngineArg::Claude);
    let claude_bin = cli("claude", args.claude_bin, real);
    let codezal_bin = cli("codezal", args.codezal_bin, real);
    let codex_bin = cli("codex", args.codex_bin, real);
    let mut agent_bins: std::collections::HashMap<String, PathBuf> = args.agent_bins.into_iter().collect();
    let antigravity = cli("antigravity", agent_bins.remove("antigravity"), real);
    agent_bins.insert("antigravity".into(), antigravity);
    let engine = match args.engine {
        EngineArg::Script => server::EngineChoice::Script,
        EngineArg::Claude => server::EngineChoice::Claude(engine::claude::ClaudeConfig {
            bin: claude_bin,
            model: args.model,
            config_dir: args.claude_config_dir,
            scrub_env: args.claude_env_scrub,
            transcript: None,
        }),
    };
    let listen = match (args.listen, std::env::var("PORT").ok()) {
        (Some(addr), _) => addr,
        (None, Some(port)) => SocketAddr::from(([0, 0, 0, 0], port.parse::<u16>()?)),
        (None, None) => SocketAddr::from(([127, 0, 0, 1], 7420)),
    };
    let app = server::open(server::Config {
        data_dir: args.data_dir.clone(),
        listen,
        engine,
        extra_hosts: args.allow_hosts,
        idle_close: std::time::Duration::from_secs(args.idle_secs),
        access_key: None,
        codezal: engine::codezal::CodezalConfig { bin: codezal_bin, transcript: None },
        codex: engine::codex::CodexConfig { bin: codex_bin, login_home: args.codex_home, transcript: None, own_sandbox: args.codex_sandbox },
        agents: engine::agents::AgentsConfig { bins: agent_bins, ..Default::default() },
        secret_key: args.secret_key,
        public_url: args.public_url,
        access_poll: std::time::Duration::from_secs(60),
        card_waits: Default::default(),
        local: std::env::var_os(server::STARTED_BY_DESKTOP).is_some(),
        relay: args.relay_url,
    })
    .await?;
    if args.only_with_work && !server::background_work::has_work(&app).await? {
        tracing::info!("nothing here runs on its own; the server stops until it is opened");
        std::process::exit(protocol::NOTHING_TO_RUN_EXIT);
    }
    // After the server has made its data folder, and only once it starts.
    if !install.is_empty() {
        tokio::spawn(async move {
            let client = match runtimes::client() {
                Ok(c) => c,
                Err(e) => return tracing::error!("{e:#}"),
            };
            for pinned in install {
                if let Err(e) = runtimes::ensure(&client, &pinned, runtimes::Limits::default()).await {
                    tracing::error!("{e:#}; the server tries again when it next starts");
                }
            }
        });
    }
    // Fetched by the server program only, so tests and imports never reach the network for it.
    server::prices::spawn_refresh(app.clone());
    tracing::info!(file = %args.data_dir.join("access-key").display(), "access key");
    server::serve(app).await
}

/// Says so when a CLI installed here is a version known to break with this server.
async fn warn_if_blocked(name: String, bin: PathBuf) {
    let run = tokio::process::Command::new(&bin).arg("--version").kill_on_drop(true).output();
    let Ok(Ok(out)) = tokio::time::timeout(std::time::Duration::from_secs(20), run).await else { return };
    let text = String::from_utf8_lossy(&out.stdout);
    if let Some(version) = runtimes::parse_version(&text)
        && runtimes::blocked(&name, &version)
    {
        tracing::warn!(%version, bin = %bin.display(), "this {name} version is known to break with this server; use another");
    }
}

#[cfg(test)]
mod tests {
    use super::Cli;
    use clap::Parser;

    #[test]
    fn claude_strips_its_commands_environment_unless_told_the_place_cannot() {
        let scrub = |args: &[&str]| Cli::try_parse_from(args).unwrap().serve.claude_env_scrub;
        assert!(scrub(&["openrustbot-server"]));
        assert!(!scrub(&["openrustbot-server", "--claude-env-scrub", "false"]));
    }
}
