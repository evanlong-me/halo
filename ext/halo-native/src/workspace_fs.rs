//! Local filesystem helpers for Halo's Agent Skills (`.agents/skills`, `~/.halo/skills`, etc.),
//! persistent Memory store (`~/.halo/memory/`), and MCP config discovery/import.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSkillFile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub source: String,
    pub root_dir: String,
    pub skill_dir: String,
    pub skill_md_path: String,
    pub has_scripts: bool,
    pub has_references: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadSkillContentResult {
    pub ok: bool,
    pub path: String,
    pub content: String,
    pub related_files: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadTextResult {
    pub ok: bool,
    pub exists: bool,
    pub path: String,
    pub content: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedMcpSource {
    pub source: String,
    pub path: String,
    pub servers: serde_json::Map<String, serde_json::Value>,
}

pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp"))
}

pub fn halo_home_dir() -> PathBuf {
    home_dir().join(".halo")
}

pub fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home_dir();
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return home_dir().join(rest);
    }
    PathBuf::from(trimmed)
}

pub fn read_text_file(raw_path: &str, max_bytes: usize) -> ReadTextResult {
    let path = expand_tilde(raw_path);
    let path_str = path.to_string_lossy().to_string();
    if !path.exists() {
        return ReadTextResult {
            ok: true,
            exists: false,
            path: path_str,
            content: String::new(),
            error: None,
        };
    }
    match fs::read(&path) {
        Ok(bytes) => {
            let cap = max_bytes.clamp(1024, 2 * 1024 * 1024);
            let slice = if bytes.len() > cap {
                &bytes[..cap]
            } else {
                &bytes[..]
            };
            ReadTextResult {
                ok: true,
                exists: true,
                path: path_str,
                content: String::from_utf8_lossy(slice).to_string(),
                error: None,
            }
        }
        Err(e) => ReadTextResult {
            ok: false,
            exists: true,
            path: path_str,
            content: String::new(),
            error: Some(format!("读取文件失败: {e}")),
        },
    }
}

pub fn write_text_file(raw_path: &str, content: &str) -> Result<String, String> {
    let path = expand_tilde(raw_path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    fs::write(&path, content.as_bytes()).map_err(|e| format!("写入文件失败: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// Appends one JSONL diagnostic trace line and rotates the file cleanly when it exceeds `max_bytes`
/// (retaining the latest half of the file so logs stay bounded at ~1-2MB).
pub fn append_jsonl_ring(raw_path: &str, line: &str, max_bytes: u64) -> Result<String, String> {
    use std::io::Write;
    let path = expand_tilde(raw_path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建日志目录失败: {e}"))?;
    }
    let cap = max_bytes.clamp(32 * 1024, 8 * 1024 * 1024);
    if let Ok(meta) = fs::metadata(&path)
        && meta.len() >= cap
        && let Ok(bytes) = fs::read(&path)
    {
        let keep_from = bytes.len() / 2;
        let cut = bytes[keep_from..]
            .iter()
            .position(|&b| b == b'\n')
            .map(|p| keep_from + p + 1)
            .unwrap_or(keep_from);
        let _ = fs::write(&path, &bytes[cut.min(bytes.len())..]);
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("打开日志文件失败: {e}"))?;
    let clean = line.trim_end_matches(&['\r', '\n'][..]);
    file.write_all(clean.as_bytes())
        .and_then(|_| file.write_all(b"\n"))
        .map_err(|e| format!("写入日志失败: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// Parses YAML frontmatter (`--- ... ---`) from a standard `SKILL.md` file to extract
/// `name` and `description` without requiring a heavy YAML parser crate.
pub fn parse_skill_frontmatter(raw: &str, fallback_name: &str) -> (String, String) {
    let mut name = fallback_name.to_string();
    let mut description = String::new();

    let trimmed = raw.trim_start_matches('\u{feff}');
    if let Some(after_open) = trimmed.strip_prefix("---\n").or_else(|| trimmed.strip_prefix("---\r\n"))
    {
        if let Some(end_idx) = after_open.find("\n---") {
            let fm = &after_open[..end_idx];
            let lines: Vec<&str> = fm.lines().collect();
            let mut i = 0;
            while i < lines.len() {
                let line = lines[i];
                if let Some(val) = line.strip_prefix("name:") {
                    let clean = unquote_yaml_scalar(val);
                    if !clean.is_empty() {
                        name = clean;
                    }
                    i += 1;
                    continue;
                }
                if let Some(val) = line.strip_prefix("description:") {
                    let trimmed_val = val.trim();
                    if trimmed_val == "|" || trimmed_val == ">" || trimmed_val == "|-" || trimmed_val == ">-" || trimmed_val.is_empty() {
                        let mut block_lines = Vec::new();
                        i += 1;
                        while i < lines.len() {
                            let next = lines[i];
                            if next.starts_with(' ') || next.starts_with('\t') || next.trim().is_empty() {
                                let part = next.trim();
                                if !part.is_empty() {
                                    block_lines.push(part);
                                }
                                i += 1;
                            } else {
                                break;
                            }
                        }
                        if !block_lines.is_empty() {
                            description = block_lines.join(" ");
                        }
                        continue;
                    } else {
                        description = unquote_yaml_scalar(trimmed_val);
                    }
                }
                i += 1;
            }
        }
    }

    if description.is_empty() {
        // Fall back to the first meaningful non-heading paragraph after frontmatter
        let body = strip_frontmatter(trimmed);
        for line in body.lines() {
            let t = line.trim();
            if t.is_empty() || t.starts_with('#') || t.starts_with("```") {
                continue;
            }
            description = t.chars().take(180).collect();
            break;
        }
    }

    (name, description)
}

fn strip_frontmatter(raw: &str) -> &str {
    if let Some(after_open) = raw.strip_prefix("---\n").or_else(|| raw.strip_prefix("---\r\n")) {
        if let Some(end_idx) = after_open.find("\n---") {
            let rest = &after_open[end_idx + 4..];
            return rest.trim_start_matches(['\r', '\n']);
        }
    }
    raw
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let t = raw.trim();
    if (t.starts_with('"') && t.ends_with('"') && t.len() >= 2)
        || (t.starts_with('\'') && t.ends_with('\'') && t.len() >= 2)
    {
        t[1..t.len() - 1].trim().to_string()
    } else {
        t.to_string()
    }
}

fn scan_skill_root(
    root: &Path,
    source_label: &str,
    seen_ids: &mut HashSet<String>,
    out: &mut Vec<DiscoveredSkillFile>,
) {
    if !root.is_dir() {
        return;
    }

    // Also allow a root that directly contains SKILL.md
    let direct_md = root.join("SKILL.md");
    if direct_md.is_file() {
        if let Some(folder_name) = root.file_name().and_then(|s| s.to_str()) {
            try_add_skill_dir(root, root, folder_name, source_label, seen_ids, out);
        }
    }

    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();

    for dir in dirs {
        let Some(folder_name) = dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if folder_name.starts_with('.') {
            continue;
        }
        let skill_md = dir.join("SKILL.md");
        if skill_md.is_file() {
            try_add_skill_dir(root, &dir, folder_name, source_label, seen_ids, out);
        } else {
            // Support one nested level (e.g. ~/.agents/skills/group/skill-name/SKILL.md)
            if let Ok(sub_entries) = fs::read_dir(&dir) {
                let mut sub_dirs: Vec<PathBuf> = sub_entries
                    .filter_map(|e| e.ok().map(|x| x.path()))
                    .filter(|p| p.is_dir())
                    .collect();
                sub_dirs.sort();
                for sub in sub_dirs {
                    if sub.join("SKILL.md").is_file() {
                        if let Some(sub_name) = sub.file_name().and_then(|s| s.to_str()) {
                            try_add_skill_dir(root, &sub, sub_name, source_label, seen_ids, out);
                        }
                    }
                }
            }
        }
    }
}

fn try_add_skill_dir(
    root: &Path,
    skill_dir: &Path,
    fallback_name: &str,
    source_label: &str,
    seen_ids: &mut HashSet<String>,
    out: &mut Vec<DiscoveredSkillFile>,
) {
    let skill_md = skill_dir.join("SKILL.md");
    let Ok(bytes) = fs::read(&skill_md) else {
        return;
    };
    let preview = String::from_utf8_lossy(&bytes[..bytes.len().min(16_384)]);
    let (name, description) = parse_skill_frontmatter(&preview, fallback_name);
    let id = name.trim().to_lowercase();
    if id.is_empty() || seen_ids.contains(&id) {
        return;
    }
    seen_ids.insert(id.clone());

    out.push(DiscoveredSkillFile {
        id,
        name,
        description,
        source: source_label.to_string(),
        root_dir: root.to_string_lossy().to_string(),
        skill_dir: skill_dir.to_string_lossy().to_string(),
        skill_md_path: skill_md.to_string_lossy().to_string(),
        has_scripts: skill_dir.join("scripts").is_dir(),
        has_references: skill_dir.join("references").is_dir(),
    });
}

/// Discovers standard `SKILL.md` agent skills across Halo, `.agents/skills`, Claude, Codex,
/// Antigravity/Gemini, and any user-configured extra roots in priority order.
pub fn discover_skills(extra_dirs: &[String]) -> Vec<DiscoveredSkillFile> {
    let home = home_dir();
    let mut roots: Vec<(PathBuf, String)> = Vec::new();

    // 1. User-specified custom roots first
    for dir in extra_dirs {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            roots.push((expand_tilde(trimmed), "custom".to_string()));
        }
    }

    // 2. Halo native skills directory
    roots.push((home.join(".halo/skills"), "halo".to_string()));

    // 3. Universal `.agents` open standard (agentskills.io)
    roots.push((home.join(".agents/skills"), ".agents".to_string()));

    // 4. Current working directory project-local `.agents` / `agents`
    if let Ok(cwd) = std::env::current_dir() {
        roots.push((cwd.join(".agents/skills"), "workspace/.agents".to_string()));
        roots.push((cwd.join("agents/skills"), "workspace/agents".to_string()));
    }

    // 5. Popular personal assistant / coding agent skill roots
    roots.push((home.join(".claude/skills"), "claude".to_string()));
    roots.push((home.join(".codex/skills"), "codex".to_string()));
    roots.push((home.join(".gemini/config/skills"), "gemini".to_string()));
    roots.push((home.join(".gemini/antigravity/skills"), "antigravity".to_string()));

    let mut seen_ids = HashSet::new();
    let mut results = Vec::new();
    for (root, source) in roots {
        scan_skill_root(&root, &source, &mut seen_ids, &mut results);
    }
    results
}

pub fn read_skill_content(skill_md_path: &str, relative_file: Option<&str>) -> ReadSkillContentResult {
    let md_path = expand_tilde(skill_md_path);
    let Some(skill_dir) = md_path.parent() else {
        return ReadSkillContentResult {
            ok: false,
            path: skill_md_path.to_string(),
            content: String::new(),
            related_files: Vec::new(),
            error: Some("无效的技能路径".to_string()),
        };
    };

    let target = if let Some(rel) = relative_file.map(str::trim).filter(|s| !s.is_empty()) {
        // Prevent escaping the skill directory
        if rel.contains("..") || Path::new(rel).is_absolute() {
            return ReadSkillContentResult {
                ok: false,
                path: rel.to_string(),
                content: String::new(),
                related_files: Vec::new(),
                error: Some("不允许读取技能目录之外的文件".to_string()),
            };
        }
        skill_dir.join(rel)
    } else {
        md_path.clone()
    };

    let mut related_files = Vec::new();
    for sub in ["references", "scripts", "assets"] {
        let sub_dir = skill_dir.join(sub);
        if let Ok(entries) = fs::read_dir(&sub_dir) {
            for e in entries.flatten() {
                if let Some(name) = e.file_name().to_str() {
                    if !name.starts_with('.') {
                        related_files.push(format!("{sub}/{name}"));
                    }
                }
            }
        }
    }
    related_files.sort();

    match fs::read(&target) {
        Ok(bytes) => {
            let max_bytes = 64 * 1024;
            let truncated = bytes.len() > max_bytes;
            let slice = if truncated { &bytes[..max_bytes] } else { &bytes[..] };
            let mut content = String::from_utf8_lossy(slice).to_string();
            if truncated {
                content.push_str("\n\n...[技能文档已截断]...");
            }
            ReadSkillContentResult {
                ok: true,
                path: target.to_string_lossy().to_string(),
                content,
                related_files,
                error: None,
            }
        }
        Err(e) => ReadSkillContentResult {
            ok: false,
            path: target.to_string_lossy().to_string(),
            content: String::new(),
            related_files,
            error: Some(format!("读取技能文件失败: {e}")),
        },
    }
}

/// Scans standard desktop MCP configuration files (Claude Desktop, Cursor, Halo, etc.) so users
/// can import their existing `mcpServers` with one click.
pub fn discover_external_mcp_configs() -> Vec<ImportedMcpSource> {
    let home = home_dir();
    let candidates = [
        ("Halo (~/.halo/mcp.json)", home.join(".halo/mcp.json")),
        (
            "Claude Desktop",
            home.join("Library/Application Support/Claude/claude_desktop_config.json"),
        ),
        ("Claude Code (~/.claude.json)", home.join(".claude.json")),
        ("Cursor (~/.cursor/mcp.json)", home.join(".cursor/mcp.json")),
        ("Agents (~/.agents/mcp.json)", home.join(".agents/mcp.json")),
        (
            "Antigravity",
            home.join(".gemini/antigravity/mcp_config.json"),
        ),
    ];

    let mut found = Vec::new();
    for (source, path) in candidates {
        if !path.is_file() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if let Some(servers) = val.get("mcpServers").and_then(|v| v.as_object()) {
            if !servers.is_empty() {
                found.push(ImportedMcpSource {
                    source: source.to_string(),
                    path: path.to_string_lossy().to_string(),
                    servers: servers.clone(),
                });
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_yaml_frontmatter_single_and_multiline() {
        let md = "---\nname: web-helper\ndescription: \"Search and summarize docs\"\n---\n# Body\nHello";
        let (name, desc) = parse_skill_frontmatter(md, "fallback");
        assert_eq!(name, "web-helper");
        assert_eq!(desc, "Search and summarize docs");

        let md_multi = "---\nname: multi-skill\ndescription: >\n  First line\n  second line\n---\nBody";
        let (n2, d2) = parse_skill_frontmatter(md_multi, "fallback");
        assert_eq!(n2, "multi-skill");
        assert_eq!(d2, "First line second line");
    }
}
