//! What a person told the earlier Leaf Bot app about themselves, and their picture. That app kept it on the person
//! (`users.profile`, `users.avatar`); before it had people, it kept the one person's under the server's settings
//! (`kv` rows `setting.<name>`), which a backup from then still carries.

use protocol::{Profile, ProfileFocus};
use serde_json::{Map, Value};

/// The setting names of that app's profile, as it kept them before it had people.
const SETTINGS: [&str; 5] = ["addressAs", "occupation", "focus", "helpWith", "aboutMe"];

/// A person's profile from their row, or from the server's settings when the row has none; none when they wrote
/// nothing.
pub(super) fn of(user: &Map<String, Value>, settings: Option<&Map<String, Value>>) -> Option<Profile> {
    let own = user.get("profile").and_then(Value::as_object).filter(|p| !p.is_empty());
    let from = own.or(settings)?;
    let text = |key: &str| from.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default().to_owned();
    let profile = Profile {
        address_as: clip(text("addressAs"), crate::profile::ADDRESS_MAX),
        occupation: clip(text("occupation"), crate::profile::OCCUPATION_MAX),
        focus: match from.get("focus").and_then(Value::as_str) {
            Some("work") => Some(ProfileFocus::Work),
            Some("personal") => Some(ProfileFocus::Personal),
            Some("both") => Some(ProfileFocus::Both),
            _ => None,
        },
        help_with: from
            .get("helpWith")
            .and_then(Value::as_array)
            .map(|all| crate::profile::HELP.iter().filter(|h| all.iter().any(|g| g.as_str() == Some(h))).map(|h| (*h).to_owned()).collect())
            .unwrap_or_default(),
        about: clip(text("aboutMe"), crate::profile::ABOUT_MAX),
    };
    (profile != Profile::default()).then_some(profile)
}

/// The server's settings that held the one person's profile, by their names without `setting.`.
pub(super) fn settings(kv: &[Map<String, Value>]) -> Option<Map<String, Value>> {
    let found: Map<String, Value> = kv
        .iter()
        .filter_map(|row| {
            let name = row.get("key")?.as_str()?.strip_prefix("setting.")?;
            SETTINGS.contains(&name).then(|| (name.to_owned(), row.get("value").cloned().unwrap_or(Value::Null)))
        })
        .collect();
    (!found.is_empty()).then_some(found)
}

/// A person's picture, when it is one this server keeps.
pub(super) fn photo(user: &Map<String, Value>) -> Option<String> {
    crate::profile::photo(user.get("avatar")?.as_str()?).ok()
}

fn clip(text: String, max: usize) -> String {
    text.chars().take(max).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap_or_default()
    }

    #[test]
    fn a_profile_comes_from_the_person_or_else_from_the_old_settings() {
        let user = row(json!({ "profile": { "addressAs": " Erhan ", "occupation": "engineer", "focus": "both", "helpWith": ["code", "x"], "aboutMe": "Hi", "onboarded": true } }));
        let p = of(&user, None).unwrap();
        assert_eq!((p.address_as.as_str(), p.focus, p.help_with, p.about.as_str()), ("Erhan", Some(ProfileFocus::Both), vec!["code".to_owned()], "Hi"));

        let kv = vec![row(json!({ "key": "setting.addressAs", "value": "Ada" })), row(json!({ "key": "setting.theme", "value": "dark" }))];
        let old = settings(&kv);
        assert_eq!(of(&row(json!({ "profile": {} })), old.as_ref()).unwrap().address_as, "Ada");
        assert_eq!(of(&row(json!({ "profile": { "onboarded": true } })), None), None, "nothing written, nothing taken");
    }

    #[test]
    fn only_a_small_image_comes_as_the_picture() {
        assert!(photo(&row(json!({ "avatar": "data:image/png;base64,iVBORw0K" }))).is_some());
        assert_eq!(photo(&row(json!({ "avatar": "object:circle" }))), None);
        assert_eq!(photo(&row(json!({}))), None);
    }
}
