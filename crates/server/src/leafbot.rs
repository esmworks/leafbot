//! Import from a Leaf Bot backup (`.ybk`): the owner's bots, groups, conversations, messages, notes, skills and
//! routines, the bots' folders, the task board and saved apps (`board`), and the bots' tables and dashboards
//! (`panels`). Routines come in off; skills become `SKILL.md` folders in the bot's folder.
//!
//! The file: `LEAFBK2`, scrypt's cost (log2 N, r, p), a 16-byte salt, a 12-byte IV, then gzip of a run of records
//! sealed whole with AES-256-GCM (the head bound as associated data, the 16-byte tag last). `LEAFBK1` files have
//! no cost (N = 2^15, r = 8, p = 1) and no associated data. A record is a 4-byte big-endian length, a JSON header
//! (`manifest`, `table` with the rows as one JSON array, or `file`), then `size` bytes.
//!
//! The tag is checked over the whole file before anything is unpacked, so a wrong password or a changed byte
//! stops the import before it writes anything. Rows carry Drizzle's field names (`botId`, `createdAt` as ISO
//! text). Text sealed at rest (`yb1:iv:tag:data`) is opened with a key derived from the backup's `vault.key`.

use crate::hub::{ImportBot, ImportChat, ImportNote, ImportRoutine, Imported};
use aes::cipher::{BlockEncrypt, KeyInit, KeyIvInit, StreamCipher};
use anyhow::{Context, bail, ensure};
use base64::Engine;
use ghash::universal_hash::UniversalHash;
use protocol::{Author, ChatMessage, MessageStatus, Part, Schedule};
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

pub mod board;
pub mod panels;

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
    pub notes: usize,
    /// Notes left out, by why: `room`, `unverified`, `expired`, `unreadable`, `too long`, `full`.
    pub skipped_notes: Vec<(String, usize)>,
    /// Notes always given in Leaf Bot that are only found by search here, for want of room.
    pub notes_unpinned: usize,
    /// Skill folders written (each in two places).
    pub skills: usize,
    pub routines: usize,
    /// What a routine had that does not come over, by routine name.
    pub routines_changed: Vec<(String, Vec<&'static str>)>,
    /// People added (everyone but the owner).
    pub people: usize,
    /// Everyone but the owner, by name, with the id an invite names to give them their records, and whether Leaf Bot
    /// had turned them off (an invite lets them in again).
    pub ids: Vec<(String, String, bool)>,
    pub tasks: usize,
    pub task_comments: usize,
    /// Files on tasks, which stay behind.
    pub task_files: usize,
    pub apps: usize,
    /// Apps written as React files, which their bots make again here, by name.
    pub apps_to_remake: Vec<String>,
    pub tables: usize,
    pub table_rows: usize,
    /// Rows, and cells of rows, a table here could not hold.
    pub table_rows_left_out: usize,
    pub table_cells_left_out: usize,
    pub dashboards: usize,
    pub tiles: usize,
    pub tiles_left_out: Vec<panels::TileNote>,
    pub tiles_changed: Vec<panels::TileNote>,
}

/// A skill as a folder in a bot's workspace.
#[derive(Debug, PartialEq, Eq)]
pub struct ImportSkill {
    pub bot: String,
    /// The skill's name as a folder name.
    pub folder: String,
    /// `SKILL.md`.
    pub text: String,
}

/// Checks the password and the whole file, then unpacks it into `work` (which must exist and be empty).
pub fn unpack(path: &Path, password: &str, work: &Path) -> anyhow::Result<Unpacked> {
    let mut file = std::fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let size = file.metadata()?.len();
    let mut magic = [0u8; 7];
    file.read_exact(&mut magic).context("not a backup of the earlier Leaf Bot app")?;
    let legacy = match &magic {
        b"LEAFBK2" => false,
        b"LEAFBK1" => true,
        _ => bail!("not a backup of the earlier Leaf Bot app"),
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
                ensure!(format == "leafbot-backup" || format == "yumakbot-backup", "not a backup of the earlier Leaf Bot app ({format})");
                ensure!(header["version"] == 1, "backup format {} is not known", header["version"]);
                let s = header["schema"].as_u64().context("the manifest has no schema")?;
                ensure!(
                    s == LEAFBOT_SCHEMA,
                    "this backup comes from an earlier Leaf Bot app with database version {s}; the importer reads \
                     version {LEAFBOT_SCHEMA}. Update that app, make a new backup and try again."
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
/// An emoji, or an object face (`object:star`); a picture is left out.
fn avatar(v: Option<String>) -> Option<String> {
    v.filter(|a| {
        let max = if a.starts_with("object:") { 32 } else { 16 };
        (!a.contains(':') || a.starts_with("object:")) && a.chars().count() <= max && !a.trim().is_empty()
    })
}

/// Someone from the backup and who they are on this server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeafPerson {
    /// Their id in Leaf Bot.
    pub leaf: String,
    /// Their id here: the owner's own, or for anyone else the Leaf Bot id, so a second import finds them.
    pub id: String,
    pub name: String,
    pub owner: bool,
    /// When Leaf Bot stopped letting them sign in.
    pub removed_at: Option<i64>,
    pub created_at: i64,
}

/// What a backup holds, by person, ready to write.
pub struct Backup {
    /// The owner first.
    pub people: Vec<(LeafPerson, Imported)>,
    pub skills: Vec<ImportSkill>,
    pub board: board::Board,
    pub panels: panels::Panels,
    pub report: Report,
}

/// Maps the backup onto this server's records: the owner's become the owner's here, everyone else's become theirs.
/// A conversation one person had with another person's bot stays behind (it would show them a bot they cannot use).
pub fn read_all(unpacked: &Unpacked, owner: &protocol::Person) -> anyhow::Result<Backup> {
    let open = Opener::new(unpacked)?;
    let mut report = Report::default();

    let mut people: Vec<LeafPerson> = vec![];
    let mut owner_name = None;
    for u in unpacked.rows("users")? {
        let leaf = str_of(&u, "id").context("a person without an id")?;
        let name = str_of(&u, "displayName").or_else(|| str_of(&u, "username")).filter(|n| !n.trim().is_empty());
        let created_at = millis(u.get("createdAt")).unwrap_or_else(crate::now_ms);
        if u.get("role").and_then(Value::as_str) == Some("owner") {
            ensure!(!people.iter().any(|p| p.owner), "the backup has two owners");
            // The person keeps the name they had in Leaf Bot unless they already named themselves here.
            let here = match &name {
                Some(n) if owner.name == crate::hub::DEFAULT_OWNER_NAME => n.clone(),
                _ => owner.name.clone(),
            };
            owner_name = name;
            people.insert(0, LeafPerson { leaf, id: owner.id.clone(), name: here, owner: true, removed_at: None, created_at });
        } else {
            ensure!(plain_id(&leaf), "a person id the importer does not take: {leaf:?}");
            people.push(LeafPerson {
                id: leaf.clone(),
                leaf,
                name: name.unwrap_or_else(|| "Person".into()),
                owner: false,
                removed_at: millis(u.get("disabledAt")),
                created_at,
            });
        }
    }
    ensure!(people.first().is_some_and(|p| p.owner), "the backup has no owner");
    let leaf_owner = people[0].leaf.clone();
    let by_leaf: HashMap<String, LeafPerson> = people.iter().map(|p| (p.leaf.clone(), p.clone())).collect();
    let mut data: HashMap<String, Imported> = people.iter().map(|p| (p.leaf.clone(), Imported::default())).collect();
    data.get_mut(&leaf_owner).unwrap().owner_name = owner_name;

    // Bots, by whose they are.
    let all_bots = unpacked.rows("bots")?;
    let bot_names: HashMap<String, String> =
        all_bots.iter().filter_map(|b| Some((str_of(b, "id")?, str_of(b, "name").unwrap_or_default()))).collect();
    let mut bot_owner: HashMap<String, String> = HashMap::new();
    let mut wanted_groups: HashMap<String, HashSet<String>> = HashMap::new();
    for b in &all_bots {
        let Some(whose) = str_of(b, "ownerUserId").filter(|u| by_leaf.contains_key(u)) else { continue };
        let id = str_of(b, "id").context("a bot without an id")?;
        // The id names the bot's folder, so it must be a plain name.
        ensure!(plain_id(&id), "a bot id the importer does not take: {id:?}");
        let group = str_of(b, "groupId");
        if let Some(g) = &group {
            wanted_groups.entry(whose.clone()).or_default().insert(g.clone());
        }
        bot_owner.insert(id.clone(), whose.clone());
        data.get_mut(&whose).unwrap().bots.push(ImportBot {
            id,
            name: str_of(b, "name").filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "Bot".into()),
            group,
            avatar: avatar(str_of(b, "avatar")),
            color: str_of(b, "color").filter(|c| crate::api::is_hex_color(c)),
            description: str_of(b, "description")
                .map(|d| d.trim().chars().take(500).collect::<String>())
                .filter(|d| !d.is_empty()),
            instructions: str_of(b, "instructions").filter(|i| !i.trim().is_empty()),
            model: str_of(b, "model").filter(|m| !m.trim().is_empty()),
            effort: str_of(b, "effort").filter(|e| protocol::EFFORTS.contains(&e.as_str())),
            // Bots that ran on pi run on codezal here, with the same model names.
            engine: match str_of(b, "engine").as_deref() {
                None => "claude".into(),
                Some("pi") => "codezal".into(),
                Some(e) => e.into(),
            },
            archived_at: millis(b.get("archivedAt")),
            created_at: millis(b.get("createdAt")).unwrap_or_else(crate::now_ms),
        });
    }

    // Each person's own groups; the team spaces the owner's bots sit in become the owner's. Someone else's bot in a
    // team space comes in without a group: a group here is one person's.
    for g in unpacked.rows("groups")? {
        let id = str_of(&g, "id").context("a group without an id")?;
        let whose = match str_of(&g, "ownerUserId") {
            Some(u) if by_leaf.contains_key(&u) => u,
            None if wanted_groups.get(&leaf_owner).is_some_and(|w| w.contains(&id)) => leaf_owner.clone(),
            _ => continue,
        };
        let position = g.get("position").and_then(Value::as_i64).unwrap_or(0);
        data.get_mut(&whose).unwrap().groups.push((id, str_of(&g, "name").unwrap_or_else(|| "Group".into()), position));
    }
    for d in data.values_mut() {
        let groups: HashSet<String> = d.groups.iter().map(|g| g.0.clone()).collect();
        for b in &mut d.bots {
            if b.group.as_ref().is_some_and(|g| !groups.contains(g)) {
                b.group = None;
            }
        }
    }

    let mut skipped: HashMap<String, usize> = HashMap::new();
    let mut thread_person: HashMap<String, String> = HashMap::new();
    for t in unpacked.rows("threads")? {
        let kind = str_of(&t, "kind").unwrap_or_else(|| "user".into());
        let bot = str_of(&t, "botId").unwrap_or_default();
        // A backup from before people came in has no person on these; they were the owner's.
        let whose = str_of(&t, "userId").unwrap_or_else(|| leaf_owner.clone());
        if !matches!(kind.as_str(), "user" | "room") || !by_leaf.contains_key(&whose) {
            *skipped.entry(kind).or_default() += 1;
            continue;
        }
        if bot_owner.get(&bot) != Some(&whose) {
            *skipped.entry("with another person's bot".into()).or_default() += 1;
            continue;
        }
        let id = str_of(&t, "id").context("a conversation without an id")?;
        let title = open.text(t.get("title")).filter(|s| !s.trim().is_empty()).unwrap_or_else(|| bot_names.get(&bot).cloned().unwrap_or_default());
        thread_person.insert(id.clone(), whose.clone());
        data.get_mut(&whose).unwrap().chats.push(ImportChat {
            id,
            bot,
            title: if title.trim().is_empty() { "Chat".into() } else { title },
            created_at: millis(t.get("createdAt")).unwrap_or_else(crate::now_ms),
        });
    }

    for m in unpacked.rows("messages")? {
        let Some(chat) = str_of(&m, "threadId") else { continue };
        let Some(whose) = thread_person.get(&chat) else { continue };
        let role = str_of(&m, "role").unwrap_or_default();
        let text = open.text(m.get("text")).unwrap_or_default();
        let created_at = millis(m.get("createdAt")).unwrap_or(0);
        let id = str_of(&m, "id").context("a message without an id")?;
        let (author, status, error) = match role.as_str() {
            "user" => {
                // In a room more than one person writes; each message names its own.
                let writer = str_of(&m, "userId").and_then(|u| by_leaf.get(&u)).unwrap_or(&by_leaf[whose]);
                (Author::Person { id: writer.id.clone(), name: writer.name.clone() }, MessageStatus::Done, None)
            }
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
        data.get_mut(whose).unwrap().messages.push(ChatMessage {
            id,
            chat,
            author,
            parts,
            created_at,
            turn: None,
            client_nonce: str_of(&m, "clientId"),
            status,
            error,
            reaction: None,
            reply_to: None,
        });
    }
    for d in data.values_mut() {
        d.messages.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
    }

    for (whose, note) in read_notes(unpacked, &open, &leaf_owner, &by_leaf, &bot_owner, &mut report)? {
        data.get_mut(&whose).unwrap().notes.push(note);
    }
    for (whose, routine) in read_routines(unpacked, &bot_owner, &mut report)? {
        data.get_mut(&whose).unwrap().routines.push(routine);
    }
    let skills = read_skills(unpacked, &bot_owner)?;
    let everyone: HashSet<String> = by_leaf.keys().cloned().collect();
    let board = board::read(unpacked, &open, &leaf_owner, &everyone, &bot_owner)?;
    report.task_files = board.task_files;
    report.apps_to_remake = board.apps_to_remake.clone();
    let panels = panels::read(unpacked, &open, &bot_owner)?;
    report.table_rows_left_out = panels.rows_left_out;
    report.table_cells_left_out = panels.cells_left_out;
    report.tiles_left_out = panels.tiles_left_out.clone();
    report.tiles_changed = panels.tiles_changed.clone();

    report.skipped_chats = sorted(skipped);
    let people = people.into_iter().map(|p| {
        let d = data.remove(&p.leaf).unwrap_or_default();
        (p, d)
    });
    Ok(Backup { people: people.collect(), skills, board, panels, report })
}

/// An id that may name a folder or sit in a path: a plain name.
fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn sorted(counts: HashMap<String, usize>) -> Vec<(String, usize)> {
    let mut v: Vec<_> = counts.into_iter().collect();
    v.sort();
    v
}

/// Notes, by whose they become: a bot's go to the bot's person, a person's to that person, and those every bot read
/// (`common`) to the owner. A note about a place (`room`) has nowhere to go; one a bot wrote from outside text
/// (`unverified`) would come in as if checked, and one whose time is over would be given again, so those stay behind.
fn read_notes(
    unpacked: &Unpacked,
    open: &Opener,
    owner: &str,
    people: &HashMap<String, LeafPerson>,
    bot_owner: &HashMap<String, String>,
    report: &mut Report,
) -> anyhow::Result<Vec<(String, ImportNote)>> {
    let now = crate::now_ms();
    let mut skipped: HashMap<String, usize> = HashMap::new();
    let mut skip = |why: &str| *skipped.entry(why.into()).or_default() += 1;
    let mut notes = vec![];
    for m in unpacked.rows("memories")? {
        let (whose, bot) = match str_of(&m, "scope").as_deref() {
            Some("bot") => match str_of(&m, "botId").and_then(|b| Some((bot_owner.get(&b)?.clone(), b))) {
                Some((whose, b)) => (whose, Some(b)),
                None => continue,
            },
            // A backup from before people came in has no person on these; they were the owner's.
            Some("user") => match str_of(&m, "userId") {
                None => (owner.to_owned(), None),
                Some(u) if people.contains_key(&u) => (u, None),
                Some(_) => continue,
            },
            Some("common") => (owner.to_owned(), None),
            Some("room") => {
                skip("room");
                continue;
            }
            _ => continue,
        };
        if m.get("unverified").and_then(Value::as_bool) == Some(true) {
            skip("unverified");
            continue;
        }
        if millis(m.get("validUntil")).is_some_and(|t| t <= now) {
            skip("expired");
            continue;
        }
        let Some(text) = open.text(m.get("content")).map(|t| t.trim().to_owned()).filter(|t| !t.is_empty()) else {
            skip("unreadable");
            continue;
        };
        // A note on how a site works was given only when that site was open; here it says which site.
        let text = match str_of(&m, "site").filter(|s| !s.trim().is_empty()) {
            Some(site) => format!("{site}: {text}"),
            None => text,
        };
        if text.chars().count() > crate::notes::TEXT_MAX {
            skip("too long");
            continue;
        }
        let created_at = millis(m.get("createdAt")).unwrap_or(now);
        notes.push((whose, ImportNote {
            id: str_of(&m, "id").context("a note without an id")?,
            bot,
            text,
            essential: m.get("pinned").and_then(Value::as_bool) == Some(true),
            origin: if str_of(&m, "source").as_deref() == Some("user") { "person" } else { "bot" },
            created_at,
            updated_at: millis(m.get("updatedAt")).unwrap_or(created_at),
        }));
    }
    report.skipped_notes = sorted(skipped);
    Ok(notes)
}

/// Leaf Bot's schedule, when this server can run it as it ran there; otherwise `Unknown`, which never runs until
/// the person gives it a schedule.
fn schedule(v: Option<&Value>) -> Schedule {
    let Some(o) = v.and_then(Value::as_object) else { return Schedule::Unknown };
    let text = |k: &str| o.get(k).and_then(Value::as_str).map(str::to_owned);
    let number = |k: &str| o.get(k).and_then(Value::as_u64);
    let has = |k: &str| o.get(k).is_some_and(|v| !v.is_null());
    let mapped = match o.get("type").and_then(Value::as_str) {
        Some("hourly") => number("minute").and_then(|m| u8::try_from(m).ok()).map(|minute| Schedule::Hourly { minute }),
        Some("daily") => text("time").map(|time| Schedule::Daily { time }),
        Some("weekdays") => text("time").map(|time| Schedule::Weekdays { time }),
        // Every few weeks cannot be said here; every week would run it more often than the person chose.
        Some("weekly") if number("weeks").unwrap_or(1) <= 1 => {
            let days = o.get("days").and_then(Value::as_array).map(|d| d.iter().filter_map(|x| x.as_u64()?.try_into().ok()).collect());
            days.zip(text("time")).map(|(days, time)| Schedule::Weekly { days, time })
        }
        Some("monthly") => number("day").and_then(|d| u8::try_from(d).ok()).zip(text("time")).map(|(day, time)| Schedule::Monthly { day, time }),
        // Nor can an interval held to some days or hours.
        Some("interval") if !has("days") && !has("from") && !has("to") => {
            number("minutes").and_then(|m| u32::try_from(m).ok()).map(|minutes| Schedule::Interval { minutes })
        }
        Some("cron") => text("expr").map(|expr| Schedule::Cron { expr }),
        _ => None,
    };
    match mapped {
        Some(s) if crate::schedule::check(&s).is_ok() => s,
        _ => Schedule::Unknown,
    }
}

/// `{{name}}` in a routine's instruction, with the default its inputs gave it.
fn fill_inputs(text: &str, inputs: Option<&Value>) -> String {
    let Some(inputs) = inputs.and_then(Value::as_object) else { return text.into() };
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return out;
        };
        match inputs.get(after[..end].trim()).and_then(Value::as_str) {
            Some(value) => out.push_str(value),
            None => out.push_str(&rest[start..start + 2 + end + 2]),
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

/// The routines that the bot's own person set up (or that predate people), by whose they are: a routine runs in
/// one person's name, and here only on their own bot. Each comes in off, with a chat of its own; what it did beyond
/// its instruction and schedule is reported, not brought over.
fn read_routines(unpacked: &Unpacked, bot_owner: &HashMap<String, String>, report: &mut Report) -> anyhow::Result<Vec<(String, ImportRoutine)>> {
    let mut routines = vec![];
    for r in unpacked.rows("routines")? {
        let Some((bot, whose)) = str_of(&r, "botId").and_then(|b| Some((b.clone(), bot_owner.get(&b)?.clone()))) else { continue };
        if str_of(&r, "createdByUserId").is_some_and(|u| u != whose) {
            continue;
        }
        let id = str_of(&r, "id").context("a routine without an id")?;
        let name: String = str_of(&r, "name").unwrap_or_default().trim().chars().take(100).collect();
        let name = if name.is_empty() { "Routine".to_owned() } else { name };
        let prompt = fill_inputs(str_of(&r, "prompt").unwrap_or_default().trim(), r.get("inputs"));
        let mut lost = vec![];
        if prompt.is_empty() || prompt.chars().count() > 20_000 {
            lost.push("its instruction");
            report.routines_changed.push((name, lost));
            continue;
        }
        let schedule = schedule(r.get("schedule"));
        if schedule == Schedule::Unknown {
            lost.push("its schedule");
        }
        let timezone = str_of(&r, "timezone").filter(|tz| crate::schedule::time_zone(tz).is_ok()).unwrap_or_else(|| {
            lost.push("its time zone");
            "UTC".into()
        });
        let set = |k: &str| r.get(k).is_some_and(|v| !v.is_null() && v != &Value::Bool(false) && v.as_str() != Some("") && v.as_array().is_none_or(|a| !a.is_empty()));
        if set("steps") {
            lost.push("its steps");
        }
        if set("condition") || set("watchUrl") || set("check") {
            lost.push("its check before running");
        }
        if ["webhookToken", "emailTrigger", "slackTrigger", "slackReaction", "teamsTrigger", "whatsappGroup", "whatsappPeople", "tableTrigger", "calendarTrigger", "onStartup"]
            .iter()
            .any(|k| set(k))
        {
            lost.push("what else started it");
        }
        if set("reportOnly") {
            lost.push("report only (it may now change things)");
        }
        if set("slackChannel") {
            lost.push("its Slack channel");
        }
        if set("carryReport") {
            lost.push("the last report it carried");
        }
        if set("model") {
            lost.push("its own model");
        }
        if set("endsOn") {
            lost.push("its last day");
        }
        if !lost.is_empty() {
            report.routines_changed.push((name.clone(), lost));
        }
        let created_at = millis(r.get("createdAt")).unwrap_or_else(crate::now_ms);
        routines.push((whose, ImportRoutine {
            chat: format!("routine-{id}"),
            id,
            bot,
            name,
            prompt,
            schedule,
            timezone,
            last_run_at: millis(r.get("lastRunAt")),
            created_at,
        }));
    }
    Ok(routines)
}

/// The skills turned on for each bot: shared ones and the bot's person's own, not the ones Leaf Bot shipped (this
/// server does not keep them up to date).
fn read_skills(unpacked: &Unpacked, bot_owner: &HashMap<String, String>) -> anyhow::Result<Vec<ImportSkill>> {
    let skills: HashMap<String, serde_json::Map<String, Value>> =
        unpacked.rows("skills")?.into_iter().filter_map(|s| Some((str_of(&s, "id")?, s))).collect();
    let mut out = vec![];
    for link in unpacked.rows("bot_skills")? {
        let (Some(bot), Some(skill)) = (str_of(&link, "botId"), str_of(&link, "skillId")) else { continue };
        let (Some(s), Some(whose)) = (skills.get(&skill), bot_owner.get(&bot)) else { continue };
        if str_of(s, "builtIn").is_some() {
            continue;
        }
        if str_of(s, "scope").as_deref() == Some("personal") && str_of(s, "userId").as_ref() != Some(whose) {
            continue;
        }
        let name = str_of(s, "name").unwrap_or_default();
        let Some(folder) = crate::skills::folder_name(&name) else { continue };
        let description = crate::skills::clean_description(&str_of(s, "description").unwrap_or_default());
        let description = if description.is_empty() { crate::skills::clean_description(&name) } else { description };
        let text = crate::skills::text(&folder, &description, &str_of(s, "body").unwrap_or_default());
        out.push(ImportSkill { bot, folder, text });
    }
    out.sort_by(|a, b| (&a.bot, &a.folder).cmp(&(&b.bot, &b.folder)));
    out.dedup_by(|a, b| a.bot == b.bot && a.folder == b.folder);
    Ok(out)
}

/// Writes each skill where the agent CLIs look for them; a file already there is kept. Returns the skills written.
pub fn write_skills(skills: &[ImportSkill], data_dir: &Path) -> anyhow::Result<usize> {
    let mut written = 0;
    for s in skills {
        let mut any = false;
        for place in crate::skills::PLACES {
            let path = data_dir.join("workspaces").join(&s.bot).join(place).join("skills").join(&s.folder).join("SKILL.md");
            if path.exists() {
                continue;
            }
            std::fs::create_dir_all(path.parent().unwrap())?;
            std::fs::write(&path, &s.text)?;
            any = true;
        }
        written += usize::from(any);
    }
    Ok(written)
}

/// Copies the imported bots' folders into this server's workspaces; a file already there is kept.
pub fn copy_workspaces(unpacked: &Unpacked, bots: &[String], data_dir: &Path) -> anyhow::Result<usize> {
    let mut copied = 0;
    for bot in bots {
        // Leaf Bot keeps a bot's folder under `workspaces/bots/`; older backups have it straight under `workspaces/`.
        let Some(from) = [unpacked.files.join("workspaces").join("bots").join(bot), unpacked.files.join("workspaces").join(bot)]
            .into_iter()
            .find(|dir| dir.is_dir())
        else {
            continue;
        };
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
    let Backup { people, skills, board, panels, mut report } = read_all(&unpacked, &app.owner)?;
    let mut bots = vec![];
    for (person, data) in &people {
        if !person.owner && app.hub.add_imported_person(&person.id, &person.name, person.created_at, person.removed_at).await? {
            report.people += 1;
        }
        if !person.owner {
            report.ids.push((person.name.clone(), person.id.clone(), person.removed_at.is_some()));
        }
        let written = app.hub.import(&person.id, data).await?;
        report.groups += written.groups;
        report.bots += written.bots;
        report.chats += written.chats;
        report.messages += written.messages;
        report.notes += written.notes;
        report.notes_unpinned += written.notes_unpinned;
        report.routines += written.routines;
        if written.notes_full > 0 {
            match report.skipped_notes.iter_mut().find(|(why, _)| why == "full") {
                Some(full) => full.1 += written.notes_full,
                None => report.skipped_notes.push(("full".into(), written.notes_full)),
            }
        }
        bots.extend(data.bots.iter().map(|b| b.id.clone()));
    }
    // After every person's bots, which the tasks and apps point at.
    for (person, _) in &people {
        let tasks: Vec<&board::ImportTask> = board.tasks.iter().filter(|(w, _)| *w == person.leaf).map(|(_, t)| t).collect();
        let apps: Vec<&board::ImportApp> = board.apps.iter().filter(|(w, _)| *w == person.leaf).map(|(_, a)| a).collect();
        let written = board::write(app, &person.id, &tasks, &apps).await?;
        report.tasks += written.tasks;
        report.task_comments += written.comments;
        report.apps += written.apps;
        let tables: Vec<&panels::ImportTable> = panels.tables.iter().filter(|(w, _)| *w == person.leaf).map(|(_, t)| t).collect();
        let dashboards: Vec<&panels::ImportDashboard> = panels.dashboards.iter().filter(|(w, _)| *w == person.leaf).map(|(_, d)| d).collect();
        let written = panels::write(app, &person.id, &tables, &dashboards).await?;
        report.tables += written.tables;
        report.table_rows += written.rows;
        report.dashboards += written.dashboards;
        report.tiles += written.tiles;
    }
    let data_dir = app.config.data_dir.clone();
    let (files, skills) = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        Ok((copy_workspaces(&unpacked, &bots, &data_dir)?, write_skills(&skills, &data_dir)?))
    })
    .await??;
    report.files = files;
    report.skills = skills;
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
    fn only_schedules_that_run_as_they_did_come_over() {
        let s = |v: Value| schedule(Some(&v));
        assert_eq!(s(serde_json::json!({ "type": "daily", "time": "09:00" })), Schedule::Daily { time: "09:00".into() });
        assert_eq!(
            s(serde_json::json!({ "type": "weekly", "days": [1, 3], "time": "08:30" })),
            Schedule::Weekly { days: vec![1, 3], time: "08:30".into() }
        );
        assert_eq!(s(serde_json::json!({ "type": "weekly", "days": [5], "time": "10:00", "weeks": 2, "anchor": "2026-11-06" })), Schedule::Unknown);
        assert_eq!(s(serde_json::json!({ "type": "interval", "minutes": 30 })), Schedule::Interval { minutes: 30 });
        assert_eq!(s(serde_json::json!({ "type": "interval", "minutes": 30, "from": "09:00", "to": "17:00" })), Schedule::Unknown);
        assert_eq!(s(serde_json::json!({ "type": "once", "date": "2026-12-24", "time": "09:00" })), Schedule::Unknown);
        assert_eq!(s(serde_json::json!({ "type": "unscheduled" })), Schedule::Unknown);
        assert_eq!(s(serde_json::json!({ "type": "daily", "time": "25:00" })), Schedule::Unknown);
    }

    #[test]
    fn a_routines_inputs_fill_its_instruction() {
        let inputs = serde_json::json!({ "konu": "İzmir", "x": "1" });
        assert_eq!(fill_inputs("{{konu}} ve {{ x }}, {{yok}} {{", Some(&inputs)), "İzmir ve 1, {{yok}} {{");
        assert_eq!(fill_inputs("sade", None), "sade");
    }

    #[test]
    fn emojis_and_object_faces_carry_over_but_pictures_do_not() {
        assert_eq!(avatar(Some("🦉".into())), Some("🦉".into()));
        assert_eq!(avatar(Some("object:circle".into())), Some("object:circle".into()));
        assert_eq!(avatar(Some("object:watering-can".into())), Some("object:watering-can".into()));
        assert_eq!(avatar(Some("data:image/png;base64,AAAA".into())), None);
    }
}
