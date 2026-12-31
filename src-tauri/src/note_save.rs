use crate::attachments::{attachment_refs, percent_decode, unreferenced_paths};
use crate::drafts::edit_recovery_list;
use crate::external::percent_encode;
#[cfg(windows)]
use crate::file_io::add_notice;
#[cfg(target_os = "macos")]
use crate::file_io::lacks_rename_flags;
use crate::file_io::{
    check_domain_target, check_note_folder, check_output_name, check_segment, ensure_inside,
    inside_root, io_msg, numbered_filename, pending_file, publish_new_file,
};
use crate::note_read::{
    note_file_id, note_io_error, read_note_revision, split_frontmatter, validate_note_output,
};
#[cfg(target_os = "macos")]
use crate::recycle_macos;
use std::fs;
use std::path::{Path, PathBuf};

fn prepare_note_dir(
    root: &std::path::Path,
    path: &std::path::Path,
    domain: &str,
) -> Result<(), String> {
    ensure_inside(root, path)?;
    // “其他”文件夹由软件按需新建，让归入其他的笔记不堆在收藏库最外层。
    if domain == "其他" && !path.exists() {
        return fs::create_dir(path).map_err(|e| io_msg(path, e));
    }
    // 领域还在、只是里面的子文件夹刚被移走时补建，副本才存得下来。
    if let Some((top, _)) = domain.split_once('/') {
        if !path.exists() && root.join(top).is_dir() {
            return fs::create_dir_all(path).map_err(|e| io_msg(path, e));
        }
    }
    if !path.is_dir() {
        return Err(format!(
            "领域「{domain}」的文件夹已不存在。请在设置里重建，或选择另一个领域。"
        ));
    }
    Ok(())
}

/// 重名编号同时写进标题，文件名和标题保持一致。前端 numberedNote 用同一规则推算写入的内容。
fn with_numbered_title(content: &str, n: u32) -> String {
    let Some(fm) = split_frontmatter(content).filter(|_| n > 1) else {
        return content.to_string();
    };
    let start = fm.as_ptr() as usize - content.as_ptr() as usize;
    let Some(end) = fm
        .split_inclusive('\n')
        .scan(0, |pos, line| {
            *pos += line.len();
            Some((*pos - line.len(), line.trim_end()))
        })
        .find(|(_, line)| line.starts_with("title: \"") && line.ends_with('"') && line.len() > 8)
        .map(|(pos, line)| start + pos + line.len() - 1)
    else {
        return content.to_string();
    };
    format!("{}-{n}{}", &content[..end], &content[end..])
}

/// 写入笔记：标题.md；重名时依次尝试 标题-2.md、标题-3.md……绝不覆盖（方案第 10.4 节）。
/// `source` 是移动前的原文件，Mac 上沿用它的创建日期和访达标签。
fn publish_note(
    root: &Path,
    dir: &Path,
    stem: &str,
    content: &str,
    source: Option<&Path>,
) -> Result<String, String> {
    let name = format!("{stem}.md");
    for n in 1.. {
        let file = numbered_filename(&name, n);
        let target = dir.join(&file);
        ensure_inside(root, &target)?;
        let tmp = pending_file(dir, with_numbered_title(content, n).as_bytes())?;
        if let Some(source) = source {
            keep_file_metadata(source, &tmp);
        }
        match publish_new_file(&tmp, &target) {
            Ok(()) => return Ok(file),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(io_msg(&target, e)),
        }
    }
    unreachable!()
}

/// Mac 用新文件替换旧文件，创建日期、访达标签和权限要自己带过去；带不过去不影响保存。
#[cfg(target_os = "macos")]
fn keep_file_metadata(from: &Path, to: &Path) {
    use std::os::darwin::fs::FileTimesExt;
    let Ok(meta) = fs::metadata(from) else { return };
    let _ = fs::set_permissions(to, meta.permissions());
    let mut names = vec![0u8; 64 * 1024];
    if let Ok(len) = rustix::fs::listxattr(from, &mut names[..]) {
        for name in names[..len].split(|b| *b == 0).filter(|n| !n.is_empty()) {
            let mut value = vec![0u8; 64 * 1024];
            if let Ok(len) = rustix::fs::getxattr(from, name, &mut value[..]) {
                let _ =
                    rustix::fs::setxattr(to, name, &value[..len], rustix::fs::XattrFlags::empty());
            }
        }
    }
    if let (Ok(created), Ok(file)) = (meta.created(), fs::OpenOptions::new().write(true).open(to)) {
        let _ = file.set_times(fs::FileTimes::new().set_created(created));
    }
}

#[cfg(not(target_os = "macos"))]
fn keep_file_metadata(_from: &Path, _to: &Path) {}

/// 先写临时文件再改名（方案第 10.5 节）。返回相对收藏库的路径
#[tauri::command]
pub(super) fn write_note(
    vault: String,
    domain: String,
    title: String,
    content: String,
) -> Result<String, String> {
    if !domain.is_empty() {
        check_note_folder(&domain)?;
    }
    check_output_name(&title)?;
    validate_note_output(&content)?;
    let vault = PathBuf::from(&vault);
    if !vault.is_dir() {
        return Err(format!(
            "收藏库文件夹“{}”找不到了，请重新选择",
            vault.display()
        ));
    }
    let dir = vault.join(&domain);
    prepare_note_dir(&vault, &dir, &domain)?;
    let name = publish_note(&vault, &dir, &title, &content, None)?;
    Ok(if domain.is_empty() {
        name
    } else {
        format!("{domain}/{name}")
    })
}

pub(super) fn check_note_unchanged(path: &std::path::Path, expected: &str) -> Result<(), String> {
    let current = read_note_revision(path)?;
    if current != expected {
        return Err("这条笔记已被其他程序修改，未覆盖文件".into());
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(untagged)]
pub(super) enum NoteSaveResult {
    Saved(String),
    BothKept { path: String, notice: String },
}

/// 同路径保存时保留 Windows 实际替换掉的那一份，覆盖最后一次比较与替换之间的变化。
#[cfg(windows)]
pub(super) fn replace_note_file(
    dir: &std::path::Path,
    target: &std::path::Path,
    next: &std::path::Path,
    expected: &str,
) -> Result<Option<String>, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{ReplaceFileW, REPLACE_FILE_FLAGS};
    let backup_dir = tempfile::Builder::new()
        .prefix(".note-backup-")
        .tempdir_in(dir)
        .map_err(|e| io_msg(dir, e))?;
    let backup = backup_dir.path().join("原笔记.md");
    let wide = |path: &std::path::Path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let target_w = wide(target);
    let next_w = wide(next);
    let backup_w = wide(&backup);
    // 三个字符串均来自同一目录及其临时子目录，并在调用完成前保持有效。
    let result = unsafe {
        ReplaceFileW(
            PCWSTR(target_w.as_ptr()),
            PCWSTR(next_w.as_ptr()),
            PCWSTR(backup_w.as_ptr()),
            REPLACE_FILE_FLAGS(0),
            None,
            None,
        )
    };
    if let Err(error) = result {
        let message = io_msg(
            target,
            std::io::Error::from_raw_os_error(error.code().0 & 0xffff),
        );
        if backup.is_file() {
            let _ = backup_dir.keep();
            if !target.exists() && publish_new_file(&backup, target).is_ok() {
                let _ = fs::remove_dir(backup.parent().unwrap_or(dir));
                return Err(message);
            }
            return Err(add_notice(
                &message,
                &format!("原文件备份在「{}」", backup.display()),
            ));
        }
        return Err(message);
    }
    if fs::read_to_string(&backup).ok().as_deref() == Some(expected) {
        return Ok(None);
    }
    let _ = backup_dir.keep();
    Ok(Some(format!(
        "保存时文件在其他软件中发生变化。另一份已保留在「{}」。",
        backup.display()
    )))
}

/// 磁盘不支持交换时：先留一份备份并核对原文，再换上新的一份。
#[cfg(any(target_os = "macos", test))]
pub(super) fn replace_after_backup(
    target: &Path,
    next: &Path,
    backup: &Path,
    expected: &str,
) -> Result<(), String> {
    fs::copy(target, backup).map_err(|e| io_msg(target, e))?;
    check_note_unchanged(backup, expected)?;
    check_note_unchanged(target, expected)?;
    fs::rename(next, target).map_err(|e| io_msg(target, e))
}

#[cfg(target_os = "macos")]
pub(super) fn replace_note_file(
    dir: &Path,
    target: &Path,
    next: &Path,
    expected: &str,
) -> Result<Option<String>, String> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    let staging = tempfile::Builder::new()
        .prefix(".note-backup-")
        .tempdir_in(dir)
        .map_err(|e| io_msg(dir, e))?;
    let backup = staging.path().join("原笔记.md");
    publish_new_file(next, &backup).map_err(|e| io_msg(target, e))?;
    // 交换两条路径后，核对实际被替换的那一份。外部版本有变化时保留备份。
    match renameat_with(CWD, &backup, CWD, target, RenameFlags::EXCHANGE) {
        Err(e) if lacks_rename_flags(e) => {
            let next = staging.path().join("新笔记.md");
            fs::rename(&backup, &next).map_err(|e| io_msg(target, e))?;
            replace_after_backup(target, &next, &backup, expected)?;
        }
        result => result.map_err(|e| io_msg(target, e.into()))?,
    }
    if fs::symlink_metadata(&backup).is_ok_and(|entry| entry.file_type().is_file())
        && fs::read_to_string(&backup).ok().as_deref() == Some(expected)
    {
        return Ok(None);
    }
    let _ = staging.keep();
    Ok(Some(format!(
        "保存时文件在其他软件中发生变化。另一份已保留在「{}」。",
        backup.display()
    )))
}

#[cfg(not(any(windows, target_os = "macos")))]
pub(super) fn replace_note_file(
    _dir: &std::path::Path,
    target: &std::path::Path,
    next: &std::path::Path,
    _expected: &str,
) -> Result<Option<String>, String> {
    fs::rename(next, target).map_err(|e| io_msg(target, e))?;
    Ok(None)
}

#[cfg(windows)]
fn remove_moved_source(path: &std::path::Path, expected: &str) -> bool {
    use std::io::Read;
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Foundation::{GENERIC_READ, HANDLE};
    use windows::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, DELETE, FILE_DISPOSITION_INFO,
        FILE_SHARE_READ,
    };
    let Ok(mut file) = fs::OpenOptions::new()
        .access_mode(GENERIC_READ.0 | DELETE.0)
        .share_mode(FILE_SHARE_READ.0)
        .open(path)
    else {
        return false;
    };
    let mut text = String::new();
    if file.read_to_string(&mut text).is_err() || text != expected {
        return false;
    }
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // 通过已经检查过的同一文件句柄移除旧文件，避免重新按路径打开另一份文件。
    unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
        .is_ok()
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn remove_moved_source(path: &std::path::Path, expected: &str) -> bool {
    check_note_unchanged(path, expected).is_ok() && fs::remove_file(path).is_ok()
}

#[cfg(not(target_os = "macos"))]
fn moved_source_notice(path: &Path, expected: &str) -> Option<String> {
    (!remove_moved_source(path, expected)).then(|| "已另存一份，没能从原位置移走笔记。".into())
}

#[cfg(target_os = "macos")]
fn moved_source_notice(path: &Path, expected: &str) -> Option<String> {
    let unchanged = "已另存一份，没能从原位置移走笔记。";
    let Some(staging) = path.parent().and_then(|dir| {
        tempfile::Builder::new()
            .prefix(".note-move-")
            .tempdir_in(dir)
            .ok()
    }) else {
        return Some(unchanged.into());
    };
    let backup = staging.path().join("原笔记.md");
    if publish_new_file(path, &backup).is_err() {
        return Some(unchanged.into());
    }
    if fs::symlink_metadata(&backup).is_ok_and(|entry| entry.file_type().is_file())
        && fs::read_to_string(&backup).ok().as_deref() == Some(expected)
    {
        return None;
    }
    if publish_new_file(&backup, path).is_ok() {
        return Some(unchanged.into());
    }
    let _ = staging.keep();
    Some(format!(
        "已另存一份，另一份保留在「{}」。",
        backup.display()
    ))
}

/// 另一个文件落盘以后，即使原文件暂时无法移除，新文件及其附件也已保存。
pub(super) fn save_note_at(
    root: &std::path::Path,
    rel: &str,
    domain: &str,
    stem: &str,
    content: &str,
    expected: &str,
) -> Result<NoteSaveResult, String> {
    // 没换领域时留在原来的子文件夹；换领域只能放进领域的第一层。
    let stays = Path::new(rel).parent() == Some(Path::new(domain));
    if !domain.is_empty() && !stays {
        check_segment(domain)?;
    }
    check_segment(stem)?;
    let old = inside_root(root, rel)?;
    if !old.is_file() {
        return Err("找不到这条笔记了，可能已经被移走或删除".into());
    }
    check_note_unchanged(&old, expected)?;
    let at_root = domain.is_empty() || (old.parent() == Some(root) && domain == "其他");
    let dir = if at_root {
        root.to_path_buf()
    } else {
        root.join(domain)
    };
    let target = dir.join(format!("{stem}.md"));
    ensure_inside(root, &dir)?;
    ensure_inside(root, &target)?;
    let same = target.exists()
        && matches!((target.canonicalize(), old.canonicalize()), (Ok(a), Ok(b)) if a == b);
    // 允许旧笔记原位修改，只有新建或移动时才要求跨平台名称。
    if !same {
        if !at_root && !domain.contains('/') {
            check_domain_target(domain)?;
        }
        check_output_name(stem)?;
    }
    prepare_note_dir(root, &dir, domain)?;
    let (filename, notice) = if same {
        let tmp = pending_file(&dir, content.as_bytes())?;
        keep_file_metadata(&old, &tmp);
        check_note_unchanged(&old, expected)?;
        (
            format!("{stem}.md"),
            replace_note_file(&dir, &target, &tmp, expected)?,
        )
    } else {
        let filename = publish_note(root, &dir, stem, content, Some(&old))?;
        let notice = moved_source_notice(&old, expected);
        (filename, notice)
    };
    let path = if at_root {
        filename
    } else {
        format!("{domain}/{filename}")
    };
    if let Some(notice) = notice {
        return Ok(NoteSaveResult::BothKept { path, notice });
    }
    Ok(NoteSaveResult::Saved(path))
}

/// 保存前的版本用到的附件，按收藏库分开记。编辑器还能撤销回这些图片，所以关掉笔记或退出软件时才清理。
static REPLACED_ATTACHMENTS: std::sync::Mutex<std::collections::BTreeMap<PathBuf, Vec<String>>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

/// 不再被任何笔记引用的移入回收站；没保存的修改里还在用的留着并返回。读不全其他笔记时一张都不动。
pub(super) fn clean_attachments_at(
    root: &Path,
    candidates: Vec<String>,
    drafts: &[String],
) -> Vec<String> {
    let (in_drafts, candidates): (Vec<_>, Vec<_>) = candidates.into_iter().partition(|path| {
        let name = path.rsplit('/').next().unwrap_or(path);
        drafts.iter().any(|draft| {
            draft.contains(name)
                || percent_decode(draft).is_ok_and(|text| text.contains(name))
                || draft.contains(&percent_encode(name))
        })
    });
    for image in unreferenced_paths(root, candidates, "").unwrap_or_default() {
        if let Ok(path) = inside_root(root, &image) {
            #[cfg(target_os = "macos")]
            let _ = recycle_macos::move_item(&path);
            #[cfg(not(target_os = "macos"))]
            let _ = trash::delete(path);
        }
    }
    in_drafts
}

#[tauri::command]
pub(super) fn clean_replaced_attachments() {
    let Ok(mut replaced) = REPLACED_ATTACHMENTS.lock() else {
        return;
    };
    if replaced.is_empty() {
        return;
    }
    // 恢复副本读不出来时，不知道哪些图片还要用，先不清理。
    let Ok(drafts) = edit_recovery_list() else {
        return;
    };
    for (root, candidates) in std::mem::take(&mut *replaced) {
        let kept = clean_attachments_at(&root, candidates, &drafts);
        if !kept.is_empty() {
            replaced.insert(root, kept);
        }
    }
}

#[tauri::command]
pub(super) fn save_note(
    root: String,
    rel_path: String,
    domain: String,
    stem: String,
    content: String,
    expected: String,
    file_id: Option<String>,
) -> Result<NoteSaveResult, String> {
    validate_note_output(&content)?;
    let root = PathBuf::from(root);
    check_file_identity(&root, &rel_path, file_id.as_deref())?;
    let result = save_note_at(&root, &rel_path, &domain, &stem, &content, &expected)?;
    if matches!(result, NoteSaveResult::Saved(_)) {
        if let Ok(mut replaced) = REPLACED_ATTACHMENTS.lock() {
            let list = replaced.entry(root).or_default();
            for path in attachment_refs(&expected) {
                if !list.contains(&path) {
                    list.push(path);
                }
            }
        }
    }
    Ok(result)
}

pub(super) fn check_file_identity(
    root: &std::path::Path,
    rel: &str,
    expected: Option<&str>,
) -> Result<(), String> {
    if let Some(expected) = expected {
        let path = inside_root(root, rel)?;
        let file = fs::File::open(&path).map_err(|e| note_io_error(&path, e))?;
        if note_file_id(&file).as_deref() != Some(expected) {
            return Err("这条笔记已被其他程序修改，未覆盖文件".into());
        }
    }
    Ok(())
}
