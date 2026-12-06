//! The name an opened turn's tool call is drawn under, or that it is not drawn.
//!
//! Engines name an MCP server's tool `mcp__<server>__<tool>`. The chat view draws a name it does not know as
//! "`name` çağrıldı", so that identifier would show to the person as it is, backticks and all. A name with a dot is an
//! MCP call to the view, which draws it as a call with the server's name on a chip, so other servers' tools go to it
//! as `<server>.<tool>`. The app's own tools are how a bot asks and shows things to the person, and what they do shows
//! on its own (a card, the memory, a routine), so they take no row of their own.

/// The server the app gives its bots.
const OWN: &str = "openrustbot";

/// The name to draw the call `name` under, or `None` when it is the app's own tool.
pub fn shown(name: &str) -> Option<String> {
    let Some((server, tool)) = name.strip_prefix("mcp__").and_then(|r| r.split_once("__")) else {
        return Some(name.to_owned());
    };
    if server == OWN {
        return None;
    }
    if server.is_empty() || tool.is_empty() {
        return Some(name.to_owned());
    }
    Some(format!("{server}.{tool}"))
}

#[cfg(test)]
mod tests {
    use super::shown;

    #[test]
    fn the_apps_own_tools_take_no_row() {
        assert_eq!(shown("mcp__openrustbot__ask_user"), None);
        assert_eq!(shown("mcp__openrustbot__bots_list"), None);
    }

    #[test]
    fn another_servers_tool_is_drawn_as_that_servers_call() {
        assert_eq!(shown("mcp__github__search_issues").as_deref(), Some("github.search_issues"));
        assert_eq!(shown("mcp__my-server__do__more").as_deref(), Some("my-server.do__more"));
    }

    #[test]
    fn the_engines_own_tools_keep_their_names() {
        assert_eq!(shown("bash").as_deref(), Some("bash"));
        assert_eq!(shown("Read").as_deref(), Some("Read"));
    }

    #[test]
    fn a_name_that_only_looks_like_a_servers_keeps_its_name() {
        assert_eq!(shown("mcp__lonely").as_deref(), Some("mcp__lonely"));
        assert_eq!(shown("mcp____tool").as_deref(), Some("mcp____tool"));
        assert_eq!(shown("mcp__server__").as_deref(), Some("mcp__server__"));
    }
}
