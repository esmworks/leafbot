//! The page the browser shows when a connection's sign-in comes back to the server. The person lands here from the
//! service's own sign-in, so the page says in a glance whether it worked and that the window can go. It carries
//! everything inline (styles and the drawn face), since the response's content policy lets nothing else load.

/// The whole page for a finished sign-in: `Ok` holds the connection's name, `Err` what went wrong.
pub fn render(outcome: &Result<String, String>) -> String {
    let (kind, title, detail, hint, badge) = match outcome {
        Ok(name) => {
            let name = escape(name);
            (
                "ok",
                format!("{name} is connected"),
                format!("Your bots can use {name} now."),
                "You can close this window now.",
                CHECK,
            )
        }
        Err(why) => ("fail", "Sign-in did not finish".to_owned(), escape(why), "You can close this window.", CROSS),
    };
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <meta name=\"color-scheme\" content=\"light dark\">\
         <title>{title} · openrustbot</title><style>{STYLE}</style></head>\
         <body><main class=\"card {kind}\">\
         <div class=\"mark\">{FACE}<span class=\"badge\">{badge}</span></div>\
         <h1>{title}</h1><p class=\"detail\">{detail}</p><p class=\"hint\">{hint}</p>\
         </main><footer>openrustbot</footer></body></html>"
    )
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

/// The app icon's face: the orange ball on its dark ground, drawn rather than loaded.
const FACE: &str = "<svg class=\"face\" viewBox=\"0 0 256 256\" aria-hidden=\"true\">\
    <defs><clipPath id=\"tile\"><rect width=\"256\" height=\"256\" rx=\"58\"/></clipPath>\
    <radialGradient id=\"ball\" cx=\"0.3\" cy=\"0.22\" r=\"0.85\">\
    <stop offset=\"0\" stop-color=\"#F2825A\"/><stop offset=\"0.45\" stop-color=\"#E05A26\"/>\
    <stop offset=\"1\" stop-color=\"#B63A10\"/></radialGradient></defs>\
    <g clip-path=\"url(#tile)\"><rect width=\"256\" height=\"256\" fill=\"#5B1D0A\"/>\
    <circle cx=\"180\" cy=\"172\" r=\"146\" fill=\"url(#ball)\"/>\
    <g fill=\"#EEE7E1\" transform=\"rotate(6 110 140)\">\
    <rect x=\"72\" y=\"106\" width=\"30\" height=\"72\" rx=\"15\"/>\
    <rect x=\"126\" y=\"106\" width=\"30\" height=\"72\" rx=\"15\"/></g></g></svg>";

const CHECK: &str = "<svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M6.5 12.5l3.5 3.5 7.5-8\"/></svg>";
const CROSS: &str = "<svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M8 8l8 8M16 8l-8 8\"/></svg>";

const STYLE: &str = "\
:root{--bg:#f2f2f4;--card:#fff;--text:#1c1c1e;--muted:#6b6b72;--line:rgba(0,0,0,.07);\
--shadow:0 1px 2px rgba(0,0,0,.04),0 12px 32px rgba(0,0,0,.08);--ok:#2f9e5f;--fail:#d2402e}\
@media(prefers-color-scheme:dark){:root{--bg:#111113;--card:#1c1c1f;--text:#f2f2f4;--muted:#a0a0a8;\
--line:rgba(255,255,255,.08);--shadow:0 1px 2px rgba(0,0,0,.3),0 16px 40px rgba(0,0,0,.45);--ok:#3fbf75;--fail:#ef5a47}}\
*{box-sizing:border-box}\
html,body{height:100%}\
body{margin:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:24px;\
background:var(--bg);color:var(--text);font:15px/1.5 -apple-system,BlinkMacSystemFont,\"Segoe UI\",system-ui,sans-serif;\
-webkit-font-smoothing:antialiased}\
.card{width:100%;max-width:400px;padding:40px 32px 32px;text-align:center;background:var(--card);\
border:1px solid var(--line);border-radius:18px;box-shadow:var(--shadow);animation:rise .35s ease-out both}\
.mark{position:relative;width:76px;height:76px;margin:0 auto 22px}\
.face{display:block;width:76px;height:76px;border-radius:18px;box-shadow:0 6px 16px rgba(91,29,10,.25)}\
.badge{position:absolute;right:-8px;bottom:-8px;width:30px;height:30px;border-radius:50%;display:grid;\
place-items:center;border:3px solid var(--card);animation:pop .4s .2s cubic-bezier(.3,1.6,.5,1) both}\
.ok .badge{background:var(--ok)}.fail .badge{background:var(--fail)}\
.badge svg{width:16px;height:16px;fill:none;stroke:#fff;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}\
h1{margin:0 0 8px;font-size:21px;line-height:1.3;font-weight:650;letter-spacing:-.01em;overflow-wrap:anywhere}\
.detail{margin:0;color:var(--muted);overflow-wrap:anywhere}\
.hint{margin:24px 0 0;padding-top:20px;border-top:1px solid var(--line);font-size:13.5px;color:var(--muted)}\
footer{font-size:12.5px;color:var(--muted);opacity:.8}\
@keyframes rise{from{opacity:0;transform:translateY(8px)}}\
@keyframes pop{from{opacity:0;transform:scale(.4)}}\
@media(prefers-reduced-motion:reduce){.card,.badge{animation:none}}";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_connected_page_names_the_connection() {
        let page = render(&Ok("Google Drive".into()));
        assert!(page.contains("<h1>Google Drive is connected</h1>"), "{page}");
        assert!(page.contains("class=\"card ok\""));
    }

    #[test]
    fn what_the_service_sent_back_is_shown_as_text() {
        let page = render(&Err("<script>alert('x')</script> & more".into()));
        assert!(page.contains("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; more"), "{page}");
        assert!(!page.contains("<script>"));
        assert!(page.contains("class=\"card fail\""));
    }
}
