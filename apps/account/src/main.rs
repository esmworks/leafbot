//! The account service binary.

use clap::Parser;
use std::sync::Arc;

#[derive(Parser)]
#[command(version, about = "The openrustbot account service")]
struct Args {
    /// Where the database is kept.
    #[arg(long, env = "OPENRUSTBOT_ACCOUNT_DATA", default_value = "./account-data")]
    data_dir: std::path::PathBuf,
    #[arg(long, env = "OPENRUSTBOT_ACCOUNT_LISTEN", default_value = "127.0.0.1:7430")]
    listen: std::net::SocketAddr,
    /// The service's public address, the `iss` of its tickets (`https://account.openrustbot.com`).
    #[arg(long, env = "OPENRUSTBOT_ACCOUNT_ISSUER")]
    issuer: String,
    /// The SMTP server, as a URL (`smtps://user:password@smtp.example.com:465`).
    #[arg(long, env = "OPENRUSTBOT_SMTP_URL", hide_env_values = true)]
    smtp_url: Option<String>,
    /// The sender of the emails (`openrustbot <hello@openrustbot.com>`).
    #[arg(long, env = "OPENRUSTBOT_MAIL_FROM", default_value = "openrustbot <hello@openrustbot.com>")]
    mail_from: String,
    /// Write the emails, sign-in codes included, to the log instead of sending them. For trying the service out.
    #[arg(long, conflicts_with = "smtp_url")]
    mail_to_log: bool,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into())).init();
    let args = Args::parse();
    let mailer: Arc<dyn openrustbot_account::mail::Mailer> = match (&args.smtp_url, args.mail_to_log) {
        (Some(url), _) => Arc::new(openrustbot_account::mail::Smtp::new(url, &args.mail_from)?),
        (None, true) => Arc::new(openrustbot_account::mail::Log),
        (None, false) => anyhow::bail!("Give --smtp-url to send the emails, or --mail-to-log to try the service without."),
    };
    let app = openrustbot_account::open(openrustbot_account::Config {
        data_dir: args.data_dir,
        issuer: args.issuer,
        mailer,
        clock: openrustbot_account::system_clock(),
    })
    .await?;
    let listener = tokio::net::TcpListener::bind(args.listen).await?;
    tracing::info!(addr = %listener.local_addr()?, "listening");
    openrustbot_account::serve(app, listener, async {
        let _ = tokio::signal::ctrl_c().await;
    })
    .await
}
