-- The Messages tables the reader uses (macOS 14+), with only the columns it reads. Fixtures only:
-- built per test, never a copy of anyone's chat.db.
CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, service TEXT);
CREATE TABLE chat (
  ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE, style INTEGER, service_name TEXT,
  chat_identifier TEXT, display_name TEXT
);
CREATE TABLE message (
  ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE, text TEXT, attributedBody BLOB,
  handle_id INTEGER DEFAULT 0, date INTEGER, is_from_me INTEGER DEFAULT 0, is_read INTEGER DEFAULT 0,
  service TEXT, associated_message_type INTEGER DEFAULT 0, thread_originator_guid TEXT,
  item_type INTEGER DEFAULT 0, cache_has_attachments INTEGER DEFAULT 0, error INTEGER DEFAULT 0
);
CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
CREATE TABLE attachment (
  ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT, filename TEXT, mime_type TEXT, uti TEXT,
  transfer_name TEXT, total_bytes INTEGER
);
CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
