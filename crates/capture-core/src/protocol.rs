use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
pub const MAX_FRAME: usize = 256 * 1024;
pub const MAX_TEXT: usize = 128 * 1024;
pub const VERSION: u32 = 1;
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub adapter: String,
    #[serde(rename = "pageUrl", skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    #[serde(rename = "frameUrl", skip_serializing_if = "Option::is_none")]
    pub frame_url: Option<String>,
    #[serde(rename = "linkUrl", skip_serializing_if = "Option::is_none")]
    pub link_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Capture {
    pub protocol_version: u32,
    pub request_id: String,
    pub capture_id: String,
    pub kind: String,
    pub content: String,
    pub captured_at: i64,
    pub source: Source,
    pub destination_id: String,
    pub destination_revision: i64,
    pub note: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Destination {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub revision: i64,
    pub pinned: bool,
    pub enabled: bool,
    pub parent_id: Option<String>,
    pub consumer_id: Option<String>,
    pub action: String,
    pub target: String,
    pub accepts: Vec<String>,
    pub position: i64,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub v: u32,
    pub id: String,
    pub op: String,
    #[serde(default)]
    pub args: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
}
pub fn success(id: &str, value: Value) -> Value {
    json!({"v":1,"id":id,"ok":true,"result":value})
}
pub fn failure(id: &str, error: &Error) -> Value {
    json!({"v":1,"id":id,"ok":false,"error":{"code":error.code,"message":error.message,"retryable":error.retryable}})
}
pub fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn secret() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}
pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 96
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c))
}
pub fn bounded(s: &str, name: &str, max: usize) -> Result<()> {
    if s.len() > max {
        return Err(Error::new(
            "TOO_LARGE",
            format!("{name} exceeds its byte limit."),
        ));
    }
    Ok(())
}
pub fn valid_url(s: &str) -> bool {
    if s.len() > 8192 {
        return false;
    }
    match url::Url::parse(s) {
        Ok(u) => {
            matches!(u.scheme(), "http" | "https")
                && u.has_host()
                && u.username().is_empty()
                && u.password().is_none()
        }
        Err(_) => false,
    }
}
impl Capture {
    pub fn validate(&self) -> Result<()> {
        if self.protocol_version != VERSION {
            return Err(Error::new("VERSION", "Unsupported capture protocol."));
        }
        for id in [&self.request_id, &self.capture_id, &self.destination_id] {
            if !valid_id(id) {
                return Err(Error::new("INVALID", "Invalid capture identifier."));
            }
        }
        if !matches!(self.kind.as_str(), "text" | "link") {
            return Err(Error::new("INVALID", "Unsupported capture kind."));
        }
        bounded(&self.content, "Content", MAX_TEXT)?;
        bounded(&self.note, "Note", 8192)?;
        if self.content.trim().is_empty() {
            return Err(Error::new("EMPTY", "Capture is empty."));
        }
        if self.kind == "link" && !valid_url(&self.content) {
            return Err(Error::new(
                "SCHEME",
                "Only HTTP and HTTPS links are accepted.",
            ));
        }
        if self.captured_at < 0
            || self.captured_at > 9_007_199_254_740_991
            || self.destination_revision < 1
        {
            return Err(Error::new(
                "INVALID",
                "Invalid time or destination revision.",
            ));
        }
        if !matches!(self.source.adapter.as_str(), "edge" | "manual" | "cli") {
            return Err(Error::new("INVALID", "Unknown source adapter."));
        }
        if let Some(title) = &self.source.title {
            bounded(title, "Title", 1024)?;
        }
        for u in [
            &self.source.page_url,
            &self.source.frame_url,
            &self.source.link_url,
        ]
        .into_iter()
        .flatten()
        {
            if !valid_url(u) {
                return Err(Error::new("SCHEME", "Invalid source URL."));
            }
        }
        if serde_json::to_vec(self)?.len() > MAX_FRAME - 2048 {
            return Err(Error::new(
                "TOO_LARGE",
                "Capture envelope exceeds its limit.",
            ));
        }
        Ok(())
    }
}
impl Destination {
    pub fn validate(&self) -> Result<()> {
        if !valid_id(&self.id) || self.revision < 1 {
            return Err(Error::new("INVALID", "Invalid destination identity."));
        }
        bounded(&self.name, "Name", 160)?;
        if self.name.trim().is_empty() || self.name.chars().any(|c| matches!(c, '\r' | '\n' | '\t'))
        {
            return Err(Error::new(
                "INVALID",
                "Destination name must be a single nonempty line.",
            ));
        }
        if !matches!(self.kind.as_str(), "collection" | "application") {
            return Err(Error::new("INVALID", "Invalid destination kind."));
        }
        if self.kind == "application" && (self.consumer_id.is_none() || !valid_id(&self.action)) {
            return Err(Error::new(
                "INVALID",
                "Application destination requires a consumer and action.",
            ));
        }
        if self.accepts.is_empty()
            || self.accepts.len() > 2
            || (self.accepts.len() == 2 && self.accepts[0] == self.accepts[1])
            || self
                .accepts
                .iter()
                .any(|k| !matches!(k.as_str(), "text" | "link"))
        {
            return Err(Error::new("INVALID", "Invalid input kinds."));
        }
        for id in [&self.parent_id, &self.consumer_id].into_iter().flatten() {
            if !valid_id(id) {
                return Err(Error::new("INVALID", "Invalid destination reference."));
            }
        }
        bounded(&self.action, "Action", 96)?;
        bounded(&self.target, "Target", 512)?;
        Ok(())
    }
}
pub fn string<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| Error::new("INVALID", format!("Missing or invalid {key}.")))
}
pub fn integer(value: &Value, key: &str, default: i64) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(default)
}
