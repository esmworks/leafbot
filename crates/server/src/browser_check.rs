//! Pages that ask whether a person is there: a CAPTCHA, or a site's bot check. The bot never tries to solve one or to
//! get around it. A check that clears by itself (a "just a moment" page) is given a few seconds; one that stays is
//! handed to the person, who takes control of the bot's computer in the app and passes it, after which the bot goes on.

use std::time::Duration;

/// How long a check page that may clear by itself is waited for.
pub const SELF_CLEARING: Duration = Duration::from_secs(8);

/// A page script expression that is true when the page shows such a check.
pub const DETECT: &str = r#"(() => {
  const frames = [...document.querySelectorAll('iframe')].map(f => f.src || '');
  const framed = frames.some(s => /challenges\.cloudflare\.com|hcaptcha\.com|\/recaptcha\/|arkoselabs\.com|funcaptcha\.com|captcha-delivery\.com/.test(s));
  const marked = !!document.querySelector('#challenge-form, #challenge-running, #cf-challenge-running, .cf-turnstile, .g-recaptcha, .h-captcha, #px-captcha');
  return framed || marked;
})()"#;

/// Whether a page's title is that of a check that usually clears by itself after a few seconds.
pub fn clears_by_itself(title: &str) -> bool {
    let t = title.trim().to_lowercase();
    ["just a moment", "bir dakika", "checking your browser", "attention required", "please wait"].iter().any(|w| t.starts_with(w))
}

/// What the bot is told about a check that stayed.
pub fn note(on_desktop: bool) -> &'static str {
    if on_desktop {
        "\n\nThis page asks whether a person is there (a CAPTCHA or a bot check). Do not try to solve it or get around it. \
         Tell the person that a check is in front of you and ask them to take control of your computer's screen in the app \
         and pass it; your steps on the computer wait while they have it. Go on when they hand it back."
    } else {
        "\n\nThis page asks whether a person is there (a CAPTCHA or a bot check). Do not try to solve it or get around it. \
         Tell the person; you cannot pass it in this browser. With a computer turned on for you, the person could pass it \
         on its screen."
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_waiting_pages_are_given_time() {
        assert!(clears_by_itself("Just a moment..."));
        assert!(clears_by_itself("Bir dakika lütfen..."));
        assert!(!clears_by_itself("Sign in"));
        assert!(note(true).contains("take control") && !note(false).contains("take control"));
    }
}
