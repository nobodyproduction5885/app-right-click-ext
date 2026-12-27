CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS clients(
 id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('owner','producer','consumer','agent')),
 token_hash TEXT UNIQUE NOT NULL,active INTEGER NOT NULL CHECK(active IN(0,1)),origin TEXT,
 created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS destinations(
 id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('collection','application')),
 revision INTEGER NOT NULL CHECK(revision>0),pinned INTEGER NOT NULL CHECK(pinned IN(0,1)),
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),parent_id TEXT REFERENCES destinations(id),
 consumer_id TEXT REFERENCES clients(id),action TEXT NOT NULL,target TEXT NOT NULL,
 accepts TEXT NOT NULL CHECK(json_valid(accepts)),position INTEGER NOT NULL,
 CHECK(id<>parent_id),CHECK(kind='collection' OR consumer_id IS NOT NULL)
) STRICT;
CREATE TABLE IF NOT EXISTS grants(
 client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
 destination_id TEXT NOT NULL REFERENCES destinations(id),
 PRIMARY KEY(client_id,destination_id)
) STRICT;
CREATE TABLE IF NOT EXISTS pairings(
 code_hash TEXT PRIMARY KEY,role TEXT NOT NULL CHECK(role IN('producer','consumer','agent')),
 name TEXT NOT NULL,grants_json TEXT NOT NULL CHECK(json_valid(grants_json)),expires_at INTEGER NOT NULL,
 client_id TEXT REFERENCES clients(id),instance_id TEXT,origin TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS captures(
 id TEXT PRIMARY KEY,producer TEXT NOT NULL REFERENCES clients(id),request_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('text','link')),content TEXT NOT NULL,source_json TEXT NOT NULL CHECK(json_valid(source_json)),
 note TEXT NOT NULL,captured_at INTEGER NOT NULL,accepted_at INTEGER NOT NULL,
 destination_id TEXT NOT NULL REFERENCES destinations(id),destination_revision INTEGER NOT NULL,
 archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN(0,1)),starred INTEGER NOT NULL DEFAULT 0 CHECK(starred IN(0,1)),
 UNIQUE(producer,request_id)
) STRICT;
CREATE TABLE IF NOT EXISTS collection_items(
 capture_id TEXT NOT NULL REFERENCES captures(id) ON DELETE CASCADE,
 destination_id TEXT NOT NULL REFERENCES destinations(id),PRIMARY KEY(capture_id,destination_id)
) STRICT;
CREATE TABLE IF NOT EXISTS deliveries(
 id TEXT PRIMARY KEY,capture_id TEXT NOT NULL REFERENCES captures(id) ON DELETE CASCADE,
 destination_id TEXT NOT NULL REFERENCES destinations(id),destination_revision INTEGER NOT NULL,
 consumer_id TEXT NOT NULL REFERENCES clients(id),action TEXT NOT NULL,target TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN('pending','claimed','retry','blocked','delivered','cancelled')),
 attempts INTEGER NOT NULL DEFAULT 0,claim_token TEXT,claim_until INTEGER,next_attempt INTEGER NOT NULL DEFAULT 0,
 result_ref TEXT,error_code TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 CHECK((state='claimed' AND claim_token IS NOT NULL AND claim_until IS NOT NULL) OR (state<>'claimed' AND claim_token IS NULL AND claim_until IS NULL))
) STRICT;
CREATE TABLE IF NOT EXISTS requests(
 producer TEXT NOT NULL REFERENCES clients(id),request_id TEXT NOT NULL,body_hash TEXT NOT NULL,
 capture_id TEXT NOT NULL,accepted_at INTEGER NOT NULL,delivery_id TEXT,PRIMARY KEY(producer,request_id)
) STRICT;
CREATE TABLE IF NOT EXISTS delivery_events(
 id INTEGER PRIMARY KEY AUTOINCREMENT,capture_id TEXT REFERENCES captures(id) ON DELETE CASCADE,
 delivery_id TEXT REFERENCES deliveries(id) ON DELETE CASCADE,kind TEXT NOT NULL,at INTEGER NOT NULL,code TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS stages(
 id TEXT PRIMARY KEY,agent_id TEXT NOT NULL REFERENCES clients(id),capture_id TEXT NOT NULL REFERENCES captures(id) ON DELETE CASCADE,
 destination_id TEXT NOT NULL REFERENCES destinations(id),revision INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN('staged','approved','rejected')),created_at INTEGER NOT NULL,delivery_id TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS captures_recent ON captures(accepted_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS captures_destination ON captures(destination_id,accepted_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS captures_archive ON captures(archived,accepted_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS deliveries_ready ON deliveries(consumer_id,state,next_attempt,created_at,id);
CREATE INDEX IF NOT EXISTS deliveries_capture ON deliveries(capture_id,created_at);
CREATE INDEX IF NOT EXISTS events_capture ON delivery_events(capture_id,id DESC);
INSERT OR IGNORE INTO destinations VALUES('inbox','Inbox','collection',1,1,1,NULL,NULL,'collect','','["text","link"]',0);
INSERT OR IGNORE INTO settings VALUES('paused','false');
PRAGMA user_version=1;
