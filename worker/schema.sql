CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  department TEXT NOT NULL,
  requested_role TEXT NOT NULL,
  role TEXT
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id),
  at TEXT NOT NULL,
  payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_deletions (
  item_id INTEGER PRIMARY KEY REFERENCES items(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  comment TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  owner TEXT PRIMARY KEY,
  chat INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reporting (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  due TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reporting_weeks (
  week TEXT PRIMARY KEY,
  due TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS report_submissions (
  week TEXT NOT NULL,
  owner TEXT NOT NULL REFERENCES users(id),
  submitted_at TEXT NOT NULL,
  PRIMARY KEY (week, owner)
);

CREATE TABLE IF NOT EXISTS report_notes (
  week TEXT NOT NULL,
  owner TEXT NOT NULL,
  slot TEXT NOT NULL,
  position INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (week, owner, slot, position)
);

CREATE TABLE IF NOT EXISTS report_drafts (
  week TEXT NOT NULL,
  owner TEXT NOT NULL,
  slot TEXT NOT NULL,
  position INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (week, owner, slot, position)
);

CREATE TABLE IF NOT EXISTS calendar_tokens (
  token TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items(id),
  author_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  text TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders (
  item_id INTEGER NOT NULL,
  due TEXT NOT NULL,
  milestone TEXT NOT NULL,
  PRIMARY KEY (item_id, due, milestone)
);

CREATE TABLE IF NOT EXISTS report_reminders (
  week TEXT NOT NULL,
  owner TEXT NOT NULL,
  milestone TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (week, owner, milestone)
);

CREATE INDEX IF NOT EXISTS idx_items_owner ON items(owner);
CREATE INDEX IF NOT EXISTS idx_comments_item ON comments(item_id);
CREATE INDEX IF NOT EXISTS idx_history_item ON history(item_id);
