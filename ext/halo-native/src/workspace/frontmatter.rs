#![allow(unused_imports)]
use serde::{Deserialize, Serialize};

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

pub(super) fn strip_frontmatter(raw: &str) -> &str {
    if let Some(after_open) = raw.strip_prefix("---\n").or_else(|| raw.strip_prefix("---\r\n")) {
        if let Some(end_idx) = after_open.find("\n---") {
            let rest = &after_open[end_idx + 4..];
            return rest.trim_start_matches(['\r', '\n']);
        }
    }
    raw
}

pub(super) fn unquote_yaml_scalar(raw: &str) -> String {
    let t = raw.trim();
    if (t.starts_with('"') && t.ends_with('"') && t.len() >= 2)
        || (t.starts_with('\'') && t.ends_with('\'') && t.len() >= 2)
    {
        t[1..t.len() - 1].trim().to_string()
    } else {
        t.to_string()
    }
}

