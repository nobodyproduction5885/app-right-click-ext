use capture_core::{
    protocol::{new_id, now, secret, Capture, Destination, Request, Source},
    Actor, Store,
};
use serde_json::{json, Value};
struct Fixture {
    _dir: tempfile::TempDir,
    store: Store,
    owner: Actor,
}
fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path().join("captures.db")).unwrap();
    store.ensure_owner(&"a".repeat(64)).unwrap();
    Fixture {
        _dir: dir,
        store,
        owner: Actor {
            id: "owner".into(),
            role: "owner".into(),
            origin: None,
        },
    }
}
fn sample() -> Capture {
    Capture {
        protocol_version: 1,
        request_id: new_id(),
        capture_id: new_id(),
        kind: "text".into(),
        content: " exact\n🪐 相互運用性 ".into(),
        captured_at: now(),
        source: Source {
            adapter: "manual".into(),
            title: None,
            page_url: None,
            frame_url: None,
            link_url: None,
        },
        destination_id: "inbox".into(),
        destination_revision: 1,
        note: "".into(),
    }
}
fn client(f: &mut Fixture, role: &str, grants: Value) -> (Actor, Value) {
    let v = f
        .store
        .call(
            &f.owner,
            "client.create",
            &json!({"name":"Synthetic client","role":role,"grants":grants}),
        )
        .unwrap();
    (
        Actor {
            id: v["clientId"].as_str().unwrap().into(),
            role: role.into(),
            origin: None,
        },
        v,
    )
}
fn application(f: &mut Fixture, consumer: &Actor) -> Destination {
    let d = Destination {
        id: "app".into(),
        name: "Synthetic app".into(),
        kind: "application".into(),
        revision: 1,
        pinned: true,
        enabled: true,
        parent_id: None,
        consumer_id: Some(consumer.id.clone()),
        action: "capture.import".into(),
        target: "reference".into(),
        accepts: vec!["text".into(), "link".into()],
        position: 1,
    };
    f.store
        .call(&f.owner, "destination.save", &json!({"destination":d}))
        .unwrap();
    d
}
fn queued(f: &mut Fixture) -> (Actor, Capture) {
    let (c, _) = client(f, "consumer", json!([]));
    application(f, &c);
    let mut data = sample();
    data.destination_id = "app".into();
    f.store.submit(&f.owner, data.clone()).unwrap();
    (c, data)
}
#[test]
fn exact_capture_round_trip() {
    let mut f = fixture();
    let c = sample();
    let receipt = f.store.submit(&f.owner, c.clone()).unwrap();
    assert_eq!(receipt["state"], "accepted");
    let read = f.store.read(&f.owner, &c.capture_id).unwrap();
    assert_eq!(read["capture"]["content"], c.content);
    assert_eq!(read["deliveries"], json!([]));
}
#[test]
fn receipt_replay_is_duplicate_safe() {
    let mut f = fixture();
    let c = sample();
    let first = f.store.submit(&f.owner, c.clone()).unwrap();
    assert_eq!(f.store.submit(&f.owner, c).unwrap(), first);
    assert_eq!(
        f.store.call(&f.owner, "overview", &json!({})).unwrap()["total"],
        1
    );
}
#[test]
fn conflicting_replay_fails() {
    let mut f = fixture();
    let mut c = sample();
    f.store.submit(&f.owner, c.clone()).unwrap();
    c.content = "changed".into();
    assert_eq!(f.store.submit(&f.owner, c).unwrap_err().code, "CONFLICT");
}
#[test]
fn repeated_intent_is_preserved() {
    let mut f = fixture();
    f.store.submit(&f.owner, sample()).unwrap();
    f.store.submit(&f.owner, sample()).unwrap();
    assert_eq!(
        f.store.call(&f.owner, "overview", &json!({})).unwrap()["total"],
        2
    );
}
#[test]
fn annotations_do_not_change_original_request_identity() {
    let mut f = fixture();
    let c = sample();
    let first = f.store.submit(&f.owner, c.clone()).unwrap();
    f.store
        .call(
            &f.owner,
            "capture.update",
            &json!({"captureId":c.capture_id,"note":"annotation"}),
        )
        .unwrap();
    assert_eq!(f.store.submit(&f.owner, c).unwrap(), first);
}
#[test]
fn deletion_retains_receipt_tombstone() {
    let mut f = fixture();
    let c = sample();
    let receipt = f.store.submit(&f.owner, c.clone()).unwrap();
    f.store
        .call(
            &f.owner,
            "capture.delete",
            &json!({"captureId":c.capture_id,"confirm":"DELETE"}),
        )
        .unwrap();
    assert_eq!(f.store.submit(&f.owner, c.clone()).unwrap(), receipt);
    assert_eq!(
        f.store.read(&f.owner, &c.capture_id).unwrap_err().code,
        "NOT_FOUND"
    );
}
#[test]
fn paused_capture_is_not_accepted() {
    let mut f = fixture();
    f.store
        .call(&f.owner, "settings.update", &json!({"paused":true}))
        .unwrap();
    assert_eq!(
        f.store.submit(&f.owner, sample()).unwrap_err().code,
        "PAUSED"
    );
    assert_eq!(
        f.store.call(&f.owner, "overview", &json!({})).unwrap()["total"],
        0
    );
}
#[test]
fn changed_destination_cannot_silently_retarget() {
    let mut f = fixture();
    let (c, _) = client(&mut f, "consumer", json!([]));
    let mut d = application(&mut f, &c);
    d.target = "new-target".into();
    let changed = f
        .store
        .call(&f.owner, "destination.save", &json!({"destination":d}))
        .unwrap();
    assert_eq!(changed["revision"], 2);
    let mut capture = sample();
    capture.destination_id = "app".into();
    assert_eq!(
        f.store.submit(&f.owner, capture).unwrap_err().code,
        "DESTINATION_CHANGED"
    );
}
#[test]
fn claim_is_exclusive_until_expired() {
    let mut f = fixture();
    let (c, _) = queued(&mut f);
    let first = f.store.claim(&c, 10).unwrap();
    assert_eq!(first["items"].as_array().unwrap().len(), 1);
    assert_eq!(f.store.claim(&c, 10).unwrap()["items"], json!([]));
}
#[test]
fn successful_ack_marks_delivered() {
    let mut f = fixture();
    let (c, _) = queued(&mut f);
    let b = f.store.claim(&c, 1).unwrap();
    let i = &b["items"][0];
    let out=f.store.ack(&c,&json!({"deliveryId":i["deliveryId"],"claimToken":i["claimToken"],"resultRef":"synthetic:one"})).unwrap();
    assert_eq!(out["delivered"], true);
}
#[test]
fn stale_claim_ack_rejected() {
    let mut f = fixture();
    let (c, _) = queued(&mut f);
    let b = f.store.claim(&c, 1).unwrap();
    let i = &b["items"][0];
    assert_eq!(f.store.ack(&c,&json!({"deliveryId":i["deliveryId"],"claimToken":"wrong","resultRef":"synthetic:one"})).unwrap_err().code,"STALE_CLAIM");
}
#[test]
fn expired_claim_can_be_reclaimed_not_acknowledged() {
    let mut f = fixture();
    let (c, _) = queued(&mut f);
    let b = f.store.claim(&c, 1).unwrap();
    let old = b["items"][0].clone();
    f.store
        .conn
        .execute("UPDATE deliveries SET claim_until=0", [])
        .unwrap();
    let b = f.store.claim(&c, 1).unwrap();
    assert_ne!(b["items"][0]["claimToken"], old["claimToken"]);
    assert_eq!(f.store.ack(&c,&json!({"deliveryId":old["deliveryId"],"claimToken":old["claimToken"],"resultRef":"test"})).unwrap_err().code,"STALE_CLAIM");
}
#[test]
fn in_flight_destination_cannot_be_retargeted() {
    let mut f = fixture();
    let (c, _) = queued(&mut f);
    f.store.claim(&c, 1).unwrap();
    let mut d: Destination = serde_json::from_value(
        f.store
            .catalog(&f.owner)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["id"] == "app")
            .unwrap()
            .clone(),
    )
    .unwrap();
    d.target = "changed".into();
    assert_eq!(
        f.store
            .call(&f.owner, "destination.save", &json!({"destination":d}))
            .unwrap_err()
            .code,
        "BUSY"
    );
}
#[test]
fn cancellation_does_not_pretend_to_retract_claimed_delivery() {
    let mut f = fixture();
    let (c, _) = queued(&mut f);
    let b = f.store.claim(&c, 1).unwrap();
    assert_eq!(
        f.store
            .call(
                &f.owner,
                "delivery.cancel",
                &json!({"deliveryId":b["items"][0]["deliveryId"]})
            )
            .unwrap_err()
            .code,
        "BUSY"
    );
}
#[test]
fn consumer_has_no_general_capture_read() {
    let mut f = fixture();
    let (c, capture) = queued(&mut f);
    assert_eq!(
        f.store
            .call(&c, "read", &json!({"captureId":capture.capture_id}))
            .unwrap_err()
            .code,
        "FORBIDDEN"
    );
}
#[test]
fn agent_reads_only_granted_collections() {
    let mut f = fixture();
    let c = sample();
    f.store.submit(&f.owner, c.clone()).unwrap();
    let (a, _) = client(&mut f, "agent", json!([]));
    assert_eq!(
        f.store.read(&a, &c.capture_id).unwrap_err().code,
        "FORBIDDEN"
    );
    f.store
        .call(
            &f.owner,
            "client.update",
            &json!({"clientId":a.id,"active":true,"grants":["inbox"]}),
        )
        .unwrap();
    assert!(f.store.read(&a, &c.capture_id).is_ok());
}
#[test]
fn agent_cannot_approve_its_own_stage() {
    let mut f = fixture();
    let (a, _) = client(&mut f, "agent", json!(["inbox"]));
    assert_eq!(
        f.store
            .call(
                &a,
                "stage.decide",
                &json!({"stageId":"fake","approve":true})
            )
            .unwrap_err()
            .code,
        "FORBIDDEN"
    );
}
#[test]
fn stage_approval_and_delivery_are_atomically_idempotent() {
    let mut f = fixture();
    let (consumer, _) = client(&mut f, "consumer", json!([]));
    application(&mut f, &consumer);
    let (a, _) = client(&mut f, "agent", json!(["inbox", "app"]));
    let c = sample();
    f.store.submit(&f.owner, c.clone()).unwrap();
    let stage = f
        .store
        .call(
            &a,
            "stage_delivery",
            &json!({"captureId":c.capture_id,"destinationId":"app"}),
        )
        .unwrap();
    assert_eq!(f.store.claim(&consumer, 5).unwrap()["items"], json!([]));
    let decision = json!({"stageId":stage["stageId"],"approve":true});
    let first = f.store.call(&f.owner, "stage.decide", &decision).unwrap();
    let replay = f.store.call(&f.owner, "stage.decide", &decision).unwrap();
    assert_eq!(first["deliveryId"], replay["deliveryId"]);
    assert_eq!(
        f.store.claim(&consumer, 5).unwrap()["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
#[test]
fn client_revocation_blocks_authentication() {
    let mut f = fixture();
    let (c, credential) = client(&mut f, "consumer", json!([]));
    let req = Request {
        v: 1,
        id: new_id(),
        op: "claim".into(),
        args: json!({}),
        token: Some(credential["token"].as_str().unwrap().into()),
        origin: None,
    };
    assert!(f.store.authenticate(&req).is_ok());
    f.store
        .call(
            &f.owner,
            "client.update",
            &json!({"clientId":c.id,"active":false,"grants":[]}),
        )
        .unwrap();
    assert_eq!(f.store.authenticate(&req).unwrap_err().code, "REVOKED");
}
#[test]
fn pairing_retry_is_bound_to_browser_instance_and_origin() {
    let mut f = fixture();
    let code = f
        .store
        .call(&f.owner, "pairing.issue", &json!({"grants":["inbox"]}))
        .unwrap();
    let mut req = Request {
        v: 1,
        id: new_id(),
        op: "pair".into(),
        args: json!({"code":code["code"],"instanceId":"profile-1"}),
        token: None,
        origin: Some(format!("chrome-extension://{}/", "a".repeat(32))),
    };
    let first = f.store.dispatch(&req);
    assert_eq!(first["ok"], true);
    assert_eq!(f.store.dispatch(&req)["result"], first["result"]);
    req.args["instanceId"] = json!("other");
    assert_eq!(f.store.dispatch(&req)["ok"], false);
}
#[test]
fn origin_is_rechecked_on_every_browser_request() {
    let f = fixture();
    let origin = format!("chrome-extension://{}/", "a".repeat(32));
    let token = secret();
    f.store
        .conn
        .execute(
            "INSERT INTO clients VALUES('browser','Browser','producer',?1,1,?2,0)",
            rusqlite::params![capture_core::protocol::hash(&token), origin],
        )
        .unwrap();
    let mut req = Request {
        v: 1,
        id: new_id(),
        op: "catalog".into(),
        args: json!({}),
        token: Some(token),
        origin: Some(origin),
    };
    assert!(f.store.authenticate(&req).is_ok());
    req.origin = None;
    assert_eq!(f.store.authenticate(&req).unwrap_err().code, "FORBIDDEN");
}
#[test]
fn backup_reopen_preserves_exact_capture() {
    let mut f = fixture();
    let c = sample();
    f.store.submit(&f.owner, c.clone()).unwrap();
    let backup = f._dir.path().join("backup.db");
    f.store.backup_to(&backup).unwrap();
    let reopened = Store::open(&backup).unwrap();
    assert_eq!(
        reopened.read(&f.owner, &c.capture_id).unwrap()["capture"]["content"],
        c.content
    );
    assert_eq!(f.store.backup_to(&backup).unwrap_err().code, "EXISTS");
}
#[test]
fn restore_revokes_clients_and_blocks_automatic_replay() {
    let mut f = fixture();
    let (c, _) = queued(&mut f);
    let backup = f._dir.path().join("before.db");
    f.store.backup_to(&backup).unwrap();
    let pre = f._dir.path().join("pre-restore.db");
    f.store.restore_from(&backup, &pre).unwrap();
    assert_eq!(
        f.store.call(&f.owner, "overview", &json!({})).unwrap()["paused"],
        true
    );
    assert_eq!(
        f.store
            .conn
            .query_row("SELECT active FROM clients WHERE id=?1", [c.id], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        f.store
            .conn
            .query_row("SELECT state FROM deliveries", [], |r| r
                .get::<_, String>(0))
            .unwrap(),
        "blocked"
    );
    assert!(pre.exists());
}
#[test]
fn owner_acceptance_inspection_is_read_only_and_exact() {
    let mut f = fixture();
    let capture = sample();
    f.store.submit(&f.owner, capture.clone()).unwrap();
    let before = f.store.call(&f.owner, "overview", &json!({})).unwrap();
    let by_request = f
        .store
        .call(
            &f.owner,
            "acceptance.inspect",
            &json!({"requestId":capture.request_id}),
        )
        .unwrap();
    assert_eq!(by_request["captureCount"], 1);
    assert_eq!(by_request["requestCount"], 1);
    assert_eq!(by_request["inboxMembershipCount"], 1);
    assert_eq!(by_request["matches"][0]["captureId"], capture.capture_id);
    let by_content = f
        .store
        .call(
            &f.owner,
            "acceptance.inspect",
            &json!({"content":capture.content}),
        )
        .unwrap();
    assert_eq!(by_content["matches"][0]["requestId"], capture.request_id);
    assert_eq!(
        f.store.call(&f.owner, "overview", &json!({})).unwrap(),
        before
    );
}

#[test]
fn acceptance_inspection_is_owner_only_and_requires_a_filter() {
    let mut f = fixture();
    assert_eq!(
        f.store
            .call(&f.owner, "acceptance.inspect", &json!({}))
            .unwrap_err()
            .code,
        "INVALID"
    );
    let (consumer, _) = client(&mut f, "consumer", json!([]));
    assert_eq!(
        f.store
            .call(
                &consumer,
                "acceptance.inspect",
                &json!({"content":"synthetic"})
            )
            .unwrap_err()
            .code,
        "FORBIDDEN"
    );
}

#[test]
fn unknown_database_is_never_reset() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("foreign.db");
    let c = rusqlite::Connection::open(&path).unwrap();
    c.execute_batch("CREATE TABLE unrelated(value TEXT);")
        .unwrap();
    drop(c);
    match Store::open(path) {
        Err(e) => assert_eq!(e.code, "FOREIGN_DATABASE"),
        Ok(_) => panic!("Unknown database accepted"),
    };
}
#[test]
fn newer_schema_is_not_downgraded() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("newer.db");
    let c = rusqlite::Connection::open(&path).unwrap();
    c.execute_batch("PRAGMA user_version=999;").unwrap();
    drop(c);
    match Store::open(path) {
        Err(e) => assert_eq!(e.code, "NEWER_DATABASE"),
        Ok(_) => panic!("Newer database accepted"),
    };
}
