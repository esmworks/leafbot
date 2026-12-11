//! `POST /api/bots/{bot}/library/folders`: the folders a person sorts a bot's library into, theirs alone. A folder
//! holds entries of the library (by key) and other folders, five levels at most; deleting one deletes the folders
//! in it, and their entries go back to the top.

use crate::App;
use crate::api::{Body, Failure, bad, body, usable_bot};
use crate::hub::Use;
use axum::Json;
use axum::extract::{Path, State};
use i18n::{Key, Text};
use protocol::{LIBRARY_FOLDER_LEVELS, LIBRARY_FOLDER_NAME_MAX, LIBRARY_FOLDERS_MAX, Library, LibraryFolder, LibraryFolderChange, Person};
use sqlx::Row;
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

pub async fn change(
    State(app): State<Arc<App>>,
    axum::Extension(me): axum::Extension<Person>,
    Path(bot): Path<String>,
    b: Body<LibraryFolderChange>,
) -> Result<Json<Library>, Failure> {
    usable_bot(&app, &me, &bot, Use::Talk).await?;
    let change = body(b)?;
    let folders = of(&app, &me.id, &bot).await?;
    let known = |id: &str| folders.iter().any(|f| f.id == id);
    let folder_name = |n: &str| crate::api::name(n, Key::LibraryFolderName, LIBRARY_FOLDER_NAME_MAX);
    let unknown = || bad(Key::LibraryFolderUnknown);
    // The entries are checked against the library before the writer is taken: reading the library walks the bot's
    // folder, and every other write would wait on it.
    let items = match &change {
        LibraryFolderChange::Create { items, .. } | LibraryFolderChange::Place { items, .. } => entries(&app, &me.id, &bot, items.clone()).await?,
        _ => Vec::new(),
    };
    let mut w = app.hub.writer().await;
    match change {
        LibraryFolderChange::Create { name, parent, .. } => {
            let name = folder_name(&name)?;
            if folders.len() >= LIBRARY_FOLDERS_MAX {
                return Err(bad(Text::with(Key::LibraryFolderMany, [("max", LIBRARY_FOLDERS_MAX.to_string())])));
            }
            if let Some(parent) = &parent {
                if !known(parent) {
                    return Err(unknown());
                }
                if level(&folders, parent) >= LIBRARY_FOLDER_LEVELS {
                    return Err(too_deep());
                }
            }
            let id = crate::new_id();
            sqlx::query("INSERT INTO library_folders (id, person, bot, name, parent, created_at) VALUES (?, ?, ?, ?, ?, ?)")
                .bind(&id)
                .bind(&me.id)
                .bind(&bot)
                .bind(name)
                .bind(parent)
                .bind(crate::now_ms())
                .execute(&mut *w).await.map_err(anyhow::Error::from)?;
            place(&mut w, &me.id, &bot, &items, Some(&id)).await?;
        }
        LibraryFolderChange::Rename { folder, name } => {
            let name = folder_name(&name)?;
            if !known(&folder) {
                return Err(unknown());
            }
            sqlx::query("UPDATE library_folders SET name = ? WHERE id = ?").bind(name).bind(folder).execute(&mut *w).await.map_err(anyhow::Error::from)?;
        }
        LibraryFolderChange::Delete { folder } => {
            if !known(&folder) {
                return Err(unknown());
            }
            sqlx::query("DELETE FROM library_folders WHERE id = ?").bind(folder).execute(&mut *w).await.map_err(anyhow::Error::from)?;
        }
        LibraryFolderChange::Move { folder, parent } => {
            if !known(&folder) {
                return Err(unknown());
            }
            if let Some(parent) = &parent {
                if !known(parent) {
                    return Err(unknown());
                }
                if branch(&folders, &folder).contains(parent.as_str()) {
                    return Err(bad(Key::LibraryFolderIntoItself));
                }
                if level(&folders, parent) + 1 + height(&folders, &folder) > LIBRARY_FOLDER_LEVELS {
                    return Err(too_deep());
                }
            }
            sqlx::query("UPDATE library_folders SET parent = ? WHERE id = ?").bind(parent).bind(folder).execute(&mut *w).await.map_err(anyhow::Error::from)?;
        }
        LibraryFolderChange::Place { folder, .. } => {
            if folder.as_deref().is_some_and(|f| !known(f)) {
                return Err(unknown());
            }
            place(&mut w, &me.id, &bot, &items, folder.as_deref()).await?;
        }
    }
    drop(w);
    Ok(Json(super::read(&app, &me.id, &bot).await?))
}

fn too_deep() -> Failure {
    bad(Text::with(Key::LibraryFolderDeep, [("max", LIBRARY_FOLDER_LEVELS.to_string())]))
}

/// The keys of `items` that are entries of the person's library of the bot; refused when one is not.
async fn entries(app: &App, person: &str, bot: &str, items: Vec<String>) -> Result<Vec<String>, Failure> {
    if items.is_empty() {
        return Ok(items);
    }
    let library = super::read(app, person, bot).await?;
    let keys: HashSet<String> = library.items.iter().map(protocol::LibraryItem::key).collect();
    if items.iter().any(|i| !keys.contains(i)) {
        return Err(bad(Key::LibraryFolderNoEntry));
    }
    Ok(items)
}

async fn place(w: &mut sqlx::SqliteConnection, person: &str, bot: &str, items: &[String], folder: Option<&str>) -> Result<(), Failure> {
    for item in items {
        match folder {
            Some(folder) => {
                sqlx::query("INSERT INTO library_placements (person, bot, item, folder) VALUES (?, ?, ?, ?) ON CONFLICT (person, bot, item) DO UPDATE SET folder = excluded.folder")
                    .bind(person)
                    .bind(bot)
                    .bind(item)
                    .bind(folder)
                    .execute(&mut *w).await.map_err(anyhow::Error::from)?;
            }
            None => {
                sqlx::query("DELETE FROM library_placements WHERE person = ? AND bot = ? AND item = ?").bind(person).bind(bot).bind(item).execute(&mut *w).await.map_err(anyhow::Error::from)?;
            }
        }
    }
    Ok(())
}

/// The person's folders of the bot's library, by name.
pub async fn of(app: &App, person: &str, bot: &str) -> anyhow::Result<Vec<LibraryFolder>> {
    let rows = sqlx::query("SELECT id, name, parent FROM library_folders WHERE person = ? AND bot = ? ORDER BY name COLLATE NOCASE, created_at")
        .bind(person)
        .bind(bot)
        .fetch_all(&app.hub.read)
        .await?;
    Ok(rows.iter().map(|r| LibraryFolder { id: r.get("id"), name: r.get("name"), parent: r.get("parent") }).collect())
}

/// Where the person's placed entries of the bot's library are, by key.
pub async fn placement(app: &App, person: &str, bot: &str) -> anyhow::Result<BTreeMap<String, String>> {
    let rows = sqlx::query("SELECT item, folder FROM library_placements WHERE person = ? AND bot = ?").bind(person).bind(bot).fetch_all(&app.hub.read).await?;
    Ok(rows.iter().map(|r| (r.get("item"), r.get("folder"))).collect())
}

/// How many folders deep `id` is: 1 at the top.
fn level(folders: &[LibraryFolder], id: &str) -> usize {
    let mut at = Some(id);
    let mut n = 0;
    while let Some(f) = at.and_then(|id| folders.iter().find(|f| f.id == id)) {
        n += 1;
        if n > folders.len() {
            break;
        }
        at = f.parent.as_deref();
    }
    n
}

/// The folder and every folder under it.
fn branch<'a>(folders: &'a [LibraryFolder], id: &'a str) -> HashSet<&'a str> {
    let mut ids = HashSet::from([id]);
    let mut grew = true;
    while grew {
        grew = false;
        for f in folders {
            if f.parent.as_deref().is_some_and(|p| ids.contains(p)) && ids.insert(f.id.as_str()) {
                grew = true;
            }
        }
    }
    ids
}

/// How many levels of folders are under `id`.
fn height(folders: &[LibraryFolder], id: &str) -> usize {
    let under: Vec<&LibraryFolder> = folders.iter().filter(|f| f.parent.as_deref() == Some(id)).collect();
    under.iter().map(|f| 1 + height(folders, &f.id)).max().unwrap_or(0).min(LIBRARY_FOLDER_LEVELS)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(id: &str, parent: Option<&str>) -> LibraryFolder {
        LibraryFolder { id: id.into(), name: id.into(), parent: parent.map(Into::into) }
    }

    #[test]
    fn levels_count_down_from_the_top_and_heights_up_from_the_bottom() {
        let folders = [f("a", None), f("b", Some("a")), f("c", Some("b")), f("d", None)];
        assert_eq!(level(&folders, "a"), 1);
        assert_eq!(level(&folders, "c"), 3);
        assert_eq!(height(&folders, "a"), 2);
        assert_eq!(height(&folders, "d"), 0);
        assert_eq!(branch(&folders, "a"), HashSet::from(["a", "b", "c"]));
    }
}
