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
    fn halo_fs_watch_start(
        paths_json: *const c_char,
        cb: HaloFsWatchCallback,
        ctx: *mut c_void,
    ) -> i32;
    fn halo_fs_watch_stop();
}

#[derive(Debug, Clone, Default)]
struct WatchMatcherConfig {
    home_dir: PathBuf,
    cwd: PathBuf,
    extra_skill_dirs: Vec<PathBuf>,
    knowledge_external_dirs: Vec<PathBuf>,
}

#[derive(Debug, Default)]
struct WatchQueueState {
    seq: u64,
    stopped: bool,
    pending_domains: BTreeSet<String>,
    pending_sources: BTreeSet<String>,
    pending_paths: Vec<String>,
    config: WatchMatcherConfig,
}

struct WatchHub {
    state: Mutex<WatchQueueState>,
    cvar: Condvar,
}

static WATCH_HUB: OnceLock<WatchHub> = OnceLock::new();

fn hub() -> &'static WatchHub {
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

fn expand_tilde_with_home(raw: &str, home: &Path) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return home.join(rest);
    }
    PathBuf::from(trimmed)
}

fn normalize_path_str(p: &Path) -> String {
    let raw = p.to_string_lossy();
    let trimmed = raw.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

fn path_is_under(path: &str, root: &str) -> bool {
    if path == root {
        return true;
    }
    path.strip_prefix(root)
        .is_some_and(|rest| rest.starts_with('/'))
}

fn is_ignored_noise_path(path: &str) -> bool {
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
struct ClassifiedBatch {
    domains: BTreeSet<String>,
    sources: BTreeSet<String>,
    paths: Vec<String>,
}

fn classify_paths(paths: &[String], cfg: &WatchMatcherConfig) -> ClassifiedBatch {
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

fn push_paths_into_hub(paths: &[String]) {
    let h = hub();
    let mut guard = match h.state.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };
    if guard.stopped {
        return;
    }
    let batch = classify_paths(paths, &guard.config);
    if batch.domains.is_empty() {
        return;
    }
    guard.seq = guard.seq.saturating_add(1);
    for d in batch.domains {
        guard.pending_domains.insert(d);
    }
    for s in batch.sources {
        guard.pending_sources.insert(s);
    }
    for p in batch.paths {
        if !guard.pending_paths.iter().any(|x| x == &p) {
            if guard.pending_paths.len() >= 16 {
                guard.pending_paths.remove(0);
            }
            guard.pending_paths.push(p);
        }
    }
    h.cvar.notify_all();
}

#[cfg(target_os = "macos")]
extern "C" fn on_fsevents_batch(paths_json: *const c_char, _ctx: *mut c_void) {
    if paths_json.is_null() {
        return;
    }
    let raw = unsafe { CStr::from_ptr(paths_json) };
    let Ok(text) = raw.to_str() else {
        return;
    };
    let Ok(paths) = serde_json::from_str::<Vec<String>>(text) else {
        return;
    };
    if !paths.is_empty() {
        push_paths_into_hub(&paths);
    }
}

fn collect_watch_roots(cfg: &WatchMatcherConfig) -> Vec<String> {
    let mut roots: Vec<String> = Vec::new();
    let mut add_if_exists = |p: &Path| {
        if p.exists() {
            let norm = normalize_path_str(p);
            if !roots.iter().any(|r| r == &norm) {
                roots.push(norm);
            }
        }
    };

    // Ensure `~/.halo` exists so skills/mcp/memory/knowledge live updates work immediately
    let halo_dir = cfg.home_dir.join(".halo");
    let _ = std::fs::create_dir_all(&halo_dir);
    add_if_exists(&halo_dir);

    // Ecosystem skill & MCP directories (watch existing dirs; never watch `$HOME` itself)
    let candidate_dirs = [
        cfg.home_dir.join(".agents"),
        cfg.home_dir.join(".claude"),
        cfg.home_dir.join(".codex"),
        cfg.home_dir.join(".gemini/config"),
        cfg.home_dir.join(".gemini/antigravity"),
        cfg.home_dir.join(".cursor"),
        cfg.home_dir.join("Library/Application Support/Claude"),
        cfg.cwd.join(".agents/skills"),
        cfg.cwd.join("agents/skills"),
    ];
    for dir in &candidate_dirs {
        add_if_exists(dir);
    }

    // Claude Code single-file MCP config (only if present; never watch `$HOME`)
    let claude_json = cfg.home_dir.join(".claude.json");
    if claude_json.is_file() {
        add_if_exists(&claude_json);
    }

    for dir in &cfg.extra_skill_dirs {
        add_if_exists(dir);
    }
    for dir in &cfg.knowledge_external_dirs {
        add_if_exists(dir);
    }

    roots
}

/// Starts or re-arms the macOS FSEvents watcher for Skills, MCP, and Agent files.
pub fn start_watch(
    extra_skill_dirs: &[String],
    knowledge_external_dirs: &[String],
) -> WorkspaceWatchStartResult {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp"));
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));

    let cfg = WatchMatcherConfig {
        home_dir: home.clone(),
        cwd,
        extra_skill_dirs: extra_skill_dirs
            .iter()
            .filter(|s| !s.trim().is_empty())
            .map(|s| expand_tilde_with_home(s, &home))
            .collect(),
        knowledge_external_dirs: knowledge_external_dirs
            .iter()
            .filter(|s| !s.trim().is_empty())
            .map(|s| expand_tilde_with_home(s, &home))
            .collect(),
    };

    let watched_roots = collect_watch_roots(&cfg);

    let seq = {
        let h = hub();
        let mut guard = match h.state.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        guard.config = cfg;
        guard.stopped = false;
        guard.seq
    };

    #[cfg(target_os = "macos")]
    let started = if cfg!(test) {
        true
    } else if watched_roots.is_empty() {
        false
    } else if let Ok(json) = serde_json::to_string(&watched_roots) {
        if let Ok(c_json) = CString::new(json) {
            unsafe { halo_fs_watch_start(c_json.as_ptr(), on_fsevents_batch, std::ptr::null_mut()) == 1 }
        } else {
            false
        }
    } else {
        false
    };

    #[cfg(not(target_os = "macos"))]
    let started = false;

    WorkspaceWatchStartResult {
        ok: started,
        seq,
        watched_roots,
    }
}

/// Blocks on a kernel `Condvar` (zero polling, 0% idle CPU) until a relevant FSEvents batch
/// arrives with `seq > after_seq`, or until `stop_watch()` is called.
pub fn wait_next_event(after_seq: u64) -> WorkspaceWatchEvent {
    let h = hub();
    let mut guard = match h.state.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };

    while !guard.stopped && guard.seq <= after_seq {
        guard = match h.cvar.wait(guard) {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
    }

    if guard.stopped {
        return WorkspaceWatchEvent {
            stopped: true,
            seq: guard.seq,
            domains: Vec::new(),
            sources: Vec::new(),
            paths: Vec::new(),
        };
    }

    let domains = std::mem::take(&mut guard.pending_domains)
        .into_iter()
        .collect();
    let sources = std::mem::take(&mut guard.pending_sources)
        .into_iter()
        .collect();
    let paths = std::mem::take(&mut guard.pending_paths);

    WorkspaceWatchEvent {
        stopped: false,
        seq: guard.seq,
        domains,
        sources,
        paths,
    }
}

/// Stops the active FSEvents stream and wakes any blocked `wait_next_event` call.
pub fn stop_watch() {
    #[cfg(target_os = "macos")]
    if !cfg!(test) {
        unsafe { halo_fs_watch_stop() };
    }

    let h = hub();
    let mut guard = match h.state.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };
    guard.stopped = true;
    h.cvar.notify_all();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_config() -> WatchMatcherConfig {
        WatchMatcherConfig {
            home_dir: PathBuf::from("/Users/tester"),
            cwd: PathBuf::from("/Users/tester/proj"),
            extra_skill_dirs: vec![PathBuf::from("/Users/tester/custom-skills")],
            knowledge_external_dirs: vec![PathBuf::from("/Users/tester/ObsidianVault")],
        }
    }

    #[test]
    fn classifies_skills_mcp_and_agent_paths_and_ignores_noise() {
        let cfg = test_config();

        // 1. Skills changes (Halo, ecosystem, custom dir)
        let b1 = classify_paths(
            &[
                "/Users/tester/.halo/skills/my-skill/SKILL.md".into(),
                "/Users/tester/custom-skills/deploy/SKILL.md".into(),
            ],
            &cfg,
        );
        assert!(b1.domains.contains("skills"));
        assert!(!b1.domains.contains("mcp"));
        assert!(!b1.domains.contains("agent"));

        // 2. Halo & external MCP changes
        let b2 = classify_paths(
            &[
                "/Users/tester/.halo/mcp.json".into(),
                "/Users/tester/.cursor/mcp.json".into(),
            ],
            &cfg,
        );
        assert!(b2.domains.contains("mcp"));
        assert!(b2.sources.contains("mcp_halo"));
        assert!(b2.sources.contains("mcp_external"));

        // 3. Agent memory / SOUL / built-in knowledge / external vault
        let b3 = classify_paths(
            &[
                "/Users/tester/.halo/memory/SOUL.md".into(),
                "/Users/tester/.halo/knowledge/_manifest.json".into(),
                "/Users/tester/ObsidianVault/Notes/Architecture.md".into(),
            ],
            &cfg,
        );
        assert!(b3.domains.contains("agent"));
        assert!(b3.sources.contains("agent_memory"));
        assert!(b3.sources.contains("agent_knowledge"));
        assert!(b3.sources.contains("agent_knowledge_external"));

        // 4. High-frequency noise (logs, archive, models, DS_Store, git, unrelated cursor cache) MUST be ignored
        let b4 = classify_paths(
            &[
                "/Users/tester/.halo/logs/app-2026-12-20.jsonl".into(),
                "/Users/tester/.halo/archive/memory/SOUL-old.md".into(),
                "/Users/tester/.halo/models/qwen3.gguf".into(),
                "/Users/tester/.halo/skills/.DS_Store".into(),
                "/Users/tester/.cursor/User/globalStorage/state.vscdb".into(),
                "/Users/tester/ObsidianVault/.git/index".into(),
                "/Users/tester/ObsidianVault/image.png".into(),
            ],
            &cfg,
        );
        assert!(b4.domains.is_empty(), "noise paths must not trigger reload: {:?}", b4);
    }

    #[test]
    fn condvar_wakes_waiter_immediately_on_push_and_on_stop() {
        let start = start_watch(&[], &[]);
        assert!(start.ok);

        // Configure test home for push
        {
            let mut guard = hub().state.lock().unwrap();
            guard.config = test_config();
            guard.stopped = false;
        }
        let base_seq = { hub().state.lock().unwrap().seq };

        let waiter = std::thread::spawn(move || wait_next_event(base_seq));
        std::thread::sleep(std::time::Duration::from_millis(15));
        push_paths_into_hub(&[
            "/Users/tester/.halo/mcp.json".into(),
            "/Users/tester/.halo/skills/demo/SKILL.md".into(),
        ]);

        let evt = waiter.join().expect("waiter thread must wake cleanly");
        assert!(!evt.stopped);
        assert!(evt.seq > base_seq);
        assert!(evt.domains.contains(&"mcp".to_string()));
        assert!(evt.domains.contains(&"skills".to_string()));

        // Stop wakes blocked waiter immediately
        let next_seq = evt.seq;
        let stop_waiter = std::thread::spawn(move || wait_next_event(next_seq));
        std::thread::sleep(std::time::Duration::from_millis(15));
        stop_watch();
        let stopped_evt = stop_waiter.join().expect("stop waiter must wake cleanly");
        assert!(stopped_evt.stopped);
    }
}
