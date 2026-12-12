//! A running turn that starts over: its first attempt failed before it did anything, and the same prompt runs again
//! (on another account, or another model) as the same turn, so the chat shows one answer.

use super::*;

impl Hub {
    /// Forgets what the chat's running turn has written so far (a few words of an answer cut off by a limit) and
    /// tells the clients, so the rerun does not leave two beginnings in the chat. Does nothing without a running turn.
    pub async fn reset_turn(&self, chat: &str) -> anyhow::Result<()> {
        let mut inner = self.inner.lock().await;
        let Inner { conn, live, .. } = &mut *inner;
        let Some(l) = live.get_mut(chat) else { return Ok(()) };
        if l.parts.is_empty() {
            return Ok(());
        }
        l.parts.clear();
        save_parts(conn, l).await?;
        let _ = self.tx.send(Arc::new(ServerMsg::TurnSnapshot { chat: chat.into(), turn: l.turn.clone(), bot: l.bot.id.clone(), parts: vec![] }));
        Ok(())
    }
}
