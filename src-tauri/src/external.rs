use crate::application_data_dir;
use crate::file_io::inside_root;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(serde::Serialize)]
pub(super) struct ObsidianVault {
    pub(super) name: String,
    pub(super) path: String,
}

/// Obsidian 自己记的仓库清单里，文件夹还在且包含 .obsidian 的仓库。
pub(super) fn parse_obsidian_vaults(json: &str) -> Vec<ObsidianVault> {
    #[derive(serde::Deserialize)]
    struct Entry {
        path: String,
    }
    #[derive(serde::Deserialize)]
    struct List {
        vaults: HashMap<String, Entry>,
    }
    let Ok(list) = serde_json::from_str::<List>(json) else {
        return Vec::new();
    };
    let mut vaults: Vec<ObsidianVault> = list
        .vaults
        .into_values()
        .filter(|e| PathBuf::from(&e.path).join(".obsidian").is_dir())
        .map(|e| ObsidianVault {
            name: PathBuf::from(&e.path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| e.path.clone()),
            path: e.path,
        })
        .collect();
    vaults.sort_by(|a, b| a.name.cmp(&b.name));
    vaults
}

/// 列出电脑上的 Obsidian 仓库；没装过 Obsidian 时是空的
#[tauri::command]
pub(super) fn list_obsidian_vaults() -> Vec<ObsidianVault> {
    application_data_dir()
        .map(|dir| obsidian_vaults_at(&dir))
        .unwrap_or_default()
}

pub(super) fn obsidian_vaults_at(application_data: &Path) -> Vec<ObsidianVault> {
    fs::read_to_string(application_data.join("obsidian/obsidian.json"))
        .map(|json| parse_obsidian_vaults(&json))
        .unwrap_or_default()
}

/// 打开笔记：连接的是 Obsidian 仓库时在 Obsidian 里打开，否则用系统默认程序（F13、F31）
#[tauri::command]
pub(super) fn open_note(vault: String, rel_path: String, in_obsidian: bool) -> Result<(), String> {
    let path = inside_root(std::path::Path::new(&vault), &rel_path)?;
    if !path.is_file() {
        return Err(format!("找不到这篇笔记：{}", path.display()));
    }
    let opened = if in_obsidian {
        open_system_url(&obsidian_note_url(&path))
    } else {
        open_system_path(&path)
    };
    opened.map_err(|e| format!("无法打开笔记：{e}"))
}

pub(super) fn obsidian_note_url(path: &Path) -> String {
    format!(
        "obsidian://open?path={}",
        percent_encode(&path.to_string_lossy())
    )
}

#[cfg(windows)]
fn open_windows_target(target: impl AsRef<std::ffi::OsStr>) -> Result<(), String> {
    // 文件路径可能包含空格。FileProtocolHandler 交由默认程序打开文件或链接。
    std::process::Command::new("rundll32")
        .arg("url.dll,FileProtocolHandler")
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
fn open_system_url(url: &str) -> Result<(), String> {
    open_windows_target(url)
}

#[cfg(not(windows))]
fn open_system_url(url: &str) -> Result<(), String> {
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(windows)]
pub(super) fn open_system_path(path: &Path) -> Result<(), String> {
    open_windows_target(path)
}

#[cfg(not(windows))]
pub(super) fn open_system_path(path: &Path) -> Result<(), String> {
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
}

pub(super) fn markdown_to_reveal(
    vault: &std::path::Path,
    rel_path: &str,
) -> Result<PathBuf, String> {
    let path = inside_root(vault, rel_path)?;
    let markdown = path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"));
    if !markdown || !path.is_file() {
        return Err("找不到这篇笔记。".into());
    }
    Ok(path)
}

#[tauri::command]
pub(super) fn reveal_note_file(vault: String, rel_path: String) -> Result<(), String> {
    let path = markdown_to_reveal(std::path::Path::new(&vault), &rel_path)?;
    let app = if cfg!(target_os = "macos") {
        "访达"
    } else {
        "资源管理器"
    };
    tauri_plugin_opener::reveal_item_in_dir(path)
        .map_err(|_| format!("无法在{app}中显示这篇笔记。"))
}

/// 关于卡片里的外部链接（博客、GitHub）：只认 https 网页地址，不带空白、引号和控制字符
pub(super) fn check_link(url: &str) -> Result<(), String> {
    let ok = url.starts_with("https://")
        && url.len() > "https://".len()
        && url.len() <= 2048
        && !url
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '"');
    if ok {
        Ok(())
    } else {
        Err("只能打开 https 开头的网页链接。".to_string())
    }
}

/// 用系统默认浏览器打开网页
#[tauri::command]
pub(super) fn open_link(url: String) -> Result<(), String> {
    check_link(&url)?;
    open_system_url(&url).map_err(|e| format!("无法打开链接：{e}"))
}

pub(super) fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}
