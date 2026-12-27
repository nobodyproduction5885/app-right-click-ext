use crate::{protocol::*, Error, Result};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Debug, Clone)]
pub struct Actor {
    pub id: String,
    pub role: String,
    pub origin: Option<String>,
}
pub struct Store {
    pub conn: Connection,
    path: PathBuf,
}
fn json_column(row: &Row<'_>, name: &str) -> rusqlite::Result<Value> {
    let s: String = row.get(name)?;
    serde_json::from_str(&s).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })
}
fn capture_row(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"protocolVersion":1,"captureId":row.get::<_,String>("id")?,"requestId":row.get::<_,String>("request_id")?,
 "producer":row.get::<_,String>("producer")?,"kind":row.get::<_,String>("kind")?,"content":row.get::<_,String>("content")?,
 "source":json_column(row,"source_json")?,"note":row.get::<_,String>("note")?,"capturedAt":row.get::<_,i64>("captured_at")?,
 "acceptedAt":row.get::<_,i64>("accepted_at")?,"destinationId":row.get::<_,String>("destination_id")?,"destinationRevision":row.get::<_,i64>("destination_revision")?,
 "archived":row.get::<_,i64>("archived")?==1,"starred":row.get::<_,i64>("starred")?==1}),
    )
}
fn delivery_row(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id":row.get::<_,String>("id")?,"captureId":row.get::<_,String>("capture_id")?,"destinationId":row.get::<_,String>("destination_id")?,
 "state":row.get::<_,String>("state")?,"attempts":row.get::<_,i64>("attempts")?,"resultRef":row.get::<_,Option<String>>("result_ref")?,
 "errorCode":row.get::<_,Option<String>>("error_code")?,"createdAt":row.get::<_,i64>("created_at")?,"updatedAt":row.get::<_,i64>("updated_at")?,
 "claimUntil":row.get::<_,Option<i64>>("claim_until")?}),
    )
}
fn destination_row(row: &Row<'_>) -> rusqlite::Result<Destination> {
    Ok(Destination {
        id: row.get("id")?,
        name: row.get("name")?,
        kind: row.get("kind")?,
        revision: row.get("revision")?,
        pinned: row.get::<_, i64>("pinned")? == 1,
        enabled: row.get::<_, i64>("enabled")? == 1,
        parent_id: row.get("parent_id")?,
        consumer_id: row.get("consumer_id")?,
        action: row.get("action")?,
        target: row.get("target")?,
        accepts: serde_json::from_value(json_column(row, "accepts")?).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })?,
        position: row.get("position")?,
    })
}
fn role(actor: &Actor, allowed: &[&str]) -> Result<()> {
    if allowed.contains(&actor.role.as_str()) {
        Ok(())
    } else {
        Err(Error::new(
            "FORBIDDEN",
            "This client is not authorized for that operation.",
        ))
    }
}
fn grant(conn: &Connection, actor: &Actor, destination: &str) -> Result<()> {
    if actor.role == "owner" {
        return Ok(());
    }
    let yes: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM grants WHERE client_id=?1 AND destination_id=?2)",
        params![actor.id, destination],
        |r| r.get(0),
    )?;
    if !yes {
        return Err(Error::new(
            "FORBIDDEN",
            "This destination is outside the client’s permissions.",
        ));
    }
    Ok(())
}
fn read_grant(conn: &Connection, actor: &Actor, id: &str) -> Result<()> {
    if actor.role == "owner" {
        return Ok(());
    }
    role(actor, &["agent"])?;
    let yes:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM captures c WHERE c.id=?1 AND (EXISTS(SELECT 1 FROM grants g WHERE g.client_id=?2 AND g.destination_id=c.destination_id) OR EXISTS(SELECT 1 FROM collection_items m JOIN grants g ON g.destination_id=m.destination_id WHERE m.capture_id=c.id AND g.client_id=?2)))",params![id,actor.id],|r|r.get(0))?;
    if !yes {
        return Err(Error::new(
            "FORBIDDEN",
            "Capture is outside the client’s authorized collections.",
        ));
    }
    Ok(())
}
fn destination(conn: &Connection, id: &str) -> Result<Destination> {
    conn.query_row(
        "SELECT * FROM destinations WHERE id=?1",
        [id],
        destination_row,
    )
    .optional()?
    .ok_or_else(|| Error::new("NOT_FOUND", "Destination does not exist."))
}
fn event(
    conn: &Connection,
    capture: &str,
    delivery: Option<&str>,
    kind: &str,
    code: Option<&str>,
) -> Result<()> {
    conn.execute(
        "INSERT INTO delivery_events(capture_id,delivery_id,kind,at,code) VALUES(?1,?2,?3,?4,?5)",
        params![capture, delivery, kind, now(), code],
    )?;
    Ok(())
}
fn add_delivery(conn: &Connection, capture: &str, d: &Destination, at: i64) -> Result<String> {
    let id = new_id();
    conn.execute("INSERT INTO deliveries(id,capture_id,destination_id,destination_revision,consumer_id,action,target,state,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,'pending',?8,?8)",params![id,capture,d.id,d.revision,d.consumer_id,d.action,d.target,at])?;
    event(conn, capture, Some(&id), "queued", None)?;
    Ok(id)
}
fn escaped_like(s: &str) -> String {
    format!(
        "%{}%",
        s.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    )
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(&path)?;
        // Bundle a fixed, patched engine; never fall back to the machine's SQLite.
        if rusqlite::version_number() < 3_051_003 {
            return Err(Error::new(
                "SQLITE_VERSION",
                "A patched SQLite engine is required.",
            ));
        }
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version > 1 {
            return Err(Error::new(
                "NEWER_DATABASE",
                "Database was created by a newer application. It was not changed.",
            ));
        }
        if version == 0 {
            let tables:i64=conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",[],|r|r.get(0))?;
            if tables != 0 {
                return Err(Error::new(
                    "FOREIGN_DATABASE",
                    "Refusing to initialize an unknown database.",
                ));
            }
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute_batch(include_str!("../sql/schema.sql"))?;
            tx.commit()?;
        }
        conn.busy_timeout(Duration::from_secs(3))?;
        conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;")?;
        let check: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        if check != "ok" {
            return Err(Error::new(
                "CORRUPT",
                "Database integrity check failed. No reset was performed.",
            ));
        }
        Ok(Self { conn, path })
    }
    pub fn path(&self) -> &Path {
        &self.path
    }
    pub fn ensure_owner(&self, token: &str) -> Result<()> {
        if token.len() < 64 {
            return Err(Error::new("CREDENTIAL", "Owner credential is invalid."));
        }
        let saved: Option<String> = self
            .conn
            .query_row("SELECT token_hash FROM clients WHERE id='owner'", [], |r| {
                r.get(0)
            })
            .optional()?;
        match saved {Some(v) if v!=hash(token)=>Err(Error::new("CREDENTIAL","Owner credential does not match this database. Restore the matching profile; no credential was replaced.")),Some(_)=>Ok(()),None=>{self.conn.execute("INSERT INTO clients VALUES('owner','Local owner','owner',?1,1,NULL,?2)",params![hash(token),now()])?;Ok(())}}
    }
    pub fn authenticate(&self, req: &Request) -> Result<Actor> {
        let token = req
            .token
            .as_deref()
            .ok_or_else(|| Error::new("UNAUTHORIZED", "Pair this client first."))?;
        if token.len() != 64 {
            return Err(Error::new("UNAUTHORIZED", "Invalid client credential."));
        }
        let result = self
            .conn
            .query_row(
                "SELECT id,role,active,origin FROM clients WHERE token_hash=?1",
                [hash(token)],
                |r| {
                    Ok((
                        Actor {
                            id: r.get(0)?,
                            role: r.get(1)?,
                            origin: r.get(3)?,
                        },
                        r.get::<_, i64>(2)?,
                    ))
                },
            )
            .optional()?;
        let (actor, active) = result
            .ok_or_else(|| Error::new("UNAUTHORIZED", "Client credential is not recognized."))?;
        if active == 0 {
            return Err(Error::new(
                "REVOKED",
                "Client authorization was revoked. Pair again after owner approval.",
            ));
        }
        if let Some(origin) = &actor.origin {
            if req.origin.as_deref() != Some(origin.as_str()) {
                return Err(Error::new(
                    "FORBIDDEN",
                    "Client origin does not match its pairing.",
                ));
            }
        }
        Ok(actor)
    }
    pub fn dispatch(&mut self, req: &Request) -> Value {
        match self.execute(req) {
            Ok(v) => success(&req.id, v),
            Err(e) => failure(&req.id, &e),
        }
    }
    fn execute(&mut self, req: &Request) -> Result<Value> {
        if req.v != 1 {
            return Err(Error::new(
                "VERSION",
                "Unsupported protocol. Update both components.",
            ));
        }
        if !valid_id(&req.id) || req.op.len() > 64 || !req.args.is_object() {
            return Err(Error::new("INVALID", "Invalid request envelope."));
        }
        if req.op == "hello" {
            return Ok(json!({"protocolVersion":1,"appVersion":env!("CARGO_PKG_VERSION")}));
        }
        if req.op == "pair" {
            return self.pair(&req.args, req.origin.as_deref());
        }
        let actor = self.authenticate(req)?;
        self.call(&actor, &req.op, &req.args)
    }
    pub fn call(&mut self, actor: &Actor, op: &str, args: &Value) -> Result<Value> {
        match op {
            "catalog" => self.catalog(actor),
            "submit" => {
                role(actor, &["owner", "producer"])?;
                let c: Capture = serde_json::from_value(
                    args.get("capture")
                        .cloned()
                        .ok_or_else(|| Error::new("INVALID", "Capture is required."))?,
                )?;
                self.submit(actor, c)
            }
            "receipt" => self.receipt(actor, string(args, "requestId")?),
            "open_inbox" => {
                role(actor, &["owner", "producer"])?;
                Ok(json!({"open":true}))
            }
            "list" => {
                role(actor, &["owner", "agent"])?;
                self.list(actor, args)
            }
            "read" => {
                role(actor, &["owner", "agent"])?;
                self.read(actor, string(args, "captureId")?)
            }
            "claim" => {
                role(actor, &["consumer"])?;
                self.claim(actor, integer(args, "limit", 10).clamp(1, 25))
            }
            "ack" => {
                role(actor, &["consumer"])?;
                self.ack(actor, args)
            }
            "renew" => {
                role(actor, &["consumer"])?;
                self.renew(actor, args)
            }
            "nack" => {
                role(actor, &["consumer"])?;
                self.nack(actor, args)
            }
            "stage_delivery" => {
                role(actor, &["agent"])?;
                self.stage(actor, args)
            }
            "delivery_status" => self.delivery_status(actor, string(args, "deliveryId")?),
            _ => {
                role(actor, &["owner"])?;
                self.owner_call(actor, op, args)
            }
        }
    }
    pub fn catalog(&self, actor: &Actor) -> Result<Value> {
        let mut q=self.conn.prepare("SELECT d.* FROM destinations d WHERE ?1='owner' OR EXISTS(SELECT 1 FROM grants g WHERE g.destination_id=d.id AND g.client_id=?2) ORDER BY d.position,d.name,d.id LIMIT 250")?;
        let v = q
            .query_map(params![actor.role, actor.id], destination_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(serde_json::to_value(v)?)
    }
    pub fn receipt(&self, actor: &Actor, request_id: &str) -> Result<Value> {
        let row=self.conn.query_row("SELECT capture_id,accepted_at,delivery_id FROM requests WHERE producer=?1 AND request_id=?2",params![actor.id,request_id],|r|Ok(json!({"state":"accepted","requestId":request_id,"captureId":r.get::<_,String>(0)?,"acceptedAt":r.get::<_,i64>(1)?,"deliveryId":r.get::<_,Option<String>>(2)?}))).optional()?;
        row.ok_or_else(|| Error::new("NOT_FOUND", "No durable receipt exists for this request."))
    }
    pub fn submit(&mut self, actor: &Actor, c: Capture) -> Result<Value> {
        c.validate()?;
        let body_hash = hash(&serde_json::to_string(&c)?);
        let previous: Option<String> = self
            .conn
            .query_row(
                "SELECT body_hash FROM requests WHERE producer=?1 AND request_id=?2",
                params![actor.id, c.request_id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(old) = previous {
            if old != body_hash {
                return Err(Error::new(
                    "CONFLICT",
                    "Request ID was already used for different content.",
                ));
            }
            return self.receipt(actor, &c.request_id);
        }
        let paused: String =
            self.conn
                .query_row("SELECT value FROM settings WHERE key='paused'", [], |r| {
                    r.get(0)
                })?;
        if paused == "true" {
            return Err(Error::retry("PAUSED", "Local capture delivery is paused."));
        }
        grant(&self.conn, actor, &c.destination_id)?;
        let d = destination(&self.conn, &c.destination_id)?;
        if !d.enabled {
            return Err(Error::new(
                "DESTINATION_DISABLED",
                "Destination is disabled. Original browser capture was not changed.",
            ));
        }
        if d.revision != c.destination_revision {
            return Err(Error::new(
                "DESTINATION_CHANGED",
                "Destination changed. Choose it again deliberately; content was not retargeted.",
            ));
        }
        if !d.accepts.contains(&c.kind) {
            return Err(Error::new(
                "INVALID",
                "Destination does not accept this content kind.",
            ));
        }
        let at = now();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("INSERT INTO captures(id,producer,request_id,kind,content,source_json,note,captured_at,accepted_at,destination_id,destination_revision) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",params![c.capture_id,actor.id,c.request_id,c.kind,c.content,serde_json::to_string(&c.source)?,c.note,c.captured_at,at,d.id,d.revision])?;
        let delivery = if d.kind == "application" {
            Some(add_delivery(&tx, &c.capture_id, &d, at)?)
        } else {
            tx.execute(
                "INSERT INTO collection_items VALUES(?1,?2)",
                params![c.capture_id, d.id],
            )?;
            None
        };
        tx.execute(
            "INSERT INTO requests VALUES(?1,?2,?3,?4,?5,?6)",
            params![
                actor.id,
                c.request_id,
                body_hash,
                c.capture_id,
                at,
                delivery
            ],
        )?;
        event(&tx, &c.capture_id, None, "accepted", None)?;
        tx.commit()?;
        self.receipt(actor, &c.request_id)
    }
    pub fn list(&self, actor: &Actor, args: &Value) -> Result<Value> {
        let search = args["search"].as_str().unwrap_or("");
        bounded(search, "Search", 512)?;
        let dest = args["destinationId"].as_str().unwrap_or("");
        if !dest.is_empty() {
            grant(&self.conn, actor, dest)?;
        }
        let archived = integer(args, "archived", 0).clamp(0, 1);
        let starred = args["starred"].as_bool().unwrap_or(false);
        let before = integer(&args["cursor"], "at", i64::MAX);
        let before_id = args["cursor"]["id"].as_str().unwrap_or("~");
        let status = args["status"].as_str().unwrap_or("");
        let limit = integer(args, "limit", 40).clamp(1, 50);
        let mut q=self.conn.prepare("SELECT c.*,d.name AS destination_name,(SELECT state FROM deliveries WHERE capture_id=c.id ORDER BY created_at DESC,id DESC LIMIT 1) AS delivery_state FROM captures c JOIN destinations d ON d.id=c.destination_id WHERE c.archived=?1 AND (?2=0 OR c.starred=1) AND (?3='' OR c.destination_id=?3 OR EXISTS(SELECT 1 FROM collection_items m WHERE m.capture_id=c.id AND m.destination_id=?3)) AND (c.content LIKE ?4 ESCAPE '\\' OR c.note LIKE ?4 ESCAPE '\\') AND (c.accepted_at<?5 OR (c.accepted_at=?5 AND c.id<?6)) AND (?7='owner' OR EXISTS(SELECT 1 FROM grants g WHERE g.client_id=?8 AND (g.destination_id=c.destination_id OR EXISTS(SELECT 1 FROM collection_items m WHERE m.capture_id=c.id AND m.destination_id=g.destination_id)))) AND (?9='' OR EXISTS(SELECT 1 FROM deliveries dl WHERE dl.capture_id=c.id AND (dl.state=?9 OR (?9='waiting' AND dl.state IN('pending','retry','claimed'))))) ORDER BY c.accepted_at DESC,c.id DESC LIMIT ?10")?;
        let rows=q.query_map(params![archived,if starred{1}else{0},dest,escaped_like(search),before,before_id,actor.role,actor.id,status,limit+1],|r|{
   let mut v=capture_row(r)?;v["destinationName"]=json!(r.get::<_,String>("destination_name")?);v["status"]=json!(r.get::<_,Option<String>>("delivery_state")?.unwrap_or_else(||"saved".into()));
   let full=v["content"].as_str().unwrap_or("").to_string();v["originalBytes"]=json!(full.len());v["content"]=json!(full.chars().take(320).collect::<String>());v["note"]=json!(v["note"].as_str().unwrap_or("").chars().take(160).collect::<String>());
   v["source"]=json!({"adapter":v["source"]["adapter"],"title":v["source"]["title"].as_str().unwrap_or("").chars().take(160).collect::<String>()});Ok(v)
  })?.collect::<std::result::Result<Vec<_>,_>>()?;
        let more = rows.len() > limit as usize;
        let rows: Vec<Value> = rows.into_iter().take(limit as usize).collect();
        let cursor = if more {
            rows.last()
                .map(|v| json!({"at":v["acceptedAt"],"id":v["captureId"]}))
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        Ok(json!({"items":rows,"nextCursor":cursor}))
    }
    pub fn read(&self, actor: &Actor, id: &str) -> Result<Value> {
        read_grant(&self.conn, actor, id)?;
        let capture = self
            .conn
            .query_row("SELECT * FROM captures WHERE id=?1", [id], capture_row)
            .optional()?
            .ok_or_else(|| Error::new("NOT_FOUND", "Capture is no longer available."))?;
        let mut q=self.conn.prepare("SELECT dl.* FROM deliveries dl WHERE capture_id=?1 AND (?2='owner' OR EXISTS(SELECT 1 FROM grants g WHERE g.client_id=?3 AND g.destination_id=dl.destination_id)) ORDER BY created_at DESC,id DESC LIMIT 50")?;
        let deliveries = q
            .query_map(params![id, actor.role, actor.id], delivery_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut q=self.conn.prepare("SELECT e.id,e.delivery_id,e.kind,e.at,e.code FROM delivery_events e WHERE capture_id=?1 AND (?2='owner' OR e.delivery_id IS NULL OR EXISTS(SELECT 1 FROM deliveries dl JOIN grants g ON g.destination_id=dl.destination_id WHERE dl.id=e.delivery_id AND g.client_id=?3)) ORDER BY e.id DESC LIMIT 80")?;
        let events=q.query_map(params![id,actor.role,actor.id],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"deliveryId":r.get::<_,Option<String>>(1)?,"kind":r.get::<_,String>(2)?,"at":r.get::<_,i64>(3)?,"code":r.get::<_,Option<String>>(4)?})))?.collect::<std::result::Result<Vec<_>,_>>()?;
        Ok(json!({"capture":capture,"deliveries":deliveries,"events":events}))
    }
    pub fn claim(&mut self, actor: &Actor, limit: i64) -> Result<Value> {
        let paused: String =
            self.conn
                .query_row("SELECT value FROM settings WHERE key='paused'", [], |r| {
                    r.get(0)
                })?;
        if paused == "true" {
            return Ok(json!({"items":[],"paused":true}));
        }
        let at = now();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(include_str!("../sql/expire.sql"), [at])?;
        // Revision checks happen at claim time too, not only when the producer submits.
        tx.execute("UPDATE deliveries SET state='blocked',error_code='DESTINATION_CHANGED',updated_at=?1 WHERE state IN('pending','retry') AND EXISTS(SELECT 1 FROM destinations d WHERE d.id=deliveries.destination_id AND (d.enabled=0 OR d.revision<>deliveries.destination_revision OR d.consumer_id<>deliveries.consumer_id))",[at])?;
        let ids = {
            let mut q=tx.prepare("SELECT dl.id FROM deliveries dl JOIN clients c ON c.id=dl.consumer_id WHERE dl.consumer_id=?1 AND c.active=1 AND dl.state IN('pending','retry') AND dl.next_attempt<=?2 AND EXISTS(SELECT 1 FROM grants g WHERE g.client_id=?1 AND g.destination_id=dl.destination_id) ORDER BY dl.created_at,dl.id LIMIT ?3")?;
            let rows = q
                .query_map(params![actor.id, at, limit.clamp(1, 25)], |r| {
                    r.get::<_, String>(0)
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            rows
        };
        let mut items = Vec::new();
        let mut total = 1024usize;
        for id in ids {
            let (capture_id, action, target): (String, String, String) = tx.query_row(
                "SELECT capture_id,action,target FROM deliveries WHERE id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            let capture = tx.query_row(
                "SELECT * FROM captures WHERE id=?1",
                [&capture_id],
                capture_row,
            )?;
            let token = secret();
            let size = serde_json::to_vec(&capture)?.len() + 2048;
            if total + size > MAX_FRAME - 1024 {
                if items.is_empty() {
                    tx.execute("UPDATE deliveries SET state='blocked',error_code='FRAME_LIMIT',updated_at=?1 WHERE id=?2 AND state IN('pending','retry')",params![at,id])?;
                    event(&tx, &capture_id, Some(&id), "blocked", Some("FRAME_LIMIT"))?;
                    continue;
                }
                break;
            }
            let changed = tx.execute(
                include_str!("../sql/claim.sql"),
                params![token, at + 60_000, at, id, actor.id],
            )?;
            if changed != 1 {
                continue;
            }
            total += size;
            items.push(json!({"deliveryId":id,"claimToken":token,"claimUntil":at+60_000,"action":action,"target":target,"capture":capture}));
            event(&tx, &capture_id, Some(&id), "claimed", None)?;
        }
        tx.commit()?;
        Ok(json!({"items":items,"paused":false}))
    }
    fn live_claim(&self, actor: &Actor, args: &Value) -> Result<(String, String)> {
        let id = string(args, "deliveryId")?;
        let token = string(args, "claimToken")?;
        let row=self.conn.query_row("SELECT capture_id,destination_id FROM deliveries WHERE id=?1 AND consumer_id=?2 AND state='claimed' AND claim_token=?3 AND claim_until>?4",params![id,actor.id,token,now()],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?;
        let pair = row.ok_or_else(|| {
            Error::new(
                "STALE_CLAIM",
                "Claim is no longer current. Do not acknowledge under an old token.",
            )
        })?;
        grant(&self.conn, actor, &pair.1)?;
        Ok(pair)
    }
    pub fn ack(&mut self, actor: &Actor, args: &Value) -> Result<Value> {
        let id = string(args, "deliveryId")?;
        let token = string(args, "claimToken")?;
        let result = string(args, "resultRef")?;
        bounded(result, "Result reference", 512)?;
        if result.trim().is_empty() {
            return Err(Error::new(
                "INVALID",
                "Persisted result reference is required.",
            ));
        }
        let (capture, _) = self.live_claim(actor, args)?;
        let at = now();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.execute(
            include_str!("../sql/ack.sql"),
            params![result, at, id, actor.id, token],
        )? != 1
        {
            return Err(Error::new(
                "STALE_CLAIM",
                "Claim expired before acknowledgement.",
            ));
        }
        event(&tx, &capture, Some(id), "delivered", None)?;
        tx.commit()?;
        Ok(json!({"delivered":true,"deliveryId":id,"resultRef":result}))
    }
    pub fn renew(&mut self, actor: &Actor, args: &Value) -> Result<Value> {
        self.live_claim(actor, args)?;
        let until = now() + 60_000;
        self.conn.execute(
            "UPDATE deliveries SET claim_until=?1,updated_at=?2 WHERE id=?3 AND claim_token=?4",
            params![
                until,
                now(),
                string(args, "deliveryId")?,
                string(args, "claimToken")?
            ],
        )?;
        Ok(json!({"claimUntil":until}))
    }
    pub fn nack(&mut self, actor: &Actor, args: &Value) -> Result<Value> {
        let (capture, _) = self.live_claim(actor, args)?;
        let id = string(args, "deliveryId")?;
        let code = string(args, "code")?;
        if !valid_id(code) {
            return Err(Error::new(
                "INVALID",
                "Use a bounded diagnostic code, not content or exception text.",
            ));
        }
        let retry = args["retryable"].as_bool().unwrap_or(false);
        let at = now();
        let attempts: i64 =
            self.conn
                .query_row("SELECT attempts FROM deliveries WHERE id=?1", [id], |r| {
                    r.get(0)
                })?;
        let delay = 60_000_i64
            .saturating_mul(2_i64.pow((attempts.max(1) - 1).min(4) as u32))
            .min(900_000);
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("UPDATE deliveries SET state=?1,error_code=?2,next_attempt=?3,claim_token=NULL,claim_until=NULL,updated_at=?4 WHERE id=?5 AND claim_token=?6",params![if retry{"retry"}else{"blocked"},code,at+delay,at,id,string(args,"claimToken")?])?;
        event(
            &tx,
            &capture,
            Some(id),
            if retry { "retry_scheduled" } else { "blocked" },
            Some(code),
        )?;
        tx.commit()?;
        Ok(json!({"recorded":true}))
    }
    pub fn delivery_status(&self, actor: &Actor, id: &str) -> Result<Value> {
        let (consumer, capture, dest): (String, String, String) = self
            .conn
            .query_row(
                "SELECT consumer_id,capture_id,destination_id FROM deliveries WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or_else(|| Error::new("NOT_FOUND", "Delivery was not found."))?;
        if actor.role == "consumer" {
            if actor.id != consumer {
                return Err(Error::new(
                    "FORBIDDEN",
                    "Delivery belongs to another consumer.",
                ));
            }
        } else {
            read_grant(&self.conn, actor, &capture)?;
        }
        grant(&self.conn, actor, &dest)?;
        Ok(self
            .conn
            .query_row("SELECT * FROM deliveries WHERE id=?1", [id], delivery_row)?)
    }
    fn owner_call(&mut self, actor: &Actor, op: &str, args: &Value) -> Result<Value> {
        match op {
            "overview" => {
                let total: i64 = self.conn.query_row(
                    "SELECT COUNT(*) FROM captures WHERE archived=0",
                    [],
                    |r| r.get(0),
                )?;
                let pending: i64 = self.conn.query_row(
                    "SELECT COUNT(*) FROM deliveries WHERE state IN('pending','retry','claimed')",
                    [],
                    |r| r.get(0),
                )?;
                let blocked: i64 = self.conn.query_row(
                    "SELECT COUNT(*) FROM deliveries WHERE state='blocked'",
                    [],
                    |r| r.get(0),
                )?;
                let paused: String = self.conn.query_row(
                    "SELECT value FROM settings WHERE key='paused'",
                    [],
                    |r| r.get(0),
                )?;
                let stages: i64 = self.conn.query_row(
                    "SELECT COUNT(*) FROM stages WHERE state='staged'",
                    [],
                    |r| r.get(0),
                )?;
                Ok(
                    json!({"total":total,"pending":pending,"blocked":blocked,"staged":stages,"paused":paused=="true","sqliteVersion":rusqlite::version(),"protocolVersion":1}),
                )
            }
            "settings.update" => {
                let paused = args["paused"]
                    .as_bool()
                    .ok_or_else(|| Error::new("INVALID", "Paused must be true or false."))?;
                self.conn.execute(
                    "UPDATE settings SET value=?1 WHERE key='paused'",
                    [if paused { "true" } else { "false" }],
                )?;
                Ok(json!({"paused":paused}))
            }
            "destination.save" => self.save_destination(args),
            "clients" => self.clients(),
            "client.create" => self.create_client(args),
            "client.update" => self.update_client(args),
            "pairing.issue" => self.issue_pairing(args),
            "capture.update" => self.update_capture(args),
            "capture.delete" => self.delete_capture(args),
            "capture.route" => self.route(args),
            "delivery.retry" => self.retry_delivery(args),
            "delivery.cancel" => self.cancel_delivery(args),
            "stages" => self.stages(),
            "stage.decide" => self.decide_stage(args),
            "export.page" => self.export_page(actor, args),
            "acceptance.inspect" => self.acceptance_inspect(args),
            "health" => {
                let check: String = self
                    .conn
                    .query_row("PRAGMA quick_check", [], |r| r.get(0))?;
                Ok(
                    json!({"integrity":check,"sqliteVersion":rusqlite::version(),"protocolVersion":1,"databasePath":self.path,"schemaVersion":1}),
                )
            }
            _ => Err(Error::new(
                "UNKNOWN_OPERATION",
                "Operation is not part of the capture protocol.",
            )),
        }
    }
    fn acceptance_inspect(&self, args: &Value) -> Result<Value> {
        let request_id = args["requestId"].as_str().unwrap_or("");
        let content = args["content"].as_str().unwrap_or("");
        if request_id.is_empty() && content.is_empty() {
            return Err(Error::new(
                "INVALID",
                "Acceptance inspection requires requestId and/or exact content.",
            ));
        }
        if !request_id.is_empty() && !valid_id(request_id) {
            return Err(Error::new("INVALID", "Acceptance request ID is invalid."));
        }
        bounded(content, "Acceptance content", 128 * 1024)?;
        let mut query = self.conn.prepare(
            "SELECT id,producer,request_id,destination_id FROM captures WHERE (?1='' OR request_id=?1) AND (?2='' OR content=?2) ORDER BY accepted_at,id LIMIT 11",
        )?;
        let matches = query
            .query_map(params![request_id, content], |row| {
                Ok(json!({
                    "captureId":row.get::<_,String>(0)?,
                    "producerId":row.get::<_,String>(1)?,
                    "requestId":row.get::<_,String>(2)?,
                    "destinationId":row.get::<_,String>(3)?
                }))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        if matches.len() > 10 {
            return Err(Error::new(
                "LIMIT",
                "Acceptance inspection matched more than ten captures; use a more specific filter.",
            ));
        }
        let request_count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM requests r JOIN captures c ON c.id=r.capture_id WHERE (?1='' OR c.request_id=?1) AND (?2='' OR c.content=?2)",
            params![request_id, content],
            |row| row.get(0),
        )?;
        let inbox_membership_count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM collection_items m JOIN captures c ON c.id=m.capture_id WHERE m.destination_id='inbox' AND (?1='' OR c.request_id=?1) AND (?2='' OR c.content=?2)",
            params![request_id, content],
            |row| row.get(0),
        )?;
        Ok(json!({
            "captureCount":matches.len(),
            "requestCount":request_count,
            "inboxMembershipCount":inbox_membership_count,
            "matches":matches
        }))
    }

    pub fn save_destination(&mut self, args: &Value) -> Result<Value> {
        let mut d: Destination = serde_json::from_value(args["destination"].clone())?;
        d.validate()?;
        let old = self
            .conn
            .query_row(
                "SELECT * FROM destinations WHERE id=?1",
                [&d.id],
                destination_row,
            )
            .optional()?;
        if d.id == "inbox"
            && (d.kind != "collection"
                || d.parent_id.is_some()
                || !d.enabled
                || !d.target.is_empty()
                || d.action != "collect"
                || d.accepts != vec!["text".to_string(), "link".to_string()])
        {
            return Err(Error::new(
                "INVALID",
                "The permanent Inbox cannot change its capture meaning.",
            ));
        }
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM destinations", [], |r| r.get(0))?;
        if old.is_none() && count >= 250 {
            return Err(Error::new("LIMIT", "Destination limit reached."));
        }
        let mut parent = d.parent_id.clone();
        let mut depth = 0;
        while let Some(id) = parent {
            if id == d.id || depth > 20 {
                return Err(Error::new(
                    "CYCLE",
                    "Destination hierarchy contains a cycle or is too deep.",
                ));
            }
            parent = destination(&self.conn, &id)?.parent_id;
            depth += 1;
        }
        if d.kind == "application" {
            let consumer: bool = self.conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM clients WHERE id=?1 AND role='consumer' AND active=1)",
                [d.consumer_id.as_deref().unwrap_or("")],
                |r| r.get(0),
            )?;
            if !consumer {
                return Err(Error::new("INVALID", "Choose an active consumer client."));
            }
        }
        let changed = if let Some(old) = &old {
            if old.revision != d.revision {
                return Err(Error::new(
                    "CONFLICT",
                    "Destination changed since it was opened. Refresh and try again.",
                ));
            }
            let semantic = old.kind != d.kind
                || old.consumer_id != d.consumer_id
                || old.action != d.action
                || old.target != d.target
                || old.accepts != d.accepts
                || old.enabled != d.enabled;
            if semantic {
                d.revision += 1;
            }
            semantic
        } else {
            d.revision = 1;
            false
        };
        let at = now();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(include_str!("../sql/expire.sql"), [at])?;
        if changed {
            let busy:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM deliveries WHERE destination_id=?1 AND state='claimed')",[&d.id],|r|r.get(0))?;
            if busy {
                return Err(Error::new("BUSY","A delivery is in flight. Wait for acknowledgement or claim expiry before retargeting."));
            }
        }
        tx.execute("INSERT INTO destinations VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,revision=excluded.revision,pinned=excluded.pinned,enabled=excluded.enabled,parent_id=excluded.parent_id,consumer_id=excluded.consumer_id,action=excluded.action,target=excluded.target,accepts=excluded.accepts,position=excluded.position",params![d.id,d.name,d.kind,d.revision,d.pinned as i64,d.enabled as i64,d.parent_id,d.consumer_id,d.action,d.target,serde_json::to_string(&d.accepts)?,d.position])?;
        if changed {
            tx.execute("UPDATE deliveries SET state='blocked',error_code='DESTINATION_CHANGED',updated_at=?1 WHERE destination_id=?2 AND state IN('pending','retry')",params![at,d.id])?;
        }
        if args["allowBrowsers"].as_bool() == Some(true) {
            tx.execute("INSERT OR IGNORE INTO grants SELECT id,?1 FROM clients WHERE role='producer' AND active=1",[&d.id])?;
        }
        if let Some(consumer) = &d.consumer_id {
            tx.execute(
                "INSERT OR IGNORE INTO grants VALUES(?1,?2)",
                params![consumer, d.id],
            )?;
        }
        tx.commit()?;
        Ok(serde_json::to_value(d)?)
    }
    fn grants_for(&self, id: &str) -> Result<Vec<String>> {
        let mut q = self.conn.prepare(
            "SELECT destination_id FROM grants WHERE client_id=?1 ORDER BY destination_id",
        )?;
        let rows = q
            .query_map([id], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }
    fn clients(&self) -> Result<Value> {
        let mut q=self.conn.prepare("SELECT id,name,role,active,created_at FROM clients WHERE role<>'owner' ORDER BY created_at DESC")?;
        let rows = q
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut clients = Vec::new();
        for (id, name, role, active, at) in rows {
            clients.push(json!({"id":id,"name":name,"role":role,"active":active==1,"grants":self.grants_for(&id)?,"createdAt":at}));
        }
        Ok(json!(clients))
    }
    fn grant_list(&self, args: &Value) -> Result<Vec<String>> {
        let grants: Vec<String> =
            serde_json::from_value(args.get("grants").cloned().unwrap_or(json!([])))?;
        if grants.len() > 250 {
            return Err(Error::new("LIMIT", "Too many grants."));
        }
        for id in &grants {
            destination(&self.conn, id)?;
        }
        Ok(grants)
    }
    fn create_client(&mut self, args: &Value) -> Result<Value> {
        let name = string(args, "name")?;
        bounded(name, "Client name", 160)?;
        let role = string(args, "role")?;
        if !matches!(role, "consumer" | "agent") {
            return Err(Error::new(
                "INVALID",
                "Use pairing for browsers. Direct clients must be consumer or agent.",
            ));
        }
        let grants = self.grant_list(args)?;
        let id = new_id();
        let token = secret();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO clients VALUES(?1,?2,?3,?4,1,NULL,?5)",
            params![id, name, role, hash(&token), now()],
        )?;
        for d in &grants {
            tx.execute("INSERT INTO grants VALUES(?1,?2)", params![id, d])?;
        }
        tx.commit()?;
        Ok(
            json!({"clientId":id,"token":token,"role":role,"name":name,"grants":grants,"protocolVersion":1}),
        )
    }
    fn update_client(&mut self, args: &Value) -> Result<Value> {
        let id = string(args, "clientId")?;
        if id == "owner" {
            return Err(Error::new(
                "FORBIDDEN",
                "Owner credential cannot be revoked through client settings.",
            ));
        }
        let exists: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM clients WHERE id=?1)",
            [id],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(Error::new("NOT_FOUND", "Client no longer exists."));
        }
        let grants = self.grant_list(args)?;
        let active = args["active"]
            .as_bool()
            .ok_or_else(|| Error::new("INVALID", "Active must be true or false."))?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "UPDATE clients SET active=?1 WHERE id=?2",
            params![active as i64, id],
        )?;
        tx.execute("DELETE FROM grants WHERE client_id=?1", [id])?;
        for d in &grants {
            tx.execute("INSERT INTO grants VALUES(?1,?2)", params![id, d])?;
        }
        tx.commit()?;
        Ok(json!({"updated":true}))
    }
    fn issue_pairing(&mut self, args: &Value) -> Result<Value> {
        let grants = self.grant_list(args)?;
        if !grants.contains(&"inbox".to_string()) {
            return Err(Error::new("INVALID", "Browser pairing must include Inbox."));
        }
        let code = secret();
        let expires = now() + 10 * 60_000;
        self.conn
            .execute("DELETE FROM pairings WHERE expires_at<?1", [now()])?;
        self.conn.execute("INSERT INTO pairings(code_hash,role,name,grants_json,expires_at) VALUES(?1,'producer','Edge capture',?2,?3)",params![hash(&code),serde_json::to_string(&grants)?,expires])?;
        Ok(json!({"code":code,"expiresAt":expires}))
    }
    fn pair(&mut self, args: &Value, origin: Option<&str>) -> Result<Value> {
        let code = string(args, "code")?;
        if code.len() != 64 {
            return Err(Error::new("PAIRING", "Invalid pairing code."));
        }
        let instance = string(args, "instanceId")?;
        if !valid_id(instance) {
            return Err(Error::new("PAIRING", "Invalid browser instance."));
        }
        let origin = origin
            .ok_or_else(|| Error::new("PAIRING", "A verified extension origin is required."))?;
        let ext = origin
            .strip_prefix("chrome-extension://")
            .and_then(|s| s.strip_suffix('/'))
            .unwrap_or("");
        if ext.len() != 32 || !ext.bytes().all(|c| (b'a'..=b'p').contains(&c)) {
            return Err(Error::new("PAIRING", "Invalid extension origin."));
        }
        let row=self.conn.query_row("SELECT grants_json,expires_at,client_id,instance_id,origin FROM pairings WHERE code_hash=?1",[hash(code)],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?))).optional()?.ok_or_else(||Error::new("PAIRING","Pairing code was not found."))?;
        if row.1 < now() {
            return Err(Error::new(
                "PAIRING",
                "Pairing code expired. Generate a new code in the companion.",
            ));
        }
        // Deterministic recovery only for this code, browser instance and origin. The raw code is never stored.
        let token = hash(&format!("capture-pair-v1:{code}:{instance}:{origin}"));
        if let Some(id) = row.2 {
            if row.3.as_deref() != Some(instance) || row.4.as_deref() != Some(origin) {
                return Err(Error::new("PAIRING", "Pairing code has already been used."));
            }
            let active: bool =
                self.conn
                    .query_row("SELECT active=1 FROM clients WHERE id=?1", [&id], |r| {
                        r.get(0)
                    })?;
            if !active {
                return Err(Error::new("REVOKED", "Paired client was revoked."));
            }
            return Ok(json!({"clientId":id,"token":token}));
        }
        let grants: Vec<String> = serde_json::from_str(&row.0)?;
        let id = new_id();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO clients VALUES(?1,'Edge capture','producer',?2,1,?3,?4)",
            params![id, hash(&token), origin, now()],
        )?;
        for d in grants {
            tx.execute("INSERT INTO grants VALUES(?1,?2)", params![id, d])?;
        }
        tx.execute(
            "UPDATE pairings SET client_id=?1,instance_id=?2,origin=?3 WHERE code_hash=?4",
            params![id, instance, origin, hash(code)],
        )?;
        tx.commit()?;
        Ok(json!({"clientId":id,"token":token}))
    }
    fn update_capture(&mut self, args: &Value) -> Result<Value> {
        let id = string(args, "captureId")?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(v) = args["archived"].as_bool() {
            tx.execute(
                "UPDATE captures SET archived=?1 WHERE id=?2",
                params![v as i64, id],
            )?;
        }
        if let Some(v) = args["starred"].as_bool() {
            tx.execute(
                "UPDATE captures SET starred=?1 WHERE id=?2",
                params![v as i64, id],
            )?;
        }
        if let Some(note) = args["note"].as_str() {
            bounded(note, "Note", 8192)?;
            tx.execute("UPDATE captures SET note=?1 WHERE id=?2", params![note, id])?;
        }
        tx.commit()?;
        Ok(json!({"updated":true}))
    }
    fn delete_capture(&mut self, args: &Value) -> Result<Value> {
        if args["confirm"].as_str() != Some("DELETE") {
            return Err(Error::new(
                "CONFIRM",
                "Explicit deletion confirmation is required.",
            ));
        }
        let id = string(args, "captureId")?;
        let busy:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM deliveries WHERE capture_id=?1 AND state IN('pending','retry','claimed'))",[id],|r|r.get(0))?;
        if busy {
            return Err(Error::new(
                "BUSY",
                "Cancel unfinished deliveries before deleting this local capture.",
            ));
        }
        self.conn
            .execute("DELETE FROM captures WHERE id=?1", [id])?;
        Ok(json!({"deleted":true,"destinationCopiesUnaffected":true}))
    }
    fn route(&mut self, args: &Value) -> Result<Value> {
        let id = string(args, "captureId")?;
        let d = destination(&self.conn, string(args, "destinationId")?)?;
        if !d.enabled || d.revision != integer(args, "destinationRevision", 0) {
            return Err(Error::new(
                "DESTINATION_CHANGED",
                "Destination is disabled or changed.",
            ));
        }
        let kind: String = self
            .conn
            .query_row("SELECT kind FROM captures WHERE id=?1", [id], |r| r.get(0))
            .optional()?
            .ok_or_else(|| Error::new("NOT_FOUND", "Capture no longer exists."))?;
        if !d.accepts.contains(&kind) {
            return Err(Error::new(
                "INVALID",
                "Destination does not accept this content kind.",
            ));
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let delivery = if d.kind == "collection" {
            tx.execute(
                "INSERT OR IGNORE INTO collection_items VALUES(?1,?2)",
                params![id, d.id],
            )?;
            None
        } else {
            Some(add_delivery(&tx, id, &d, now())?)
        };
        event(&tx, id, delivery.as_deref(), "routed", None)?;
        tx.commit()?;
        Ok(json!({"saved":true,"deliveryId":delivery}))
    }
    fn retry_delivery(&mut self, args: &Value) -> Result<Value> {
        let id = string(args, "deliveryId")?;
        let (dest, rev, state): (String, i64, String) = self
            .conn
            .query_row(
                "SELECT destination_id,destination_revision,state FROM deliveries WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or_else(|| Error::new("NOT_FOUND", "Delivery not found."))?;
        if !matches!(state.as_str(), "blocked" | "retry" | "pending") {
            return Err(Error::new(
                "STATE",
                "Only waiting or blocked deliveries can be retried.",
            ));
        }
        let d = destination(&self.conn, &dest)?;
        if !d.enabled || d.revision != rev {
            return Err(Error::new("DESTINATION_CHANGED","Cancel the old delivery and explicitly route the capture to the revised destination."));
        }
        self.conn.execute("UPDATE deliveries SET state='pending',error_code=NULL,next_attempt=0,updated_at=?1 WHERE id=?2",params![now(),id])?;
        Ok(json!({"retried":true}))
    }
    fn cancel_delivery(&mut self, args: &Value) -> Result<Value> {
        let id = string(args, "deliveryId")?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(include_str!("../sql/expire.sql"), [now()])?;
        let (state, capture): (String, String) = tx
            .query_row(
                "SELECT state,capture_id FROM deliveries WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| Error::new("NOT_FOUND", "Delivery not found."))?;
        if state == "claimed" {
            return Err(Error::new(
                "BUSY",
                "Delivery is already in flight. Cancellation cannot retract an import.",
            ));
        }
        if state == "delivered" {
            return Err(Error::new(
                "STATE",
                "Delivered content must be managed in its destination application.",
            ));
        }
        tx.execute("UPDATE deliveries SET state='cancelled',error_code=NULL,claim_token=NULL,claim_until=NULL,updated_at=?1 WHERE id=?2",params![now(),id])?;
        event(&tx, &capture, Some(id), "cancelled", None)?;
        tx.commit()?;
        Ok(json!({"cancelled":true}))
    }
    fn stage(&mut self, actor: &Actor, args: &Value) -> Result<Value> {
        let capture = string(args, "captureId")?;
        read_grant(&self.conn, actor, capture)?;
        let d = destination(&self.conn, string(args, "destinationId")?)?;
        grant(&self.conn, actor, &d.id)?;
        let id = new_id();
        self.conn.execute(
            "INSERT INTO stages VALUES(?1,?2,?3,?4,?5,'staged',?6,NULL)",
            params![id, actor.id, capture, d.id, d.revision, now()],
        )?;
        Ok(json!({"stageId":id,"state":"staged","requiresOwnerApproval":true}))
    }
    fn stages(&self) -> Result<Value> {
        let mut q=self.conn.prepare("SELECT s.*,c.name AS client_name,d.name AS destination_name FROM stages s JOIN clients c ON c.id=s.agent_id JOIN destinations d ON d.id=s.destination_id WHERE s.state='staged' ORDER BY s.created_at LIMIT 100")?;
        let rows=q.query_map([],|r|Ok(json!({"id":r.get::<_,String>("id")?,"captureId":r.get::<_,String>("capture_id")?,"destinationId":r.get::<_,String>("destination_id")?,"destinationName":r.get::<_,String>("destination_name")?,"agent":r.get::<_,String>("client_name")?,"createdAt":r.get::<_,i64>("created_at")?})))?.collect::<std::result::Result<Vec<_>,_>>()?;
        Ok(json!(rows))
    }
    fn decide_stage(&mut self, args: &Value) -> Result<Value> {
        let id = string(args, "stageId")?;
        let approve = args["approve"]
            .as_bool()
            .ok_or_else(|| Error::new("INVALID", "Approval decision is required."))?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (capture,dest,rev,agent,state,existing):(String,String,i64,String,String,Option<String>)=tx.query_row("SELECT capture_id,destination_id,revision,agent_id,state,delivery_id FROM stages WHERE id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional()?.ok_or_else(||Error::new("NOT_FOUND","Stage does not exist."))?;
        if state != "staged" {
            if (approve && state == "approved") || (!approve && state == "rejected") {
                return Ok(json!({"state":state,"deliveryId":existing}));
            }
            return Err(Error::new(
                "STATE",
                "Stage already has a different decision.",
            ));
        }
        if !approve {
            tx.execute("UPDATE stages SET state='rejected' WHERE id=?1", [id])?;
            tx.commit()?;
            return Ok(json!({"state":"rejected"}));
        }
        let active: bool =
            tx.query_row("SELECT active=1 FROM clients WHERE id=?1", [&agent], |r| {
                r.get(0)
            })?;
        if !active {
            return Err(Error::new(
                "REVOKED",
                "Staging client is no longer authorized.",
            ));
        }
        let actor = Actor {
            id: agent,
            role: "agent".into(),
            origin: None,
        };
        read_grant(&tx, &actor, &capture)?;
        grant(&tx, &actor, &dest)?;
        let d = destination(&tx, &dest)?;
        if !d.enabled || d.revision != rev {
            return Err(Error::new(
                "DESTINATION_CHANGED",
                "Destination changed since this delivery was staged.",
            ));
        }
        let kind: String =
            tx.query_row("SELECT kind FROM captures WHERE id=?1", [&capture], |r| {
                r.get(0)
            })?;
        if !d.accepts.contains(&kind) {
            return Err(Error::new(
                "INVALID",
                "Destination does not accept this content kind.",
            ));
        }
        let delivery = if d.kind == "collection" {
            tx.execute(
                "INSERT OR IGNORE INTO collection_items VALUES(?1,?2)",
                params![capture, d.id],
            )?;
            None
        } else {
            Some(add_delivery(&tx, &capture, &d, now())?)
        };
        tx.execute(
            "UPDATE stages SET state='approved',delivery_id=?1 WHERE id=?2",
            params![delivery, id],
        )?;
        event(&tx, &capture, delivery.as_deref(), "stage_approved", None)?;
        tx.commit()?;
        Ok(json!({"state":"approved","deliveryId":delivery}))
    }
    fn export_page(&self, actor: &Actor, args: &Value) -> Result<Value> {
        let mut query = args.clone();
        query["limit"] = json!(1);
        let page = self.list(actor, &query)?;
        let mut items = Vec::new();
        if let Some(rows) = page["items"].as_array() {
            for row in rows {
                items.push(self.read(actor, row["captureId"].as_str().unwrap_or(""))?);
            }
        }
        Ok(json!({"format":"nobodyworld-captures/1","items":items,"nextCursor":page["nextCursor"]}))
    }
    pub fn backup_to(&self, path: &Path) -> Result<()> {
        if path.exists() {
            return Err(Error::new(
                "EXISTS",
                "Choose a new backup filename. Existing files are never overwritten.",
            ));
        }
        let temp = path.with_extension(format!("{}.partial", new_id()));
        let result = (|| -> Result<()> {
            let mut target = Connection::open(&temp)?;
            let backup = rusqlite::backup::Backup::new(&self.conn, &mut target)?;
            backup.run_to_completion(128, Duration::from_millis(5), None)?;
            drop(backup);
            let ok: String = target.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
            if ok != "ok" {
                return Err(Error::new("CORRUPT", "Backup did not pass verification."));
            }
            drop(target);
            // A hard link creates the final name without replacing a concurrently created file.
            std::fs::hard_link(&temp, path)?;
            std::fs::remove_file(&temp)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        result
    }
    pub fn restore_from(&mut self, path: &Path, backup_path: &Path) -> Result<()> {
        let source = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let version: i64 = source.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        let ok: String = source.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        if version != 1 || ok != "ok" {
            return Err(Error::new(
                "INVALID_BACKUP",
                "Backup is not a healthy compatible capture database.",
            ));
        }
        fn schema(conn: &Connection) -> Result<Vec<(String, String, String)>> {
            let mut q=conn.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")?;
            let rows = q
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(rows)
        }
        if schema(&source)? != schema(&self.conn)? {
            return Err(Error::new(
                "INVALID_BACKUP",
                "Backup schema does not match this application.",
            ));
        }
        let owner_hash: String =
            self.conn
                .query_row("SELECT token_hash FROM clients WHERE id='owner'", [], |r| {
                    r.get(0)
                })?;
        self.backup_to(backup_path)?;
        // Prepare a safe snapshot BEFORE replacing live storage. A crash must never
        // restore active credentials or automatically runnable historical deliveries.
        let stage_path = self
            .path
            .with_extension(format!("restore-{}.partial", new_id()));
        let outcome = (|| -> Result<()> {
            let mut staged = Connection::open(&stage_path)?;
            {
                let b = rusqlite::backup::Backup::new(&source, &mut staged)?;
                b.run_to_completion(128, Duration::from_millis(5), None)?;
            }
            staged.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;")?;
            let tx = staged.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute("UPDATE settings SET value='true' WHERE key='paused'", [])?;
            tx.execute("UPDATE clients SET active=0 WHERE role<>'owner'", [])?;
            let updated = tx.execute(
                "UPDATE clients SET token_hash=?1,active=1 WHERE id='owner'",
                [owner_hash],
            )?;
            if updated != 1 {
                return Err(Error::new(
                    "INVALID_BACKUP",
                    "Backup has no valid owner identity.",
                ));
            }
            tx.execute("DELETE FROM pairings", [])?;
            tx.execute("UPDATE deliveries SET state='blocked',claim_token=NULL,claim_until=NULL,error_code='RESTORE_RECONCILE' WHERE state IN('pending','retry','claimed')",[])?;
            tx.execute(
                "UPDATE stages SET state='rejected' WHERE state='staged'",
                [],
            )?;
            tx.commit()?;
            let check: String = staged.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
            if check != "ok" {
                return Err(Error::new(
                    "CORRUPT",
                    "Prepared recovery snapshot failed verification.",
                ));
            }
            {
                let b = rusqlite::backup::Backup::new(&staged, &mut self.conn)?;
                b.run_to_completion(128, Duration::from_millis(5), None)?;
            }
            self.conn.execute_batch(
                "PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;",
            )?;
            Ok(())
        })();
        let _ = std::fs::remove_file(&stage_path);
        outcome
    }
}
