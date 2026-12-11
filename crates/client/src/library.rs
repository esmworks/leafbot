//! A bot's library: the files and pages of this person's chats with it.

use crate::Api;

impl Api {
    /// The files and pages of this person's chats with the bot, newest first.
    pub async fn library(&self, bot: &str) -> anyhow::Result<protocol::Library> {
        self.call(self.http.get(self.url(&format!("/api/bots/{bot}/library")))).await
    }

    /// One change to this person's folders of the bot's library; the answer is the library again.
    pub async fn library_folders(&self, bot: &str, change: &protocol::LibraryFolderChange) -> anyhow::Result<protocol::Library> {
        self.call(self.http.post(self.url(&format!("/api/bots/{bot}/library/folders"))).json(change)).await
    }

    /// A file of the bot's folder that its library lists, by its path there.
    pub async fn library_file(&self, bot: &str, path: &str) -> anyhow::Result<Vec<u8>> {
        // Written out byte by byte so a name's spaces, `&` or `#` stay in the path.
        let path: String =
            path.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~/".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
        let res = self.checked(self.http.get(self.url(&format!("/api/bots/{bot}/library/file?path={path}")))).await?;
        Ok(res.bytes().await?.to_vec())
    }
}
