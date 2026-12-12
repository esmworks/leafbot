//! Messages that tell what happened in a chat rather than say something: a routine's run starting, a routine made or
//! changed, a message between two bots. Clients draw them as lines between the messages; their words stand in for a
//! client that does not know the event.

use super::*;

impl Hub {
    /// A line from the server in `chat` that tells of `event`.
    pub async fn add_mark(&self, chat: &str, text: &str, event: protocol::ChatEvent) -> anyhow::Result<ChatMessage> {
        let mut inner = self.inner.lock().await;
        let mut message = ChatMessage {
            id: new_id(),
            chat: chat.into(),
            author: Author::System,
            parts: vec![Part::Text { text: text.into() }],
            created_at: now_ms(),
            turn: None,
            client_nonce: None,
            status: MessageStatus::Done,
            error: None,
            reaction: None,
            reply_to: None,
            event: Some(event),
        };
        self.commit_message(&mut inner, &mut message).await?;
        Ok(message)
    }

    /// A routine run's instructions in `chat`, as the person's message, since the person set the routine up; `event`
    /// lets a client show it as the run starting. Saved once for a `nonce`, like a message a client sends twice.
    pub async fn add_run_prompt(
        &self,
        chat: &str,
        person: &Person,
        nonce: &str,
        text: &str,
        event: protocol::ChatEvent,
    ) -> anyhow::Result<ChatMessage> {
        let mut inner = self.inner.lock().await;
        let existing: Option<String> = sqlx::query_scalar("SELECT id FROM messages WHERE chat = ? AND client_nonce = ?")
            .bind(chat)
            .bind(nonce)
            .fetch_optional(&mut inner.conn)
            .await?;
        if let Some(id) = existing {
            return load_message(&mut inner.conn, &id).await;
        }
        let mut message = ChatMessage {
            id: new_id(),
            chat: chat.into(),
            author: Author::Person { id: person.id.clone(), name: person.name.clone() },
            parts: (!text.is_empty()).then(|| Part::Text { text: text.into() }).into_iter().collect(),
            created_at: now_ms(),
            turn: None,
            client_nonce: Some(nonce.into()),
            status: MessageStatus::Done,
            error: None,
            reaction: None,
            reply_to: None,
            event: Some(event),
        };
        self.commit_message(&mut inner, &mut message).await?;
        Ok(message)
    }
}

impl Hub {
    /// The lines that `from` wrote to `to` in `exchange`, the chat in which the two talk: in the chat `from` wrote from,
    /// and in `to`'s main chat with `owner`, so each bot's chat shows the message came or went. Lines that cannot be
    /// written are only logged: the message itself is sent.
    pub async fn mark_bot_message(&self, owner: &str, asking: &str, from: &protocol::Bot, to: &protocol::Bot, exchange: &str) {
        let sent = protocol::ChatEvent::BotMessage { bot: to.id.clone(), chat: exchange.into(), sent: true };
        if let Err(e) = self.add_mark(asking, &format!("Message sent to {}", to.name), sent).await {
            tracing::warn!(chat = asking, "cannot show a message to a bot: {e:#}");
        }
        let main = match self.main_chat(owner, &to.id).await {
            Ok(main) => main,
            Err(e) => return tracing::warn!(bot = to.id, "cannot find a bot's main chat: {e:#}"),
        };
        if let Some(main) = main.filter(|m| m != asking) {
            let came = protocol::ChatEvent::BotMessage { bot: from.id.clone(), chat: exchange.into(), sent: false };
            if let Err(e) = self.add_mark(&main, &format!("Message from {}", from.name), came).await {
                tracing::warn!(chat = main, "cannot show a message from a bot: {e:#}");
            }
        }
    }

    /// The line in `asking` that `bot` answered there, in `exchange`; the answer itself is read in `exchange`.
    pub async fn mark_bot_answer(&self, asking: &str, bot: &protocol::Bot, exchange: &str) -> anyhow::Result<ChatMessage> {
        let event = protocol::ChatEvent::BotMessage { bot: bot.id.clone(), chat: exchange.into(), sent: false };
        self.add_mark(asking, &format!("Answer from {}", bot.name), event).await
    }
}
