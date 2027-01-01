use crate::attachments::{all_note_paths, attachment_refs};
use crate::collection_watch::attachment_path;
use crate::file_io::{inside_root, read_msg};
use std::fs;
use std::path::PathBuf;

// ---------------- 笔记查看和编辑（F22） ----------------

/// 打开一条笔记：属性拆开给界面，`extra` 是属性里别的程序加的行（Obsidian 的 aliases 等），保存时原样带回去
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct NoteFile {
    pub(super) title: String,
    pub(super) domain: String,
    pub(super) stem: String,
    pub(super) kind: String,
    pub(super) mode: String,
    pub(super) tags: Vec<String>,
    pub(super) keywords: Vec<String>,
    pub(super) collection_thought: String,
    pub(super) source: String,
    pub(super) platform: String,
    pub(super) author: String,
    pub(super) created: String,
    pub(super) collected_at: String,
    pub(super) cover: String,
    pub(super) transcript: String,
    pub(super) timing_path: String,
    pub(super) video: String,
    pub(super) audio: String,
    pub(super) media_size: Option<u64>,
    pub(super) media_range: Option<serde_json::Value>,
    pub(super) extra: String,
    pub(super) property_issues: Vec<String>,
    pub(super) content: String,
    pub(super) original_text: String,
    pub(super) file_id: Option<String>,
    pub(super) assets_revision: Option<String>,
    pub(super) modified_at: Option<u64>,
}

#[derive(serde::Deserialize, Default)]
struct NoteHead {
    #[serde(default)]
    title: String,
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    keywords: Vec<String>,
    #[serde(default)]
    collection_thought: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    platform: String,
    #[serde(default)]
    author: String,
    #[serde(default)]
    created: String,
    #[serde(default)]
    collected_at: String,
    #[serde(default)]
    cover: String,
    #[serde(default)]
    video: String,
    #[serde(default, rename = "contenttomd_audio")]
    audio: String,
    #[serde(default, rename = "contenttomd_range")]
    media_range: Option<serde_json::Value>,
    #[serde(default)]
    transcript: String,
    #[serde(default, rename = "contenttomd_timing")]
    timing_path: String,
}

const KNOWN_KEYS: [&str; 20] = [
    "contenttomd_timing",
    "collected_at",
    "contenttomd_audio",
    "contenttomd_range",
    "collection_thought",
    "transcript",
    "video",
    "title",
    "domain",
    "type",
    "mode",
    "tags",
    "keywords",
    "source",
    "platform",
    "author",
    "created",
    "cover",
    "schema",
    "extract_texts",
];

/// 笔记开头 `---` 之间的属性原文。没有属性时返回 None
pub(super) fn split_frontmatter(text: &str) -> Option<&str> {
    note_parts(text).map(|(attributes, _)| attributes)
}

pub(super) fn note_parts(text: &str) -> Option<(&str, &str)> {
    let rest = text.trim_start_matches('\u{feff}').strip_prefix("---")?;
    let rest = rest
        .strip_prefix("\r\n")
        .or_else(|| rest.strip_prefix('\n'))?;
    let mut pos = 0;
    for l in rest.split_inclusive('\n') {
        if l.trim_end() == "---" {
            return Some((&rest[..pos], &rest[pos + l.len()..]));
        }
        pos += l.len();
    }
    None
}

/// 属性里不是本软件写的那些行（连同它们下面缩进的内容），原样返回
fn extra_frontmatter(fm: &str, preserved: &[String]) -> String {
    let mut keep = false;
    let mut out: Vec<&str> = Vec::new();
    for line in fm.lines() {
        if line.starts_with('#') {
            out.push(line);
            continue;
        }
        let top = !line.starts_with([' ', '\t', '-', '#']) && !line.is_empty();
        if top {
            let key = line
                .split(':')
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches(['\"', '\'']);
            keep = !KNOWN_KEYS.contains(&key) || preserved.iter().any(|name| name == key);
        }
        if keep {
            out.push(line);
        }
    }
    out.join("\n").trim_end().to_string()
}

pub(super) fn read_note_at(root: &std::path::Path, rel: &str) -> Result<NoteFile, String> {
    use std::io::Read;
    let path = inside_root(root, rel)?;
    let mut file = fs::File::open(&path).map_err(|e| note_io_error(&path, e))?;
    let mut text = String::new();
    file.read_to_string(&mut text)
        .map_err(|e| note_io_error(&path, e))?;
    let mut note = parse_note_snapshot(rel, text)?;
    note.file_id = note_file_id(&file);
    note.modified_at = file
        .metadata()
        .ok()
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|duration| u64::try_from(duration.as_millis()).ok());
    let media = if note.kind == "音频" {
        &note.audio
    } else {
        &note.video
    };
    if !media.is_empty() {
        let rel = media.trim_start_matches("../").trim_start_matches("./");
        note.media_size = attachment_path(&root.to_string_lossy(), rel)
            .ok()
            .and_then(|p| fs::metadata(p).ok())
            .filter(|m| m.is_file())
            .map(|m| m.len());
    }
    note.assets_revision = Some(
        attachment_refs(&note.original_text)
            .iter()
            .map(|relative| {
                let state = inside_root(root, relative)
                    .ok()
                    .and_then(|path| fs::metadata(path).ok())
                    .map(|meta| (meta.len(), meta.modified().ok()));
                format!("{relative}:{state:?}")
            })
            .collect::<Vec<_>>()
            .join("\n"),
    );
    Ok(note)
}

#[tauri::command]
pub(super) fn parse_note_snapshot(rel: &str, text: String) -> Result<NoteFile, String> {
    use serde_json::{Map, Value};
    let invalid = || "无法读取这篇笔记的属性，请检查文件里的格式。".to_string();
    let (head, content, extra, property_issues) = if let Some(fm) = split_frontmatter(&text) {
        let parsed = gray_matter::Matter::<gray_matter::engine::YAML>::new()
            .parse::<Map<String, Value>>(text.trim_start_matches('\u{feff}'))
            .map_err(|_| invalid())?;
        let mut properties = parsed.data.unwrap_or_default();
        let mut issues = Vec::new();
        let mut preserved = Map::new();
        for key in KNOWN_KEYS {
            if matches!(key, "tags" | "keywords") {
                if let Some(Value::String(labels)) = properties.get_mut(key) {
                    let labels = labels
                        .split([',', '，'])
                        .map(|label| Value::String(label.into()))
                        .collect();
                    properties.insert(key.into(), Value::Array(labels));
                }
            }
            if let Some(value) = properties.get(key) {
                if key == "author" && value.is_array() {
                    preserved.insert(key.into(), value.clone());
                    properties.remove(key);
                    continue;
                }
                let valid = match key {
                    "tags" | "keywords" => value
                        .as_array()
                        .is_some_and(|values| values.iter().all(Value::is_string)),
                    "contenttomd_range" | "schema" | "extract_texts" => continue,
                    _ => value.is_string(),
                };
                if !valid {
                    if !value.is_null() {
                        issues.push(key.to_string());
                        if matches!(key, "tags" | "keywords" | "collected_at") {
                            preserved.insert(key.into(), value.clone());
                        }
                    }
                    properties.remove(key);
                }
            }
        }
        let extra = if fm.trim_start().starts_with('{') {
            properties
                .iter()
                .filter(|(key, _)| !KNOWN_KEYS.contains(&key.as_str()))
                .chain(preserved.iter())
                .map(|(key, value)| format!("{}: {value}", Value::String(key.clone())))
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            extra_frontmatter(fm, &preserved.keys().cloned().collect::<Vec<_>>())
        };
        let head = serde_json::from_value(Value::Object(properties)).map_err(|_| invalid())?;
        (head, parsed.content, extra, issues)
    } else {
        (NoteHead::default(), text.clone(), String::new(), Vec::new())
    };
    let rel_path = std::path::Path::new(rel);
    let stem = rel_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut parts = rel_path.components();
    let domain = parts
        .next()
        .filter(|_| parts.next().is_some())
        .map(|top| top.as_os_str().to_string_lossy().into_owned())
        .unwrap_or_else(|| "其他".into());
    let clean = |v: Vec<String>| -> Vec<String> {
        v.into_iter()
            .map(|t| t.trim().trim_start_matches('#').trim().to_string())
            .filter(|t| !t.is_empty())
            .collect()
    };
    Ok(NoteFile {
        title: if head.title.trim().is_empty() {
            stem.clone()
        } else {
            head.title.trim().to_string()
        },
        domain,
        stem,
        kind: head.kind,
        mode: head.mode,
        tags: clean(head.tags),
        keywords: clean(head.keywords),
        collection_thought: head.collection_thought,
        source: head.source,
        platform: head.platform,
        author: head.author,
        created: head.created,
        collected_at: head.collected_at,
        cover: head.cover,
        video: head.video,
        audio: head.audio,
        media_size: None,
        media_range: head.media_range,
        transcript: head.transcript,
        timing_path: head.timing_path,
        extra,
        property_issues,
        content,
        original_text: text,
        file_id: None,
        assets_revision: None,
        modified_at: None,
    })
}

pub(super) fn validate_note_output(text: &str) -> Result<(), String> {
    if split_frontmatter(text).is_some() {
        let note = parse_note_snapshot("笔记.md", text.to_string())?;
        if note
            .property_issues
            .iter()
            .any(|key| !matches!(key.as_str(), "tags" | "keywords"))
        {
            return Err("生成的笔记属性无法读取，已保留原文件。".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub(super) fn read_note(root: String, rel_path: String) -> Result<NoteFile, String> {
    read_note_at(&PathBuf::from(root), &rel_path)
}

pub(super) fn read_note_revision(path: &std::path::Path) -> Result<String, String> {
    fs::read_to_string(path).map_err(|e| note_io_error(path, e))
}

pub(super) fn note_io_error(path: &std::path::Path, error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::NotFound && path.parent().is_some() {
        "找不到这条笔记了，可能已经被移走或删除".into()
    } else {
        read_msg(path, error)
    }
}

#[cfg(windows)]
pub(super) fn note_file_id(file: &fs::File) -> Option<String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // 持有 file 的借用，查询期间句柄保持有效。
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info).ok()? };
    if info.nFileIndexHigh == 0 && info.nFileIndexLow == 0 {
        return None;
    }
    Some(format!(
        "{:x}:{:x}:{:x}",
        info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
    ))
}

#[cfg(target_os = "macos")]
pub(super) fn note_file_id(file: &fs::File) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata().ok()?;
    Some(format!("{:x}:{:x}", meta.dev(), meta.ino()))
}

#[cfg(not(any(windows, target_os = "macos")))]
pub(super) fn note_file_id(_file: &fs::File) -> Option<String> {
    None
}

#[tauri::command]
pub(super) fn find_moved_note(
    root: String,
    previous: String,
    file_id: String,
) -> Result<Option<String>, String> {
    let root = PathBuf::from(root);
    let mut matches = all_note_paths(&root)?.into_iter().filter(|path| {
        path != &previous
            && !path.split('/').any(|part| part == "附件")
            && inside_root(&root, path)
                .ok()
                .and_then(|path| fs::File::open(path).ok())
                .and_then(|file| note_file_id(&file))
                .as_deref()
                == Some(&file_id)
    });
    let first = matches.next();
    Ok(if matches.next().is_none() {
        first
    } else {
        None
    })
}
