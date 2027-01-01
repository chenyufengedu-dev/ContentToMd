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

#[derive(Debug, PartialEq)]
pub(super) enum NoteAction {
    Open,
    Obsidian,
    Reveal,
}

// Finder 替身也可能是带普通扩展名的文件。检查 FinderInfo 中的文件类型与 kIsAlias 标志。
#[cfg(target_os = "macos")]
fn ordinary_finder_file(path: &Path) -> bool {
    let mut info = [0; 32];
    match rustix::fs::lgetxattr(path, "com.apple.FinderInfo", &mut info[..]) {
        Ok(32) => info[8] & 0x80 == 0 && !matches!(&info[..4], b"alis" | b"APPL"),
        Err(rustix::io::Errno::NOATTR) => true,
        _ => false,
    }
}

// 笔记可能来自共享目录。只让普通文档、图片和音视频进入系统的“打开”操作。
fn can_open_directly(path: &Path, meta: &fs::Metadata) -> bool {
    if !meta.is_file() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        // FileProtocolHandler 可能把文件名里的片段或转义符当成 URL 语法。
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
            || path.to_string_lossy().contains(['#', '%', '?'])
        {
            return false;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 != 0 {
            return false;
        }
    }
    #[cfg(target_os = "macos")]
    if !ordinary_finder_file(path) {
        return false;
    }
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    const TYPES: &[&str] = &[
        "md", "txt", "pdf", "doc", "docx", "xls", "xlsx", "csv", "ppt", "pptx", "rtf", "odt",
        "ods", "odp", "jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif",
        "avif", "ico", "mp3", "m4a", "wav", "flac", "aac", "ogg", "opus", "mp4", "mov", "m4v",
        "mkv", "webm", "avi", "wmv",
    ];
    TYPES.iter().any(|kind| ext.eq_ignore_ascii_case(kind))
}

pub(super) fn note_target(
    vault: &Path,
    rel_path: &str,
    in_obsidian: bool,
) -> Result<(PathBuf, NoteAction), String> {
    // 限制在收藏库内的普通路径，避免把文件流等特殊路径交给系统处理。
    for component in Path::new(rel_path).iter() {
        crate::file_io::check_segment(&component.to_string_lossy())?;
    }
    let path = inside_root(vault, rel_path)?;
    let meta =
        fs::symlink_metadata(&path).map_err(|_| format!("找不到这篇笔记：{}", path.display()))?;
    let action = if !can_open_directly(&path, &meta) {
        NoteAction::Reveal
    } else if in_obsidian && crate::collection::is_note_path(&path) {
        NoteAction::Obsidian
    } else {
        NoteAction::Open
    };
    Ok((path, action))
}

/// 打开笔记或附件。文件类型不明确时只在文件夹中定位。
#[tauri::command]
pub(super) fn open_note(vault: String, rel_path: String, in_obsidian: bool) -> Result<(), String> {
    let (path, action) = note_target(Path::new(&vault), &rel_path, in_obsidian)?;
    let opened = match action {
        NoteAction::Open => open_system_path(&path),
        NoteAction::Obsidian => open_system_url(&obsidian_note_url(&path)),
        NoteAction::Reveal => {
            tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
        }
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
