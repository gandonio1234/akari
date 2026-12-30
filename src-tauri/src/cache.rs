use crate::models::{DownloadTask, EpisodeProgress, MangaProgress, UserListItem, WatchProgress};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use thiserror::Error;

pub const DEFAULT_TTL_SECS: u64 = 24 * 60 * 60;

#[derive(Debug, Error)]
pub enum CacheError {
    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Cache lock poisoned")]
    LockPoisoned,
}

pub struct SqliteCache {
    conn: Mutex<Connection>,
}

impl SqliteCache {
    pub fn open(path: &Path) -> Result<Self, CacheError> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        let _ = conn.pragma_update(None, "temp_store", "MEMORY");
        let _ = conn.pragma_update(None, "cache_size", -4000_i32);
        let _ = conn.pragma_update(None, "mmap_size", 16_777_216_i64);
        let _ = conn.pragma_update(None, "busy_timeout", 4000_i32);
        Self::init_schema(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, CacheError> {
        let conn = Connection::open_in_memory()?;
        Self::init_schema(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn init_schema(conn: &Connection) -> Result<(), CacheError> {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS api_cache (
                cache_key  TEXT PRIMARY KEY,
                payload    TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_api_cache_expires ON api_cache(expires_at);

            CREATE TABLE IF NOT EXISTS watch_progress (
                anilist_id     INTEGER PRIMARY KEY,
                title_romaji   TEXT NOT NULL,
                title_russian  TEXT,
                cover_image    TEXT,
                episode        REAL NOT NULL,
                position_sec   REAL NOT NULL,
                duration_sec   REAL NOT NULL,
                provider_id    TEXT NOT NULL,
                voiceover_id   TEXT NOT NULL,
                voiceover_name TEXT NOT NULL,
                updated_at     INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS episode_progress (
                anilist_id     INTEGER NOT NULL,
                episode_key    INTEGER NOT NULL,
                episode        REAL NOT NULL,
                position_sec   REAL NOT NULL,
                duration_sec   REAL NOT NULL,
                completed      INTEGER NOT NULL DEFAULT 0,
                provider_id    TEXT NOT NULL,
                voiceover_id   TEXT NOT NULL,
                voiceover_name TEXT NOT NULL,
                updated_at     INTEGER NOT NULL,
                PRIMARY KEY (anilist_id, episode_key)
            );

            CREATE TABLE IF NOT EXISTS manga_progress (
                manga_id       TEXT PRIMARY KEY,
                title          TEXT NOT NULL,
                cover_url      TEXT,
                chapter_id     TEXT NOT NULL,
                chapter_number TEXT NOT NULL,
                page_index     INTEGER NOT NULL DEFAULT 0,
                total_pages    INTEGER NOT NULL DEFAULT 0,
                updated_at     INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS download_queue (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                anilist_id      INTEGER NOT NULL,
                anime_title     TEXT NOT NULL,
                cover_image     TEXT,
                provider_id     TEXT NOT NULL,
                voiceover_id    TEXT NOT NULL,
                voiceover_name  TEXT NOT NULL,
                episode         REAL NOT NULL,
                quality         TEXT NOT NULL,
                status          TEXT NOT NULL,
                progress_pct    INTEGER NOT NULL DEFAULT 0,
                local_path      TEXT,
                file_size_bytes INTEGER NOT NULL DEFAULT 0,
                error_msg       TEXT,
                created_at      INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS user_lists (
                anilist_id         INTEGER PRIMARY KEY,
                mal_id             INTEGER,
                title_romaji       TEXT NOT NULL,
                title_russian      TEXT,
                cover_image        TEXT,
                status             TEXT NOT NULL DEFAULT 'planned',
                favorite           INTEGER NOT NULL DEFAULT 0,
                track_episodes     INTEGER NOT NULL DEFAULT 0,
                last_known_episode INTEGER NOT NULL DEFAULT 0,
                total_episodes     INTEGER,
                average_score      INTEGER,
                updated_at         INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_user_lists_status ON user_lists(status, updated_at DESC);",
        )?;
        Ok(())
    }

    pub fn make_key<T: Serialize>(namespace: &str, input: &T) -> Result<String, CacheError> {
        let raw = serde_json::to_vec(input)?;
        let mut hasher = Sha256::new();
        hasher.update(namespace.as_bytes());
        hasher.update(b":");
        hasher.update(&raw);
        let digest = hasher.finalize();
        Ok(format!("{namespace}:{digest:x}"))
    }

    pub fn now_epoch() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0)
    }

    pub fn get<T: DeserializeOwned>(&self, key: &str) -> Result<Option<T>, CacheError> {
        self.get_inner(key, false)
    }

    pub fn get_stale<T: DeserializeOwned>(&self, key: &str) -> Result<Option<T>, CacheError> {
        self.get_inner(key, true)
    }

    fn get_inner<T: DeserializeOwned>(
        &self,
        key: &str,
        allow_stale: bool,
    ) -> Result<Option<T>, CacheError> {
        let now = Self::now_epoch();
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;

        let row: Option<(String, i64)> = conn
            .query_row(
                "SELECT payload, expires_at FROM api_cache WHERE cache_key = ?1",
                params![key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;

        let Some((payload, expires_at)) = row else {
            return Ok(None);
        };

        if !allow_stale && expires_at <= now {
            return Ok(None);
        }

        match serde_json::from_str::<T>(&payload) {
            Ok(parsed) => Ok(Some(parsed)),
            Err(_) => {
                let _ = conn.execute("DELETE FROM api_cache WHERE cache_key = ?1", params![key]);
                Ok(None)
            }
        }
    }

    pub fn set<T: Serialize>(&self, key: &str, value: &T, ttl_secs: u64) -> Result<(), CacheError> {
        let now = Self::now_epoch();
        let expires_at = now.saturating_add(ttl_secs as i64);
        let payload = serde_json::to_string(value)?;

        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO api_cache (cache_key, payload, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(cache_key) DO UPDATE SET
                payload = excluded.payload,
                created_at = excluded.created_at,
                expires_at = excluded.expires_at",
            params![key, payload, now, expires_at],
        )?;
        Ok(())
    }

    pub fn purge_old(&self, max_age_secs: i64) -> Result<u64, CacheError> {
        let cutoff = Self::now_epoch().saturating_sub(max_age_secs);
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let deleted = conn.execute("DELETE FROM api_cache WHERE created_at <= ?1", params![cutoff])?;
        Ok(deleted as u64)
    }

    pub fn clear_all(&self) -> Result<u64, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let deleted = conn.execute("DELETE FROM api_cache", [])?;
        Ok(deleted as u64)
    }

    // --- Per-Anime & Per-Episode Watch Progress ---

    pub fn save_watch_progress(&self, item: &WatchProgress) -> Result<(), CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let now = Self::now_epoch();
        let completed = if item.duration_sec > 30.0 && item.position_sec / item.duration_sec >= 0.88
        {
            1_i64
        } else {
            0_i64
        };
        let ep_key = (item.episode * 100.0).round() as i64;

        conn.execute(
            "INSERT INTO watch_progress (
                anilist_id, title_romaji, title_russian, cover_image, episode,
                position_sec, duration_sec, provider_id, voiceover_id, voiceover_name, updated_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
             ON CONFLICT(anilist_id) DO UPDATE SET
                title_romaji = excluded.title_romaji,
                title_russian = COALESCE(excluded.title_russian, watch_progress.title_russian),
                cover_image = COALESCE(excluded.cover_image, watch_progress.cover_image),
                episode = excluded.episode,
                position_sec = excluded.position_sec,
                duration_sec = excluded.duration_sec,
                provider_id = excluded.provider_id,
                voiceover_id = excluded.voiceover_id,
                voiceover_name = excluded.voiceover_name,
                updated_at = excluded.updated_at",
            params![
                item.anilist_id,
                item.title_romaji,
                item.title_russian,
                item.cover_image,
                item.episode,
                item.position_sec,
                item.duration_sec,
                item.provider_id,
                item.voiceover_id,
                item.voiceover_name,
                now
            ],
        )?;

        conn.execute(
            "INSERT INTO episode_progress (
                anilist_id, episode_key, episode, position_sec, duration_sec, completed,
                provider_id, voiceover_id, voiceover_name, updated_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
             ON CONFLICT(anilist_id, episode_key) DO UPDATE SET
                position_sec = excluded.position_sec,
                duration_sec = CASE WHEN excluded.duration_sec > 0 THEN excluded.duration_sec ELSE episode_progress.duration_sec END,
                completed = MAX(episode_progress.completed, excluded.completed),
                provider_id = excluded.provider_id,
                voiceover_id = excluded.voiceover_id,
                voiceover_name = excluded.voiceover_name,
                updated_at = excluded.updated_at",
            params![
                item.anilist_id,
                ep_key,
                item.episode,
                item.position_sec,
                item.duration_sec,
                completed,
                item.provider_id,
                item.voiceover_id,
                item.voiceover_name,
                now
            ],
        )?;
        Ok(())
    }

    pub fn list_watch_progress(&self, limit: usize) -> Result<Vec<WatchProgress>, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT anilist_id, title_romaji, title_russian, cover_image, episode,
                    position_sec, duration_sec, provider_id, voiceover_id, voiceover_name, updated_at
             FROM watch_progress ORDER BY updated_at DESC LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![limit as i64], |r| {
                Ok(WatchProgress {
                    anilist_id: r.get(0)?,
                    title_romaji: r.get(1)?,
                    title_russian: r.get(2)?,
                    cover_image: r.get(3)?,
                    episode: r.get::<_, f64>(4)? as f32,
                    position_sec: r.get(5)?,
                    duration_sec: r.get(6)?,
                    provider_id: r.get(7)?,
                    voiceover_id: r.get(8)?,
                    voiceover_name: r.get(9)?,
                    updated_at: r.get(10)?,
                })
            })?
            .filter_map(Result::ok)
            .collect();
        Ok(rows)
    }

    pub fn list_anime_episodes_progress(
        &self,
        anilist_id: i64,
    ) -> Result<Vec<EpisodeProgress>, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT anilist_id, episode, position_sec, duration_sec, completed,
                    provider_id, voiceover_id, voiceover_name, updated_at
             FROM episode_progress
             WHERE anilist_id = ?1
             ORDER BY updated_at DESC",
        )?;
        let rows = stmt
            .query_map(params![anilist_id], |r| {
                Ok(EpisodeProgress {
                    anilist_id: r.get(0)?,
                    episode: r.get::<_, f64>(1)? as f32,
                    position_sec: r.get(2)?,
                    duration_sec: r.get(3)?,
                    completed: r.get::<_, i64>(4)? != 0,
                    provider_id: r.get(5)?,
                    voiceover_id: r.get(6)?,
                    voiceover_name: r.get(7)?,
                    updated_at: r.get(8)?,
                })
            })?
            .filter_map(Result::ok)
            .collect();
        Ok(rows)
    }

    pub fn remove_watch_progress(&self, anilist_id: i64) -> Result<(), CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        conn.execute(
            "DELETE FROM watch_progress WHERE anilist_id = ?1",
            params![anilist_id],
        )?;
        conn.execute(
            "DELETE FROM episode_progress WHERE anilist_id = ?1",
            params![anilist_id],
        )?;
        Ok(())
    }

    // --- Manga Reading Progress ---

    pub fn save_manga_progress(&self, p: &MangaProgress) -> Result<(), CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let now = Self::now_epoch();
        conn.execute(
            "INSERT INTO manga_progress (
                manga_id, title, cover_url, chapter_id, chapter_number, page_index, total_pages, updated_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
             ON CONFLICT(manga_id) DO UPDATE SET
                title = excluded.title,
                cover_url = COALESCE(excluded.cover_url, manga_progress.cover_url),
                chapter_id = excluded.chapter_id,
                chapter_number = excluded.chapter_number,
                page_index = excluded.page_index,
                total_pages = excluded.total_pages,
                updated_at = excluded.updated_at",
            params![
                p.manga_id,
                p.title,
                p.cover_url,
                p.chapter_id,
                p.chapter_number,
                p.page_index as i64,
                p.total_pages as i64,
                now
            ],
        )?;
        Ok(())
    }

    pub fn list_manga_progress(&self, limit: usize) -> Result<Vec<MangaProgress>, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT manga_id, title, cover_url, chapter_id, chapter_number, page_index, total_pages, updated_at
             FROM manga_progress ORDER BY updated_at DESC LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![limit as i64], |r| {
                Ok(MangaProgress {
                    manga_id: r.get(0)?,
                    title: r.get(1)?,
                    cover_url: r.get(2)?,
                    chapter_id: r.get(3)?,
                    chapter_number: r.get(4)?,
                    page_index: r.get::<_, i64>(5)?.max(0) as u32,
                    total_pages: r.get::<_, i64>(6)?.max(0) as u32,
                    updated_at: r.get(7)?,
                })
            })?
            .filter_map(Result::ok)
            .collect();
        Ok(rows)
    }

    // --- Sequential Download Queue ---

    pub fn insert_download(&self, task: &DownloadTask) -> Result<i64, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO download_queue (
                anilist_id, anime_title, cover_image, provider_id, voiceover_id,
                voiceover_name, episode, quality, status, progress_pct,
                local_path, file_size_bytes, error_msg, created_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
            params![
                task.anilist_id,
                task.anime_title,
                task.cover_image,
                task.provider_id,
                task.voiceover_id,
                task.voiceover_name,
                task.episode,
                task.quality,
                task.status,
                task.progress_pct,
                task.local_path,
                task.file_size_bytes as i64,
                task.error_msg,
                task.created_at
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn list_downloads(&self) -> Result<Vec<DownloadTask>, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT id, anilist_id, anime_title, cover_image, provider_id, voiceover_id,
                    voiceover_name, episode, quality, status, progress_pct,
                    local_path, file_size_bytes, error_msg, created_at
             FROM download_queue ORDER BY id DESC LIMIT 100",
        )?;
        let items = stmt
            .query_map([], map_download_row)?
            .filter_map(Result::ok)
            .collect();
        Ok(items)
    }

    pub fn next_queued_download(&self) -> Result<Option<DownloadTask>, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        conn.query_row(
            "SELECT id, anilist_id, anime_title, cover_image, provider_id, voiceover_id,
                    voiceover_name, episode, quality, status, progress_pct,
                    local_path, file_size_bytes, error_msg, created_at
             FROM download_queue WHERE status = 'queued' ORDER BY id ASC LIMIT 1",
            [],
            map_download_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn find_completed_download(
        &self,
        anilist_id: i64,
        episode: f32,
    ) -> Result<Option<DownloadTask>, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        conn.query_row(
            "SELECT id, anilist_id, anime_title, cover_image, provider_id, voiceover_id,
                    voiceover_name, episode, quality, status, progress_pct,
                    local_path, file_size_bytes, error_msg, created_at
             FROM download_queue
             WHERE anilist_id = ?1 AND ABS(episode - ?2) < 0.01 AND status = 'completed'
             ORDER BY id DESC LIMIT 1",
            params![anilist_id, episode as f64],
            map_download_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn update_download_state(
        &self,
        id: i64,
        status: &str,
        progress_pct: u8,
        local_path: Option<&str>,
        file_size_bytes: u64,
        error_msg: Option<&str>,
    ) -> Result<(), CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        conn.execute(
            "UPDATE download_queue
             SET status = ?2, progress_pct = ?3,
                 local_path = COALESCE(?4, local_path),
                 file_size_bytes = ?5, error_msg = ?6
             WHERE id = ?1",
            params![
                id,
                status,
                progress_pct,
                local_path,
                file_size_bytes as i64,
                error_msg
            ],
        )?;
        Ok(())
    }

    pub fn reset_interrupted_downloads(&self) -> Result<(), CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        conn.execute(
            "UPDATE download_queue SET status = 'queued', progress_pct = 0 WHERE status = 'downloading'",
            [],
        )?;
        Ok(())
    }

    pub fn delete_download(&self, id: i64) -> Result<Option<String>, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let path: Option<String> = conn
            .query_row(
                "SELECT local_path FROM download_queue WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        conn.execute("DELETE FROM download_queue WHERE id = ?1", params![id])?;
        Ok(path)
    }

    // --- User Bookmarks & Watch Lists (Watching / Planned / Completed / Dropped + Favorites + Ongoing Tracker) ---

    pub fn upsert_user_list_item(&self, item: &UserListItem) -> Result<(), CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let now = if item.updated_at > 0 {
            item.updated_at
        } else {
            Self::now_epoch()
        };
        let status = match item.status.as_str() {
            "watching" | "planned" | "completed" | "dropped" => item.status.as_str(),
            _ => "planned",
        };
        conn.execute(
            "INSERT INTO user_lists (
                anilist_id, mal_id, title_romaji, title_russian, cover_image,
                status, favorite, track_episodes, last_known_episode,
                total_episodes, average_score, updated_at
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
             ON CONFLICT(anilist_id) DO UPDATE SET
                mal_id = COALESCE(excluded.mal_id, user_lists.mal_id),
                title_romaji = excluded.title_romaji,
                title_russian = COALESCE(excluded.title_russian, user_lists.title_russian),
                cover_image = COALESCE(excluded.cover_image, user_lists.cover_image),
                status = excluded.status,
                favorite = excluded.favorite,
                track_episodes = excluded.track_episodes,
                last_known_episode = MAX(user_lists.last_known_episode, excluded.last_known_episode),
                total_episodes = COALESCE(excluded.total_episodes, user_lists.total_episodes),
                average_score = COALESCE(excluded.average_score, user_lists.average_score),
                updated_at = excluded.updated_at",
            params![
                item.anilist_id,
                item.mal_id,
                item.title_romaji,
                item.title_russian,
                item.cover_image,
                status,
                if item.favorite { 1_i64 } else { 0_i64 },
                if item.track_episodes { 1_i64 } else { 0_i64 },
                item.last_known_episode.max(0),
                item.total_episodes,
                item.average_score,
                now
            ],
        )?;
        Ok(())
    }

    pub fn list_user_lists(&self, status: Option<&str>) -> Result<Vec<UserListItem>, CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let (sql, filter): (&str, Option<&str>) = match status {
            Some("favorite") => (
                "SELECT anilist_id, mal_id, title_romaji, title_russian, cover_image,
                        status, favorite, track_episodes, last_known_episode,
                        total_episodes, average_score, updated_at
                 FROM user_lists WHERE favorite = 1 ORDER BY updated_at DESC LIMIT 500",
                None,
            ),
            Some(s @ ("watching" | "planned" | "completed" | "dropped")) => (
                "SELECT anilist_id, mal_id, title_romaji, title_russian, cover_image,
                        status, favorite, track_episodes, last_known_episode,
                        total_episodes, average_score, updated_at
                 FROM user_lists WHERE status = ?1 ORDER BY updated_at DESC LIMIT 500",
                Some(s),
            ),
            _ => (
                "SELECT anilist_id, mal_id, title_romaji, title_russian, cover_image,
                        status, favorite, track_episodes, last_known_episode,
                        total_episodes, average_score, updated_at
                 FROM user_lists ORDER BY updated_at DESC LIMIT 500",
                None,
            ),
        };
        let mut stmt = conn.prepare(sql)?;
        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<UserListItem> {
            Ok(UserListItem {
                anilist_id: r.get(0)?,
                mal_id: r.get(1)?,
                title_romaji: r.get(2)?,
                title_russian: r.get(3)?,
                cover_image: r.get(4)?,
                status: r.get(5)?,
                favorite: r.get::<_, i64>(6)? != 0,
                track_episodes: r.get::<_, i64>(7)? != 0,
                last_known_episode: r.get(8)?,
                total_episodes: r.get(9)?,
                average_score: r.get(10)?,
                updated_at: r.get(11)?,
            })
        };
        let rows = match filter {
            Some(f) => stmt.query_map(params![f], map_row)?.filter_map(Result::ok).collect(),
            None => stmt.query_map([], map_row)?.filter_map(Result::ok).collect(),
        };
        Ok(rows)
    }

    pub fn remove_user_list_item(&self, anilist_id: i64) -> Result<(), CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        conn.execute(
            "DELETE FROM user_lists WHERE anilist_id = ?1",
            params![anilist_id],
        )?;
        Ok(())
    }

    pub fn mark_tracked_episode_seen(&self, anilist_id: i64, episode: i32) -> Result<(), CacheError> {
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        conn.execute(
            "UPDATE user_lists SET last_known_episode = MAX(last_known_episode, ?2), updated_at = ?3 WHERE anilist_id = ?1",
            params![anilist_id, episode.max(0), Self::now_epoch()],
        )?;
        Ok(())
    }

    // --- Non-Destructive Legacy DB Migration & User Data Backup ---

    /// Safely copies user tables (`watch_progress`, `episode_progress`, `manga_progress`, `download_queue`)
    /// from an older cache-dir SQLite DB into this permanent data-dir DB without overwriting newer rows.
    pub fn migrate_user_data_from(&self, legacy_db: &Path) -> Result<usize, CacheError> {
        if !legacy_db.is_file() {
            return Ok(0);
        }
        let Ok(src) = Connection::open_with_flags(
            legacy_db,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ) else {
            return Ok(0);
        };
        let mut migrated = 0usize;

        if let Ok(mut stmt) = src.prepare(
            "SELECT anilist_id, title_romaji, title_russian, cover_image, episode,
                    position_sec, duration_sec, provider_id, voiceover_id, voiceover_name, updated_at
             FROM watch_progress",
        ) {
            let rows: Vec<WatchProgress> = stmt
                .query_map([], |r| {
                    Ok(WatchProgress {
                        anilist_id: r.get(0)?,
                        title_romaji: r.get(1)?,
                        title_russian: r.get(2)?,
                        cover_image: r.get(3)?,
                        episode: r.get::<_, f64>(4)? as f32,
                        position_sec: r.get(5)?,
                        duration_sec: r.get(6)?,
                        provider_id: r.get(7)?,
                        voiceover_id: r.get(8)?,
                        voiceover_name: r.get(9)?,
                        updated_at: r.get(10)?,
                    })
                })
                .ok()
                .map(|it| it.filter_map(Result::ok).collect())
                .unwrap_or_default();

            let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
            for item in rows {
                let changed = conn
                    .execute(
                        "INSERT INTO watch_progress (
                            anilist_id, title_romaji, title_russian, cover_image, episode,
                            position_sec, duration_sec, provider_id, voiceover_id, voiceover_name, updated_at
                         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
                         ON CONFLICT(anilist_id) DO NOTHING",
                        params![
                            item.anilist_id,
                            item.title_romaji,
                            item.title_russian,
                            item.cover_image,
                            item.episode,
                            item.position_sec,
                            item.duration_sec,
                            item.provider_id,
                            item.voiceover_id,
                            item.voiceover_name,
                            item.updated_at
                        ],
                    )
                    .unwrap_or(0);
                migrated += changed;
            }
        }

        if let Ok(mut stmt) = src.prepare(
            "SELECT anilist_id, episode, position_sec, duration_sec, completed,
                    provider_id, voiceover_id, voiceover_name, updated_at
             FROM episode_progress",
        ) {
            let rows: Vec<EpisodeProgress> = stmt
                .query_map([], |r| {
                    Ok(EpisodeProgress {
                        anilist_id: r.get(0)?,
                        episode: r.get::<_, f64>(1)? as f32,
                        position_sec: r.get(2)?,
                        duration_sec: r.get(3)?,
                        completed: r.get::<_, i64>(4)? != 0,
                        provider_id: r.get(5)?,
                        voiceover_id: r.get(6)?,
                        voiceover_name: r.get(7)?,
                        updated_at: r.get(8)?,
                    })
                })
                .ok()
                .map(|it| it.filter_map(Result::ok).collect())
                .unwrap_or_default();

            let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
            for item in rows {
                let ep_key = (item.episode * 100.0).round() as i64;
                let changed = conn
                    .execute(
                        "INSERT INTO episode_progress (
                            anilist_id, episode_key, episode, position_sec, duration_sec, completed,
                            provider_id, voiceover_id, voiceover_name, updated_at
                         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
                         ON CONFLICT(anilist_id, episode_key) DO NOTHING",
                        params![
                            item.anilist_id,
                            ep_key,
                            item.episode,
                            item.position_sec,
                            item.duration_sec,
                            if item.completed { 1_i64 } else { 0_i64 },
                            item.provider_id,
                            item.voiceover_id,
                            item.voiceover_name,
                            item.updated_at
                        ],
                    )
                    .unwrap_or(0);
                migrated += changed;
            }
        }

        if let Ok(mut stmt) = src.prepare(
            "SELECT manga_id, title, cover_url, chapter_id, chapter_number, page_index, total_pages, updated_at
             FROM manga_progress",
        ) {
            let rows: Vec<MangaProgress> = stmt
                .query_map([], |r| {
                    Ok(MangaProgress {
                        manga_id: r.get(0)?,
                        title: r.get(1)?,
                        cover_url: r.get(2)?,
                        chapter_id: r.get(3)?,
                        chapter_number: r.get(4)?,
                        page_index: r.get::<_, i64>(5)?.max(0) as u32,
                        total_pages: r.get::<_, i64>(6)?.max(0) as u32,
                        updated_at: r.get(7)?,
                    })
                })
                .ok()
                .map(|it| it.filter_map(Result::ok).collect())
                .unwrap_or_default();

            let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
            for p in rows {
                let changed = conn
                    .execute(
                        "INSERT INTO manga_progress (
                            manga_id, title, cover_url, chapter_id, chapter_number, page_index, total_pages, updated_at
                         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
                         ON CONFLICT(manga_id) DO NOTHING",
                        params![
                            p.manga_id,
                            p.title,
                            p.cover_url,
                            p.chapter_id,
                            p.chapter_number,
                            p.page_index as i64,
                            p.total_pages as i64,
                            p.updated_at
                        ],
                    )
                    .unwrap_or(0);
                migrated += changed;
            }
        }

        if let Ok(mut stmt) = src.prepare(
            "SELECT anilist_id, anime_title, cover_image, provider_id, voiceover_id,
                    voiceover_name, episode, quality, status, progress_pct,
                    local_path, file_size_bytes, error_msg, created_at
             FROM download_queue",
        ) {
            let rows: Vec<DownloadTask> = stmt
                .query_map([], |r| {
                    Ok(DownloadTask {
                        id: 0,
                        anilist_id: r.get(0)?,
                        anime_title: r.get(1)?,
                        cover_image: r.get(2)?,
                        provider_id: r.get(3)?,
                        voiceover_id: r.get(4)?,
                        voiceover_name: r.get(5)?,
                        episode: r.get::<_, f64>(6)? as f32,
                        quality: r.get(7)?,
                        status: r.get(8)?,
                        progress_pct: r.get::<_, i64>(9)?.clamp(0, 100) as u8,
                        local_path: r.get(10)?,
                        file_size_bytes: r.get::<_, i64>(11)?.max(0) as u64,
                        error_msg: r.get(12)?,
                        created_at: r.get(13)?,
                    })
                })
                .ok()
                .map(|it| it.filter_map(Result::ok).collect())
                .unwrap_or_default();

            let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
            for t in rows {
                let exists: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM download_queue WHERE anilist_id = ?1 AND ABS(episode - ?2) < 0.01 AND voiceover_id = ?3",
                        params![t.anilist_id, t.episode as f64, t.voiceover_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if exists == 0 {
                    let changed = conn
                        .execute(
                            "INSERT INTO download_queue (
                                anilist_id, anime_title, cover_image, provider_id, voiceover_id,
                                voiceover_name, episode, quality, status, progress_pct,
                                local_path, file_size_bytes, error_msg, created_at
                             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
                            params![
                                t.anilist_id,
                                t.anime_title,
                                t.cover_image,
                                t.provider_id,
                                t.voiceover_id,
                                t.voiceover_name,
                                t.episode,
                                t.quality,
                                t.status,
                                t.progress_pct,
                                t.local_path,
                                t.file_size_bytes as i64,
                                t.error_msg,
                                t.created_at
                            ],
                        )
                        .unwrap_or(0);
                    migrated += changed;
                }
            }
        }

        Ok(migrated)
    }

    pub fn export_user_backup(&self) -> Result<serde_json::Value, CacheError> {
        let watch = self.list_watch_progress(500)?;
        let manga = self.list_manga_progress(500)?;
        let lists = self.list_user_lists(None)?;
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT anilist_id, episode, position_sec, duration_sec, completed,
                    provider_id, voiceover_id, voiceover_name, updated_at
             FROM episode_progress ORDER BY updated_at DESC LIMIT 5000",
        )?;
        let episodes: Vec<EpisodeProgress> = stmt
            .query_map([], |r| {
                Ok(EpisodeProgress {
                    anilist_id: r.get(0)?,
                    episode: r.get::<_, f64>(1)? as f32,
                    position_sec: r.get(2)?,
                    duration_sec: r.get(3)?,
                    completed: r.get::<_, i64>(4)? != 0,
                    provider_id: r.get(5)?,
                    voiceover_id: r.get(6)?,
                    voiceover_name: r.get(7)?,
                    updated_at: r.get(8)?,
                })
            })?
            .filter_map(Result::ok)
            .collect();

        Ok(serde_json::json!({
            "schema": "akari-backup-v2",
            "exportedAt": Self::now_epoch(),
            "appVersion": env!("CARGO_PKG_VERSION"),
            "watchProgress": watch,
            "episodeProgress": episodes,
            "mangaProgress": manga,
            "userLists": lists,
        }))
    }

    pub fn import_user_backup(&self, payload: &serde_json::Value) -> Result<usize, CacheError> {
        let mut restored = 0usize;
        let conn = self.conn.lock().map_err(|_| CacheError::LockPoisoned)?;

        if let Some(arr) = payload.get("watchProgress").and_then(|v| v.as_array()) {
            for v in arr {
                if let Ok(item) = serde_json::from_value::<WatchProgress>(v.clone()) {
                    let changed = conn
                        .execute(
                            "INSERT INTO watch_progress (
                                anilist_id, title_romaji, title_russian, cover_image, episode,
                                position_sec, duration_sec, provider_id, voiceover_id, voiceover_name, updated_at
                             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
                             ON CONFLICT(anilist_id) DO UPDATE SET
                                episode = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN excluded.episode ELSE watch_progress.episode END,
                                position_sec = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN excluded.position_sec ELSE watch_progress.position_sec END,
                                duration_sec = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN excluded.duration_sec ELSE watch_progress.duration_sec END,
                                provider_id = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN excluded.provider_id ELSE watch_progress.provider_id END,
                                voiceover_id = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN excluded.voiceover_id ELSE watch_progress.voiceover_id END,
                                voiceover_name = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN excluded.voiceover_name ELSE watch_progress.voiceover_name END,
                                updated_at = MAX(watch_progress.updated_at, excluded.updated_at)",
                            params![
                                item.anilist_id,
                                item.title_romaji,
                                item.title_russian,
                                item.cover_image,
                                item.episode,
                                item.position_sec,
                                item.duration_sec,
                                item.provider_id,
                                item.voiceover_id,
                                item.voiceover_name,
                                item.updated_at
                            ],
                        )
                        .unwrap_or(0);
                    restored += changed;
                }
            }
        }

        if let Some(arr) = payload.get("episodeProgress").and_then(|v| v.as_array()) {
            for v in arr {
                if let Ok(item) = serde_json::from_value::<EpisodeProgress>(v.clone()) {
                    let ep_key = (item.episode * 100.0).round() as i64;
                    let changed = conn
                        .execute(
                            "INSERT INTO episode_progress (
                                anilist_id, episode_key, episode, position_sec, duration_sec, completed,
                                provider_id, voiceover_id, voiceover_name, updated_at
                             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
                             ON CONFLICT(anilist_id, episode_key) DO UPDATE SET
                                position_sec = CASE WHEN excluded.updated_at >= episode_progress.updated_at THEN excluded.position_sec ELSE episode_progress.position_sec END,
                                duration_sec = MAX(episode_progress.duration_sec, excluded.duration_sec),
                                completed = MAX(episode_progress.completed, excluded.completed),
                                updated_at = MAX(episode_progress.updated_at, excluded.updated_at)",
                            params![
                                item.anilist_id,
                                ep_key,
                                item.episode,
                                item.position_sec,
                                item.duration_sec,
                                if item.completed { 1_i64 } else { 0_i64 },
                                item.provider_id,
                                item.voiceover_id,
                                item.voiceover_name,
                                item.updated_at
                            ],
                        )
                        .unwrap_or(0);
                    restored += changed;
                }
            }
        }

        if let Some(arr) = payload.get("mangaProgress").and_then(|v| v.as_array()) {
            for v in arr {
                if let Ok(p) = serde_json::from_value::<MangaProgress>(v.clone()) {
                    let changed = conn
                        .execute(
                            "INSERT INTO manga_progress (
                                manga_id, title, cover_url, chapter_id, chapter_number, page_index, total_pages, updated_at
                             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
                             ON CONFLICT(manga_id) DO UPDATE SET
                                chapter_id = CASE WHEN excluded.updated_at >= manga_progress.updated_at THEN excluded.chapter_id ELSE manga_progress.chapter_id END,
                                chapter_number = CASE WHEN excluded.updated_at >= manga_progress.updated_at THEN excluded.chapter_number ELSE manga_progress.chapter_number END,
                                page_index = CASE WHEN excluded.updated_at >= manga_progress.updated_at THEN excluded.page_index ELSE manga_progress.page_index END,
                                updated_at = MAX(manga_progress.updated_at, excluded.updated_at)",
                            params![
                                p.manga_id,
                                p.title,
                                p.cover_url,
                                p.chapter_id,
                                p.chapter_number,
                                p.page_index as i64,
                                p.total_pages as i64,
                                p.updated_at
                            ],
                        )
                        .unwrap_or(0);
                    restored += changed;
                }
            }
        }

        if let Some(arr) = payload.get("userLists").and_then(|v| v.as_array()) {
            for v in arr {
                if let Ok(item) = serde_json::from_value::<UserListItem>(v.clone()) {
                    let status = match item.status.as_str() {
                        "watching" | "planned" | "completed" | "dropped" => item.status.as_str(),
                        _ => "planned",
                    };
                    let changed = conn
                        .execute(
                            "INSERT INTO user_lists (
                                anilist_id, mal_id, title_romaji, title_russian, cover_image,
                                status, favorite, track_episodes, last_known_episode,
                                total_episodes, average_score, updated_at
                             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
                             ON CONFLICT(anilist_id) DO UPDATE SET
                                status = CASE WHEN excluded.updated_at >= user_lists.updated_at THEN excluded.status ELSE user_lists.status END,
                                favorite = CASE WHEN excluded.updated_at >= user_lists.updated_at THEN excluded.favorite ELSE user_lists.favorite END,
                                track_episodes = CASE WHEN excluded.updated_at >= user_lists.updated_at THEN excluded.track_episodes ELSE user_lists.track_episodes END,
                                last_known_episode = MAX(user_lists.last_known_episode, excluded.last_known_episode),
                                updated_at = MAX(user_lists.updated_at, excluded.updated_at)",
                            params![
                                item.anilist_id,
                                item.mal_id,
                                item.title_romaji,
                                item.title_russian,
                                item.cover_image,
                                status,
                                if item.favorite { 1_i64 } else { 0_i64 },
                                if item.track_episodes { 1_i64 } else { 0_i64 },
                                item.last_known_episode.max(0),
                                item.total_episodes,
                                item.average_score,
                                item.updated_at
                            ],
                        )
                        .unwrap_or(0);
                    restored += changed;
                }
            }
        }

        Ok(restored)
    }
}

fn map_download_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<DownloadTask> {
    Ok(DownloadTask {
        id: r.get(0)?,
        anilist_id: r.get(1)?,
        anime_title: r.get(2)?,
        cover_image: r.get(3)?,
        provider_id: r.get(4)?,
        voiceover_id: r.get(5)?,
        voiceover_name: r.get(6)?,
        episode: r.get::<_, f64>(7)? as f32,
        quality: r.get(8)?,
        status: r.get(9)?,
        progress_pct: r.get::<_, i64>(10)?.clamp(0, 100) as u8,
        local_path: r.get(11)?,
        file_size_bytes: r.get::<_, i64>(12)?.max(0) as u64,
        error_msg: r.get(13)?,
        created_at: r.get(14)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_and_expires_entries_with_stale_fallback() {
        let cache = SqliteCache::open_in_memory().expect("in-memory sqlite");
        let key = SqliteCache::make_key("catalog", &"page=1").expect("key");

        cache.set(&key, &vec!["Frieren", "JoJo"], DEFAULT_TTL_SECS).unwrap();
        let hit: Option<Vec<String>> = cache.get(&key).unwrap();
        assert_eq!(hit, Some(vec!["Frieren".into(), "JoJo".into()]));

        let expired_key = SqliteCache::make_key("catalog", &"expired").unwrap();
        cache.set(&expired_key, &"offline-copy", 0).unwrap();
        assert_eq!(cache.get::<String>(&expired_key).unwrap(), None);
        assert_eq!(
            cache.get_stale::<String>(&expired_key).unwrap(),
            Some("offline-copy".into())
        );
    }

    #[test]
    fn persists_exact_episode_resume_and_completion() {
        let cache = SqliteCache::open_in_memory().expect("in-memory sqlite");
        cache
            .save_watch_progress(&WatchProgress {
                anilist_id: 20474,
                title_romaji: "JoJo Stardust Crusaders".into(),
                title_russian: Some("ДжоДжо 3".into()),
                cover_image: None,
                episode: 3.0,
                position_sec: 742.5,
                duration_sec: 1440.0,
                provider_id: "animevost".into(),
                voiceover_id: "animevost:2115".into(),
                voiceover_name: "AnimeVost".into(),
                updated_at: 100,
            })
            .unwrap();

        let eps = cache.list_anime_episodes_progress(20474).unwrap();
        assert_eq!(eps.len(), 1);
        assert_eq!(eps[0].episode, 3.0);
        assert!((eps[0].position_sec - 742.5).abs() < 0.01);
        assert!(!eps[0].completed);
    }

    #[test]
    fn persists_user_lists_and_backup_roundtrip() {
        let cache = SqliteCache::open_in_memory().expect("in-memory sqlite");
        cache
            .upsert_user_list_item(&UserListItem {
                anilist_id: 20605,
                mal_id: Some(22319),
                title_romaji: "Tokyo Ghoul".into(),
                title_russian: Some("Токийский гуль".into()),
                cover_image: None,
                status: "watching".into(),
                favorite: true,
                track_episodes: true,
                last_known_episode: 5,
                total_episodes: Some(12),
                average_score: Some(78),
                updated_at: 200,
            })
            .unwrap();

        let all = cache.list_user_lists(None).unwrap();
        assert_eq!(all.len(), 1);
        assert!(all[0].favorite);
        assert_eq!(all[0].status, "watching");

        let backup = cache.export_user_backup().unwrap();
        let cache2 = SqliteCache::open_in_memory().expect("in-memory sqlite 2");
        let restored = cache2.import_user_backup(&backup).unwrap();
        assert!(restored >= 1);
        let restored_list = cache2.list_user_lists(Some("watching")).unwrap();
        assert_eq!(restored_list.len(), 1);
        assert_eq!(restored_list[0].anilist_id, 20605);
    }
}
