// The owner's logins, from his own Chrome into the agent's browser (plan chrome-cookie-aktar).
//
// The page calls `browser_import(vault, source, profile, target, sites)`. Everything that touches
// a secret happens HERE, in the signed shell, never in the page or the Node server:
//
//   1. the forgery budget has a try left (else `import_paused`);
//   2. one import at a time (this module's own flag, freed by a guard on every path);
//   3. the server child this shell started is alive (else `server_gone`);
//   4. the shell reads the source ITSELF: the data folder from a fixed table, the profile a key of
//      that folder's `Local State`, symlinks refused, `Cookies` copied into a private 0700 folder
//      and read with macOS's own `/usr/bin/sqlite3 -safe -json` and fixed SQL; `cookies` and
//      `meta` must be tables, `meta.version` >= 24, at most 2000 rows of the named sites;
//   5. the Keychain read ("Chrome Safe Storage"), through the Security framework, so macOS's
//      prompt names dreamcontext and "Always Allow" grants only this app;
//   6. derive the key, decrypt and check every row in ONE fixed order (D5):
//        (a) no `v10` prefix → skip;
//        (b) the first two blocks, decrypted with NO padding option, are not SHA-256(host_key) → skip;
//        (c) the prefix matched: the rest must be valid PKCS7, at most 4096 bytes, Chromium's
//            cookie-value grammar and valid UTF-8; any failure is the forgery signature: the whole
//            import stops before any POST and one try of the per-app-run budget of 3 is spent.
//      Skip is decided on (a) and (b) only, never on padding or the value, so a failure tells a
//      forger nothing beyond "it failed", and three failures cost a visible app restart;
//   7. the server is still alive; 8. POST only the plaintext rows to `/api/browser-import/import`
//      with the owner key; 9. zero the password, the key and every plaintext buffer.
//
// The key, the password and the values are in no log line, error, response or file.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

/// The Chromium family: id, data folder under `~/Library/Application Support`, Keychain service
/// and account. The same ids as `src/lib/browser-import/sources.ts`.
pub(crate) const SOURCES: [(&str, &str, &str, &str); 6] = [
    ("chrome", "Google/Chrome", "Chrome Safe Storage", "Chrome"),
    ("brave", "BraveSoftware/Brave-Browser", "Brave Safe Storage", "Brave"),
    ("edge", "Microsoft Edge", "Microsoft Edge Safe Storage", "Microsoft Edge"),
    ("arc", "Arc/User Data", "Arc Safe Storage", "Arc"),
    ("vivaldi", "Vivaldi", "Vivaldi Safe Storage", "Vivaldi"),
    ("chromium", "Chromium", "Chromium Safe Storage", "Chromium"),
];

const IMPORT_PATH: &str = "/api/browser-import/import";
const SQLITE: &str = "/usr/bin/sqlite3";
/// Fixed SQL: no site name, path or row value ever enters a query (rows are filtered in Rust).
const Q_SCHEMA: &str = "select name, type from sqlite_schema where name in ('cookies','meta')";
const Q_META: &str = "select value from meta where key='version'";
const Q_ROWS: &str = "select host_key, name, path, expires_utc, has_expires, is_secure, is_httponly, samesite, top_frame_site_key, hex(encrypted_value) as ev from cookies";

const MIN_META_VERSION: i64 = 24;
pub(crate) const MAX_ROWS: usize = 2000;
const MAX_VALUE: usize = 4096;
const FILE_CAP: u64 = 64 * 1024 * 1024;
const POST_TIMEOUT: Duration = Duration::from_secs(30);
const BUDGET_PER_RUN: u8 = 3;
/// Chrome's own salt and rounds for the macOS Safe Storage key.
const SALT: &[u8] = b"saltysalt";
const ROUNDS: u32 = 1003;
const IV: [u8; 16] = [b' '; 16];

/// Forgery tries left in this app run. Only ever decremented; a restart is the only reset.
static BUDGET: AtomicU8 = AtomicU8::new(BUDGET_PER_RUN);
/// One import at a time, app-wide (not the Telegram confirms' slot).
static IN_FLIGHT: AtomicBool = AtomicBool::new(false);

// ─── Small pure parts ─────────────────────────────────────────────────────────

pub(crate) fn source_of(id: &str) -> Option<(&'static str, &'static str, &'static str, &'static str)> {
    SOURCES.iter().copied().find(|s| s.0 == id)
}

/// The registered-name rule (`isValidVaultName`), narrowed to printable ASCII: it travels as a
/// header, where a control character could split the request and a non-ASCII byte would not
/// match the name the router reads.
pub(crate) fn valid_vault(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name != "."
        && name != ".."
        && name.bytes().all(|b| (0x20..0x7f).contains(&b) && b != b'/' && b != b'\\')
}

/// A profile folder name of `Local State`'s `info_cache`: a plain directory name.
pub(crate) fn plain_dir_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.starts_with('.')
        && !name.chars().any(char::is_control)
}

/// A site the owner ticked: a lower-case host name (labels of a-z, 0-9 and '-'), no leading dot.
pub(crate) fn valid_site(site: &str) -> bool {
    site.len() <= 253
        && !site.is_empty()
        && site.split('.').all(|l| {
            !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// The target browser: `{ kind: "super" }` or `{ kind: "chat", chat: <pin id> }`, nothing else.
pub(crate) fn valid_target(t: &Value) -> bool {
    let Some(obj) = t.as_object() else { return false };
    match obj.get("kind").and_then(Value::as_str) {
        Some("super") => obj.len() == 1,
        Some("chat") => {
            obj.len() == 2
                && obj.get("chat").and_then(Value::as_str).is_some_and(|c| {
                    !c.is_empty() && c.len() <= 200 && c.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
                })
        }
        _ => false,
    }
}

/// The named site a cookie host belongs to: the site itself or a host under it, never a
/// look-alike (`notstripe.com` is not under `stripe.com`).
pub(crate) fn site_of<'a>(host_key: &str, sites: &'a [String]) -> Option<&'a str> {
    let host = host_key.strip_prefix('.').unwrap_or(host_key);
    sites
        .iter()
        .find(|s| host == s.as_str() || (host.len() > s.len() && host.ends_with(s.as_str()) && host.as_bytes()[host.len() - s.len() - 1] == b'.'))
        .map(String::as_str)
}

/// Chromium's `ParsedCookie::IsValidCookieValue`, plus UTF-8 (CDP carries a string): no control
/// byte but HTAB, no DEL, no `;`.
pub(crate) fn cookie_value_ok(v: &[u8]) -> bool {
    v.len() <= MAX_VALUE
        && v.iter().all(|&b| (b >= 0x20 || b == b'\t') && b != 0x7f && b != b';')
        && std::str::from_utf8(v).is_ok()
}

/// Take one forgery try. Decrement-only: no path ever adds one back.
fn spend_budget() {
    let _ = BUDGET.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| Some(n.saturating_sub(1)));
}

fn budget_left() -> bool {
    BUDGET.load(Ordering::SeqCst) > 0
}

/// Holds the one import until dropped, so every return path (and a panic) frees it.
struct Slot;
impl Slot {
    fn take() -> Option<Slot> {
        IN_FLIGHT.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).ok().map(|_| Slot)
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        IN_FLIGHT.store(false, Ordering::SeqCst);
    }
}

/// The private copy folder, removed when dropped on every path.
struct TempCopy(PathBuf);
impl TempCopy {
    fn make(root: &Path) -> Result<TempCopy, String> {
        let mut rnd = [0u8; 12];
        getrandom::getrandom(&mut rnd).map_err(|_| "no randomness".to_string())?;
        let name: String = rnd.iter().map(|b| format!("{b:02x}")).collect();
        let dir = root.join(format!("dc-browser-import-{name}"));
        let mut b = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
        b.create(&dir).map_err(|_| "temp folder".to_string())?;
        Ok(TempCopy(dir))
    }
}
impl Drop for TempCopy {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn fail(reason: &str) -> Value {
    serde_json::json!({ "ok": false, "reason": reason })
}

// ─── Reading the source (D6) ──────────────────────────────────────────────────

fn is_plain_dir(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_dir())
}

fn is_plain_file(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_file())
}

/// The profile's `Cookies` file, checked: data folder, profile folder and file are no symlinks,
/// the profile is a key of `Local State`'s `info_cache`, and the canonical path stays inside.
pub(crate) fn locate_cookies(data: &Path, profile: &str) -> Result<PathBuf, &'static str> {
    if !is_plain_dir(data) {
        return Err("not_installed");
    }
    if !plain_dir_name(profile) {
        return Err("unknown_profile");
    }
    let state_path = data.join("Local State");
    if !is_plain_file(&state_path) {
        return Err("not_installed");
    }
    let meta = std::fs::metadata(&state_path).map_err(|_| "read_failed")?;
    if meta.len() > FILE_CAP {
        return Err("read_failed");
    }
    let state: Value = serde_json::from_slice(&std::fs::read(&state_path).map_err(|_| "read_failed")?).map_err(|_| "read_failed")?;
    let listed = state.pointer("/profile/info_cache").and_then(Value::as_object).is_some_and(|m| m.contains_key(profile));
    if !listed {
        return Err("unknown_profile");
    }
    let dir = data.join(profile);
    if !is_plain_dir(&dir) {
        return Err("unknown_profile");
    }
    // Newer Chrome keeps it under `Network/`, older (and this Mac's 158) beside the profile.
    let net = dir.join("Network");
    let file = if is_plain_dir(&net) && is_plain_file(&net.join("Cookies")) { net.join("Cookies") } else { dir.join("Cookies") };
    if !is_plain_file(&file) {
        return Err("site_not_signed_in");
    }
    let root = std::fs::canonicalize(data).map_err(|_| "read_failed")?;
    let real = std::fs::canonicalize(&file).map_err(|_| "read_failed")?;
    if !real.starts_with(&root) {
        return Err("unknown_profile");
    }
    Ok(file)
}

/// Copy `Cookies` and its journal siblings into the private folder (writable, so a hot journal
/// can roll back), never holding a lock on the owner's live Chrome.
fn copy_db(file: &Path, into: &Path) -> Result<PathBuf, &'static str> {
    let len = std::fs::metadata(file).map_err(|_| "read_failed")?.len();
    if len > FILE_CAP {
        return Err("read_failed");
    }
    let dest = into.join("Cookies");
    std::fs::copy(file, &dest).map_err(|_| "read_failed")?;
    for suffix in ["-journal", "-wal", "-shm"] {
        let mut side = file.as_os_str().to_owned();
        side.push(suffix);
        let side = PathBuf::from(side);
        if is_plain_file(&side) {
            let _ = std::fs::copy(&side, into.join(format!("Cookies{suffix}")));
        }
    }
    Ok(dest)
}

/// One fixed query through macOS's own sqlite3, `-safe` (no `writefile`, `edit` or `.shell`),
/// its output capped.
fn sqlite_json(sqlite: &Path, db: &Path, sql: &'static str) -> Result<Vec<Value>, &'static str> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut child = Command::new(sqlite)
        .arg("-safe")
        .arg("-json")
        .arg(db)
        .arg(sql)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("SQLITE_HISTORY")
        .spawn()
        .map_err(|_| "read_failed")?;
    let mut out = Vec::new();
    let read = child.stdout.take().map(|s| s.take(FILE_CAP + 1).read_to_end(&mut out));
    let status = child.wait().map_err(|_| "read_failed")?;
    if !matches!(read, Some(Ok(_))) || out.len() as u64 > FILE_CAP || !status.success() {
        return Err("read_failed");
    }
    if out.iter().all(u8::is_ascii_whitespace) {
        return Ok(Vec::new());
    }
    match serde_json::from_slice::<Value>(&out).map_err(|_| "read_failed")? {
        Value::Array(rows) => Ok(rows),
        _ => Err("read_failed"),
    }
}

/// A row as the shell reads it: metadata and the still-encrypted value, hex-decoded.
pub(crate) struct EncRow {
    pub host_key: String,
    pub name: String,
    pub path: String,
    pub expires_utc: i64,
    pub has_expires: i64,
    pub is_secure: i64,
    pub is_httponly: i64,
    pub samesite: i64,
    pub partitioned: bool,
    pub ev: Vec<u8>,
}

fn int_of(v: &Value, k: &str) -> i64 {
    match v.get(k) {
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        Some(Value::String(s)) => s.parse().unwrap_or(0),
        _ => 0,
    }
}

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

/// Steps (4): schema, version, the named sites' rows and the cap. Never touches the Keychain.
pub(crate) fn read_rows(sqlite: &Path, file: &Path, tmp_root: &Path, sites: &[String]) -> Result<(Vec<EncRow>, i64), &'static str> {
    let tmp = TempCopy::make(tmp_root).map_err(|_| "read_failed")?;
    let db = copy_db(file, &tmp.0)?;
    let schema = sqlite_json(sqlite, &db, Q_SCHEMA)?;
    let table = |n: &str| schema.iter().any(|r| r.get("name").and_then(Value::as_str) == Some(n) && r.get("type").and_then(Value::as_str) == Some("table"));
    if !table("cookies") || !table("meta") || schema.len() != 2 {
        return Err("read_failed");
    }
    let meta = sqlite_json(sqlite, &db, Q_META)?;
    let version = meta.first().map(|r| int_of(r, "value")).unwrap_or(0);
    if version < MIN_META_VERSION {
        return Err("unsupported_browser");
    }
    let rows = sqlite_json(sqlite, &db, Q_ROWS)?;
    let mut out = Vec::new();
    for r in rows {
        let host_key = r.get("host_key").and_then(Value::as_str).unwrap_or("");
        if site_of(host_key, sites).is_none() {
            continue; // a host outside the named sites is never decoded, let alone decrypted
        }
        if out.len() == MAX_ROWS {
            return Err("read_failed");
        }
        let ev = hex_decode(r.get("ev").and_then(Value::as_str).unwrap_or("")).ok_or("read_failed")?;
        out.push(EncRow {
            host_key: host_key.to_string(),
            name: r.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
            path: r.get("path").and_then(Value::as_str).unwrap_or("/").to_string(),
            expires_utc: int_of(&r, "expires_utc"),
            has_expires: int_of(&r, "has_expires"),
            is_secure: int_of(&r, "is_secure"),
            is_httponly: int_of(&r, "is_httponly"),
            samesite: int_of(&r, "samesite"),
            partitioned: r.get("top_frame_site_key").and_then(Value::as_str).is_some_and(|s| !s.is_empty()),
            ev,
        });
    }
    Ok((out, version))
}

// ─── Crypto (CommonCrypto, the system's own) ──────────────────────────────────

#[cfg(target_os = "macos")]
mod cc {
    use std::ffi::c_void;
    #[link(name = "System", kind = "dylib")]
    extern "C" {
        fn CCKeyDerivationPBKDF(algorithm: u32, password: *const u8, password_len: usize, salt: *const u8, salt_len: usize, prf: u32, rounds: u32, derived: *mut u8, derived_len: usize) -> i32;
        fn CCCrypt(op: u32, alg: u32, options: u32, key: *const c_void, key_len: usize, iv: *const c_void, data_in: *const c_void, data_in_len: usize, data_out: *mut c_void, data_out_avail: usize, data_out_moved: *mut usize) -> i32;
    }
    const K_CC_PBKDF2: u32 = 2;
    const K_CC_PRF_HMAC_SHA1: u32 = 1;
    pub(super) const ENCRYPT: u32 = 0;
    pub(super) const DECRYPT: u32 = 1;
    const AES: u32 = 0;

    pub(super) fn pbkdf2_sha1(password: &[u8], salt: &[u8], rounds: u32, out: &mut [u8]) -> bool {
        // SAFETY: every pointer and length comes from a live slice.
        unsafe { CCKeyDerivationPBKDF(K_CC_PBKDF2, password.as_ptr(), password.len(), salt.as_ptr(), salt.len(), K_CC_PRF_HMAC_SHA1, rounds, out.as_mut_ptr(), out.len()) == 0 }
    }

    /// AES-128-CBC with NO padding option: the caller checks the padding itself (D5).
    pub(super) fn aes_cbc(op: u32, key: &[u8; 16], iv: &[u8; 16], data: &[u8], out: &mut [u8]) -> bool {
        if data.len() % 16 != 0 || out.len() < data.len() {
            return false;
        }
        let mut moved = 0usize;
        // SAFETY: as above; `out` holds at least `data.len()` bytes and no padding is added.
        let st = unsafe {
            CCCrypt(op, AES, 0, key.as_ptr().cast(), 16, iv.as_ptr().cast(), data.as_ptr().cast(), data.len(), out.as_mut_ptr().cast(), out.len(), &mut moved)
        };
        st == 0 && moved == data.len()
    }
}

#[cfg(not(target_os = "macos"))]
mod cc {
    pub(super) const ENCRYPT: u32 = 0;
    pub(super) const DECRYPT: u32 = 1;
    pub(super) fn pbkdf2_sha1(_: &[u8], _: &[u8], _: u32, _: &mut [u8]) -> bool {
        false
    }
    pub(super) fn aes_cbc(_: u32, _: &[u8; 16], _: &[u8; 16], _: &[u8], _: &mut [u8]) -> bool {
        false
    }
}

/// The AES key from the Safe Storage password; the password is zeroed in place before return.
pub(crate) fn derive_key(password: &mut Vec<u8>) -> Option<Zeroizing<[u8; 16]>> {
    let mut key = Zeroizing::new([0u8; 16]);
    let ok = cc::pbkdf2_sha1(password, SALT, ROUNDS, &mut key[..]);
    password.zeroize();
    ok.then_some(key)
}

/// What one row is under D5's fixed order.
#[derive(Debug, PartialEq)]
pub(crate) enum RowOutcome {
    /// (a) or (b): an ordinary foreign or old row.
    Skip,
    /// (c) failed: the forgery signature.
    Forged,
    Value(Zeroizing<String>),
}

pub(crate) fn decrypt_row(key: &[u8; 16], host_key: &str, ev: &[u8]) -> RowOutcome {
    // (a) the prefix, and a body that can hold the two-block hash and whole blocks: decided on
    // the row's shape alone, before the key touches anything.
    let Some(body) = ev.strip_prefix(b"v10") else { return RowOutcome::Skip };
    if body.len() < 32 || body.len() % 16 != 0 {
        return RowOutcome::Skip;
    }
    // (b) only the first two blocks, no padding looked at.
    let mut head = Zeroizing::new([0u8; 32]);
    if !cc::aes_cbc(cc::DECRYPT, key, &IV, &body[..32], &mut head[..]) {
        return RowOutcome::Skip;
    }
    let want: [u8; 32] = Sha256::digest(host_key.as_bytes()).into();
    if *head != want {
        return RowOutcome::Skip;
    }
    // (c) everything after a match aborts on any failure, padding included.
    let mut plain = Zeroizing::new(vec![0u8; body.len()]);
    if !cc::aes_cbc(cc::DECRYPT, key, &IV, body, &mut plain[..]) {
        return RowOutcome::Forged;
    }
    let n = *plain.last().unwrap_or(&0) as usize;
    if n == 0 || n > 16 || plain.len() < 32 + n || !plain[plain.len() - n..].iter().all(|&b| b as usize == n) {
        return RowOutcome::Forged;
    }
    let value = &plain[32..plain.len() - n];
    if !cookie_value_ok(value) {
        return RowOutcome::Forged;
    }
    match std::str::from_utf8(value) {
        Ok(s) => RowOutcome::Value(Zeroizing::new(s.to_string())),
        Err(_) => RowOutcome::Forged,
    }
}

// ─── The import, testable without Tauri ───────────────────────────────────────

/// What the page sends. Nothing here carries ciphertext, a path or a row: the shell reads the
/// source itself (a compile-time fact the tests name by building it field by field).
pub(crate) struct ImportRequest {
    pub vault: String,
    pub source: String,
    pub profile: String,
    pub target: Value,
    pub sites: Vec<String>,
}

/// Everything outside this module the import needs, so tests can stand in for it.
pub(crate) struct Deps<'a> {
    pub support_dir: PathBuf,
    pub tmp_root: PathBuf,
    pub sqlite: PathBuf,
    /// The owner key, only while the server child this shell started lives.
    pub owner_key: &'a dyn Fn() -> Result<String, String>,
    /// The Keychain item's password, or the Security framework's status code.
    pub keychain: &'a dyn Fn(&str, &str) -> Result<Vec<u8>, i32>,
    /// POST the request bytes; the status and the strictly parsed JSON answer.
    pub post: &'a dyn Fn(&[u8]) -> Result<(u16, Value), String>,
}

#[derive(Serialize)]
struct OutCookie<'a> {
    host_key: &'a str,
    name: &'a str,
    value: &'a str,
    path: &'a str,
    expires_utc: i64,
    has_expires: i64,
    is_secure: i64,
    is_httponly: i64,
    samesite: i64,
}

#[derive(Serialize)]
struct From<'a> {
    source: &'a str,
    profile: &'a str,
}

#[derive(Serialize)]
struct OutBody<'a> {
    target: &'a Value,
    sites: &'a [String],
    from: From<'a>,
    cookies: Vec<OutCookie<'a>>,
    skipped: usize,
}

const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
const ERR_SEC_AUTH_FAILED: i32 = -25293;
const ERR_SEC_USER_CANCELED: i32 = -128;

/// Chrome's clock: microseconds since 1601-01-01.
fn chrome_now() -> i64 {
    let unix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_micros() as i64).unwrap_or(0);
    unix + 11_644_473_600_000_000
}

/// The request head for the shell's POST: owner key and vault header, fixed parts otherwise.
fn post_head(port: u16, key: &str, vault: &str, body_len: usize) -> String {
    format!(
        "POST {IMPORT_PATH} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nSec-Fetch-Site: same-origin\r\nAccept: application/json\r\nConnection: close\r\nX-Dreamcontext-Owner-Key: {key}\r\nX-Dreamcontext-Vault: {vault}\r\nContent-Type: application/json\r\nContent-Length: {body_len}\r\n\r\n"
    )
}

pub(crate) fn run_import(req: &ImportRequest, deps: &Deps, port: u16) -> Value {
    // (1) the budget, before anything is read.
    if !budget_left() {
        return fail("import_paused");
    }
    // (2) one at a time.
    let Some(_slot) = Slot::take() else { return fail("busy") };
    let Some((_, folder, service, account)) = source_of(&req.source) else { return fail("unknown_source") };
    if req.sites.is_empty() {
        return fail("no_sites");
    }
    if !req.sites.iter().all(|s| valid_site(s)) || !valid_target(&req.target) || !valid_vault(&req.vault) {
        return fail("read_failed");
    }
    // (3) the server this shell started.
    if (deps.owner_key)().is_err() {
        return fail("server_gone");
    }
    // (4) the source, read by the shell itself.
    let data = deps.support_dir.join(folder);
    let file = match locate_cookies(&data, &req.profile) {
        Ok(f) => f,
        Err(r) => return fail(r),
    };
    let (rows, _version) = match read_rows(&deps.sqlite, &file, &deps.tmp_root, &req.sites) {
        Ok(r) => r,
        Err(r) => return fail(r),
    };
    if rows.is_empty() {
        return fail("site_not_signed_in");
    }
    // (5) the Keychain, only now.
    let mut password = match (deps.keychain)(service, account) {
        Ok(p) => p,
        Err(ERR_SEC_ITEM_NOT_FOUND) => return fail("keychain_missing"),
        Err(ERR_SEC_AUTH_FAILED | ERR_SEC_USER_CANCELED) => return fail("keychain_denied"),
        Err(_) => return fail("read_failed"),
    };
    // (6) derive, decrypt and check in D5's order.
    let Some(key) = derive_key(&mut password) else { return fail("read_failed") };
    let now = chrome_now();
    let mut kept: Vec<(usize, Zeroizing<String>)> = Vec::new();
    let mut skipped = 0usize;
    for (i, r) in rows.iter().enumerate() {
        // Metadata-only skips first: no key touches these rows.
        if r.partitioned || (r.has_expires != 0 && r.expires_utc != 0 && r.expires_utc < now) {
            skipped += 1;
            continue;
        }
        match decrypt_row(&key, &r.host_key, &r.ev) {
            RowOutcome::Skip => skipped += 1,
            RowOutcome::Value(v) => kept.push((i, v)),
            RowOutcome::Forged => {
                drop(kept);
                spend_budget();
                let site = site_of(&r.host_key, &req.sites).unwrap_or("");
                return serde_json::json!({ "ok": false, "reason": "cookie_unusable", "site": site });
            }
        }
    }
    drop(key);
    if kept.is_empty() {
        return fail("site_not_signed_in");
    }
    // (7) the server again: the prompt can sit for seconds.
    let owner = match (deps.owner_key)() {
        Ok(k) => Zeroizing::new(k),
        Err(_) => return fail("server_gone"),
    };
    // (8) the one POST, built with serde_json into a pre-sized buffer.
    let body = OutBody {
        target: &req.target,
        sites: &req.sites,
        from: From { source: &req.source, profile: &req.profile },
        cookies: kept
            .iter()
            .map(|(i, v)| {
                let r = &rows[*i];
                OutCookie {
                    host_key: &r.host_key,
                    name: &r.name,
                    value: v.as_str(),
                    path: &r.path,
                    expires_utc: r.expires_utc,
                    has_expires: r.has_expires,
                    is_secure: r.is_secure,
                    is_httponly: r.is_httponly,
                    samesite: r.samesite,
                }
            })
            .collect(),
        skipped,
    };
    let estimate: usize = kept.iter().map(|(_, v)| v.len() * 6 + 512).sum::<usize>() + 4096;
    let mut json = Zeroizing::new(Vec::with_capacity(estimate));
    if serde_json::to_writer(&mut *json, &body).is_err() {
        return fail("write_failed");
    }
    drop(body);
    drop(kept);
    let head = Zeroizing::new(post_head(port, &owner, &req.vault, json.len()));
    let mut request = Zeroizing::new(Vec::with_capacity(head.len() + json.len()));
    request.extend_from_slice(head.as_bytes());
    request.extend_from_slice(&json);
    drop(json);
    let answer = (deps.post)(&request);
    drop(request);
    // (9) every plaintext buffer above is `Zeroizing`: zeroed as it drops.
    match answer {
        Ok((200, v)) if v.is_object() => v,
        Ok((413, _)) => serde_json::json!({ "ok": false, "reason": "write_failed", "hint": "fewer_sites" }),
        Ok((_, v)) => {
            let code = v.get("reason").or_else(|| v.get("error")).and_then(Value::as_str).unwrap_or("");
            let reason = match code {
                "no_vault" | "invalid_vault" | "owner_page_only" | "not_live" | "temp_browser" | "no_chrome" | "no_sites" | "site_not_signed_in" | "write_failed" => code,
                _ => "write_failed",
            };
            fail(reason)
        }
        Err(_) => fail("write_failed"),
    }
}

// ─── The command ──────────────────────────────────────────────────────────────

#[cfg(target_os = "macos")]
fn keychain_read(service: &str, account: &str) -> Result<Vec<u8>, i32> {
    security_framework::passwords::get_generic_password(service, account).map_err(|e| e.code())
}

#[cfg(not(target_os = "macos"))]
fn keychain_read(_: &str, _: &str) -> Result<Vec<u8>, i32> {
    Err(-4)
}

#[tauri::command]
pub(crate) async fn browser_import(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    vault: String,
    source: String,
    profile: String,
    target: Value,
    sites: Vec<String>,
) -> Result<Value, String> {
    use tauri::Manager;
    if !cfg!(target_os = "macos") {
        return Ok(fail("unsupported_browser"));
    }
    let port = app.try_state::<crate::DashboardPort>().map(|p| p.0).ok_or("the server is not up yet")?;
    let url = webview.url().map_err(|e| e.to_string())?;
    if !crate::telegram_confirm::caller_label_ok(webview.label()) || !crate::owner_key::is_own_server_page(&url, port) {
        return Err("only the app's own project window can ask for this".into());
    }
    if !valid_vault(&vault) {
        return Ok(fail("invalid_vault"));
    }
    if source_of(&source).is_none() {
        return Ok(fail("unknown_source"));
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).ok_or("no home")?;
    let req = ImportRequest { vault, source, profile, target, sites };
    tauri::async_runtime::spawn_blocking(move || {
        let owner_key = || crate::telegram_confirm::owner_key_while_server_lives(&app);
        let post = |bytes: &[u8]| crate::telegram_confirm::send_raw(port, bytes, POST_TIMEOUT).and_then(|raw| crate::telegram_confirm::parse_response_strict(&raw));
        let deps = Deps {
            support_dir: home.join("Library/Application Support"),
            tmp_root: std::env::temp_dir(),
            sqlite: PathBuf::from(SQLITE),
            owner_key: &owner_key,
            keychain: &keychain_read,
            post: &post,
        };
        run_import(&req, &deps, port)
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::sync::Mutex;

    /// The budget and the flag are process-wide: tests that touch them run one at a time.
    static SERIAL: Mutex<()> = Mutex::new(());
    const PASSWORD: &[u8] = b"test-safe-storage-password";
    const OTHER_PASSWORD: &[u8] = b"another-browser-password";

    fn reset_budget() {
        BUDGET.store(BUDGET_PER_RUN, Ordering::SeqCst);
    }

    fn key_of(pw: &[u8]) -> [u8; 16] {
        let mut v = pw.to_vec();
        *derive_key(&mut v).unwrap()
    }

    fn encrypt(pw: &[u8], plain: &[u8]) -> Vec<u8> {
        let key = key_of(pw);
        let mut out = vec![0u8; plain.len()];
        assert!(cc::aes_cbc(cc::ENCRYPT, &key, &IV, plain, &mut out));
        out
    }

    fn pkcs7(mut v: Vec<u8>) -> Vec<u8> {
        let n = 16 - v.len() % 16;
        v.extend(std::iter::repeat(n as u8).take(n));
        v
    }

    /// A real meta-24 Chrome row: `v10` ‖ AES(SHA-256(host) ‖ value ‖ PKCS7).
    fn chrome_row(pw: &[u8], host: &str, value: &[u8]) -> Vec<u8> {
        let mut plain: Vec<u8> = Sha256::digest(host.as_bytes()).to_vec();
        plain.extend_from_slice(value);
        let mut ev = b"v10".to_vec();
        ev.extend(encrypt(pw, &pkcs7(plain)));
        ev
    }

    /// Like `chrome_row`, but the raw (unpadded) plaintext is given, so padding can be broken.
    fn chrome_row_raw(pw: &[u8], host: &str, rest_padded: &[u8]) -> Vec<u8> {
        let mut plain: Vec<u8> = Sha256::digest(host.as_bytes()).to_vec();
        plain.extend_from_slice(rest_padded);
        let mut ev = b"v10".to_vec();
        ev.extend(encrypt(pw, &plain));
        ev
    }

    fn hex(v: &[u8]) -> String {
        v.iter().map(|b| format!("{b:02X}")).collect()
    }

    struct Fixture {
        root: PathBuf,
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    /// A data folder under a fake `Application Support`: `Local State` with profiles, and one
    /// profile's `Cookies` built with the system sqlite3.
    fn fixture(rows: &[(&str, &str, Vec<u8>)], meta_version: i64) -> Fixture {
        let mut rnd = [0u8; 8];
        getrandom::getrandom(&mut rnd).unwrap();
        let root = std::env::temp_dir().join(format!("dc-bi-test-{}", hex(&rnd)));
        let data = root.join("support/Google/Chrome");
        std::fs::create_dir_all(data.join("Profile 1")).unwrap();
        std::fs::create_dir_all(root.join("tmp")).unwrap();
        std::fs::write(
            data.join("Local State"),
            r#"{"profile":{"info_cache":{"Profile 1":{"name":"Work","user_name":"a@b.c"},"Default":{"name":"Me"}},"last_used":"Profile 1"}}"#,
        )
        .unwrap();
        let mut sql = String::from(
            "create table meta(key longvarchar not null unique primary key, value longvarchar);\
             create table cookies(creation_utc integer, host_key text, top_frame_site_key text, name text, value text, encrypted_value blob, path text, expires_utc integer, is_secure integer, is_httponly integer, last_access_utc integer, has_expires integer, is_persistent integer, priority integer, samesite integer, source_scheme integer, source_port integer, last_update_utc integer, source_type integer, has_cross_site_ancestor integer);",
        );
        sql.push_str(&format!("insert into meta values('version','{meta_version}');"));
        for (host, name, ev) in rows {
            sql.push_str(&format!(
                "insert into cookies values(0,'{host}','','{name}','',X'{}','/',13900000000000000,1,1,0,1,1,1,1,2,443,0,0,0);",
                hex(ev)
            ));
        }
        let db = data.join("Profile 1/Cookies");
        let st = std::process::Command::new(SQLITE).arg(&db).arg(&sql).status().unwrap();
        assert!(st.success());
        Fixture { root }
    }

    struct Seen {
        posts: RefCell<Vec<Vec<u8>>>,
        keychain_reads: RefCell<usize>,
    }

    fn deps_for<'a>(
        f: &Fixture,
        seen: &'a Seen,
        owner: &'a dyn Fn() -> Result<String, String>,
        keychain: &'a dyn Fn(&str, &str) -> Result<Vec<u8>, i32>,
        post: &'a dyn Fn(&[u8]) -> Result<(u16, Value), String>,
    ) -> Deps<'a> {
        let _ = seen;
        Deps {
            support_dir: f.root.join("support"),
            tmp_root: f.root.join("tmp"),
            sqlite: PathBuf::from(SQLITE),
            owner_key: owner,
            keychain,
            post,
        }
    }

    fn req(sites: &[&str]) -> ImportRequest {
        // Every field by name: a new field (a path, a row, ciphertext) would have to be added here.
        ImportRequest {
            vault: "acme".into(),
            source: "chrome".into(),
            profile: "Profile 1".into(),
            target: serde_json::json!({ "kind": "chat", "chat": "pin-1" }),
            sites: sites.iter().map(|s| s.to_string()).collect(),
        }
    }

    /// Run one import with a stand-in Keychain and server; returns the answer, the POSTs and the
    /// number of Keychain reads.
    fn run(f: &Fixture, r: &ImportRequest, status: u16) -> (Value, Vec<Vec<u8>>, usize) {
        let seen = Seen { posts: RefCell::new(vec![]), keychain_reads: RefCell::new(0) };
        let owner = || -> Result<String, String> { Ok("OWNERKEY".to_string()) };
        let keychain = |_: &str, _: &str| -> Result<Vec<u8>, i32> {
            *seen.keychain_reads.borrow_mut() += 1;
            Ok(PASSWORD.to_vec())
        };
        let post = |b: &[u8]| -> Result<(u16, Value), String> {
            seen.posts.borrow_mut().push(b.to_vec());
            Ok((status, serde_json::json!({ "ok": true, "imported": [] })))
        };
        let d = deps_for(f, &seen, &owner, &keychain, &post);
        let v = run_import(r, &d, 4173);
        let posts = seen.posts.borrow().clone();
        let reads = *seen.keychain_reads.borrow();
        (v, posts, reads)
    }

    fn tmp_empty(f: &Fixture) -> bool {
        std::fs::read_dir(f.root.join("tmp")).unwrap().next().is_none()
    }

    fn body_of(post: &[u8]) -> Value {
        let text = String::from_utf8(post.to_vec()).unwrap();
        serde_json::from_str(text.split_once("\r\n\r\n").unwrap().1).unwrap()
    }

    #[test]
    fn the_input_rules() {
        assert!(valid_vault("acme-storefront") && valid_vault("dreamcontext brain"));
        for bad in ["", ".", "..", "a/b", "a\\b", "a\r\nX-Evil: 1", "şirket"] {
            assert!(!valid_vault(bad), "{bad}");
        }
        assert!(plain_dir_name("Profile 1") && plain_dir_name("Default"));
        for bad in ["", "..", "a/b", ".hidden", "x\n"] {
            assert!(!plain_dir_name(bad), "{bad}");
        }
        assert!(valid_site("stripe.com") && valid_site("me.github.io"));
        for bad in ["", ".stripe.com", "Stripe.com", "a..b", "-a.com", "a b.com", "a/b"] {
            assert!(!valid_site(bad), "{bad}");
        }
        assert!(valid_target(&serde_json::json!({ "kind": "super" })));
        assert!(valid_target(&serde_json::json!({ "kind": "chat", "chat": "pin-1" })));
        assert!(!valid_target(&serde_json::json!({ "kind": "chat" })));
        assert!(!valid_target(&serde_json::json!({ "kind": "super", "path": "/x" })));
        assert!(!valid_target(&serde_json::json!({ "kind": "chat", "chat": "a\r\nb" })));
        let sites = vec!["stripe.com".to_string()];
        assert_eq!(site_of(".stripe.com", &sites), Some("stripe.com"));
        assert_eq!(site_of("dashboard.stripe.com", &sites), Some("stripe.com"));
        assert_eq!(site_of("notstripe.com", &sites), None);
        assert_eq!(site_of("stripe.com.evil.io", &sites), None);
        assert!(source_of("chrome").is_some() && source_of("safari").is_none());
    }

    #[test]
    fn the_value_grammar_is_chromiums() {
        assert!(cookie_value_ok(b"abc=def"));
        assert!(cookie_value_ok("çerez-değeri".as_bytes()));
        assert!(cookie_value_ok(b"a\tb"));
        for bad in [&b"a;b"[..], b"a\nb", b"a\x00b", b"a\x7fb", b"\xff\xfe"] {
            assert!(!cookie_value_ok(bad));
        }
        assert!(!cookie_value_ok(&vec![b'a'; 4097]));
        assert!(cookie_value_ok(&vec![b'a'; 4096]));
    }

    #[test]
    fn decrypt_follows_one_order() {
        let key = key_of(PASSWORD);
        let good = chrome_row(PASSWORD, ".stripe.com", b"session=abc");
        assert_eq!(decrypt_row(&key, ".stripe.com", &good), RowOutcome::Value(Zeroizing::new("session=abc".into())));
        // (a) no v10, or a body that cannot hold the hash: skipped before any decrypt.
        assert_eq!(decrypt_row(&key, ".stripe.com", b"v11xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"), RowOutcome::Skip);
        assert_eq!(decrypt_row(&key, ".stripe.com", b"plain"), RowOutcome::Skip);
        // (b) another host's hash, or another key: skipped whatever the padding.
        assert_eq!(decrypt_row(&key, ".other.com", &good), RowOutcome::Skip);
        let other_key_good = chrome_row(OTHER_PASSWORD, ".stripe.com", b"v");
        let other_key_bad = chrome_row_raw(OTHER_PASSWORD, ".stripe.com", &[b'x'; 16]);
        assert_eq!(decrypt_row(&key, ".stripe.com", &other_key_good), RowOutcome::Skip);
        assert_eq!(decrypt_row(&key, ".stripe.com", &other_key_bad), RowOutcome::Skip);
        // (c) a matching prefix, then anything wrong: forged.
        assert_eq!(decrypt_row(&key, ".stripe.com", &chrome_row_raw(PASSWORD, ".stripe.com", &[b'x'; 16])), RowOutcome::Forged);
        assert_eq!(decrypt_row(&key, ".stripe.com", &chrome_row(PASSWORD, ".stripe.com", b"a;b")), RowOutcome::Forged);
        assert_eq!(decrypt_row(&key, ".stripe.com", &chrome_row(PASSWORD, ".stripe.com", b"a\x01b")), RowOutcome::Forged);
        assert_eq!(decrypt_row(&key, ".stripe.com", &chrome_row(PASSWORD, ".stripe.com", b"\xc3\x28")), RowOutcome::Forged);
        assert_eq!(decrypt_row(&key, ".stripe.com", &chrome_row(PASSWORD, ".stripe.com", &vec![b'a'; 4097])), RowOutcome::Forged);
        // A real value with non-ASCII text or an HTAB comes back.
        assert_eq!(decrypt_row(&key, ".stripe.com", &chrome_row(PASSWORD, ".stripe.com", "dil=türkçe".as_bytes())), RowOutcome::Value(Zeroizing::new("dil=türkçe".into())));
        assert_eq!(decrypt_row(&key, ".stripe.com", &chrome_row(PASSWORD, ".stripe.com", b"a\tb")), RowOutcome::Value(Zeroizing::new("a\tb".into())));
    }

    #[test]
    fn a_spliced_row_is_the_forgery_signature() {
        // The r5 splice: a real row's first two blocks (they encrypt SHA-256(host)) before
        // ciphertext blocks of something else under the same key (a `Login Data`-shaped tail).
        let key = key_of(PASSWORD);
        let real = chrome_row(PASSWORD, ".stripe.com", b"x");
        let secret = encrypt(PASSWORD, &pkcs7(b"hunter2-password".to_vec()));
        let mut spliced = real[..3 + 32].to_vec();
        spliced.extend_from_slice(&secret);
        assert_eq!(decrypt_row(&key, ".stripe.com", &spliced), RowOutcome::Forged);
    }

    #[test]
    fn the_password_is_zeroed_in_place() {
        let mut pw = PASSWORD.to_vec();
        let key = derive_key(&mut pw).unwrap();
        assert!(pw.iter().all(|&b| b == 0));
        let mut k = key.clone();
        k.zeroize();
        assert!(k.iter().all(|&b| b == 0));
    }

    #[test]
    fn a_good_import_posts_only_the_named_sites_plaintext() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let f = fixture(
            &[
                (".stripe.com", "sid", chrome_row(PASSWORD, ".stripe.com", b"CANARY-VALUE")),
                ("dashboard.stripe.com", "csrf", chrome_row(PASSWORD, "dashboard.stripe.com", "dil=türkçe".as_bytes())),
                (".notstripe.com", "x", chrome_row(PASSWORD, ".notstripe.com", b"NOT-THIS")),
                (".stripe.com", "old", b"v11garbage-garbage-garbage-garbage-garbage-gar".to_vec()),
                (".stripe.com", "foreign", chrome_row_raw(OTHER_PASSWORD, ".stripe.com", &[b'x'; 16])),
            ],
            24,
        );
        let (v, posts, reads) = run(&f, &req(&["stripe.com"]), 200);
        assert_eq!(v["ok"], true, "{v}");
        assert_eq!(reads, 1);
        assert_eq!(posts.len(), 1);
        let raw = String::from_utf8(posts[0].clone()).unwrap();
        assert!(raw.starts_with("POST /api/browser-import/import HTTP/1.0\r\n"));
        assert!(raw.contains("X-Dreamcontext-Owner-Key: OWNERKEY\r\n"));
        assert!(raw.contains("X-Dreamcontext-Vault: acme\r\n"));
        assert!(!raw.contains(std::str::from_utf8(PASSWORD).unwrap()), "the password never leaves");
        let key_hex: String = key_of(PASSWORD).iter().map(|b| format!("{b:02x}")).collect();
        assert!(!raw.to_lowercase().contains(&key_hex), "the derived key never leaves");
        assert!(!raw.contains("NOT-THIS"));
        let body = body_of(&posts[0]);
        let cookies = body["cookies"].as_array().unwrap();
        assert_eq!(cookies.len(), 2);
        assert_eq!(cookies[0]["value"], "CANARY-VALUE");
        assert_eq!(cookies[1]["value"], "dil=türkçe");
        assert_eq!(body["skipped"], 2);
        assert_eq!(body["from"]["profile"], "Profile 1");
        assert!(tmp_empty(&f), "the private copy is gone after success");
    }

    #[test]
    fn a_forged_row_stops_everything_and_spends_the_budget() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let planted: Vec<Vec<u8>> = vec![
            chrome_row_raw(PASSWORD, ".stripe.com", &[b'x'; 16]), // bad padding
            chrome_row(PASSWORD, ".stripe.com", b"a\x01b"),
            chrome_row(PASSWORD, ".stripe.com", b"a;b"),
            chrome_row(PASSWORD, ".stripe.com", b"\xc3\x28"),
            chrome_row(PASSWORD, ".stripe.com", &vec![b'a'; 4097]),
        ];
        for (n, bad) in planted.into_iter().enumerate() {
            reset_budget();
            let f = fixture(&[(".stripe.com", "good", chrome_row(PASSWORD, ".stripe.com", b"ok")), (".stripe.com", "bad", bad)], 24);
            let (v, posts, _) = run(&f, &req(&["stripe.com"]), 200);
            assert_eq!(v["reason"], "cookie_unusable", "case {n}: {v}");
            assert_eq!(v["site"], "stripe.com");
            assert!(posts.is_empty(), "case {n}: nothing is posted");
            assert_eq!(BUDGET.load(Ordering::SeqCst), BUDGET_PER_RUN - 1);
            assert!(tmp_empty(&f));
        }
    }

    #[test]
    fn only_bad_padding_rows_never_post_a_skipped_count() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let rows: Vec<(&str, &str, Vec<u8>)> = (0..5).map(|i| (".stripe.com", "p", chrome_row_raw(PASSWORD, ".stripe.com", &[i as u8 + 0x20; 16]))).collect();
        let f = fixture(&rows, 24);
        let (v, posts, _) = run(&f, &req(&["stripe.com"]), 200);
        assert_eq!(v["reason"], "cookie_unusable");
        assert!(v.get("skipped").is_none());
        assert!(posts.is_empty());
    }

    #[test]
    fn after_three_forgeries_the_fourth_call_is_refused_before_any_read() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let f = fixture(&[(".stripe.com", "bad", chrome_row_raw(PASSWORD, ".stripe.com", &[b'x'; 16]))], 24);
        for _ in 0..3 {
            assert_eq!(run(&f, &req(&["stripe.com"]), 200).0["reason"], "cookie_unusable");
        }
        let (v, posts, reads) = run(&f, &req(&["stripe.com"]), 200);
        assert_eq!(v["reason"], "import_paused");
        assert_eq!((posts.len(), reads), (0, 0));
        // Spending past zero never wraps around.
        spend_budget();
        assert_eq!(BUDGET.load(Ordering::SeqCst), 0);
        reset_budget();
    }

    #[test]
    fn the_cap_and_an_old_format_stop_before_the_keychain() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let many: Vec<(&str, &str, Vec<u8>)> = (0..=MAX_ROWS).map(|_| (".stripe.com", "n", b"v10".to_vec())).collect();
        let f = fixture(&many, 24);
        let (v, posts, reads) = run(&f, &req(&["stripe.com"]), 200);
        assert_eq!(v["reason"], "read_failed");
        assert_eq!((posts.len(), reads), (0, 0));
        assert_eq!(BUDGET.load(Ordering::SeqCst), BUDGET_PER_RUN, "the cap spends no budget");
        let old = fixture(&[(".stripe.com", "a", chrome_row(PASSWORD, ".stripe.com", b"x"))], 23);
        let (v, _, reads) = run(&old, &req(&["stripe.com"]), 200);
        assert_eq!(v["reason"], "unsupported_browser");
        assert_eq!(reads, 0);
        assert!(tmp_empty(&f) && tmp_empty(&old));
    }

    #[test]
    fn a_view_named_cookies_is_refused_before_the_row_query() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let f = fixture(&[], 24);
        let db = f.root.join("support/Google/Chrome/Profile 1/Cookies");
        let st = std::process::Command::new(SQLITE)
            .arg(&db)
            .arg("alter table cookies rename to c2; create view cookies as select * from c2;")
            .status()
            .unwrap();
        assert!(st.success());
        let (v, _, reads) = run(&f, &req(&["stripe.com"]), 200);
        assert_eq!(v["reason"], "read_failed");
        assert_eq!(reads, 0);
    }

    #[test]
    fn paths_are_checked_before_any_read() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let f = fixture(&[(".stripe.com", "a", chrome_row(PASSWORD, ".stripe.com", b"x"))], 24);
        for bad in ["Profile 9", "../Profile 1", "Profile 1/..", ".."] {
            let mut r = req(&["stripe.com"]);
            r.profile = bad.into();
            assert_eq!(run(&f, &r, 200).0["reason"], "unknown_profile", "{bad}");
        }
        // A symlinked Cookies file is refused.
        let data = f.root.join("support/Google/Chrome");
        std::fs::create_dir_all(data.join("Default")).unwrap();
        std::os::unix::fs::symlink(data.join("Profile 1/Cookies"), data.join("Default/Cookies")).unwrap();
        let mut r = req(&["stripe.com"]);
        r.profile = "Default".into();
        assert_ne!(run(&f, &r, 200).0["ok"], true);
        // A symlinked profile folder is refused.
        std::fs::remove_dir_all(data.join("Default")).unwrap();
        std::os::unix::fs::symlink(data.join("Profile 1"), data.join("Default")).unwrap();
        assert_eq!(run(&f, &r, 200).0["reason"], "unknown_profile");
        // A symlinked data folder is "not installed".
        let support = f.root.join("support2/Google");
        std::fs::create_dir_all(&support).unwrap();
        std::os::unix::fs::symlink(&data, support.join("Chrome")).unwrap();
        assert!(locate_cookies(&support.join("Chrome"), "Profile 1").is_err());
        // An uninstalled browser.
        let mut r = req(&["stripe.com"]);
        r.source = "brave".into();
        assert_eq!(run(&f, &r, 200).0["reason"], "not_installed");
        assert!(tmp_empty(&f));
    }

    #[test]
    fn the_server_gone_and_keychain_errors_map_to_reasons() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let f = fixture(&[(".stripe.com", "a", chrome_row(PASSWORD, ".stripe.com", b"x"))], 24);
        let seen = Seen { posts: RefCell::new(vec![]), keychain_reads: RefCell::new(0) };
        let gone = || -> Result<String, String> { Err("the app's server is not running".to_string()) };
        let keychain = |_: &str, _: &str| -> Result<Vec<u8>, i32> {
            *seen.keychain_reads.borrow_mut() += 1;
            Ok(PASSWORD.to_vec())
        };
        let post = |_: &[u8]| -> Result<(u16, Value), String> { Ok((200, serde_json::json!({}))) };
        let d = deps_for(&f, &seen, &gone, &keychain, &post);
        assert_eq!(run_import(&req(&["stripe.com"]), &d, 4173)["reason"], "server_gone");
        assert_eq!(*seen.keychain_reads.borrow(), 0);
        let owner = || -> Result<String, String> { Ok("K".to_string()) };
        for (code, reason) in [(-25300, "keychain_missing"), (-25293, "keychain_denied"), (-128, "keychain_denied")] {
            let kc = move |_: &str, _: &str| -> Result<Vec<u8>, i32> { Err(code) };
            let d = deps_for(&f, &seen, &owner, &kc, &post);
            assert_eq!(run_import(&req(&["stripe.com"]), &d, 4173)["reason"], reason);
        }
        // A router refusal maps to one field; an unknown or unreadable one is write_failed.
        let refuse = |_: &[u8]| -> Result<(u16, Value), String> { Ok((400, serde_json::json!({ "error": "no_vault" }))) };
        let d = deps_for(&f, &seen, &owner, &keychain, &refuse);
        assert_eq!(run_import(&req(&["stripe.com"]), &d, 4173)["reason"], "no_vault");
        let weird = |_: &[u8]| -> Result<(u16, Value), String> { Err("unreadable answer".to_string()) };
        let d = deps_for(&f, &seen, &owner, &keychain, &weird);
        assert_eq!(run_import(&req(&["stripe.com"]), &d, 4173)["reason"], "write_failed");
        let big = |_: &[u8]| -> Result<(u16, Value), String> { Ok((413, serde_json::json!({}))) };
        let d = deps_for(&f, &seen, &owner, &keychain, &big);
        assert_eq!(run_import(&req(&["stripe.com"]), &d, 4173)["reason"], "write_failed");
        assert!(tmp_empty(&f));
    }

    #[test]
    fn one_import_at_a_time_and_a_panic_frees_the_slot_and_the_copy() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let held = Slot::take().unwrap();
        let f = fixture(&[(".stripe.com", "a", chrome_row(PASSWORD, ".stripe.com", b"x"))], 24);
        assert_eq!(run(&f, &req(&["stripe.com"]), 200).0["reason"], "busy");
        drop(held);
        let seen = Seen { posts: RefCell::new(vec![]), keychain_reads: RefCell::new(0) };
        let owner = || -> Result<String, String> { Ok("K".to_string()) };
        let boom = |_: &str, _: &str| -> Result<Vec<u8>, i32> { panic!("forced") };
        let post = |_: &[u8]| -> Result<(u16, Value), String> { Ok((200, serde_json::json!({}))) };
        let d = deps_for(&f, &seen, &owner, &boom, &post);
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_import(&req(&["stripe.com"]), &d, 4173)));
        assert!(r.is_err());
        assert!(!IN_FLIGHT.load(Ordering::SeqCst), "the slot is free after a panic");
        assert!(tmp_empty(&f), "the copy is gone after a panic");
    }

    #[test]
    fn site_names_never_reach_the_sql() {
        for q in [Q_SCHEMA, Q_META, Q_ROWS] {
            assert!(!q.contains('{') && !q.contains("where host"), "{q}");
        }
        // `sqlite_json` takes only `&'static str` SQL: a query built from input does not compile.
    }

    #[test]
    fn no_sites_and_bad_shapes_are_refused_first() {
        let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        reset_budget();
        let f = fixture(&[], 24);
        assert_eq!(run(&f, &req(&[]), 200).0["reason"], "no_sites");
        assert_eq!(run(&f, &req(&["Stripe.com"]), 200).0["reason"], "read_failed");
        let mut r = req(&["stripe.com"]);
        r.source = "safari".into();
        assert_eq!(run(&f, &r, 200).0["reason"], "unknown_source");
        assert_eq!(run(&f, &req(&["stripe.com"]), 200).0["reason"], "site_not_signed_in");
    }
}
