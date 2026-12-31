use crate::attachments::percent_decode;
use crate::data_dir;
use crate::file_io::{
    check_segment, ensure_inside, io_msg, pending_file, publish_new_file, read_msg, text_digest,
    write_durable,
};
use std::fs;
use std::path::{Path, PathBuf};

// ---------------- 草稿（F10，方案第 10.1 节） ----------------
// 一次只处理一条，只有一份草稿：%APPDATA%\ContentToMd\drafts\current\ 里的 draft.json 和图片原文件

fn draft_dir() -> Result<PathBuf, String> {
    Ok(data_dir()?.join("drafts").join("current"))
}

// 只有不存在才代表没有草稿，权限等错误必须交给页面处理。
fn draft_entries(dir: &std::path::Path) -> Result<Vec<String>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(read_msg(dir, e)),
    };
    let mut names = Vec::new();
    for item in entries {
        let item = item.map_err(|e| read_msg(dir, e))?;
        if let Ok(name) = item.file_name().into_string() {
            names.push(name);
        }
    }
    Ok(names)
}

/// 读取最近一次完整发布的草稿文件，旧版草稿仍可恢复。
pub(super) fn latest_draft_file(
    dir: &std::path::Path,
    name: &str,
) -> Result<(u64, PathBuf), String> {
    let versions = dir.join(".versions").join(name);
    let latest = draft_entries(&versions)?
        .into_iter()
        .filter_map(|n| n.parse::<u64>().ok())
        .max();
    Ok(match latest {
        Some(n) => (n, versions.join(n.to_string())),
        None => (0, dir.join(name)),
    })
}

pub(super) fn put_draft_file(
    dir: &std::path::Path,
    name: &str,
    bytes: &[u8],
) -> Result<(), String> {
    check_segment(name)?;
    let versions = dir.join(".versions").join(name);
    fs::create_dir_all(&versions).map_err(|e| io_msg(&versions, e))?;
    let tmp = pending_file(&versions, bytes)?;
    loop {
        let (number, previous) = latest_draft_file(dir, name)?;
        let target = versions.join((number + 1).to_string());
        match publish_new_file(&tmp, &target) {
            Ok(()) => {
                let _ = fs::remove_file(previous);
                return Ok(());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(io_msg(&target, e)),
        }
    }
}

pub(super) fn list_draft_files(dir: &std::path::Path) -> Result<Vec<String>, String> {
    let mut names = draft_entries(dir)?;
    names.retain(|name| !name.starts_with('.'));
    for name in draft_entries(&dir.join(".versions"))? {
        if latest_draft_file(dir, &name)?.0 > 0 {
            names.push(name);
        }
    }
    names.sort();
    names.dedup();
    Ok(names)
}

/// 文件内容放在请求体里，文件名放在请求头 name 里（同 write_attachment）
#[tauri::command]
pub(super) fn draft_write(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("草稿数据格式不对".into());
    };
    let name = request
        .headers()
        .get("name")
        .and_then(|v| v.to_str().ok())
        .ok_or("缺少参数 name")?;
    put_draft_file(&draft_dir()?, &percent_decode(name)?, bytes)
}

/// 草稿里有哪些文件；没有草稿时是空的
#[tauri::command]
pub(super) fn draft_list() -> Result<Vec<String>, String> {
    list_draft_files(&draft_dir()?)
}

#[tauri::command]
pub(super) fn draft_read(name: String) -> Result<tauri::ipc::Response, String> {
    check_segment(&name)?;
    let (_, path) = latest_draft_file(&draft_dir()?, &name)?;
    let bytes = fs::read(&path).map_err(|e| read_msg(&path, e))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 保存或放弃后删掉草稿（只删 drafts\current 这一个文件夹）
#[tauri::command]
pub(super) fn draft_clear() -> Result<(), String> {
    let dir = draft_dir()?;
    match fs::remove_dir_all(&dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(io_msg(&dir, e)),
        _ => Ok(()),
    }
}

// 已有笔记的恢复副本独立于导入草稿；串行更新，避免多个笔记的读改写互相覆盖。
static EDIT_RECOVERY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 每篇笔记的恢复副本各存一个文件，一份写坏了不连累其他笔记。键是笔记位置的编号，也是文件名。
pub(super) fn read_edit_recoveries_at(
    dir: &std::path::Path,
) -> Result<std::collections::BTreeMap<String, String>, String> {
    split_legacy_recoveries(dir)?;
    let mut records = std::collections::BTreeMap::new();
    for name in draft_entries(dir)? {
        let Some(id) = name.strip_suffix(".json") else {
            continue;
        };
        let path = dir.join(&name);
        let bytes = fs::read(&path).map_err(|e| read_msg(&path, e))?;
        // 读不懂的也列出来，由界面提示，并保住它提到的图片。
        records.insert(id.to_owned(), String::from_utf8_lossy(&bytes).into_owned());
    }
    Ok(records)
}

/// 旧版把所有恢复副本放在一个文件里：拆开以后再删旧文件；读不懂就原样留着。
fn split_legacy_recoveries(dir: &Path) -> Result<(), String> {
    let legacy = dir.join("note-edits.json");
    let text = match fs::read(&legacy) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(read_msg(&legacy, e)),
    };
    let Ok(records) = serde_json::from_slice::<std::collections::BTreeMap<String, String>>(&text)
    else {
        return Ok(());
    };
    for (key, json) in records {
        let target = dir.join(format!("{}.json", text_digest(&key)));
        if !target.exists() {
            write_durable(&target, json.as_bytes())?;
        }
    }
    fs::remove_file(&legacy).map_err(|e| io_msg(&legacy, e))
}

pub(super) fn edit_recovery_id(root: &str, path: &str) -> Result<String, String> {
    Ok(text_digest(&edit_recovery_key(root, path)?))
}

pub(super) fn edit_recovery_key(root: &str, path: &str) -> Result<String, String> {
    serde_json::to_string(&(root, path)).map_err(|_| "无法识别笔记恢复位置".into())
}

pub(super) fn edit_recovery_media_dir(
    dir: &std::path::Path,
    root: &str,
    path: &str,
) -> Result<PathBuf, String> {
    Ok(dir.join("media").join(edit_recovery_id(root, path)?))
}

#[tauri::command]
pub(super) fn edit_recovery_media(root: String, path: String) -> Result<PathBuf, String> {
    let data = data_dir()?;
    fs::create_dir_all(&data).map_err(|e| io_msg(&data, e))?;
    let media = edit_recovery_media_dir(&data.join("recovery"), &root, &path)?;
    ensure_inside(&data, &media)?;
    fs::create_dir_all(&media).map_err(|e| io_msg(&media, e))?;
    Ok(media)
}

pub(super) fn write_edit_recovery_at(
    dir: &std::path::Path,
    root: &str,
    path: &str,
    json: Option<String>,
) -> Result<(), String> {
    split_legacy_recoveries(dir)?;
    let target = dir.join(format!("{}.json", edit_recovery_id(root, path)?));
    if let Some(json) = &json {
        write_durable(&target, json.as_bytes())?;
    } else {
        match fs::remove_file(&target) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            result => result.map_err(|e| io_msg(&target, e))?,
        }
    }
    // 发布新记录后再清理，失败时上一份记录和它的附件仍在。
    let media = edit_recovery_media_dir(dir, root, path)?.join("附件/编辑");
    if let Ok(entries) = fs::read_dir(&media) {
        let current = json.as_ref();
        let parsed = current.and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok());
        if current.is_none() || parsed.is_some() {
            let links = parsed
                .as_ref()
                .into_iter()
                .flat_map(|record| {
                    record["pendingAttachments"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|asset| &asset["path"])
                        .chain(
                            record["frames"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .map(|frame| &frame["asset"]["path"]),
                        )
                        .chain(
                            record["inlineImages"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .map(|image| &image["asset"]["path"]),
                        )
                        .filter_map(serde_json::Value::as_str)
                })
                .collect::<std::collections::HashSet<_>>();
            for entry in entries.flatten() {
                let relative = format!("附件/编辑/{}", entry.file_name().to_string_lossy());
                let file = entry.path();
                if !links.contains(relative.as_str()) && ensure_inside(dir, &file).is_ok() {
                    let _ = fs::remove_file(file);
                }
            }
            let _ = fs::remove_dir(&media);
            if let Some(attachments) = media.parent() {
                let _ = fs::remove_dir(attachments);
                if let Some(note_media) = attachments.parent() {
                    let _ = fs::remove_dir(note_media);
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub(super) fn edit_recovery_list() -> Result<Vec<String>, String> {
    let _guard = EDIT_RECOVERY_LOCK
        .lock()
        .map_err(|_| "笔记恢复副本暂时无法读取")?;
    Ok(read_edit_recoveries_at(&data_dir()?.join("recovery"))?
        .into_values()
        .collect())
}

#[tauri::command]
pub(super) fn edit_recovery_write(
    root: String,
    path: String,
    json: Option<String>,
) -> Result<(), String> {
    let _guard = EDIT_RECOVERY_LOCK
        .lock()
        .map_err(|_| "笔记恢复副本暂时无法保存")?;
    write_edit_recovery_at(&data_dir()?.join("recovery"), &root, &path, json)
}
