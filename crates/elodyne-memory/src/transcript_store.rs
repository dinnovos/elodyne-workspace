// TranscriptStore — Elodyne's own copy of what was said in a Claude Code conversation.
//
// Claude Code keeps a conversation in a file that can be huge, that it may delete after a while
// and whose contents it forgets when it compacts. This store keeps what a person reads back: what
// they wrote, what Claude answered, a mark where Claude compacted, and a one-line note of each
// action Claude took (its name and the file, never the content or the command). Never the output
// of a tool.
//
// A message's record id is `[project_id, session_id, seq]`, `seq` being its place in the
// conversation, so writing the same message again changes nothing and a copy that stopped half
// way is finished by running it again. The state of a copy (how far into the file it has read)
// is kept next to it. Only one writer per conversation at a time: the caller serializes them.

use serde::{Deserialize, Serialize};
use surrealdb::sql::Datetime as SurrealDatetime;

use crate::error::MemoryError;
use crate::surreal_db::SurrealDb;

/// Rows written per query.
const WRITE_CHUNK: usize = 250;
/// Most messages a page or a search returns.
pub const MAX_TRANSCRIPT_PAGE: usize = 100;
/// Longest text of one message.
pub const MAX_TRANSCRIPT_TEXT_CHARS: usize = 20_000;
/// Rows of one conversation read at a time when searching it.
const SEARCH_SCAN_ROWS: u64 = 500;
/// Longest search text.
pub const MAX_TRANSCRIPT_QUERY_CHARS: usize = 200;

pub const KIND_MESSAGE: &str = "message";
pub const KIND_ACTION: &str = "action";
pub const KIND_COMPACT: &str = "compact";
const KINDS: [&str; 3] = [KIND_MESSAGE, KIND_ACTION, KIND_COMPACT];
const ROLES: [&str; 2] = ["user", "assistant"];

/// A letter in lower case and without its accent, so a search for «linea» finds «Línea».
pub fn fold_char(c: char) -> char {
    let c = c.to_lowercase().next().unwrap_or(c);
    match c {
        'á' | 'à' | 'ä' | 'â' => 'a',
        'é' | 'è' | 'ë' | 'ê' => 'e',
        'í' | 'ì' | 'ï' | 'î' => 'i',
        'ó' | 'ò' | 'ö' | 'ô' => 'o',
        'ú' | 'ù' | 'ü' | 'û' => 'u',
        'ñ' => 'n',
        other => other,
    }
}

/// How many times `word` (already folded) is in `text` (already folded).
fn count_in(text: &[char], word: &[char]) -> usize {
    if word.is_empty() || word.len() > text.len() {
        return 0;
    }
    text.windows(word.len()).filter(|w| *w == word).count()
}

fn storage(context: &str, e: impl std::fmt::Display) -> MemoryError {
    MemoryError::Storage(format!("{context}: {e}"))
}

/// A message with the place it takes, as it is sent to the database.
#[derive(Serialize)]
struct Placed<'a> {
    seq: u64,
    #[serde(flatten)]
    message: &'a NewTranscriptMessage,
}

/// One message to copy.
#[derive(Debug, Clone, Serialize)]
pub struct NewTranscriptMessage {
    /// The id the conversation file gave it (its record's `uuid`).
    pub uid:  String,
    /// `user` or `assistant`.
    pub role: String,
    /// `message`, `action` or `compact`.
    pub kind: String,
    pub text: String,
    /// RFC 3339.
    pub at:   Option<String>,
    /// The text was longer than what is kept.
    pub cut:  bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct TranscriptMessage {
    pub seq:  u64,
    pub uid:  String,
    pub role: String,
    pub kind: String,
    pub text: String,
    pub at:   Option<String>,
    pub cut:  bool,
}

#[derive(Debug, Deserialize)]
struct MessageRow {
    seq:  u64,
    uid:  String,
    role: String,
    kind: String,
    text: String,
    #[serde(default)]
    at:   Option<SurrealDatetime>,
    #[serde(default)]
    cut:  bool,
}

impl From<MessageRow> for TranscriptMessage {
    fn from(r: MessageRow) -> Self {
        Self { seq: r.seq, uid: r.uid, role: r.role, kind: r.kind, text: r.text, at: r.at.map(|d| d.0.to_rfc3339()), cut: r.cut }
    }
}

/// How far the copy of one conversation has got.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct CopyState {
    /// Bytes of the file already read (always the end of a whole line).
    pub offset:    u64,
    /// The place the next message takes; also how many messages are kept.
    pub next_seq:  u64,
    /// The file's size when it was last read.
    pub file_size: u64,
}

#[derive(Debug)]
pub struct TranscriptStore {
    db: SurrealDb,
}

impl TranscriptStore {
    pub fn new(db: SurrealDb) -> Self {
        Self { db }
    }

    pub async fn state(&self, user_id: &str, project_id: &str, session_id: &str) -> Result<Option<CopyState>, MemoryError> {
        let mut res = self.db
            .query("SELECT offset, next_seq, file_size FROM type::thing('transcript_state', [$pid, $sid]) WHERE user_id = $uid")
            .bind(("pid", project_id.to_string()))
            .bind(("sid", session_id.to_string()))
            .bind(("uid", user_id.to_string()))
            .await
            .map_err(|e| storage("read copy state", e))?;
        let rows: Vec<CopyState> = res.take(0).map_err(|e| storage("read copy state", e))?;
        Ok(rows.into_iter().next())
    }

    /// Notes that the file was read up to `offset` (and is `file_size` long) without anything new
    /// to keep, e.g. a file that only grew with tool output.
    pub async fn mark_read(&self, user_id: &str, project_id: &str, session_id: &str, offset: u64, file_size: u64) -> Result<(), MemoryError> {
        self.append(user_id, project_id, session_id, &[], offset, file_size).await
    }

    /// Keeps `messages` after the ones already kept and records that the file was read up to
    /// `offset`. The state is written last: if this stops half way, the same messages take the
    /// same places when it runs again.
    pub async fn append(
        &self,
        user_id:    &str,
        project_id: &str,
        session_id: &str,
        messages:   &[NewTranscriptMessage],
        offset:     u64,
        file_size:  u64,
    ) -> Result<(), MemoryError> {
        for m in messages {
            if !KINDS.contains(&m.kind.as_str()) || !ROLES.contains(&m.role.as_str()) {
                return Err(MemoryError::Invalid(format!("unknown message kind or role: {} / {}", m.kind, m.role)));
            }
            if m.text.chars().count() > MAX_TRANSCRIPT_TEXT_CHARS {
                return Err(MemoryError::Invalid("a message is too long to keep".into()));
            }
        }
        let first = self.state(user_id, project_id, session_id).await?.map_or(0, |s| s.next_seq);
        for (n, chunk) in messages.chunks(WRITE_CHUNK).enumerate() {
            let start = first + (n * WRITE_CHUNK) as u64;
            let placed: Vec<Placed<'_>> = chunk.iter().enumerate().map(|(i, message)| Placed { seq: start + i as u64, message }).collect();
            let rows = serde_json::to_value(placed).map_err(|e| storage("serialize transcript", e))?;
            self.db
                .query(
                    "FOR $m IN $rows {
                        UPSERT type::thing('transcript_message', [$pid, $sid, $m.seq]) SET
                            user_id = $uid, project_id = $pid, session_id = $sid, seq = $m.seq,
                            uid = $m.uid, role = $m.role, kind = $m.kind, text = $m.text,
                            at = IF $m.at THEN <datetime> $m.at ELSE NONE END, cut = $m.cut;
                     };",
                )
                .bind(("rows", rows))
                .bind(("uid", user_id.to_string()))
                .bind(("pid", project_id.to_string()))
                .bind(("sid", session_id.to_string()))
                .await
                .and_then(surrealdb::Response::check)
                .map_err(|e| storage("store transcript", e))?;
        }
        self.db
            .query(
                "UPSERT type::thing('transcript_state', [$pid, $sid]) SET
                    user_id = $uid, project_id = $pid, session_id = $sid,
                    offset = $offset, next_seq = $next, file_size = $size, updated_at = time::now();",
            )
            .bind(("offset", offset))
            .bind(("next", first + messages.len() as u64))
            .bind(("size", file_size))
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .bind(("sid", session_id.to_string()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("store copy state", e))?;
        Ok(())
    }

    /// The messages from place `from` on, at most `limit`, in conversation order.
    pub async fn page(&self, user_id: &str, project_id: &str, session_id: &str, from: u64, limit: usize) -> Result<Vec<TranscriptMessage>, MemoryError> {
        let limit = limit.clamp(1, MAX_TRANSCRIPT_PAGE) as u64;
        let mut res = self.db
            .query(
                "SELECT seq, uid, role, kind, text, at, cut FROM transcript_message
                 WHERE user_id = $uid AND project_id = $pid AND session_id = $sid AND seq >= $from AND seq < $to
                 ORDER BY seq ASC",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .bind(("sid", session_id.to_string()))
            .bind(("from", from))
            .bind(("to", from.saturating_add(limit)))
            .await
            .map_err(|e| storage("read transcript", e))?;
        let rows: Vec<MessageRow> = res.take(0).map_err(|e| storage("read transcript", e))?;
        Ok(rows.into_iter().map(Into::into).collect())
    }

    /// Every entry of actions (one line per file Claude touched) of a conversation, in order. Read in
    /// pieces like `search`: one conversation is small enough, and only the actions are brought up.
    pub async fn actions(&self, user_id: &str, project_id: &str, session_id: &str) -> Result<Vec<TranscriptMessage>, MemoryError> {
        let Some(state) = self.state(user_id, project_id, session_id).await? else { return Ok(Vec::new()) };
        let mut found = Vec::new();
        let mut from = 0;
        while from < state.next_seq {
            let to = from + SEARCH_SCAN_ROWS;
            let mut res = self.db
                .query(
                    "SELECT seq, uid, role, kind, text, at, cut FROM transcript_message
                     WHERE user_id = $uid AND project_id = $pid AND session_id = $sid AND kind = 'action' AND seq >= $from AND seq < $to
                     ORDER BY seq ASC",
                )
                .bind(("uid", user_id.to_string()))
                .bind(("pid", project_id.to_string()))
                .bind(("sid", session_id.to_string()))
                .bind(("from", from))
                .bind(("to", to))
                .await
                .map_err(|e| storage("read transcript actions", e))?;
            let rows: Vec<MessageRow> = res.take(0).map_err(|e| storage("read transcript actions", e))?;
            found.extend(rows.into_iter().map(TranscriptMessage::from));
            from = to;
        }
        Ok(found)
    }

    /// Messages (not actions or marks) that have every word of `query`, ignoring case and accents:
    /// the most repeated first, then the newest. The messages of one conversation are read in
    /// pieces and compared here: a search index would make storing a long conversation many times
    /// slower (a 900 MB one took four minutes), and one conversation is small enough to read.
    pub async fn search(&self, user_id: &str, project_id: &str, session_id: &str, query: &str, limit: usize) -> Result<Vec<TranscriptMessage>, MemoryError> {
        let words: Vec<Vec<char>> = query.split_whitespace().map(|w| w.chars().map(fold_char).collect()).collect();
        if words.is_empty() {
            return Ok(Vec::new());
        }
        if query.trim().chars().count() > MAX_TRANSCRIPT_QUERY_CHARS {
            return Err(MemoryError::Invalid("the search text is too long".into()));
        }
        let limit = limit.clamp(1, MAX_TRANSCRIPT_PAGE);
        let Some(state) = self.state(user_id, project_id, session_id).await? else { return Ok(Vec::new()) };

        let mut hits: Vec<(usize, TranscriptMessage)> = Vec::new();
        let mut from = 0;
        while from < state.next_seq {
            let to = from + SEARCH_SCAN_ROWS;
            let mut res = self.db
                .query(
                    "SELECT seq, uid, role, kind, text, at, cut FROM transcript_message
                     WHERE user_id = $uid AND project_id = $pid AND session_id = $sid AND kind = 'message' AND seq >= $from AND seq < $to
                     ORDER BY seq ASC",
                )
                .bind(("uid", user_id.to_string()))
                .bind(("pid", project_id.to_string()))
                .bind(("sid", session_id.to_string()))
                .bind(("from", from))
                .bind(("to", to))
                .await
                .map_err(|e| storage("search transcript", e))?;
            let rows: Vec<MessageRow> = res.take(0).map_err(|e| storage("search transcript", e))?;
            for row in rows {
                let folded: Vec<char> = row.text.chars().map(fold_char).collect();
                let counts: Vec<usize> = words.iter().map(|w| count_in(&folded, w)).collect();
                if counts.iter().all(|c| *c > 0) {
                    hits.push((counts.iter().sum(), row.into()));
                }
            }
            from = to;
        }
        hits.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.seq.cmp(&a.1.seq)));
        Ok(hits.into_iter().take(limit).map(|(_, m)| m).collect())
    }

    /// Forgets the copy of one conversation.
    pub async fn delete_session(&self, user_id: &str, project_id: &str, session_id: &str) -> Result<(), MemoryError> {
        self.db
            .query(
                "DELETE transcript_message WHERE user_id = $uid AND project_id = $pid AND session_id = $sid;
                 DELETE type::thing('transcript_state', [$pid, $sid]) WHERE user_id = $uid;",
            )
            .bind(("uid", user_id.to_string()))
            .bind(("pid", project_id.to_string()))
            .bind(("sid", session_id.to_string()))
            .await
            .and_then(surrealdb::Response::check)
            .map_err(|e| storage("delete transcript", e))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surreal_db::open_surreal_connection;
    use tempfile::TempDir;

    const UID: &str = "u";
    const PID: &str = "p1";
    const SID: &str = "0b9f3c1e-5a7d-4e2b-9c64-1f8a2d3e4b5c";

    fn msg(uid: &str, role: &str, kind: &str, text: &str) -> NewTranscriptMessage {
        NewTranscriptMessage { uid: uid.into(), role: role.into(), kind: kind.into(), text: text.into(), at: Some("2026-12-06T15:30:00Z".into()), cut: false }
    }

    async fn store() -> (TempDir, TranscriptStore) {
        let dir = TempDir::new().unwrap();
        let db = open_surreal_connection(dir.path()).await.unwrap();
        (dir, TranscriptStore::new(db))
    }

    #[tokio::test]
    async fn messages_keep_their_order_across_appends_and_pages() {
        let (_dir, s) = store().await;
        let first: Vec<_> = (0..3).map(|i| msg(&format!("a{i}"), "user", KIND_MESSAGE, &format!("hola {i}"))).collect();
        s.append(UID, PID, SID, &first, 100, 100).await.unwrap();
        s.append(UID, PID, SID, &[msg("a3", "assistant", KIND_MESSAGE, "respuesta")], 180, 200).await.unwrap();

        let state = s.state(UID, PID, SID).await.unwrap().unwrap();
        assert_eq!(state, CopyState { offset: 180, next_seq: 4, file_size: 200 });
        let all = s.page(UID, PID, SID, 0, 10).await.unwrap();
        assert_eq!(all.iter().map(|m| m.uid.as_str()).collect::<Vec<_>>(), ["a0", "a1", "a2", "a3"]);
        let second = s.page(UID, PID, SID, 2, 2).await.unwrap();
        assert_eq!(second.iter().map(|m| m.seq).collect::<Vec<_>>(), [2, 3]);
        assert_eq!(second[0].at.as_deref().map(|d| &d[..16]), Some("2026-12-06T15:30"));
    }

    #[tokio::test]
    async fn a_copy_that_stopped_half_way_is_finished_without_duplicates() {
        let (_dir, s) = store().await;
        let batch: Vec<_> = (0..3).map(|i| msg(&format!("m{i}"), "user", KIND_MESSAGE, "texto")).collect();
        s.append(UID, PID, SID, &batch, 50, 50).await.unwrap();
        // The state said 0 bytes read when it stopped: the same file is read again from the start.
        s.db.query("DELETE type::thing('transcript_state', [$pid, $sid])").bind(("pid", PID)).bind(("sid", SID)).await.unwrap();
        s.append(UID, PID, SID, &batch, 50, 50).await.unwrap();
        assert_eq!(s.page(UID, PID, SID, 0, 100).await.unwrap().len(), 3);
        assert_eq!(s.state(UID, PID, SID).await.unwrap().unwrap().next_seq, 3);
    }

    #[tokio::test]
    async fn a_batch_bigger_than_a_write_keeps_every_place() {
        let (_dir, s) = store().await;
        let many: Vec<_> = (0..WRITE_CHUNK + 10).map(|i| msg(&format!("m{i}"), "user", KIND_MESSAGE, "texto")).collect();
        s.append(UID, PID, SID, &many, 1, 1).await.unwrap();
        let last = s.page(UID, PID, SID, (WRITE_CHUNK + 9) as u64, 5).await.unwrap();
        assert_eq!(last.len(), 1);
        assert_eq!(last[0].uid, format!("m{}", WRITE_CHUNK + 9));
    }

    #[tokio::test]
    async fn search_finds_messages_without_caring_for_accents_or_case_and_skips_actions() {
        let (_dir, s) = store().await;
        s.append(UID, PID, SID, &[
            msg("a", "user", KIND_MESSAGE, "Cambia el SEPARADOR de los bloques"),
            msg("b", "assistant", KIND_MESSAGE, "Una línea fina como separación"),
            msg("c", "assistant", KIND_ACTION, "Edit · separador.razor"),
            msg("d", "user", KIND_MESSAGE, "otra cosa"),
        ], 1, 1).await.unwrap();
        let hits = s.search(UID, PID, SID, "separador", 10).await.unwrap();
        assert_eq!(hits.iter().map(|m| m.uid.as_str()).collect::<Vec<_>>(), ["a"]);
        let accents = s.search(UID, PID, SID, "linea", 10).await.unwrap();
        assert_eq!(accents.iter().map(|m| m.uid.as_str()).collect::<Vec<_>>(), ["b"]);
        assert!(s.search(UID, PID, SID, "   ", 10).await.unwrap().is_empty());
        assert!(s.search(UID, PID, SID, &"x".repeat(MAX_TRANSCRIPT_QUERY_CHARS + 1), 10).await.is_err());
    }

    #[tokio::test]
    async fn actions_brings_up_only_the_actions_of_that_conversation_in_order() {
        let (_dir, s) = store().await;
        let many: Vec<_> = (0..SEARCH_SCAN_ROWS + 5)
            .map(|i| if i % 2 == 0 { msg(&format!("m{i}"), "user", KIND_MESSAGE, "texto") } else { msg(&format!("a{i}"), "assistant", KIND_ACTION, &format!("Read · f{i}.md")) })
            .collect();
        s.append(UID, PID, SID, &many, 1, 1).await.unwrap();
        s.append(UID, PID, "otra", &[msg("x", "assistant", KIND_ACTION, "Read · ajena.md")], 1, 1).await.unwrap();
        let found = s.actions(UID, PID, SID).await.unwrap();
        assert_eq!(found.len(), (SEARCH_SCAN_ROWS as usize + 5) / 2, "every action, across more than one piece");
        assert!(found.iter().all(|m| m.kind == KIND_ACTION && m.text != "Read · ajena.md"));
        assert!(found.windows(2).all(|w| w[0].seq < w[1].seq));
        assert!(s.actions("other", PID, SID).await.unwrap().is_empty(), "another user sees nothing");
        assert!(s.actions(UID, PID, "no-hay").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn conversations_users_and_projects_do_not_see_each_other() {
        let (_dir, s) = store().await;
        s.append(UID, PID, SID, &[msg("a", "user", KIND_MESSAGE, "secreto compartido")], 1, 1).await.unwrap();
        assert!(s.page("other", PID, SID, 0, 10).await.unwrap().is_empty());
        assert!(s.page(UID, "p2", SID, 0, 10).await.unwrap().is_empty());
        assert!(s.search("other", PID, SID, "secreto", 10).await.unwrap().is_empty());
        assert!(s.state("other", PID, SID).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn bad_kinds_and_huge_texts_are_refused_and_nothing_is_kept() {
        let (_dir, s) = store().await;
        assert!(s.append(UID, PID, SID, &[msg("a", "robot", KIND_MESSAGE, "x")], 1, 1).await.is_err());
        assert!(s.append(UID, PID, SID, &[msg("a", "user", "weird", "x")], 1, 1).await.is_err());
        let huge = "x".repeat(MAX_TRANSCRIPT_TEXT_CHARS + 1);
        assert!(s.append(UID, PID, SID, &[msg("a", "user", KIND_MESSAGE, &huge)], 1, 1).await.is_err());
        assert!(s.state(UID, PID, SID).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn deleting_a_copy_forgets_its_messages_and_its_state() {
        let (_dir, s) = store().await;
        s.append(UID, PID, SID, &[msg("a", "user", KIND_MESSAGE, "x")], 1, 1).await.unwrap();
        s.delete_session(UID, PID, SID).await.unwrap();
        assert!(s.page(UID, PID, SID, 0, 10).await.unwrap().is_empty());
        assert!(s.state(UID, PID, SID).await.unwrap().is_none());
    }
}
