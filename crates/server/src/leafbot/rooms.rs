//! Leaf Bot's rooms and team spaces, as this server's group chats and shares. A room was one conversation several bots
//! answered in; here that is a group chat, with the bots of its person that were in it. A team space showed its bots
//! to the people in it; here a bot is shared with each of them, as the place a bot sits is one person's folder.

use super::{Unpacked, str_of};
use protocol::ShareLevel;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

/// A room as Leaf Bot kept it: its bots in order and the people besides its owner, by their Leaf Bot ids.
#[derive(Debug, Default)]
pub(super) struct Room {
    pub bots: Vec<String>,
    pub people: Vec<String>,
}

/// The rooms of the backup, by the id of their conversation. A backup from before rooms has none.
pub(super) fn read_rooms(unpacked: &Unpacked) -> anyhow::Result<HashMap<String, Room>> {
    let mut seats: HashMap<String, BTreeMap<(i64, String), String>> = HashMap::new();
    for m in unpacked.rows("room_members")? {
        let (Some(room), Some(bot)) = (str_of(&m, "roomId"), str_of(&m, "botId")) else { continue };
        let position = m.get("position").and_then(Value::as_i64).unwrap_or(0);
        seats.entry(room).or_default().insert((position, bot.clone()), bot);
    }
    let mut rooms: HashMap<String, Room> =
        seats.into_iter().map(|(room, bots)| (room, Room { bots: bots.into_values().collect(), people: vec![] })).collect();
    for p in unpacked.rows("room_people")? {
        let (Some(room), Some(person)) = (str_of(&p, "roomId"), str_of(&p, "userId")) else { continue };
        if let Some(r) = rooms.get_mut(&room)
            && !r.people.contains(&person)
        {
            r.people.push(person);
        }
    }
    Ok(rooms)
}

/// A bot shared because it sat in a team space: the Leaf Bot ids of its person and of the one it is shared with.
#[derive(Debug, PartialEq)]
pub(super) struct Share {
    pub whose: String,
    pub bot: String,
    pub with: String,
    pub level: ShareLevel,
}

/// Each bot in a team space, shared with the space's other people; they may change it where the space let its people
/// edit. `bots` are the backup's bots with their space, and `bot_owner` whose each is.
pub(super) fn read_shares(
    unpacked: &Unpacked,
    bots: &[(String, Option<String>)],
    bot_owner: &HashMap<String, String>,
    people: &HashSet<String>,
) -> anyhow::Result<Vec<Share>> {
    let mut edits: HashMap<String, bool> = HashMap::new();
    for g in unpacked.rows("groups")? {
        if let Some(id) = str_of(&g, "id") {
            edits.insert(id, g.get("membersEdit").and_then(Value::as_bool).unwrap_or(false));
        }
    }
    let mut members: HashMap<String, Vec<String>> = HashMap::new();
    for m in unpacked.rows("group_members")? {
        let (Some(group), Some(person)) = (str_of(&m, "groupId"), str_of(&m, "userId")) else { continue };
        if people.contains(&person) {
            members.entry(group).or_default().push(person);
        }
    }
    let mut out = vec![];
    for (bot, group) in bots {
        let (Some(group), Some(whose)) = (group, bot_owner.get(bot)) else { continue };
        let level = if edits.get(group).copied().unwrap_or(false) { ShareLevel::Edit } else { ShareLevel::Talk };
        for person in members.get(group).into_iter().flatten().filter(|p| *p != whose) {
            out.push(Share { whose: whose.clone(), bot: bot.clone(), with: person.clone(), level });
        }
    }
    Ok(out)
}
