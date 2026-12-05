//! Görevler: the person's board in five columns. A card dragged to another column changes its status; a card
//! pressed opens beside the board, where its words, status, priority and bot change and comments are written. A
//! task given to a bot starts the bot; its reply comes back as a comment.

use protocol::{EditTask, NewTask, Task, TaskPriority, TaskStatus};
use rune::tok::type_;
use rune::{DragPayload, El, ScrollSpec, TextEdit, TextStyle, Tx, col, el, row, spacer, text};
use rune_kit::{Select, SelectAppearance};
use session_view::dock::{Variant, button};
use session_view::palette::Pal;

use crate::botpage::{input, labelled, round};
use crate::panels::Loaded;
use crate::text::{plural, t};
use crate::ui::{self, Ask, YesFor};
use crate::{Host, shell};

/// The columns, left to right; a task dropped as won't do shows under done.
fn column_list() -> [(TaskStatus, &'static str); 5] {
    [
        (TaskStatus::Todo, t!("board_status_todo")),
        (TaskStatus::InProgress, t!("board_status_in_progress")),
        (TaskStatus::InReview, t!("board_status_in_review")),
        (TaskStatus::Blocked, t!("board_status_blocked")),
        (TaskStatus::Done, t!("board_status_done")),
    ]
}

fn status_list() -> [(TaskStatus, &'static str); 6] {
    [
        (TaskStatus::Todo, t!("board_status_todo")),
        (TaskStatus::InProgress, t!("board_status_in_progress")),
        (TaskStatus::InReview, t!("board_status_in_review")),
        (TaskStatus::Blocked, t!("board_status_blocked")),
        (TaskStatus::Done, t!("board_status_done")),
        (TaskStatus::WontDo, t!("board_status_wont_do")),
    ]
}

fn priority_list() -> [(TaskPriority, &'static str); 4] {
    [
        (TaskPriority::Low, t!("board_priority_low")),
        (TaskPriority::Normal, t!("board_priority_normal")),
        (TaskPriority::High, t!("board_priority_high")),
        (TaskPriority::Urgent, t!("board_priority_urgent")),
    ]
}

fn no_bot() -> &'static str {
    t!("board_no_bot")
}

/// A card being dragged to another column.
struct DraggedTask(String);

#[derive(Default)]
pub struct Board {
    /// Whether the board was read since the page opened.
    pub read: bool,
    /// The task open beside the board.
    pub open: Option<String>,
    /// A new task is being written beside the board.
    pub new: bool,
    pub title: TextEdit,
    pub description: TextEdit,
    pub comment: TextEdit,
    /// For a new task, until it is made.
    pub priority: TaskPriority,
    pub bot: Option<String>,
    /// Which menu is open: status, priority or bot.
    pub menu: Option<&'static str>,
    pub busy: bool,
    pub dragging: Option<String>,
    pub drop_on: Option<TaskStatus>,
}

fn status_name(s: TaskStatus) -> &'static str {
    status_list().iter().find(|(x, _)| *x == s).map_or(t!("board_status_unknown"), |(_, n)| *n)
}

fn priority_name(p: TaskPriority) -> &'static str {
    priority_list().iter().find(|(x, _)| *x == p).map_or(t!("board_priority_normal"), |(_, n)| *n)
}

/// The column a task stands in.
fn column_of(s: TaskStatus) -> TaskStatus {
    if s == TaskStatus::WontDo { TaskStatus::Done } else { s }
}

impl Host {
    pub(crate) fn ask_tasks(&self) {
        let api = self.api.clone();
        self.job(async move { Ok(Loaded::Tasks(api.tasks().await?.tasks)) });
    }

    pub(crate) fn tasks_loaded(&mut self, tasks: Vec<Task>) {
        self.store.set_tasks(tasks);
        self.board.read = true;
    }

    fn task(&self, id: &str) -> Option<&Task> {
        self.store.tasks().iter().find(|t| t.id == id)
    }

    fn open_task(&mut self, id: &str) {
        let Some(t) = self.task(id) else { return };
        let (title, description) = (TextEdit::new(&t.title), TextEdit::new(&t.description));
        let b = &mut self.board;
        b.open = Some(id.to_owned());
        b.new = false;
        b.title = title;
        b.description = description;
        b.comment = TextEdit::new("");
        b.menu = None;
    }

    fn new_task_form(&mut self) {
        let b = &mut self.board;
        b.open = None;
        b.new = true;
        b.title = TextEdit::new("");
        b.description = TextEdit::new("");
        b.comment = TextEdit::new("");
        b.priority = TaskPriority::Normal;
        b.bot = None;
        b.menu = None;
    }

    fn close_task(&mut self) {
        self.board.open = None;
        self.board.new = false;
        self.board.menu = None;
    }

    /// Takes a task as the server gave it back.
    pub(crate) fn task_saved(&mut self, task: Task) {
        self.board.busy = false;
        let made = self.board.new;
        let id = task.id.clone();
        self.store.apply(protocol::ServerMsg::Task { rev: 0, person: String::new(), task: Box::new(task) });
        if made {
            self.open_task(&id);
        } else if self.board.open.as_deref() == Some(id.as_str()) {
            self.board.comment = TextEdit::new("");
        }
    }

    pub(crate) fn task_gone(&mut self, id: String) {
        self.board.busy = false;
        if self.board.open.as_deref() == Some(id.as_str()) {
            self.close_task();
        }
        self.store.apply(protocol::ServerMsg::TaskDeleted { rev: 0, person: String::new(), id });
        self.say(t!("board_deleted"), None);
    }

    fn edit_task(&mut self, id: &str, change: EditTask) {
        let (api, id) = (self.api.clone(), id.to_owned());
        self.act(async move { Ok(Loaded::TaskSaved(api.edit_task(&id, &change).await?)) });
    }

    fn create_task(&mut self) {
        let b = &self.board;
        let title = b.title.text.trim().to_owned();
        if title.is_empty() {
            self.say(t!("board_need_title"), None);
            return;
        }
        let new = NewTask {
            title,
            description: b.description.text.trim().to_owned(),
            priority: Some(b.priority),
            bot: b.bot.clone(),
            labels: vec![],
        };
        self.board.busy = true;
        let api = self.api.clone();
        self.act(async move { Ok(Loaded::TaskSaved(api.new_task(&new).await?)) });
    }

    fn save_words(&mut self, id: &str) {
        let Some(t) = self.task(id) else { return };
        let (title, description) = (self.board.title.text.trim().to_owned(), self.board.description.text.trim().to_owned());
        if title.is_empty() {
            self.say(t!("board_need_title"), None);
            return;
        }
        let change = EditTask {
            title: (title != t.title).then_some(title),
            description: (description != t.description).then_some(description),
            ..Default::default()
        };
        self.edit_task(id, change);
    }

    fn send_comment(&mut self, id: &str) {
        let words = self.board.comment.text.trim().to_owned();
        if words.is_empty() {
            return;
        }
        self.board.busy = true;
        let (api, id) = (self.api.clone(), id.to_owned());
        self.act(async move { Ok(Loaded::TaskSaved(api.comment_task(&id, &words).await?)) });
    }

    fn move_task(&mut self, id: &str, to: TaskStatus) {
        let Some(t) = self.task(id) else { return };
        if column_of(t.status) == to {
            return;
        }
        self.edit_task(id, EditTask { status: Some(to), ..Default::default() });
    }

    fn delete_task(&mut self, id: &str) {
        let Some(t) = self.task(id) else { return };
        let words = match t.chat {
            Some(_) => t!("board_delete_with_chat", number = t.number, title = t.title),
            None => t!("board_delete_plain", number = t.number, title = t.title),
        };
        self.asking = Some(Ask::Yes { title: t!("board_delete_title").into(), words, yes: t!("board_delete"), then: YesFor::DeleteTask(t.id.clone()) });
    }

    pub(crate) fn task_deleted(&self, id: String) {
        let api = self.api.clone();
        self.act(async move {
            api.delete_task(&id).await?;
            Ok(Loaded::TaskGone(id))
        });
    }
}

pub fn view(s: &Host, p: &Pal, header: El) -> El {
    let header = header.child(
        button(p, "task-new", t!("board_new"), Variant::Submit, None, true).on_press(|s: &mut Host| s.new_task_form()),
    );
    let body = if !s.board.read {
        el().key("board-reading").px(24.0).py(24.0).child(crate::panels::faint(p, t!("board_reading")))
    } else {
        let mut columns = row().key("board-columns").grow(1.0).min_w(0.0).h_full().gap(12.0).px(16.0).py(16.0);
        for (status, name) in column_list() {
            columns = columns.child(column(s, p, status, name));
        }
        columns
    };
    let mut stage = row().key("board-stage").w_full().grow(1.0).min_h(0.0).child(body);
    if s.board.new || s.board.open.as_deref().is_some_and(|id| s.task(id).is_some()) {
        stage = stage.child(side(s, p));
    }
    col().key("stage").grow(1.0).min_w(0.0).h_full().fill(p.bg_base).child(header).child(stage)
}

fn column(s: &Host, p: &Pal, status: TaskStatus, name: &str) -> El {
    let mut tasks: Vec<&Task> = s.store.tasks().iter().filter(|t| column_of(t.status) == status).collect();
    tasks.sort_by(|a, b| a.position.total_cmp(&b.position).then(b.number.cmp(&a.number)));
    let target = s.board.dragging.is_some() && s.board.drop_on == Some(status);
    let mut list = col().key(format!("column-{}-cards", status.as_str())).w_full().gap(8.0);
    if tasks.is_empty() {
        list = list.child(el().key("column-empty").py(8.0).child(text(t!("board_empty")).font(type_::LABEL).color(p.faint)));
    }
    for t in &tasks {
        list = list.child(card(s, p, t));
    }
    let head = row()
        .key("column-head")
        .w_full()
        .gap(6.0)
        .px(4.0)
        .center_y()
        .child(text(name.to_owned()).font(TextStyle::new(13.0, 600.0)).color(p.text))
        .child(text(tasks.len().to_string()).font(type_::LABEL).color(p.faint));
    let boxed = col()
        .key(format!("column-{}", status.as_str()))
        .w(0.0)
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .gap(8.0)
        .px(8.0).py(8.0)
        .radius(14.0)
        .fill(if target { p.row_active } else { shell::soft(p) })
        .child(head)
        .child(col().key("column-scroll").w_full().grow(1.0).min_h(0.0).scroll(ScrollSpec { stick_bottom: false }).child(list));
    boxed
        .accepts_payload(|_: &Host, d: &DragPayload| d.downcast_ref::<DraggedTask>().is_some())
        .on_payload_hover(move |s: &mut Host, h: &rune::PayloadHover, _: &mut Tx| {
            s.board.drop_on = if h.left() { None } else { Some(status) };
        })
        .on_payload_drop(move |s: &mut Host, d: &DragPayload, _: rune::PointerEvent, _: &mut Tx| {
            if let Some(d) = d.downcast_ref::<DraggedTask>() {
                s.move_task(&d.0.clone(), status);
            }
            s.board.drop_on = None;
        })
}

/// Whether the task's bot is at work on it now.
fn working(s: &Host, t: &Task) -> bool {
    t.status == TaskStatus::InProgress
        && t.chat.as_deref().is_some_and(|c| s.store.chats().iter().any(|x| x.id == c && x.running_turn.is_some()))
}

fn priority_color(p: &Pal, priority: TaskPriority) -> rune::Color {
    match priority {
        TaskPriority::Urgent => shell::hex("#ef4444"),
        TaskPriority::High => shell::hex("#f59e0b"),
        _ => p.muted,
    }
}

fn card(s: &Host, p: &Pal, t: &Task) -> El {
    let open = s.board.open.as_deref() == Some(t.id.as_str());
    let bot = t.bot.as_deref().and_then(|b| s.store.bots().iter().find(|x| x.id == b));
    let mut foot = row().key("card-foot").w_full().gap(6.0).center_y().flex_wrap().child(text(format!("#{}", t.number)).font(type_::LABEL).color(p.faint));
    if matches!(t.priority, TaskPriority::High | TaskPriority::Urgent) {
        foot = foot.child(text(priority_name(t.priority)).font(type_::LABEL).color(priority_color(p, t.priority)));
    }
    if t.status == TaskStatus::WontDo {
        foot = foot.child(text(t!("board_status_wont_do")).font(type_::LABEL).color(p.faint));
    }
    if working(s, t) {
        foot = foot.child(text(t!("board_working")).font(type_::LABEL).color(p.muted));
    }
    foot = foot.child(spacer());
    if !t.comments.is_empty() {
        foot = foot.child(text(plural!("board_comments", t.comments.len())).font(type_::LABEL).color(p.faint));
    }
    if let Some(bot) = bot {
        foot = foot.child(shell::avatar(bot, 20.0));
    }
    let id = t.id.clone();
    let (drag, start) = (t.id.clone(), t.id.clone());
    col()
        .key(format!("task-{}", t.id))
        .role("button")
        .label(format!("#{} {}", t.number, t.title))
        .w_full()
        .gap(8.0)
        .px(12.0)
        .py(10.0)
        .radius(12.0)
        .fill(p.bg_base)
        .border(1.0, if open { p.border } else { p.border_muted })
        .hover(p.layer2)
        .opacity(if s.board.dragging.as_deref() == Some(t.id.as_str()) { 0.4 } else { 1.0 })
        .child(text(t.title.clone()).font(TextStyle::new(14.0, 500.0)).color(p.text).wrap())
        .child(foot)
        .on_press(move |s: &mut Host| s.open_task(&id))
        .on_drag_payload(move |_: &Host| Some(DragPayload::new(DraggedTask(drag.clone()))))
        .on_payload_drag_start(move |s: &mut Host, _: &DragPayload, _: &mut Tx| s.board.dragging = Some(start.clone()))
        .on_payload_drag_end(|s: &mut Host, _: rune::PayloadDragOutcome, _: &mut Tx| {
            s.board.dragging = None;
            s.board.drop_on = None;
        })
}

/// A menu of the side panel.
fn menu(p: &Pal, key: &'static str, label: &str, options: &[&str], current: &str, s: &Host, choose: impl Fn(&mut Host, &str) + Clone + 'static) -> El {
    let select = Select::new(format!("task-{key}"), options)
        .label(label.to_owned())
        .current(Some(current))
        .appearance(SelectAppearance::Field)
        .width(170.0)
        .menu_width(200.0)
        .open(s.board.menu == Some(key))
        .on_toggle(move |s: &mut Host| s.board.menu = if s.board.menu == Some(key) { None } else { Some(key) })
        .on_close(|s: &mut Host| s.board.menu = None)
        .on_choose(move |s: &mut Host, chosen: &str, _: &mut Tx| {
            s.board.menu = None;
            choose(s, chosen);
        });
    let mut trigger = None;
    ui::mount(p, |k, layer| trigger = Some(select.build(k, layer)));
    labelled(p, &format!("task-{key}-field"), label, None).w(170.0).children(trigger)
}

fn bot_names(s: &Host, keep: Option<&str>) -> Vec<(Option<String>, String)> {
    let me = s.me.as_ref().map(|m| m.id.clone());
    let mut out = vec![(None, no_bot().to_owned())];
    for b in s.store.bots() {
        let usable = b.archived != Some(true) && (b.owner == me || b.owner.is_none() || Some(b.id.as_str()) == keep);
        if usable || Some(b.id.as_str()) == keep {
            out.push((Some(b.id.clone()), b.name.clone()));
        }
    }
    out
}

fn side(s: &Host, p: &Pal) -> El {
    let b = &s.board;
    let task = b.open.as_deref().and_then(|id| s.task(id));
    let heading = task.map_or_else(|| t!("board_new").to_owned(), |t| format!("#{}", t.number));
    let head = row()
        .key("task-side-head")
        .w_full()
        .gap(8.0)
        .center_y()
        .child(text(heading).font(TextStyle::new(15.0, 600.0)).color(p.text).grow(1.0))
        .child(round(p, "task-close", &shell::X, t!("board_close")).on_press(|s: &mut Host| s.close_task()));
    let mut c = col().key("task-side-body").w_full().gap(16.0).px(20.0).py(20.0).child(head);
    c = c
        .child(labelled(p, "task-title", t!("board_title"), None).child(input(p, "task-title", t!("board_title"), t!("board_title_example"), &b.title, false, |s| &mut s.board.title)))
        .child(labelled(p, "task-description", t!("board_description"), None).child(input(
            p,
            "task-description",
            t!("board_description"),
            t!("board_description_example"),
            &b.description,
            true,
            |s| &mut s.board.description,
        )));
    let bots = bot_names(s, task.and_then(|t| t.bot.as_deref()));
    let names: Vec<&str> = bots.iter().map(|(_, n)| n.as_str()).collect();
    let pick_bot = {
        let bots = bots.clone();
        move |chosen: &str| bots.iter().find(|(_, n)| n == chosen).and_then(|(id, _)| id.clone())
    };
    let priorities: Vec<&str> = priority_list().iter().map(|(_, n)| *n).collect();
    match task {
        None => {
            let current_bot = bots.iter().find(|(id, _)| *id == b.bot).map_or(no_bot(), |(_, n)| n.as_str());
            let pick = pick_bot.clone();
            c = c
                .child(
                    row()
                        .key("task-menus")
                        .w_full()
                        .gap(12.0)
                        .flex_wrap()
                        .child(menu(p, "priority", t!("board_priority"), &priorities, priority_name(b.priority), s, |s: &mut Host, chosen: &str| {
                            s.board.priority = priority_list().iter().find(|(_, n)| *n == chosen).map_or(TaskPriority::Normal, |(x, _)| *x);
                        }))
                        .child(menu(p, "bot", t!("board_bot"), &names, current_bot, s, move |s: &mut Host, chosen: &str| s.board.bot = pick(chosen))),
                )
                .child(crate::panels::faint(p, t!("board_give_hint")))
                .child(
                    row().key("task-make-row").w_full().child(spacer()).child(
                        button(p, "task-make", if b.busy { t!("board_creating") } else { t!("board_create") }, Variant::Submit, None, !b.busy)
                            .on_press(|s: &mut Host| s.create_task()),
                    ),
                );
        }
        Some(t) => {
            let changed = b.title.text.trim() != t.title || b.description.text.trim() != t.description;
            let id = t.id.clone();
            c = c.child(
                row().key("task-save-row").w_full().child(spacer()).child(
                    button(p, "task-save", t!("board_save"), Variant::Neutral, None, changed).on_press(move |s: &mut Host| s.save_words(&id)),
                ),
            );
            let statuses: Vec<&str> = status_list().iter().map(|(_, n)| *n).collect();
            let current_bot = bots.iter().find(|(id, _)| *id == t.bot).map_or(no_bot(), |(_, n)| n.as_str());
            let (i1, i2, i3) = (t.id.clone(), t.id.clone(), t.id.clone());
            let pick = pick_bot.clone();
            c = c.child(
                row()
                    .key("task-menus")
                    .w_full()
                    .gap(12.0)
                    .flex_wrap()
                    .child(menu(p, "status", t!("board_status"), &statuses, status_name(t.status), s, move |s: &mut Host, chosen: &str| {
                        let list = status_list();
                        if let Some((x, _)) = list.iter().find(|(_, n)| *n == chosen) {
                            s.edit_task(&i1, EditTask { status: Some(*x), ..Default::default() });
                        }
                    }))
                    .child(menu(p, "priority", t!("board_priority"), &priorities, priority_name(t.priority), s, move |s: &mut Host, chosen: &str| {
                        let list = priority_list();
                        if let Some((x, _)) = list.iter().find(|(_, n)| *n == chosen) {
                            s.edit_task(&i2, EditTask { priority: Some(*x), ..Default::default() });
                        }
                    }))
                    .child(menu(p, "bot", t!("board_bot"), &names, current_bot, s, move |s: &mut Host, chosen: &str| {
                        let bot = pick(chosen).unwrap_or_default();
                        s.edit_task(&i3, EditTask { bot: Some(bot), ..Default::default() });
                    })),
            );
            if let Some(chat) = t.chat.clone() {
                let words = if working(s, t) { t!("board_bot_working_open") } else { t!("board_open_chat_long") };
                c = c.child(
                    row()
                        .key("task-chat")
                        .role("button")
                        .label(t!("board_open_chat"))
                        .h(32.0)
                        .px(10.0)
                        .radius(8.0)
                        .center_y()
                        .border(1.0, p.border_muted)
                        .hover(shell::soft(p))
                        .child(text(words).font(type_::LABEL).color(p.text))
                        .on_press(move |s: &mut Host| s.select(&chat)),
                );
            }
            c = c.child(comments(s, p, t));
            let (send, gone) = (t.id.clone(), t.id.clone());
            c = c
                .child(input(p, "task-comment", t!("board_comment"), t!("board_write_comment"), &b.comment, true, |s| &mut s.board.comment))
                .child(
                    row()
                        .key("task-comment-row")
                        .w_full()
                        .gap(8.0)
                        .center_y()
                        .child(
                            row()
                                .key("task-delete")
                                .role("button")
                                .label(t!("board_delete_title"))
                                .h(32.0)
                                .px(10.0)
                                .radius(8.0)
                                .center_y()
                                .hover(shell::soft(p))
                                .child(text(t!("board_delete_title")).font(type_::LABEL).color(shell::hex("#ef4444")))
                                .on_press(move |s: &mut Host| s.delete_task(&gone)),
                        )
                        .child(spacer())
                        .child(
                            button(p, "task-send", t!("board_write_comment"), Variant::Neutral, None, !b.busy && !b.comment.text.trim().is_empty())
                                .on_press(move |s: &mut Host| s.send_comment(&send)),
                        ),
                );
        }
    }
    col().key("task-side")
        .w(360.0)
        .h_full()
        .border_sides([1.0, 0.0, 0.0, 0.0], p.border_muted)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(c)
}

fn comments(s: &Host, p: &Pal, t: &Task) -> El {
    let mut c = col().key("task-comments").w_full().gap(12.0).child(text(t!("board_comments_title")).font(TextStyle::new(13.0, 600.0)).color(p.text));
    if t.comments.is_empty() {
        c = c.child(crate::panels::faint(p, t!("board_no_comments")));
    }
    for m in &t.comments {
        let bot = m.bot.as_deref().and_then(|b| s.store.bots().iter().find(|x| x.id == b));
        let who = match (&m.bot, bot) {
            (None, _) => t!("board_you").to_owned(),
            (Some(_), Some(b)) => b.name.clone(),
            (Some(_), None) => t!("board_deleted_bot").to_owned(),
        };
        let at = rune::LocalTime::at(m.created_at);
        c = c.child(
            col()
                .key(format!("comment-{}", m.id))
                .w_full()
                .gap(4.0)
                .child(
                    row()
                        .key("comment-head")
                        .gap(6.0)
                        .center_y()
                        .children(bot.map(|b| shell::avatar(b, 18.0)))
                        .child(text(who).font(TextStyle::new(13.0, 600.0)).color(p.text))
                        .child(text(format!("{:02}.{:02} {:02}:{:02}", at.day, at.month, at.hour, at.minute)).font(type_::LABEL).color(p.faint)),
                )
                .child(text(m.text.clone()).color(p.text).wrap()),
        );
    }
    c
}
