-- Base D1 du Chroniqueur. Les identifiants Discord sont stockés en texte
-- (ils dépassent la précision des nombres JavaScript).
CREATE TABLE IF NOT EXISTS chapters (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    number      INTEGER NOT NULL,
    title       TEXT    NOT NULL,
    text        TEXT    NOT NULL,
    raw_input   TEXT    NOT NULL,
    author_id   TEXT    NOT NULL,  -- '0' = prologue, '-1' = inconnu (chapitre restauré)
    author_name TEXT    NOT NULL,
    created_at  TEXT    NOT NULL,
    message_id  TEXT,              -- message du salon de lore où le chapitre est publié
    UNIQUE (guild_id, number)
);
CREATE INDEX IF NOT EXISTS chapters_message ON chapters (message_id);

-- Sélections en cours dans /lore gerer (entre le choix dans le menu et la confirmation).
CREATE TABLE IF NOT EXISTS selections (
    key         TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    chapter_ids TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
