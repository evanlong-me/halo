//! Loopback-only local asset & QuickLook thumbnail HTTP server for Halo Board.
//!
//! Uses only `std` + `halo_bridge.m` (zero extra crates). Binds `127.0.0.1:0` with a
//! per-session random token, serves only explicitly registered files, and supports
//! HTTP `Range` requests (`206 Partial Content`) for instant video/audio scrubbing.

use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use crate::workspace_fs;

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn halo_file_thumbnail_png(
        path: *const std::ffi::c_char,
        max_size: i32,
        out_len: *mut usize,
    ) -> *mut u8;
    fn halo_bridge_free_bytes(ptr: *mut u8);
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardServerInfo {
    pub ok: bool,
    pub origin: String,
    pub base_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredBoardFile {
    pub ok: bool,
    pub id: String,
    pub origin: String,
    pub path: String,
    pub file_name: String,
    pub ext: String,
    pub mime_type: String,
    pub media_kind: String,
    pub size_bytes: u64,
    pub asset_url: String,
    pub thumb_url: String,
    pub text_preview: Option<String>,
}

struct ServerState {
    port: u16,
    token: String,
    next_id: AtomicU64,
    files: Mutex<HashMap<String, PathBuf>>,
    path_to_id: Mutex<HashMap<PathBuf, String>>,
    thumb_cache: Mutex<HashMap<String, Vec<u8>>>,
}

static BOARD_SERVER: OnceLock<Result<ServerState, String>> = OnceLock::new();

fn generate_random_token() -> String {
    let mut buf = [0u8; 16];
    if let Ok(mut f) = File::open("/dev/urandom")
        && f.read_exact(&mut buf).is_ok()
    {
        return buf.iter().map(|b| format!("{b:02x}")).collect();
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    format!("{:032x}", nanos ^ (pid << 64) ^ 0x48414c4f_u128)
}

fn ensure_server() -> Result<&'static ServerState, String> {
    let res = BOARD_SERVER.get_or_init(|| {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("Failed to bind board asset server: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed to inspect board server addr: {e}"))?
            .port();
        let token = generate_random_token();

        std::thread::Builder::new()
            .name("halo-board-httpd".into())
            .spawn(move || {
                for stream in listener.incoming() {
                    let Ok(stream) = stream else {
                        continue;
                    };
                    std::thread::spawn(move || {
                        let _ = handle_connection(stream);
                    });
                }
            })
            .map_err(|e| format!("Failed to spawn board server thread: {e}"))?;

        Ok(ServerState {
            port,
            token,
            next_id: AtomicU64::new(1),
            files: Mutex::new(HashMap::new()),
            path_to_id: Mutex::new(HashMap::new()),
            thumb_cache: Mutex::new(HashMap::new()),
        })
    });

    match res {
        Ok(state) => Ok(state),
        Err(err) => Err(err.clone()),
    }
}

pub fn server_info() -> Result<BoardServerInfo, String> {
    let state = ensure_server()?;
    let origin = format!("http://127.0.0.1:{}", state.port);
    Ok(BoardServerInfo {
        ok: true,
        base_url: format!("{origin}/"),
        origin,
    })
}

pub fn detect_mime_and_kind(path: &Path) -> (&'static str, &'static str) {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    match ext.as_str() {
        "png" => ("image/png", "image"),
        "jpg" | "jpeg" => ("image/jpeg", "image"),
        "webp" => ("image/webp", "image"),
        "gif" => ("image/gif", "image"),
        "svg" => ("image/svg+xml", "image"),
        "avif" => ("image/avif", "image"),
        "bmp" => ("image/bmp", "image"),
        "ico" => ("image/x-icon", "image"),
        "heic" | "heif" => ("image/heic", "quicklook"),

        "mp4" | "m4v" => ("video/mp4", "video"),
        "mov" => ("video/quicktime", "video"),
        "webm" => ("video/webm", "video"),
        "mkv" => ("video/x-matroska", "quicklook"),
        "avi" => ("video/x-msvideo", "quicklook"),

        "mp3" => ("audio/mpeg", "audio"),
        "wav" => ("audio/wav", "audio"),
        "m4a" | "aac" => ("audio/mp4", "audio"),
        "ogg" | "oga" => ("audio/ogg", "audio"),
        "flac" => ("audio/flac", "audio"),

        "pdf" => ("application/pdf", "pdf"),
        "md" | "markdown" | "mdx" => ("text/markdown; charset=utf-8", "markdown"),
        "csv" | "tsv" => ("text/csv; charset=utf-8", "csv"),
        "html" | "htm" => ("text/html; charset=utf-8", "html"),
        "txt" | "log" => ("text/plain; charset=utf-8", "code"),
        "json" | "jsonl" => ("application/json; charset=utf-8", "code"),
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "rs" | "go" | "java" | "kt"
        | "swift" | "c" | "cc" | "cpp" | "h" | "hpp" | "m" | "mm" | "css" | "scss" | "yaml"
        | "yml" | "toml" | "xml" | "sh" | "zsh" | "bash" | "sql" | "graphql" => {
            ("text/plain; charset=utf-8", "code")
        }
        _ => ("application/octet-stream", "quicklook"),
    }
}

pub fn register_file(raw_path: &str) -> Result<RegisteredBoardFile, String> {
    let state = ensure_server()?;
    let expanded = workspace_fs::expand_tilde(raw_path);
    let canonical = fs::canonicalize(&expanded)
        .map_err(|e| format!("File not found ({}): {e}", expanded.display()))?;
    let meta = fs::metadata(&canonical)
        .map_err(|e| format!("Cannot read file metadata ({}): {e}", canonical.display()))?;
    if !meta.is_file() {
        return Err(format!("Path is not a regular file: {}", canonical.display()));
    }

    let id = {
        let mut p2i = state
            .path_to_id
            .lock()
            .map_err(|_| "Board registry lock poisoned".to_string())?;
        if let Some(existing_id) = p2i.get(&canonical) {
            existing_id.clone()
        } else {
            let seq = state.next_id.fetch_add(1, Ordering::Relaxed);
            let new_id = format!("f{seq}");
            let mut files = state
                .files
                .lock()
                .map_err(|_| "Board file map lock poisoned".to_string())?;
            files.insert(new_id.clone(), canonical.clone());
            p2i.insert(canonical.clone(), new_id.clone());
            new_id
        }
    };

    let (mime_type, media_kind) = detect_mime_and_kind(&canonical);
    let file_name = canonical
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file")
        .to_string();
    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let size_bytes = meta.len();

    let text_preview = if matches!(media_kind, "markdown" | "code" | "csv") && size_bytes <= 256 * 1024
    {
        fs::read(&canonical).ok().map(|bytes| {
            let text = String::from_utf8_lossy(&bytes);
            if text.chars().count() > 40_000 {
                text.chars().take(40_000).collect::<String>()
            } else {
                text.into_owned()
            }
        })
    } else {
        None
    };

    let origin = format!("http://127.0.0.1:{}", state.port);
    let asset_url = format!("{origin}/asset/{}/{id}", state.token);
    let thumb_url = format!("{origin}/thumb/{}/{id}", state.token);

    Ok(RegisteredBoardFile {
        ok: true,
        id,
        origin,
        path: canonical.to_string_lossy().into_owned(),
        file_name,
        ext,
        mime_type: mime_type.to_string(),
        media_kind: media_kind.to_string(),
        size_bytes,
        asset_url,
        thumb_url,
        text_preview,
    })
}

fn generate_thumbnail_png(path: &Path) -> Option<Vec<u8>> {
    #[cfg(target_os = "macos")]
    {
        let c_path = std::ffi::CString::new(path.to_string_lossy().as_bytes()).ok()?;
        let mut out_len: usize = 0;
        let ptr = unsafe { halo_file_thumbnail_png(c_path.as_ptr(), 360, &mut out_len) };
        if ptr.is_null() || out_len == 0 {
            return None;
        }
        let slice = unsafe { std::slice::from_raw_parts(ptr, out_len) };
        let vec = slice.to_vec();
        unsafe { halo_bridge_free_bytes(ptr) };
        Some(vec)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        None
    }
}

fn parse_byte_range(header_val: &str, total_len: u64) -> Option<(u64, u64)> {
    let spec = header_val.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if total_len == 0 {
        return None;
    }
    if start_s.is_empty() {
        let suffix: u64 = end_s.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }
    let start: u64 = start_s.trim().parse().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_s.trim().is_empty() {
        total_len - 1
    } else {
        end_s.trim().parse::<u64>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn write_status_response(stream: &mut TcpStream, code: u16, reason: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {code} {reason}\r\n\
         Content-Type: text/plain; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
}

fn handle_connection(mut stream: TcpStream) -> std::io::Result<()> {
    let Some(Ok(state)) = BOARD_SERVER.get() else {
        write_status_response(&mut stream, 503, "Service Unavailable", "Not initialized");
        return Ok(());
    };

    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("");
    let path_only = raw_target.split('?').next().unwrap_or("");

    let mut range_header: Option<String> = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':')
            && k.trim().eq_ignore_ascii_case("range")
        {
            range_header = Some(v.trim().to_string());
        }
    }

    if method == "OPTIONS" {
        let resp = "HTTP/1.1 204 No Content\r\n\
                    Access-Control-Allow-Origin: *\r\n\
                    Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
                    Access-Control-Allow-Headers: Range\r\n\
                    Connection: close\r\n\r\n";
        stream.write_all(resp.as_bytes())?;
        return Ok(());
    }

    if method != "GET" && method != "HEAD" {
        write_status_response(&mut stream, 405, "Method Not Allowed", "Method Not Allowed");
        return Ok(());
    }

    let segments: Vec<&str> = path_only.trim_start_matches('/').split('/').collect();
    if segments.len() != 3 {
        write_status_response(&mut stream, 404, "Not Found", "Not Found");
        return Ok(());
    }

    let (kind, token, id) = (segments[0], segments[1], segments[2]);
    if token != state.token {
        write_status_response(&mut stream, 403, "Forbidden", "Forbidden");
        return Ok(());
    }

    let file_path = {
        let Ok(guard) = state.files.lock() else {
            write_status_response(&mut stream, 500, "Internal Server Error", "Lock error");
            return Ok(());
        };
        guard.get(id).cloned()
    };

    let Some(file_path) = file_path else {
        write_status_response(&mut stream, 404, "Not Found", "Asset Not Found");
        return Ok(());
    };

    if kind == "thumb" {
        let cached = state
            .thumb_cache
            .lock()
            .ok()
            .and_then(|c| c.get(id).cloned());
        let png = match cached {
            Some(bytes) => Some(bytes),
            None => {
                let generated = generate_thumbnail_png(&file_path);
                if let Some(ref bytes) = generated
                    && let Ok(mut c) = state.thumb_cache.lock()
                {
                    c.insert(id.to_string(), bytes.clone());
                }
                generated
            }
        };
        let Some(bytes) = png else {
            write_status_response(&mut stream, 404, "Not Found", "No Thumbnail");
            return Ok(());
        };
        let headers = format!(
            "HTTP/1.1 200 OK\r\n\
             Content-Type: image/png\r\n\
             Content-Length: {}\r\n\
             Cache-Control: no-store\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Connection: close\r\n\r\n",
            bytes.len()
        );
        stream.write_all(headers.as_bytes())?;
        if method == "GET" {
            stream.write_all(&bytes)?;
        }
        return Ok(());
    }

    if kind != "asset" {
        write_status_response(&mut stream, 404, "Not Found", "Not Found");
        return Ok(());
    }

    let Ok(mut file) = File::open(&file_path) else {
        write_status_response(&mut stream, 404, "Not Found", "File Unavailable");
        return Ok(());
    };
    let total_len = file.metadata()?.len();
    let (mime_type, _) = detect_mime_and_kind(&file_path);

    if let Some(ref r) = range_header {
        if let Some((start, end)) = parse_byte_range(r, total_len) {
            let chunk_len = end - start + 1;
            let headers = format!(
                "HTTP/1.1 206 Partial Content\r\n\
                 Content-Type: {mime_type}\r\n\
                 Content-Length: {chunk_len}\r\n\
                 Content-Range: bytes {start}-{end}/{total_len}\r\n\
                 Accept-Ranges: bytes\r\n\
                 Cache-Control: no-store\r\n\
                 Access-Control-Allow-Origin: *\r\n\
                 Connection: close\r\n\r\n"
            );
            stream.write_all(headers.as_bytes())?;
            if method == "GET" {
                file.seek(SeekFrom::Start(start))?;
                let mut limited = file.take(chunk_len);
                let _ = std::io::copy(&mut limited, &mut stream);
            }
            return Ok(());
        }
        let resp = format!(
            "HTTP/1.1 416 Range Not Satisfiable\r\n\
             Content-Range: bytes */{total_len}\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Connection: close\r\n\r\n"
        );
        stream.write_all(resp.as_bytes())?;
        return Ok(());
    }

    let headers = format!(
        "HTTP/1.1 200 OK\r\n\
         Content-Type: {mime_type}\r\n\
         Content-Length: {total_len}\r\n\
         Accept-Ranges: bytes\r\n\
         Cache-Control: no-store\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Connection: close\r\n\r\n"
    );
    stream.write_all(headers.as_bytes())?;
    if method == "GET" {
        let _ = std::io::copy(&mut file, &mut stream);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn board_server_registers_serves_range_and_rejects_bad_token() {
        let tmp_dir = std::env::temp_dir();
        let file_path = tmp_dir.join(format!("halo_board_test_{}.txt", std::process::id()));
        fs::write(&file_path, b"0123456789ABCDEF").unwrap();

        let info = server_info().unwrap();
        assert!(info.origin.starts_with("http://127.0.0.1:"));

        let reg = register_file(file_path.to_str().unwrap()).unwrap();
        assert!(reg.ok);
        assert_eq!(reg.size_bytes, 16);
        assert_eq!(reg.media_kind, "code");
        assert_eq!(reg.text_preview.as_deref(), Some("0123456789ABCDEF"));

        // Re-registering same file reuses the id
        let reg2 = register_file(file_path.to_str().unwrap()).unwrap();
        assert_eq!(reg.id, reg2.id);

        let addr = reg.origin.trim_start_matches("http://");
        let url_path = reg.asset_url.trim_start_matches(&reg.origin);

        // 1. Full 200 GET
        let mut s1 = TcpStream::connect(addr).unwrap();
        write!(s1, "GET {url_path} HTTP/1.1\r\nHost: {addr}\r\n\r\n").unwrap();
        let mut resp1 = String::new();
        s1.read_to_string(&mut resp1).unwrap();
        assert!(resp1.starts_with("HTTP/1.1 200 OK"));
        assert!(resp1.ends_with("0123456789ABCDEF"));

        // 2. Range 206 Partial Content
        let mut s2 = TcpStream::connect(addr).unwrap();
        write!(
            s2,
            "GET {url_path} HTTP/1.1\r\nHost: {addr}\r\nRange: bytes=0-3\r\n\r\n"
        )
        .unwrap();
        let mut resp2 = String::new();
        s2.read_to_string(&mut resp2).unwrap();
        assert!(resp2.starts_with("HTTP/1.1 206 Partial Content"));
        assert!(resp2.contains("Content-Range: bytes 0-3/16"));
        assert!(resp2.ends_with("0123"));

        // 3. Invalid token -> 403 Forbidden
        let mut s3 = TcpStream::connect(addr).unwrap();
        write!(
            s3,
            "GET /asset/wrongtoken/{} HTTP/1.1\r\nHost: {addr}\r\n\r\n",
            reg.id
        )
        .unwrap();
        let mut resp3 = String::new();
        s3.read_to_string(&mut resp3).unwrap();
        assert!(resp3.starts_with("HTTP/1.1 403 Forbidden"));

        let _ = fs::remove_file(&file_path);
    }
}
