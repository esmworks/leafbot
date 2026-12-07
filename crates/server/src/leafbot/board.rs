//! The earlier Leaf Bot's task board and saved apps.
//!
//! A task comes over with its comments, to the person who opened it; one a bot opened goes to that bot's person. It
//! comes without the chat its bot worked on it in and without its files, which the report counts. An app comes over
//! when it is an HTML page, whole, with what it kept. One written as a React file (`.jsx`) ran on that app's own page
//! kit, which this server does not have, so it is named in the report for its bot to make again; its file is still in
//! the bot's folder.

use super::{Opener, Unpacked, millis, plain_id, str_of};
use anyhow::Context;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path};

const STATUSES: [&str; 6] = ["todo", "in_progress", "in_review", "blocked", "done", "wont_do"];
const PRIORITIES: [&str; 4] = ["low", "normal", "high", "urgent"];

#[derive(Debug)]
pub struct ImportTask {
    pub id: String,
    pub number: i64,
    pub title: String,
    pub description: String,
    pub status: String,
    pub priority: String,
    pub bot: Option<String>,
    pub position: f64,
    /// A JSON array of text.
    pub labels: String,
    pub created_by_bot: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub comments: Vec<ImportComment>,
}

#[derive(Debug)]
pub struct ImportComment {
    pub id: String,
    /// None for the person.
    pub bot: Option<String>,
    pub text: String,
    pub created_at: i64,
}

#[derive(Debug)]
pub struct ImportApp {
    pub id: String,
    pub bot: Option<String>,
    pub path: String,
    pub name: String,
    pub page: String,
    /// Put away in Leaf Bot: it comes in, but not among the person's apps.
    pub archived: bool,
    pub created_at: i64,
    /// Key and text value, as the page's `localStorage` holds them.
    pub kept: Vec<(String, String)>,
    /// The icon its bot drew, when it still draws as one here.
    pub icon: Option<String>,
}

/// Tasks and apps by whose they are, as the person's id in Leaf Bot.
#[derive(Debug, Default)]
pub struct Board {
    pub tasks: Vec<(String, ImportTask)>,
    pub apps: Vec<(String, ImportApp)>,
    /// Apps that were React files, by name.
    pub apps_to_remake: Vec<String>,
    /// Files on tasks, which do not come over.
    pub task_files: usize,
}

/// What `write` added.
#[derive(Debug, Default)]
pub struct Written {
    pub tasks: usize,
    pub comments: usize,
    pub apps: usize,
}

pub(super) fn read(unpacked: &Unpacked, open: &Opener, owner: &str, people: &HashSet<String>, bot_owner: &HashMap<String, String>) -> anyhow::Result<Board> {
    let mut board = Board { task_files: unpacked.rows("ticket_files")?.len(), ..Board::default() };

    let mut comments: HashMap<String, Vec<ImportComment>> = HashMap::new();
    for c in unpacked.rows("ticket_comments")? {
        let (Some(id), Some(task)) = (str_of(&c, "id"), str_of(&c, "ticketId")) else { continue };
        let Some(text) = open.text(c.get("text")).filter(|t| !t.trim().is_empty()) else { continue };
        let bot = str_of(&c, "author").and_then(|a| a.strip_prefix("bot:").map(str::to_owned));
        comments.entry(task).or_default().push(ImportComment { id, bot, text, created_at: millis(c.get("createdAt")).unwrap_or(0) });
    }
    for t in unpacked.rows("tickets")? {
        let id = str_of(&t, "id").context("a task without an id")?;
        let Some(title) = open.text(t.get("title")).map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) else { continue };
        let created_by_bot = str_of(&t, "createdBy").and_then(|c| c.strip_prefix("bot:").map(str::to_owned));
        let assignee = str_of(&t, "assigneeBotId");
        let whose = str_of(&t, "createdByUserId")
            .filter(|u| people.contains(u))
            .or_else(|| created_by_bot.as_ref().and_then(|b| bot_owner.get(b)).cloned())
            .or_else(|| assignee.as_ref().and_then(|b| bot_owner.get(b)).cloned())
            .unwrap_or_else(|| owner.to_owned());
        // A task here is given only to its person's own bot.
        let bot = assignee.filter(|b| bot_owner.get(b) == Some(&whose));
        let pick = |key: &str, from: &[&str], or: &str| str_of(&t, key).filter(|v| from.contains(&v.as_str())).unwrap_or_else(|| or.to_owned());
        let labels: Vec<String> =
            t.get("labels").and_then(Value::as_array).map(|l| l.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect()).unwrap_or_default();
        let created_at = millis(t.get("createdAt")).unwrap_or_else(crate::now_ms);
        let mut task_comments = comments.remove(&id).unwrap_or_default();
        task_comments.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
        board.tasks.push((whose, ImportTask {
            number: t.get("number").and_then(Value::as_i64).unwrap_or(0),
            title,
            description: open.text(t.get("description")).unwrap_or_default(),
            status: pick("status", &STATUSES, "todo"),
            priority: pick("priority", &PRIORITIES, "normal"),
            bot,
            position: t.get("position").and_then(Value::as_f64).unwrap_or(0.0),
            labels: serde_json::to_string(&labels)?,
            created_by_bot,
            created_at,
            updated_at: millis(t.get("updatedAt")).unwrap_or(created_at),
            comments: task_comments,
            id,
        }));
    }
    board.tasks.sort_by_key(|(_, t)| t.number);

    let mut kept: HashMap<String, Vec<(String, String)>> = HashMap::new();
    for s in unpacked.rows("page_app_state")? {
        let (Some(app), Some(key)) = (str_of(&s, "appId"), str_of(&s, "key")) else { continue };
        // Leaf Bot kept JSON values; a page here keeps text, as `localStorage` does.
        let value = match s.get("value") {
            Some(Value::String(text)) => text.clone(),
            Some(v) => v.to_string(),
            None => continue,
        };
        kept.entry(app).or_default().push((key, value));
    }
    let workspaces = unpacked.files.join("workspaces");
    for a in unpacked.rows("page_apps")? {
        let Some(whose) = str_of(&a, "userId").filter(|u| people.contains(u)) else { continue };
        let id = str_of(&a, "id").context("an app without an id")?;
        let name = str_of(&a, "name").map(|n| n.trim().to_owned()).filter(|n| !n.is_empty()).unwrap_or_else(|| "App".into());
        let path = str_of(&a, "path").unwrap_or_default();
        let bot = str_of(&a, "botId").filter(|b| bot_owner.get(b) == Some(&whose));
        // Its own copy, else the page in its bot's folder as it is now.
        let copy = str_of(&a, "file").map(|f| workspaces.join(f));
        let original = bot.as_ref().filter(|b| plain_id(b)).map(|b| workspaces.join("bots").join(b).join(&path));
        let mut sources = copy.into_iter().chain(original);
        let Some(page) = sources.find_map(|p| html(&p, &workspaces)) else {
            board.apps_to_remake.push(name);
            continue;
        };
        board.apps.push((whose, ImportApp {
            bot,
            path: if path.is_empty() { format!("{id}.html") } else { path },
            name: name.chars().take(80).collect(),
            page,
            archived: a.get("archivedAt").is_some_and(|v| !v.is_null()),
            created_at: millis(a.get("createdAt")).unwrap_or_else(crate::now_ms),
            kept: kept.remove(&id).unwrap_or_default(),
            icon: str_of(&a, "icon").and_then(|i| crate::apps::checked_icon_markup(&i).ok()),
            id,
        }));
    }
    Ok(board)
}

/// The HTML page at `path`, when it is one inside the backup's workspaces and not too large to keep.
fn html(path: &Path, workspaces: &Path) -> Option<String> {
    let rel = path.strip_prefix(workspaces).ok()?;
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if ext != "html" && ext != "htm" {
        return None;
    }
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > crate::apps::PAGE_MAX {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// Writes one person's tasks and apps; one whose id is here already is left as it is. A task keeps its number unless
/// the person's board has that number already, when it takes the next free one.
pub(super) async fn write(app: &crate::App, owner: &str, tasks: &[&ImportTask], apps: &[&ImportApp]) -> anyhow::Result<Written> {
    let mut written = Written::default();
    let mut w = app.hub.writer().await;
    for t in tasks {
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM tasks WHERE id = ?").bind(&t.id).fetch_optional(&mut *w).await?;
        if exists.is_some() {
            continue;
        }
        let taken: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM tasks WHERE owner = ? AND number = ?").bind(owner).bind(t.number).fetch_optional(&mut *w).await?;
        let number = if taken.is_some() || t.number < 1 {
            sqlx::query_scalar::<_, i64>("SELECT COALESCE(MAX(number), 0) + 1 FROM tasks WHERE owner = ?").bind(owner).fetch_one(&mut *w).await?
        } else {
            t.number
        };
        sqlx::query(
            "INSERT INTO tasks (id, owner, number, title, description, status, priority, bot, position, labels, created_by_bot, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&t.id)
        .bind(owner)
        .bind(number)
        .bind(&t.title)
        .bind(&t.description)
        .bind(&t.status)
        .bind(&t.priority)
        .bind(&t.bot)
        .bind(t.position)
        .bind(&t.labels)
        .bind(&t.created_by_bot)
        .bind(t.created_at)
        .bind(t.updated_at)
        .execute(&mut *w)
        .await?;
        written.tasks += 1;
        for c in &t.comments {
            let done = sqlx::query("INSERT OR IGNORE INTO task_comments (id, task, bot, text, created_at) VALUES (?, ?, ?, ?, ?)")
                .bind(&c.id)
                .bind(&t.id)
                .bind(&c.bot)
                .bind(&c.text)
                .bind(c.created_at)
                .execute(&mut *w)
                .await?;
            written.comments += done.rows_affected() as usize;
        }
    }
    for a in apps {
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM apps WHERE id = ?").bind(&a.id).fetch_optional(&mut *w).await?;
        if exists.is_some() {
            continue;
        }
        // The same page of the same bot shown here since is that app already.
        let done = sqlx::query(
            "INSERT OR IGNORE INTO apps (id, owner, bot, path, name, page, icon, token, saved_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&a.id)
        .bind(owner)
        .bind(&a.bot)
        .bind(&a.path)
        .bind(&a.name)
        .bind(&a.page)
        .bind(&a.icon)
        .bind(crate::apps::new_token())
        .bind((!a.archived).then_some(a.created_at))
        .bind(a.created_at)
        .bind(a.created_at)
        .execute(&mut *w)
        .await?;
        if done.rows_affected() == 0 {
            continue;
        }
        written.apps += 1;
        for (key, value) in &a.kept {
            sqlx::query("INSERT OR IGNORE INTO app_state (app, key, value, updated_at) VALUES (?, ?, ?, ?)")
                .bind(&a.id)
                .bind(key)
                .bind(value)
                .bind(a.created_at)
                .execute(&mut *w)
                .await?;
        }
    }
    Ok(written)
}
