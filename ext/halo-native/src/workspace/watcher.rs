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
pub use super::watcher_classify::{WorkspaceWatchEvent, WorkspaceWatchStartResult};
use super::watcher_classify::*;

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
