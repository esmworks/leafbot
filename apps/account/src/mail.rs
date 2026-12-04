//! Sending the emails: sign-in codes and invites. The service is given one [`Mailer`]: SMTP when it is set up,
//! a log line only when asked for (codes would otherwise sit in the log), and a memory box in tests.

use std::future::Future;
use std::pin::Pin;
use std::sync::Mutex;

#[derive(Debug, Clone, PartialEq)]
pub struct Mail {
    pub to: String,
    pub subject: String,
    pub text: String,
}

pub type Sending<'a> = Pin<Box<dyn Future<Output = anyhow::Result<()>> + Send + 'a>>;

pub trait Mailer: Send + Sync {
    fn send<'a>(&'a self, mail: &'a Mail) -> Sending<'a>;
}

/// Keeps the mail; for tests.
#[derive(Default)]
pub struct Memory {
    pub sent: Mutex<Vec<Mail>>,
}

impl Memory {
    pub fn last_to(&self, to: &str) -> Option<Mail> {
        self.sent.lock().unwrap().iter().rev().find(|m| m.to == to).cloned()
    }
}

impl Mailer for Memory {
    fn send<'a>(&'a self, mail: &'a Mail) -> Sending<'a> {
        self.sent.lock().unwrap().push(mail.clone());
        Box::pin(async { Ok(()) })
    }
}

/// Writes the mail to the log instead of sending it; only when the person running the service asks for it.
pub struct Log;

impl Mailer for Log {
    fn send<'a>(&'a self, mail: &'a Mail) -> Sending<'a> {
        tracing::warn!(to = mail.to, subject = mail.subject, "mail not sent, logged:\n{}", mail.text);
        Box::pin(async { Ok(()) })
    }
}

/// Sends through an SMTP server, given as a URL: `smtps://user:pass@smtp.example.com:465`, or `smtp://…:587` with
/// STARTTLS. A plain `smtp://` URL to another machine is made to require STARTTLS, so a password never goes out
/// unencrypted; only a server on this machine is spoken to in the clear.
pub struct Smtp {
    transport: lettre::AsyncSmtpTransport<lettre::Tokio1Executor>,
    from: lettre::message::Mailbox,
}

impl Smtp {
    pub fn new(url: &str, from: &str) -> anyhow::Result<Smtp> {
        let url = with_tls(url);
        let transport = lettre::AsyncSmtpTransport::<lettre::Tokio1Executor>::from_url(&url)?.build();
        Ok(Smtp { transport, from: from.parse()? })
    }
}

/// `smtp://` without a `tls` setting is plain text; to another machine it becomes `tls=required`.
fn with_tls(url: &str) -> String {
    let Some(rest) = url.strip_prefix("smtp://") else { return url.to_owned() };
    if url.contains("tls=") {
        return url.to_owned();
    }
    let authority = rest.split(['/', '?']).next().unwrap_or("");
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let host = host.strip_prefix('[').and_then(|h| h.split_once(']')).map_or_else(|| host.rsplit_once(':').map_or(host, |(h, _)| h), |(h, _)| h);
    let local = host == "localhost" || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback());
    if local {
        url.to_owned()
    } else {
        format!("{url}{}tls=required", if url.contains('?') { '&' } else { '?' })
    }
}

impl Mailer for Smtp {
    fn send<'a>(&'a self, mail: &'a Mail) -> Sending<'a> {
        Box::pin(async move {
            use lettre::AsyncTransport;
            let message = lettre::Message::builder()
                .from(self.from.clone())
                .to(mail.to.parse()?)
                .subject(&mail.subject)
                .header(lettre::message::header::ContentType::TEXT_PLAIN)
                .body(mail.text.clone())?;
            self.transport.send(message).await?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn plain_smtp_to_another_machine_requires_starttls() {
        assert_eq!(super::with_tls("smtp://u:p@smtp.example.com:587"), "smtp://u:p@smtp.example.com:587?tls=required");
        assert_eq!(super::with_tls("smtp://smtp.example.com?tls=opportunistic"), "smtp://smtp.example.com?tls=opportunistic");
        assert_eq!(super::with_tls("smtps://u:p@smtp.example.com"), "smtps://u:p@smtp.example.com");
        assert_eq!(super::with_tls("smtp://127.0.0.1:2525"), "smtp://127.0.0.1:2525");
        assert_eq!(super::with_tls("smtp://[::1]:25"), "smtp://[::1]:25");
        assert_eq!(super::with_tls("smtp://localhost"), "smtp://localhost");
    }
}
