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
        self.sent.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter().rev().find(|m| m.to == to).cloned()
    }
}

impl Mailer for Memory {
    fn send<'a>(&'a self, mail: &'a Mail) -> Sending<'a> {
        self.sent.lock().unwrap_or_else(std::sync::PoisonError::into_inner).push(mail.clone());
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
        let url = with_tls(url)?;
        let transport = lettre::AsyncSmtpTransport::<lettre::Tokio1Executor>::from_url(&url)?.build();
        Ok(Smtp { transport, from: from.parse()? })
    }
}

/// `smtp://` without a `tls` setting is plain text; to another machine it becomes `tls=required`. Read as a URL, as
/// lettre reads it, so the scheme's case or a `tls=` inside the password changes nothing.
fn with_tls(url: &str) -> anyhow::Result<String> {
    let mut parsed = url::Url::parse(url)?;
    if parsed.scheme() != "smtp" || parsed.query_pairs().any(|(k, _)| k == "tls") {
        return Ok(url.to_owned());
    }
    let local = match parsed.host() {
        // Outside http and the like, the URL crate leaves an IPv4 address as a name.
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost") || d.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback()),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    if !local {
        parsed.query_pairs_mut().append_pair("tls", "required");
    }
    Ok(parsed.into())
}

/// The message as it is sent. It says it was sent by a program (RFC 3834's `Auto-Submitted`, and Exchange's own
/// header), so an out-of-office reply is not sent back to an address that reads nothing.
fn message(from: &lettre::message::Mailbox, mail: &Mail) -> anyhow::Result<lettre::Message> {
    use lettre::message::header::{HeaderName, HeaderValue};
    Ok(lettre::Message::builder()
        .from(from.clone())
        .to(mail.to.parse()?)
        .subject(&mail.subject)
        .header(lettre::message::header::ContentType::TEXT_PLAIN)
        .raw_header(HeaderValue::new(HeaderName::new_from_ascii_str("Auto-Submitted"), "auto-generated".to_owned()))
        .raw_header(HeaderValue::new(HeaderName::new_from_ascii_str("X-Auto-Response-Suppress"), "All".to_owned()))
        .body(mail.text.clone())?)
}

impl Mailer for Smtp {
    fn send<'a>(&'a self, mail: &'a Mail) -> Sending<'a> {
        Box::pin(async move {
            use lettre::AsyncTransport;
            self.transport.send(message(&self.from, mail)?).await?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sign_in_mail_says_a_program_sent_it() {
        let mail = Mail { to: "ada@example.com".into(), subject: "Code".into(), text: "123456".into() };
        let sent = String::from_utf8(message(&"OpenRustBot <no-reply@example.com>".parse().unwrap(), &mail).unwrap().formatted()).unwrap();
        assert!(sent.contains("Auto-Submitted: auto-generated\r\n") && sent.contains("X-Auto-Response-Suppress: All\r\n"), "{sent}");
    }

    fn tls(url: &str) -> Option<String> {
        let url = url::Url::parse(&with_tls(url).unwrap()).unwrap();
        url.query_pairs().find(|(k, _)| k == "tls").map(|(_, v)| v.into_owned())
    }

    #[test]
    fn plain_smtp_to_another_machine_requires_starttls() {
        assert_eq!(tls("smtp://u:p@smtp.example.com:587").as_deref(), Some("required"));
        assert_eq!(tls("SMTP://u:p@smtp.example.com:587").as_deref(), Some("required"));
        assert_eq!(tls("smtp://u:xtls=1@smtp.example.com").as_deref(), Some("required"));
        assert_eq!(tls("smtp://smtp.example.com?tls=opportunistic").as_deref(), Some("opportunistic"));
        assert_eq!(tls("smtps://u:p@smtp.example.com"), None);
        assert_eq!(tls("smtp://127.0.0.1:2525"), None);
        assert_eq!(tls("smtp://[::1]:25"), None);
        assert_eq!(tls("smtp://LocalHost"), None);
    }

    #[test]
    fn lettre_takes_the_urls() {
        let from = "OpenRustBot <hello@example.com>";
        for url in ["smtp://u:p@smtp.example.com:587", "smtps://u:p@smtp.example.com:465", "smtp://127.0.0.1:2525"] {
            assert!(Smtp::new(url, from).is_ok(), "{url}");
        }
        assert!(Smtp::new("http://smtp.example.com", from).is_err());
    }
}
