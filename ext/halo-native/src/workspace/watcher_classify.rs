#![allow(unused_imports)]
//! Event-driven macOS FSEvents workspace watcher for live Skills / MCP / Agent sync.
//!
//! Architecture:
//!   - Kernel pushes filesystem change batches via macOS `FSEventStream` on a dedicated serial GCD
//!     queue (zero polling, 0% idle CPU).
//!   - Rust classifies each changed path into `skills`, `mcp`, and/or `agent` domains while strictly
//!     ignoring noisy paths (`~/.halo/logs`, `~/.halo/archive`, `~/.halo/models`, `.DS_Store`, etc.).
//!   - Relevant events wake a `Condvar` waiter (`workspace_watch_next`), pushing updates immediately
//!     to the JS runtime without any timers or polling loops.

use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};

#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void, CStr, CString};

#[cfg(target_os = "macos")]
type HaloFsWatchCallback = extern "C" fn(paths_json: *const c_char, ctx: *mut c_void);


#[cfg(target_os = "macos")]
unsafe extern "C" {
    pub(super) fn halo_fs_watch_start(
        paths_json: *const c_char,
        cb: HaloFsWatchCallback,
        ctx: *mut c_void,
    ) -> i32;
    pub(super) fn halo_fs_watch_stop();
}

#[derive(Debug, Clone, Default)]
pub(super) struct WatchMatcherConfig {
    pub(super) home_dir: PathBuf,
    pub(super) cwd: PathBuf,
    pub(super) extra_skill_dirs: Vec<PathBuf>,
    pub(super) knowledge_external_dirs: Vec<PathBuf>,
}

#[derive(Debug, Default)]
pub(super) struct WatchQueueState {
    pub(super) seq: u64,
    pub(super) stopped: bool,
    pub(super) pending_domains: BTreeSet<String>,
    pub(super) pending_sources: BTreeSet<String>,
    pub(super) pending_paths: Vec<String>,
    pub(super) config: WatchMatcherConfig,
}

pub(super) struct WatchHub {
    pub(super) state: Mutex<WatchQueueState>,
    pub(super) cvar: Condvar,
}

pub(super) static WATCH_HUB: OnceLock<WatchHub> = OnceLock::new();

pub(super) fn hub() -> &'static WatchHub {
    WATCH_HUB.get_or_init(|| WatchHub {
        state: Mutex::new(WatchQueueState::default()),
        cvar: Condvar::new(),
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceWatchStartResult {
    pub ok: bool,
    pub seq: u64,
    pub watched_roots: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceWatchEvent {
    pub stopped: bool,
    pub seq: u64,
    pub domains: Vec<String>,
    pub sources: Vec<String>,
    pub paths: Vec<String>,
}

pub(super) fn expand_tilde_with_home(raw: &str, home: &Path) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return home.join(rest);
    }
    PathBuf::from(trimmed)
}

pub(super) fn normalize_path_str(p: &Path) -> String {
    let raw = p.to_string_lossy();
    let trimmed = raw.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

pub(super) fn path_is_under(path: &str, root: &str) -> bool {
    if path == root {
        return true;
    }
    path.strip_prefix(root)
        .is_some_and(|rest| rest.starts_with('/'))
}

pub(super) fn is_ignored_noise_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let file_name = Path::new(&lower)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");

    if file_name.is_empty()
        || file_name == ".ds_store"
        || file_name.ends_with(".tmp")
        || file_name.ends_with(".swp")
        || file_name.ends_with(".swo")
        || file_name.ends_with('~')
        || file_name.ends_with(".lock")
    {
        return true;
    }

    if lower.contains("/.git/")
        || lower.ends_with("/.git")
        || lower.contains("/node_modules/")
        || lower.ends_with("/node_modules")
    {
        return true;
    }

    false
}

#[derive(Debug, Default)]
pub(super) struct ClassifiedBatch {
    pub(super) domains: BTreeSet<String>,
    pub(super) sources: BTreeSet<String>,
    pub(super) paths: Vec<String>,
}

pub(super) fn classify_paths(paths: &[String], cfg: &WatchMatcherConfig) -> ClassifiedBatch {
    let mut out = ClassifiedBatch::default();
    let home = normalize_path_str(&cfg.home_dir);
    let halo_root = format!("{home}/.halo");
    let halo_skills = format!("{halo_root}/skills");
    let halo_mcp = format!("{halo_root}/mcp.json");
    let halo_memory = format!("{halo_root}/memory");
    let halo_knowledge = format!("{halo_root}/knowledge");
    let halo_logs = format!("{halo_root}/logs");
    let halo_archive = format!("{halo_root}/archive");
    let halo_models = format!("{halo_root}/models");
    let halo_cache = format!("{halo_root}/cache");

    let standard_skill_roots = [
        halo_skills,
        format!("{home}/.agents/skills"),
        format!("{home}/.claude/skills"),
        format!("{home}/.codex/skills"),
        format!("{home}/.gemini/config/skills"),
        format!("{home}/.gemini/antigravity/skills"),
        normalize_path_str(&cfg.cwd.join(".agents/skills")),
        normalize_path_str(&cfg.cwd.join("agents/skills")),
    ];
    let extra_skill_roots: Vec<String> = cfg
        .extra_skill_dirs
        .iter()
        .map(|p| normalize_path_str(p))
        .collect();
    let external_kb_roots: Vec<String> = cfg
        .knowledge_external_dirs
        .iter()
        .map(|p| normalize_path_str(p))
        .collect();

    let external_mcp_files = [
        format!("{home}/Library/Application Support/Claude/claude_desktop_config.json"),
        format!("{home}/.claude.json"),
        format!("{home}/.cursor/mcp.json"),
        format!("{home}/.agents/mcp.json"),
        format!("{home}/.gemini/antigravity/mcp_config.json"),
    ];

    for raw in paths {
        let p = normalize_path_str(Path::new(raw));
        if is_ignored_noise_path(&p) {
            continue;
        }
        // Explicitly drop high-frequency Halo runtime folders so log/model writes never trigger reloads
        if path_is_under(&p, &halo_logs)
            || path_is_under(&p, &halo_archive)
            || path_is_under(&p, &halo_models)
            || path_is_under(&p, &halo_cache)
        {
            continue;
        }

        let mut matched = false;

        // 1. Halo's own MCP config
        if p == halo_mcp {
            out.domains.insert("mcp".to_string());
            out.sources.insert("mcp_halo".to_string());
            matched = true;
        }

        // 2. External MCP configs (Claude Desktop, Cursor, Agents, Antigravity, Claude Code)
        if external_mcp_files.iter().any(|f| p == *f) {
            out.domains.insert("mcp".to_string());
            out.sources.insert("mcp_external".to_string());
            matched = true;
        }

        // 3. Skills roots (Halo + ecosystem + custom extra dirs)
        if standard_skill_roots.iter().any(|r| path_is_under(&p, r))
            || extra_skill_roots.iter().any(|r| path_is_under(&p, r))
        {
            out.domains.insert("skills".to_string());
            out.sources.insert("skills".to_string());
            matched = true;
        }

        // 4. Agent memory & SOUL (`~/.halo/memory/*`)
        if path_is_under(&p, &halo_memory) {
            out.domains.insert("agent".to_string());
            out.sources.insert("agent_memory".to_string());
            matched = true;
        }

        // 5. Agent built-in knowledge base (`~/.halo/knowledge/*`)
        if path_is_under(&p, &halo_knowledge) {
            out.domains.insert("agent".to_string());
            out.sources.insert("agent_knowledge".to_string());
            matched = true;
        }

        // 6. Agent external mounted Markdown vaults (`knowledge_external_dirs`)
        if external_kb_roots.iter().any(|r| path_is_under(&p, r)) {
            let lower = p.to_ascii_lowercase();
            // Trigger on markdown files or directory structure changes (no extension)
            let is_md_or_dir = lower.ends_with(".md")
                || lower.ends_with(".markdown")
                || Path::new(&p).extension().is_none();
            if is_md_or_dir {
                out.domains.insert("agent".to_string());
                out.sources.insert("agent_knowledge_external".to_string());
                matched = true;
            }
        }

        if matched && out.paths.len() < 16 && !out.paths.iter().any(|x| x == &p) {
            out.paths.push(p);
        }
    }

    out
}

