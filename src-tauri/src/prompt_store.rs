// 设置只保存自定义指令的索引。正文先写到新文件，设置和备份都切换成功后再回收旧文件。
use crate::file_io::{check_output_name, numbered_filename};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

pub(super) const CONFLICT: &str = "指令文件已在外部修改，请重新打开软件后再编辑。";
const INVALID: &str = "无法读取指令文件。";

fn local(path: &Path, directory: bool) -> Result<bool, String> {
    let m = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(crate::app_file_msg("读取", "指令文件", path, e)),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err(INVALID.into());
        }
    }
    if (directory && m.is_dir()) || (!directory && m.is_file()) {
        Ok(true)
    } else {
        Err(INVALID.into())
    }
}

fn folder(dir: &Path, create: bool) -> Result<Option<PathBuf>, String> {
    let mut path = dir.to_owned();
    for name in ["prompts", "自定义"] {
        path.push(name);
        if create {
            fs::create_dir_all(&path)
                .map_err(|e| crate::app_file_msg("写入", "指令文件", &path, e))?;
        }
        if !local(&path, true)? {
            return Ok(None);
        }
    }
    Ok(Some(path))
}

// 名称只用于生成可读的文件名，不改变设置中的显示名。给序号和多字节字符留足空间。
fn body_name(file: &Value) -> Result<String, String> {
    if !editable(file) {
        return Err(INVALID.into());
    }
    let mode = file["mode"].as_str().ok_or(INVALID)?;
    let label = file["name"].as_str().ok_or(INVALID)?.trim();
    let label = label
        .rsplit_once('.')
        .filter(|(_, ext)| ext.eq_ignore_ascii_case("md"))
        .map_or(label, |(stem, _)| stem);
    let cleaned = label
        .chars()
        .take(48)
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect::<String>();
    let stem = cleaned.trim_matches(['.', ' ', '-']);
    let stem = if stem.is_empty() {
        "自定义指令"
    } else {
        stem
    };
    Ok(format!("{mode}-{stem}.md"))
}

fn legacy_name(name: &str) -> bool {
    name.strip_suffix(".md")
        .is_some_and(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
}

// 仅接受旧版随机文件名，或和这条指令匹配的名称及其编号，不能由配置任意指定路径。
fn read(root: &Path, entry: &Value) -> Result<Option<String>, String> {
    let file = entry["bodyFile"].as_str().ok_or(INVALID)?;
    if !legacy_name(file) {
        let base = body_name(entry)?;
        let number = file
            .strip_suffix(".md")
            .and_then(|s| s.rsplit_once('-'))
            .and_then(|(_, n)| n.parse::<u32>().ok())
            .unwrap_or(1);
        if file != base && file != numbered_filename(&base, number) {
            return Err(INVALID.into());
        }
    }
    let path = root.join(file);
    if !local(&path, false)? {
        return Ok(None);
    }
    match fs::read_to_string(&path) {
        Ok(s) => Ok(Some(s).filter(|s| !s.trim().is_empty() && !s.contains('\0'))),
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => Ok(None),
        Err(e) => Err(crate::app_file_msg("读取", "指令文件", &path, e)),
    }
}

fn new_body(root: &Path, vacant: &[PathBuf], file: &Value) -> Result<NamedTempFile, String> {
    let base = body_name(file)?;
    check_output_name(&base)?;
    // 编辑器在本次运行中一直保留打开时的版本。新内容不复用那个文件名，
    // 否则连续保存两次后，会把自己的修改误判为外部修改。
    let opened = file["revision"]
        .as_str()
        .and_then(|r| r.split_once(':'))
        .map(|(name, _)| name);
    for n in 1..=u32::MAX {
        let name = numbered_filename(&base, n);
        if opened == Some(name.as_str()) || vacant.iter().any(|p| p.ends_with(&name)) {
            continue;
        }
        // 独占创建。配置保存失败时沿用原有的临时文件回滚。
        match tempfile::Builder::new()
            .prefix(&name)
            .rand_bytes(0)
            .tempfile_in(root)
        {
            Ok(file) => {
                // 不同字符可能在当前磁盘上指向同一个位置。先确认旧文件的空位还在，再写正文。
                if let Some(path) = vacant.iter().find(|p| p.exists()) {
                    drop(file);
                    if path.exists() {
                        return Err(CONFLICT.into());
                    }
                    continue;
                }
                return Ok(file);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(crate::app_file_msg("写入", "指令文件", root, e)),
        }
    }
    Err(INVALID.into())
}

fn hash(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

pub(super) fn index(config: &Value) -> String {
    hash(
        &serde_json::json!([
            config["promptFiles"],
            config["promptFileSelections"],
            config["promptOverrides"],
            config["legacyPromptHashes"]
        ])
        .to_string(),
    )
}

// 个别旧记录损坏时不送进编辑器，也不因用户保存其它设置就把原记录和文件清掉。
fn editable(file: &Value) -> bool {
    file["id"].is_string()
        && file["name"].is_string()
        && matches!(
            file["mode"].as_str(),
            Some("要点提炼" | "原文精修" | "视觉收藏" | "提取内容")
        )
        && (file["text"].is_string() || file["bodyFile"].is_string())
}

pub(super) fn load(dir: &Path, config: &mut Value) -> Result<(), String> {
    let Some(files) = config.get_mut("promptFiles").and_then(Value::as_array_mut) else {
        return Ok(());
    };
    files.retain(editable);
    let root = folder(dir, false)?;
    for file in files {
        let Some(name) = file.get("bodyFile").and_then(Value::as_str) else {
            continue;
        };
        let text = match &root {
            Some(path) => read(path, file)?,
            None => None,
        };
        if let Some(text) = text {
            file["revision"] = format!("{name}:{}", hash(&text)).into();
            file["text"] = text.into();
        } else {
            file["missing"] = true.into();
            file["text"] = "".into();
        }
        let entry = file.as_object_mut().ok_or(INVALID)?;
        entry.remove("bodyFile");
        entry.remove("bodyHash");
    }
    Ok(())
}

fn entries(config: &Value) -> &[Value] {
    config
        .get("promptFiles")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

pub(super) fn prepare(
    dir: &Path,
    current: &Value,
    config: &mut Value,
) -> Result<Vec<NamedTempFile>, String> {
    let mut pending = Vec::new();
    let Some(files) = config.get_mut("promptFiles").and_then(Value::as_array_mut) else {
        // 缺省字段不代表用户清空，正常删除最后一条会显式传空数组。
        if !entries(current).is_empty() {
            config["promptFiles"] = current["promptFiles"].clone();
        }
        return Ok(pending);
    };
    let root = folder(dir, true)?.ok_or(INVALID)?;
    let vacant: Vec<_> = entries(current)
        .iter()
        .filter_map(|old| old["bodyFile"].as_str())
        .filter(|name| check_output_name(name).is_ok())
        .map(|name| root.join(name))
        .filter(|path| !path.exists())
        .collect();
    for file in &mut *files {
        let previous = entries(current)
            .iter()
            .find(|old| old["mode"] == file["mode"] && old["id"] == file["id"]);
        // 移走的文件只保留索引，不把临时回退的默认指令写到磁盘。
        if file["missing"] == true {
            *file = previous
                .filter(|old| old["bodyFile"].is_string())
                .ok_or(CONFLICT)?
                .clone();
            continue;
        }
        let text = file["text"].as_str().ok_or(INVALID)?;
        let digest = hash(text);
        let mut reuse = None;
        if let Some(old) = previous.filter(|old| old["bodyFile"].is_string()) {
            let name = old["bodyFile"].as_str().ok_or(INVALID)?;
            let actual = hash(&read(&root, old).map_err(|_| CONFLICT)?.ok_or(CONFLICT)?);
            // 若本次运行中已经保存过，新文件以最近一次成功写入的内容为准。
            let expected = file["revision"]
                .as_str()
                .and_then(|r| r.split_once(':'))
                .filter(|(source, _)| *source == name)
                .map(|(_, h)| h)
                .or_else(|| old["bodyHash"].as_str());
            if expected != Some(&actual) {
                return Err(CONFLICT.into());
            }
            if actual == digest && !legacy_name(name) && file["name"] == old["name"] {
                reuse = Some(name.to_owned());
            }
        }
        let name = if let Some(name) = reuse {
            name
        } else {
            let mut new = new_body(&root, &vacant, file)?;
            new.write_all(text.as_bytes())
                .and_then(|_| new.as_file().sync_all())
                .map_err(|e| crate::app_file_msg("写入", "指令文件", new.path(), e))?;
            let name = new
                .path()
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or(INVALID)?
                .to_owned();
            pending.push(new);
            name
        };
        let entry = file.as_object_mut().ok_or(INVALID)?;
        entry.remove("text");
        entry.remove("revision");
        entry.insert("bodyFile".into(), name.into());
        entry.insert("bodyHash".into(), digest.into());
    }
    files.extend(
        entries(current)
            .iter()
            .filter(|file| !editable(file))
            .cloned(),
    );
    Ok(pending)
}

pub(super) fn finish(dir: &Path, previous: &Value, config: &Value, pending: Vec<NamedTempFile>) {
    for mut file in pending {
        file.disable_cleanup(true);
    }
    if entries(previous).is_empty() {
        return;
    }
    let Ok(Some(backup)) = super::read_backup(dir) else {
        return;
    };
    let Ok(Some(root)) = folder(dir, false) else {
        return;
    };
    for old in entries(previous) {
        let Some(name) = old["bodyFile"].as_str() else {
            continue;
        };
        if entries(config)
            .iter()
            .chain(entries(&backup))
            .any(|file| file["bodyFile"] == name)
        {
            continue;
        }
        // 不删除用户在软件外另外修改过的文件。
        if read(&root, old)
            .ok()
            .flatten()
            .is_some_and(|text| old["bodyHash"] == hash(&text))
        {
            let _ = fs::remove_file(root.join(name));
        }
    }
}
