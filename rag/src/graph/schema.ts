import type Database from 'better-sqlite3';

const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );`,
  `CREATE TABLE IF NOT EXISTS entities (
     id TEXT PRIMARY KEY,
     type TEXT NOT NULL,
     name TEXT NOT NULL,
     normalized TEXT NOT NULL,
     mentions INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
   );`,
  `CREATE INDEX IF NOT EXISTS idx_entities_normalized ON entities(normalized);`,
  `CREATE INDEX IF NOT EXISTS idx_entities_type ON entities(type);`,
  `CREATE TABLE IF NOT EXISTS entity_aliases (
     entity_id TEXT NOT NULL,
     alias TEXT NOT NULL,
     PRIMARY KEY (entity_id, alias),
     FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE
   );`,
  `CREATE INDEX IF NOT EXISTS idx_entity_aliases_alias ON entity_aliases(alias);`,
  `CREATE TABLE IF NOT EXISTS edges (
     src TEXT NOT NULL,
     dst TEXT NOT NULL,
     rel TEXT NOT NULL,
     weight REAL NOT NULL DEFAULT 1.0,
     PRIMARY KEY (src, dst, rel),
     FOREIGN KEY (src) REFERENCES entities(id) ON DELETE CASCADE,
     FOREIGN KEY (dst) REFERENCES entities(id) ON DELETE CASCADE
   );`,
  `CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(src);`,
  `CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst);`,
  `CREATE TABLE IF NOT EXISTS chunk_entities (
     chunk_id TEXT NOT NULL,
     entity_id TEXT NOT NULL,
     file_path TEXT NOT NULL,
     PRIMARY KEY (chunk_id, entity_id),
     FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE
   );`,
  `CREATE INDEX IF NOT EXISTS idx_chunk_entities_entity ON chunk_entities(entity_id);`,
  `CREATE INDEX IF NOT EXISTS idx_chunk_entities_file ON chunk_entities(file_path);`,
  `CREATE TABLE IF NOT EXISTS extractions_cache (
     chunk_id TEXT PRIMARY KEY,
     facts_json TEXT NOT NULL,
     extracted_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
   );`,
  // Add type to entity_aliases so alias lookup is scoped per entity type
  // (prevents cross-type alias collisions, e.g. person "ada" vs project "ada").
  `ALTER TABLE entity_aliases ADD COLUMN type TEXT;
   UPDATE entity_aliases SET type = (SELECT type FROM entities WHERE entities.id = entity_aliases.entity_id) WHERE type IS NULL;
   CREATE INDEX IF NOT EXISTS idx_entity_aliases_type_alias ON entity_aliases(type, alias);`,
];

export function migrate(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(MIGRATIONS[0]);
  const currentRow = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get() as
    | { value: string }
    | undefined;
  let current = 0;
  if (currentRow) {
    const parsed = parseInt(currentRow.value, 10);
    if (Number.isFinite(parsed)) current = parsed;
  }
  if (current >= MIGRATIONS.length) return;
  const from = Math.max(current, 1);
  const txn = db.transaction(() => {
    for (let i = from; i < MIGRATIONS.length; i++) db.exec(MIGRATIONS[i]);
    db.prepare(
      "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).run(String(MIGRATIONS.length));
  });
  txn();
}
