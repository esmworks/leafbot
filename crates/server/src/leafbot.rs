//! Import from a Leaf Bot backup (`.ybk`): the owner's bots, groups, conversations and messages, and the bots'
//! folders. Memory, skills, routines and other people come in a later step.
//!
//! The file: `LEAFBK2`, scrypt's cost (log2 N, r, p), a 16-byte salt, a 12-byte IV, then gzip of a run of records
//! sealed whole with AES-256-GCM (the head bound as associated data, the 16-byte tag last). `LEAFBK1` files have
//! no cost (N = 2^15, r = 8, p = 1) and no associated data. A record is a 4-byte big-endian length, a JSON header
//! (`manifest`, `table` with the rows as one JSON array, or `file`), then `size` bytes.
//!
//! The tag is checked over the whole file before anything is unpacked, so a wrong password or a changed byte
//! stops the import before it writes anything. Rows carry Drizzle's field names (`botId`, `createdAt` as ISO
//! text). Text sealed at rest (`yb1:iv:tag:data`) is opened with a key derived from the backup's `vault.key`.

use crate::hub::{ImportBot, ImportChat, Imported};
use aes::cipher::{BlockEncrypt, KeyInit, KeyIvInit, StreamCipher};
use anyhow::{Context, bail, ensure};
use base64::Engine;
use ghash::universal_hash::UniversalHash;
use protocol::{Author, ChatMessage, MessageStatus, Part};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

/// The Leaf Bot schema this importer reads: its number of migrations when this was written. A backup of another
/// version is refused; the person updates Leaf Bot and makes the backup again.
pub const LEAFBOT_SCHEMA: u64 = 161;
const MAX_HEADER: usize = 64 * 1024;
const MAX_TABLE: u64 = 256 * 1024 * 1024;
const MAX_FILE: u64 = 16 * 1024 * 1024 * 1024;
const MAX_TOTAL: u64 = 64 * 1024 * 1024 * 1024;
const MAX_SCRYPT_MEMORY: u64 = 1024 * 1024 * 1024;
const TAG: usize = 16;

type Ctr = ctr::Ctr32BE<aes::Aes256>;

/// The backup unpacked into a work folder: each table's rows as a JSON file, and the files.
pub struct Unpacked {
    pub schema: u64,
    tables: HashMap<String, PathBuf>,
    files: PathBuf,
}

impl Unpacked {
    /// A table's rows; none when the backup does not hold the table.
    fn rows(&self, name: &str) -> anyhow::Result<Vec<serde_json::Map<String, Value>>> {
        let Some(path) = self.tables.get(name) else { return Ok(vec![]) };
        let rows: Vec<Value> = serde_json::from_reader(BufReader::new(std::fs::File::open(path)?))
            .with_context(|| format!("read table {name}"))?;
        Ok(rows.into_iter().filter_map(|v| if let Value::Object(m) = v { Some(m) } else { None }).collect())
    }
}

/// What an import did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub groups: usize,
    pub bots: usize,
    pub chats: usize,
    pub messages: usize,
    pub files: usize,
    /// Conversations not brought over in this step (with other bots, routines, tickets, teams), by kind.
    pub skipped_chats: Vec<(String, usize)>,
}

/// Checks the password and the whole file, then unpacks it into `work` (which must exist and be empty).
pub fn unpack(path: &Path, password: &str, work: &Path) -> anyhow::Result<Unpacked> {
    let mut file = std::fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let size = file.metadata()?.len();
    let mut magic = [0u8; 7];
    file.read_exact(&mut magic).context("not a Leaf Bot backup")?;
    let legacy = match &magic {
        b"LEAFBK2" => false,
        b"LEAFBK1" => true,
        _ => bail!("not a Leaf Bot backup"),
    };
    let (log_n, r, p) = if legacy {
        (15u8, 8u32, 1u32)
    } else {
        let mut cost = [0u8; 3];
        file.read_exact(&mut cost)?;
        (cost[0], u32::from(cost[1]), u32::from(cost[2]))
    };
    ensure!((10..=22).contains(&log_n) && r >= 1 && p >= 1, "the backup is damaged");
    ensure!(128 * (1u64 << log_n) * u64::from(r) <= MAX_SCRYPT_MEMORY, "the backup asks for too much memory to open");
    let mut salt = [0u8; 16];
    let mut iv = [0u8; 12];
    file.read_exact(&mut salt)?;
    file.read_exact(&mut iv)?;
    let start = file.stream_position()?;
    ensure!(size >= start + TAG as u64, "the backup is damaged");
    let end = size - TAG as u64;
    let mut tag = [0u8; TAG];
    file.seek(SeekFrom::Start(end))?;
    file.read_exact(&mut tag)?;
    let head = {
        let mut h = vec![0u8; start as usize];
        file.seek(SeekFrom::Start(0))?;
        file.read_exact(&mut h)?;
        h
    };

    let params = scrypt::Params::new(log_n, r, p, 32).map_err(|e| anyhow::anyhow!("{e}"))?;
    let normalized: String = password.nfc().collect();
    let mut key = [0u8; 32];
    scrypt::scrypt(normalized.as_bytes(), &salt, &params, &mut key).map_err(|e| anyhow::anyhow!("{e}"))?;

    // GCM's tag covers the ciphertext, so it can be checked before a byte is decrypted.
    let aad: &[u8] = if legacy { &[] } else { &head };
    check_tag(&mut file, &key, &iv, aad, start, end, &tag)?;

    let mut counter = [0u8; 16];
    counter[..12].copy_from_slice(&iv);
    counter[15] = 2;
    file.seek(SeekFrom::Start(start))?;
    let plain = CtrReader { inner: file.take(end - start), cipher: Ctr::new(&key.into(), &counter.into()) };
    let mut gz = flate2::read::GzDecoder::new(BufReader::with_capacity(64 * 1024, plain));
    read_records(&mut gz, work)
}

fn check_tag(file: &mut std::fs::File, key: &[u8; 32], iv: &[u8; 12], aad: &[u8], start: u64, end: u64, tag: &[u8; TAG]) -> anyhow::Result<()> {
    let aes = aes::Aes256::new(key.into());
    let mut h = aes::Block::default();
    aes.encrypt_block(&mut h);
    let mut ghash = ghash::GHash::new(&h);
    ghash.update_padded(aad);
    file.seek(SeekFrom::Start(start))?;
    let mut reader = BufReader::with_capacity(1 << 20, file.take(end - start));
    let mut carry: Vec<u8> = Vec::with_capacity(16);
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        let mut data = &buf[..n];
        if !carry.is_empty() {
            let take = (16 - carry.len()).min(data.len());
            carry.extend_from_slice(&data[..take]);
            data = &data[take..];
            if carry.len() == 16 {
                ghash.update(&[block(&carry)]);
                carry.clear();
            }
        }
        let whole = data.len() / 16 * 16;
        let blocks: Vec<ghash::Block> = data[..whole].chunks_exact(16).map(block).collect();
        ghash.update(&blocks);
        carry.extend_from_slice(&data[whole..]);
    }
    ghash.update_padded(&carry);
    let mut lengths = [0u8; 16];
    lengths[..8].copy_from_slice(&((aad.len() as u64) * 8).to_be_bytes());
    lengths[8..].copy_from_slice(&((end - start) * 8).to_be_bytes());
    ghash.update(&[lengths.into()]);
    let mut expected = ghash.finalize();
    let mut j0 = aes::Block::default();
    j0[..12].copy_from_slice(iv);
    j0[15] = 1;
    aes.encrypt_block(&mut j0);
    for (e, k) in expected.iter_mut().zip(j0.iter()) {
        *e ^= k;
    }
    let same = expected.iter().zip(tag.iter()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0;
    ensure!(same, "wrong password, or the backup is damaged");
    Ok(())
}

fn block(sixteen: &[u8]) -> ghash::Block {
    <[u8; 16]>::try_from(sixteen).expect("16 bytes").into()
}

struct CtrReader<R> {
    inner: R,
    cipher: Ctr,
}

impl<R: Read> Read for CtrReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.cipher.apply_keystream(&mut buf[..n]);
        Ok(n)
    }
}

fn read_records(source: &mut impl Read, work: &Path) -> anyhow::Result<Unpacked> {
    let files = work.join("files");
    let table_dir = work.join("tables");
    std::fs::create_dir_all(&files)?;
    std::fs::create_dir_all(&table_dir)?;
    let mut tables = HashMap::new();
    let mut schema = None;
    let mut total = 0u64;
    loop {
        let mut len = [0u8; 4];
        match source.read_exact(&mut len) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(e.into()),
        }
        let len = u32::from_be_bytes(len) as usize;
        ensure!(len <= MAX_HEADER, "the backup is damaged (a record header of {len} bytes)");
        let mut raw = vec![0u8; len];
        source.read_exact(&mut raw)?;
        let header: Value = serde_json::from_slice(&raw).context("the backup is damaged (a record header)")?;
        let size = header["size"].as_u64().context("a record without a size")?;
        total += size;
        ensure!(total <= MAX_TOTAL, "the backup unpacks to more than this importer takes");
        match header["type"].as_str() {
            Some("manifest") if schema.is_none() => {
                let format = header["format"].as_str().unwrap_or("");
                ensure!(format == "leafbot-backup" || format == "yumakbot-backup", "not a Leaf Bot backup ({format})");
                ensure!(header["version"] == 1, "backup format {} is not known", header["version"]);
                let s = header["schema"].as_u64().context("the manifest has no schema")?;
                ensure!(
                    s == LEAFBOT_SCHEMA,
                    "this backup comes from a Leaf Bot with database version {s}; the importer reads version \
                     {LEAFBOT_SCHEMA}. Update Leaf Bot, make a new backup and try again."
                );
                schema = Some(s);
                copy_n(source, &mut io::sink(), size)?;
            }
            _ if schema.is_none() => bail!("the backup does not start with its manifest"),
            Some("table") => {
                ensure!(size <= MAX_TABLE, "a table of the backup is too large");
                let name = header["name"].as_str().context("a table without a name")?;
                ensure!(name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'), "a table with a strange name");
                let path = table_dir.join(format!("{name}.json"));
                copy_n(source, &mut std::fs::File::create(&path)?, size)?;
                tables.insert(name.to_owned(), path);
            }
            Some("file") => {
                ensure!(size <= MAX_FILE, "a file of the backup is too large");
                let rel = header["path"].as_str().context("a file without a path")?;
                let rel_path = Path::new(rel);
                ensure!(
                    !rel.is_empty() && rel_path.components().all(|c| matches!(c, Component::Normal(_))),
                    "unsafe path {rel} in the backup"
                );
                let dest = files.join(rel_path);
                std::fs::create_dir_all(dest.parent().unwrap())?;
                copy_n(source, &mut std::fs::File::create(&dest)?, size)?;
            }
            other => bail!("unknown record {other:?} in the backup"),
        }
    }
    let schema = schema.context("the backup is empty")?;
    Ok(Unpacked { schema, tables, files })
}

fn copy_n(from: &mut impl Read, to: &mut impl io::Write, n: u64) -> anyhow::Result<()> {
    let copied = io::copy(&mut from.take(n), to)?;
    ensure!(copied == n, "the backup is cut short");
    Ok(())
}

/// Opens text Leaf Bot sealed at rest; plain text passes through. `None` when it cannot be opened.
struct Opener(Option<[u8; 32]>);

impl Opener {
    fn new(unpacked: &Unpacked) -> anyhow::Result<Self> {
        let path = unpacked.files.join("vault.key");
        let Ok(text) = std::fs::read_to_string(&path) else { return Ok(Opener(None)) };
        let vault = base64::engine::general_purpose::STANDARD.decode(text.trim()).context("read vault.key")?;
        ensure!(vault.len() == 32, "vault.key is not 32 bytes");
        let mut key = [0u8; 32];
        hkdf::Hkdf::<sha2::Sha256>::new(Some(&[]), &vault)
            .expand(b"leafbot content at rest", &mut key)
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(Opener(Some(key)))
    }

    fn text(&self, v: Option<&Value>) -> Option<String> {
        let s = v?.as_str()?;
        let Some(rest) = s.strip_prefix("yb1:") else { return Some(s.to_owned()) };
        let key = self.0.as_ref()?;
        let mut parts = rest.split(':');
        let b64 = base64::engine::general_purpose::STANDARD;
        let (iv, tag, data) = (b64.decode(parts.next()?).ok()?, b64.decode(parts.next()?).ok()?, b64.decode(parts.next()?).ok()?);
        if parts.next().is_some() || iv.len() != 12 || tag.len() != 16 {
            return None;
        }
        use aes_gcm::aead::Aead;
        let cipher = aes_gcm::Aes256Gcm::new(key.into());
        let mut sealed = data;
        sealed.extend_from_slice(&tag);
        let nonce = aes_gcm::Nonce::from(<[u8; 12]>::try_from(iv.as_slice()).ok()?);
        let plain = cipher.decrypt(&nonce, sealed.as_slice()).ok()?;
        String::from_utf8(plain).ok()
    }
}

fn str_of(row: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    row.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// An ISO time as Leaf Bot writes it, in Unix milliseconds.
fn millis(v: Option<&Value>) -> Option<i64> {
    let s = v?.as_str()?;
    // `2026-12-04T05:57:19.345Z` and `2026-12-04T05:57:19Z`; offsets other than Z are not written.
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-').map(|x| x.parse::<i64>());
    let (y, m, day) = (d.next()?.ok()?, d.next()?.ok()?, d.next()?.ok()?);
    let time = time.strip_suffix('Z').or_else(|| time.strip_suffix("+00:00"))?;
    let (hms, frac) = time.split_once('.').unwrap_or((time, "0"));
    let mut t = hms.split(':').map(|x| x.parse::<i64>());
    let (h, min, sec) = (t.next()?.ok()?, t.next()?.ok()?, t.next()?.ok()?);
    let ms: i64 = format!("{:0<3}", &frac[..frac.len().min(3)]).parse().ok()?;
    let days = days_from_civil(y, m, day);
    Some(((days * 24 + h) * 60 + min) * 60_000 + sec * 1000 + ms)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Leaf Bot's avatars are drawn objects or pictures; only a short emoji-like one carries over.
fn avatar(v: Option<String>) -> Option<String> {
    v.filter(|a| !a.contains(':') && a.chars().count() <= 16 && !a.trim().is_empty())
}

/// Maps the owner's part of the backup onto this server's records.
pub fn read_owner_data(unpacked: &Unpacked, owner: &protocol::Person) -> anyhow::Result<(Imported, Report)> {
    let open = Opener::new(unpacked)?;
    let users = unpacked.rows("users")?;
    let leaf_owner = users
        .iter()
        .find(|u| u.get("role").and_then(Value::as_str) == Some("owner"))
        .context("the backup has no owner")?;
    let leaf_owner_id = str_of(leaf_owner, "id").context("the owner has no id")?;
    let owner_name = str_of(leaf_owner, "displayName").or_else(|| str_of(leaf_owner, "username")).filter(|n| !n.trim().is_empty());
    // The person keeps the name they had in Leaf Bot unless they already named themselves here.
    let person_name = match &owner_name {
        Some(n) if owner.name == crate::hub::DEFAULT_OWNER_NAME => n.clone(),
        _ => owner.name.clone(),
    };

    let all_bots = unpacked.rows("bots")?;
    let bot_names: HashMap<String, String> =
        all_bots.iter().filter_map(|b| Some((str_of(b, "id")?, str_of(b, "name").unwrap_or_default()))).collect();
    let mut bots = vec![];
    let mut wanted_groups = HashSet::new();
    for b in &all_bots {
        if str_of(b, "ownerUserId").as_deref() != Some(leaf_owner_id.as_str()) {
            continue;
        }
        let id = str_of(b, "id").context("a bot without an id")?;
        // The id names the bot's folder, so it must be a plain name.
        ensure!(
            !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'),
            "a bot id the importer does not take: {id:?}"
        );
        let group = str_of(b, "groupId");
        if let Some(g) = &group {
            wanted_groups.insert(g.clone());
        }
        bots.push(ImportBot {
            id,
            name: str_of(b, "name").filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "Bot".into()),
            group,
            avatar: avatar(str_of(b, "avatar")),
            instructions: str_of(b, "instructions").filter(|i| !i.trim().is_empty()),
            model: str_of(b, "model").filter(|m| !m.trim().is_empty()),
            engine: str_of(b, "engine").unwrap_or_else(|| "claude".into()),
            archived_at: millis(b.get("archivedAt")),
            created_at: millis(b.get("createdAt")).unwrap_or_else(crate::now_ms),
        });
    }
    let own_bots: HashSet<String> = bots.iter().map(|b| b.id.clone()).collect();

    // The owner's own groups and the team spaces their bots sit in.
    let mut groups = vec![];
    for g in unpacked.rows("groups")? {
        let id = str_of(&g, "id").context("a group without an id")?;
        let own = str_of(&g, "ownerUserId").as_deref() == Some(leaf_owner_id.as_str());
        if own || wanted_groups.contains(&id) {
            let position = g.get("position").and_then(Value::as_i64).unwrap_or(0);
            groups.push((id, str_of(&g, "name").unwrap_or_else(|| "Group".into()), position));
        }
    }
    let group_ids: HashSet<String> = groups.iter().map(|g| g.0.clone()).collect();
    for b in &mut bots {
        if b.group.as_ref().is_some_and(|g| !group_ids.contains(g)) {
            b.group = None;
        }
    }

    let mut report = Report::default();
    let mut skipped: HashMap<String, usize> = HashMap::new();
    let mut chats = vec![];
    for t in unpacked.rows("threads")? {
        let kind = str_of(&t, "kind").unwrap_or_else(|| "user".into());
        let bot = str_of(&t, "botId").unwrap_or_default();
        let mine = str_of(&t, "userId").as_deref() == Some(leaf_owner_id.as_str());
        if !matches!(kind.as_str(), "user" | "room") || !mine || !own_bots.contains(&bot) {
            *skipped.entry(kind).or_default() += 1;
            continue;
        }
        let title = open.text(t.get("title")).filter(|s| !s.trim().is_empty()).unwrap_or_else(|| bot_names.get(&bot).cloned().unwrap_or_default());
        chats.push(ImportChat {
            id: str_of(&t, "id").context("a conversation without an id")?,
            bot,
            title: if title.trim().is_empty() { "Chat".into() } else { title },
            created_at: millis(t.get("createdAt")).unwrap_or_else(crate::now_ms),
        });
    }
    let chat_ids: HashSet<String> = chats.iter().map(|c| c.id.clone()).collect();

    let mut messages = vec![];
    for m in unpacked.rows("messages")? {
        let Some(chat) = str_of(&m, "threadId").filter(|c| chat_ids.contains(c)) else { continue };
        let role = str_of(&m, "role").unwrap_or_default();
        let text = open.text(m.get("text")).unwrap_or_default();
        let created_at = millis(m.get("createdAt")).unwrap_or(0);
        let id = str_of(&m, "id").context("a message without an id")?;
        let (author, status, error) = match role.as_str() {
            "user" => (Author::Person { id: owner.id.clone(), name: person_name.clone() }, MessageStatus::Done, None),
            "assistant" | "error" => {
                let raw = str_of(&m, "author").unwrap_or_default();
                let bot_id = raw.strip_prefix("bot:").unwrap_or(&raw).to_owned();
                let name = bot_names.get(&bot_id).cloned().unwrap_or_else(|| "Bot".into());
                if role == "error" {
                    (Author::Bot { id: bot_id, name }, MessageStatus::Failed, Some(text.clone()))
                } else {
                    (Author::Bot { id: bot_id, name }, MessageStatus::Done, None)
                }
            }
            // Markers, approvals and system notes are Leaf Bot's own bookkeeping.
            _ => continue,
        };
        if text.trim().is_empty() && error.is_none() {
            continue;
        }
        let parts = if status == MessageStatus::Failed { vec![] } else { vec![Part::Text { text }] };
        messages.push(ChatMessage {
            id,
            chat,
            author,
            parts,
            created_at,
            turn: None,
            client_nonce: str_of(&m, "clientId"),
            status,
            error,
        });
    }
    messages.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));

    report.skipped_chats = {
        let mut v: Vec<_> = skipped.into_iter().collect();
        v.sort();
        v
    };
    Ok((Imported { owner_name, groups, bots, chats, messages }, report))
}

/// Copies the imported bots' folders into this server's workspaces; a file already there is kept.
pub fn copy_workspaces(unpacked: &Unpacked, bots: &[String], data_dir: &Path) -> anyhow::Result<usize> {
    let mut copied = 0;
    for bot in bots {
        let from = unpacked.files.join("workspaces").join(bot);
        if !from.is_dir() {
            continue;
        }
        let to = data_dir.join("workspaces").join(bot);
        let mut stack = vec![from.clone()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir)? {
                let entry = entry?;
                let kind = entry.file_type()?;
                if kind.is_dir() {
                    stack.push(entry.path());
                } else if kind.is_file() {
                    let rel = entry.path().strip_prefix(&from)?.to_owned();
                    let dest = to.join(&rel);
                    if dest.exists() {
                        continue;
                    }
                    std::fs::create_dir_all(dest.parent().unwrap())?;
                    std::fs::copy(entry.path(), &dest)?;
                    copied += 1;
                }
            }
        }
    }
    Ok(copied)
}

/// Unpacks, maps and writes a backup into an open server's database.
pub async fn import(app: &crate::App, path: &Path, password: &str) -> anyhow::Result<Report> {
    let work = tempfile::Builder::new().prefix(".leafbot-import").tempdir_in(&app.config.data_dir)?;
    let (path, password, work_path) = (path.to_owned(), password.to_owned(), work.path().to_owned());
    let unpacked = tokio::task::spawn_blocking(move || unpack(&path, &password, &work_path)).await??;
    let (data, mut report) = read_owner_data(&unpacked, &app.owner)?;
    let written = app.hub.import(&app.owner.id, &data).await?;
    report.groups = written.groups;
    report.bots = written.bots;
    report.chats = written.chats;
    report.messages = written.messages;
    let bots: Vec<String> = data.bots.iter().map(|b| b.id.clone()).collect();
    let data_dir = app.config.data_dir.clone();
    report.files = tokio::task::spawn_blocking(move || copy_workspaces(&unpacked, &bots, &data_dir)).await??;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leafbot_times_read_as_unix_millis() {
        assert_eq!(millis(Some(&Value::from("1970-01-01T00:00:00.000Z"))), Some(0));
        assert_eq!(millis(Some(&Value::from("2026-12-04T05:57:19.345Z"))), Some(1_796_363_839_345));
        assert_eq!(millis(Some(&Value::from("2000-02-29T00:00:00Z"))), Some(951_782_400_000));
        assert_eq!(millis(Some(&Value::from("yesterday"))), None);
    }

    #[test]
    fn only_short_avatars_carry_over() {
        assert_eq!(avatar(Some("🦉".into())), Some("🦉".into()));
        assert_eq!(avatar(Some("object:circle".into())), None);
        assert_eq!(avatar(Some("data:image/png;base64,AAAA".into())), None);
    }
}
