//! Starts the server. The access key is kept in `<data-dir>/access-key` (made on first start).
//!
//! `backup`, `verify` and `restore` handle the server's own backup of the whole data folder.

use clap::{Parser, Subcommand, ValueEnum};
use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Parser)]
#[command(version, about = "The openrustbot server", args_conflicts_with_subcommands = true)]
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
    /// Bring the owner's bots, groups, conversations and messages over from a Leaf Bot backup. Stop the server
    /// first. Running it again adds only what is new.
    ImportLeafbot(ImportArgs),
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
    /// The Leaf Bot backup (`.ybk`), from Leaf Bot's settings.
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
    /// The `claude` executable.
    #[arg(long, default_value = "claude")]
    claude_bin: PathBuf,
    #[arg(long)]
    model: Option<String>,
    /// The CLI's login folder; the person's own `~/.claude` when not given.
    #[arg(long)]
    claude_config_dir: Option<PathBuf>,
    /// Another host name clients may use, e.g. the Mac's address on the local network. Repeatable.
    #[arg(long = "allow-host", env = "OPENRUSTBOT_ALLOW_HOSTS", value_delimiter = ',')]
    allow_hosts: Vec<String>,
    /// Seconds an agent process may sit without a turn before it is closed.
    #[arg(long, default_value_t = 600)]
    idle_secs: u64,
    /// The `pi` executable, for bots that use a model with an API key.
    #[arg(long, env = "OPENRUSTBOT_PI_BIN", default_value = "pi")]
    pi_bin: PathBuf,
    /// The key provider keys are sealed with (32 bytes, base64). Without it, `<data-dir>/secret-key`, made on first
    /// start.
    #[arg(long, env = "OPENRUSTBOT_SECRET_KEY", hide_env_values = true)]
    secret_key: Option<String>,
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
            let app = server::open(server::Config {
                data_dir: a.data_dir.clone(),
                listen: SocketAddr::from(([127, 0, 0, 1], 0)),
                engine: server::EngineChoice::Claude(engine::claude::ClaudeConfig {
                    bin: "claude".into(),
                    model: None,
                    config_dir: None,
                    transcript: None,
                }),
                extra_hosts: vec![],
                idle_close: std::time::Duration::from_secs(1),
                access_key: None,
                pi: Default::default(),
                secret_key: std::env::var("OPENRUSTBOT_SECRET_KEY").ok(),
            })
            .await?;
            let r = server::leafbot::import(&app, &a.backup, &password).await?;
            println!(
                "imported {} groups, {} bots, {} chats, {} messages and {} files of the bots' folders",
                r.groups, r.bots, r.chats, r.messages, r.files
            );
            for (kind, n) in r.skipped_chats {
                println!("left for later: {n} conversations of kind {kind}");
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
    let engine = match args.engine {
        EngineArg::Script => server::EngineChoice::Script,
        EngineArg::Claude => server::EngineChoice::Claude(engine::claude::ClaudeConfig {
            bin: args.claude_bin,
            model: args.model,
            config_dir: args.claude_config_dir,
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
        pi: engine::pi::PiConfig { bin: args.pi_bin, transcript: None },
        secret_key: args.secret_key,
    })
    .await?;
    tracing::info!(file = %args.data_dir.join("access-key").display(), "access key");
    server::serve(app).await
}
