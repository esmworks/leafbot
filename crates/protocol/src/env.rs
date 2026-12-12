//! The settings every OpenRustBot program reads from its environment are named `OPENRUSTBOT_*`. While the product was
//! named Leaf Bot they were `LEAFBOT_*`, and servers, compose files and scripts set up then still give those, so each
//! program takes an earlier name as the new one at start, unless the new one is given too. The names from before
//! that were `OPENRUSTBOT_*` already, so those settings need nothing.

/// The prefix of every setting read from the environment.
pub const PREFIX: &str = "OPENRUSTBOT_";
/// The prefix the same settings had before.
pub const EARLIER: &str = "LEAFBOT_";

/// The new names to set, as `(name, value)`, for the earlier names among `vars` whose new name is not there.
pub fn adopted(vars: impl IntoIterator<Item = (std::ffi::OsString, std::ffi::OsString)>) -> Vec<(String, std::ffi::OsString)> {
    let vars: Vec<_> = vars.into_iter().collect();
    let given = |name: &str| vars.iter().any(|(k, _)| k.to_str() == Some(name));
    vars.iter()
        .filter_map(|(k, v)| Some((format!("{PREFIX}{}", k.to_str()?.strip_prefix(EARLIER)?), v.clone())))
        .filter(|(name, _)| !given(name))
        .collect()
}

/// Sets `OPENRUSTBOT_X` from `LEAFBOT_X` wherever only the earlier name is given.
///
/// # Safety
///
/// The process's environment is changed: call it first thing in `main`, before any other thread exists, as
/// [`std::env::set_var`] requires.
pub unsafe fn adopt_earlier_names() {
    for (name, value) in adopted(std::env::vars_os()) {
        // SAFETY: the caller runs this before any other thread exists.
        unsafe { std::env::set_var(name, value) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_earlier_name_is_taken_unless_the_new_one_is_given() {
        let vars = [
            ("LEAFBOT_DATA_DIR", "/old"),
            ("LEAFBOT_PORT", "7420"),
            ("OPENRUSTBOT_PORT", "8000"),
            ("LEAFBOTX", "no"),
            ("PATH", "/bin"),
        ]
        .map(|(k, v)| (k.into(), v.into()));
        let got = adopted(vars);
        assert_eq!(got, vec![("OPENRUSTBOT_DATA_DIR".to_owned(), "/old".into())]);
    }
}
