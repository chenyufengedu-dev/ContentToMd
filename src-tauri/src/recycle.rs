use crate::attachments::unreferenced_attachments;
use crate::file_io::inside_root;
#[cfg(not(target_os = "macos"))]
use crate::file_io::read_msg;
use crate::note_save::{check_file_identity, check_note_unchanged};
#[cfg(target_os = "macos")]
use crate::recycle_macos;
#[cfg(windows)]
use std::fs;
use std::path::{Path, PathBuf};

/// 删除笔记：笔记和只被它用的图片放进 Windows 回收站（方案 US10），返回一起放进去的图片（相对存放文件夹），撤销时要用
pub(super) fn delete_note_at(
    root: &std::path::Path,
    rel: &str,
    expected: &str,
    batch: &mut RecycleBatch,
) -> Result<Vec<String>, String> {
    let note = inside_root(root, rel)?;
    check_note_unchanged(&note, expected)?;
    let images = unreferenced_attachments(root, expected, rel).unwrap_or_default();
    check_note_unchanged(&note, expected)?;
    batch.move_item(&note)?;
    Ok(images
        .into_iter()
        .filter(|a| inside_root(root, a).is_ok_and(|p| batch.move_item(&p).is_ok()))
        .collect())
}

#[tauri::command]
pub(super) fn delete_note(
    root: String,
    rel_path: String,
    expected: String,
    file_id: Option<String>,
) -> Result<DeletedNote, String> {
    let root = PathBuf::from(root);
    let mut batch = RecycleBatch::start();
    check_file_identity(&root, &rel_path, file_id.as_deref())?;
    let images = delete_note_at(&root, &rel_path, &expected, &mut batch)?;
    let recycle_ids = batch.finish(&root, &rel_path, &images);
    Ok(DeletedNote {
        images,
        recycle_ids,
    })
}

#[cfg(not(target_os = "macos"))]
fn recycle_ids() -> Option<std::collections::HashSet<std::ffi::OsString>> {
    trash::os_limited::list().ok().map(|items| {
        items
            .into_iter()
            .map(|item| item.id)
            .collect::<std::collections::HashSet<_>>()
    })
}

#[cfg(not(target_os = "macos"))]
fn deleted_recycle_ids(
    root: &std::path::Path,
    relative: &str,
    images: &[String],
    existing: Option<std::collections::HashSet<std::ffi::OsString>>,
) -> Option<Vec<String>> {
    existing.and_then(|before| {
        let after = trash::os_limited::list().ok()?;
        std::iter::once(relative)
            .chain(images.iter().map(String::as_str))
            .map(|path| {
                let key = norm_path(&root.join(path));
                let mut matches = after.iter().filter(|item| {
                    !before.contains(&item.id) && norm_path(&item.original_path()) == key
                });
                let id = matches.next()?.id.to_str()?.to_string();
                matches.next().is_none().then_some(id)
            })
            .collect()
    })
}

#[cfg(not(target_os = "macos"))]
pub(super) struct RecycleBatch(Option<std::collections::HashSet<std::ffi::OsString>>);

#[cfg(not(target_os = "macos"))]
impl RecycleBatch {
    pub(super) fn start() -> Self {
        Self(recycle_ids())
    }

    pub(super) fn move_item(&mut self, path: &Path) -> Result<(), String> {
        trash::delete(path).map_err(|e| {
            let code = match &e {
                trash::Error::Os { code, .. } => Some(*code),
                _ => None,
            };
            let why = recycle_text(code, find_file_in_use(path), path.is_dir());
            format!("{why}\n无法放进回收站：{e}")
        })
    }

    pub(super) fn finish(
        self,
        root: &Path,
        relative: &str,
        images: &[String],
    ) -> Option<Vec<String>> {
        deleted_recycle_ids(root, relative, images, self.0)
    }
}

#[cfg(target_os = "macos")]
pub(super) struct RecycleBatch(Vec<Option<recycle_macos::TrashedItem>>);

#[cfg(target_os = "macos")]
impl RecycleBatch {
    pub(super) fn start() -> Self {
        Self(Vec::new())
    }

    pub(super) fn move_item(&mut self, path: &Path) -> Result<(), String> {
        let item = recycle_macos::move_item(path).map_err(|e| format!("无法移入废纸篓：{e}"))?;
        self.0.push(item);
        Ok(())
    }

    pub(super) fn finish(
        self,
        _root: &Path,
        _relative: &str,
        _images: &[String],
    ) -> Option<Vec<String>> {
        recycle_macos::remember(self.0)
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DeletedNote {
    pub(super) images: Vec<String>,
    pub(super) recycle_ids: Option<Vec<String>>,
}

/// 比较回收站里记的原位置：回收站记的是完整的长路径，所以先把还在的上级文件夹换成完整路径；
/// 不分大小写，斜杠反斜杠一样
#[cfg(not(target_os = "macos"))]
fn norm_path(p: &std::path::Path) -> String {
    let full = match (
        p.parent().and_then(|d| d.canonicalize().ok()),
        p.file_name(),
    ) {
        (Some(dir), Some(name)) => dir.join(name),
        _ => p.to_path_buf(),
    };
    let s = full.to_string_lossy().replace('/', "\\").to_lowercase();
    // canonicalize 在 Windows 上会加 \\?\ 前缀，去掉后和回收站里记的写法一样
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
}

/// 撤销删除：把刚放进回收站的笔记和图片还原到原来的位置。回收站里同一个位置有好几份时取最近删的那份；
/// 原位置已经有同名文件时不覆盖，报错
#[cfg(all(test, not(target_os = "macos")))]
pub(super) fn restore_note_at(
    root: &std::path::Path,
    rel: &str,
    images: &[String],
) -> Result<(), String> {
    let mut wanted = vec![inside_root(root, rel)?];
    for a in images {
        wanted.push(inside_root(root, a)?);
    }
    restore_from_trash(&wanted)
}

/// 把这些路径（文件或文件夹）从回收站还原到原位置；同一个位置有好几份时取最近删的那份
#[cfg(all(test, not(target_os = "macos")))]
fn restore_from_trash(wanted: &[PathBuf]) -> Result<(), String> {
    let items = trash::os_limited::list().map_err(|e| format!("读不了回收站：{e}"))?;
    let mut chosen = Vec::new();
    for w in wanted {
        let key = norm_path(w);
        if let Some(it) = items
            .iter()
            .filter(|i| norm_path(&i.original_path()) == key)
            .max_by_key(|i| i.time_deleted)
        {
            chosen.push(it.clone());
        } else {
            return Err(format!(
                "回收站里找不到“{}”，可能已经被清空或还原过",
                w.display()
            ));
        }
    }
    if chosen.is_empty() {
        return Err("回收站里找不到这条内容了，可能已经被清空或还原过".into());
    }
    trash::os_limited::restore_all(chosen).map_err(|e| format!("无法还原：{e}"))
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub(super) fn restore_note(
    root: String,
    rel_path: String,
    images: Vec<String>,
    recycle_ids: Vec<String>,
) -> Result<(), String> {
    let root = PathBuf::from(root);
    if recycle_ids.len() != images.len() + 1 {
        return Err("无法确定这次删除的文件，请在回收站中查看。".into());
    }
    let items = trash::os_limited::list().map_err(|e| format!("读不了回收站：{e}"))?;
    let wanted = std::iter::once(&rel_path)
        .chain(&images)
        .zip(&recycle_ids)
        .map(|(rel, id)| {
            let target = inside_root(&root, rel)?;
            if target.try_exists().map_err(|e| read_msg(&target, e))? {
                return Err("原位置已有同名文件，请先在资源管理器中检查。".into());
            }
            let key = norm_path(&target);
            items
                .iter()
                .find(|item| {
                    item.id == std::ffi::OsStr::new(id) && norm_path(&item.original_path()) == key
                })
                .cloned()
                .ok_or_else(|| "这次删除的文件已不在回收站。".into())
        })
        .collect::<Result<Vec<_>, String>>()?;
    trash::os_limited::restore_all(wanted).map_err(|e| format!("无法还原：{e}"))
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(super) fn restore_note(
    root: String,
    rel_path: String,
    images: Vec<String>,
    recycle_ids: Vec<String>,
) -> Result<(), String> {
    let paths: Vec<_> = std::iter::once(rel_path).chain(images).collect();
    recycle_macos::restore(Path::new(&root), &paths, &recycle_ids)
}

/// 改名、删除被系统拒绝时，说清是哪个文件挡住了；查不出来时，两种可能都说。
#[cfg(windows)]
pub(super) fn blocked_msg(path: &Path) -> String {
    blocked_text(find_file_in_use(path), path.is_dir())
}

#[cfg(any(windows, test))]
fn blocked_text(in_use: Option<String>, is_dir: bool) -> String {
    match in_use {
        Some(name) => format!("「{name}」正被其他程序占用，请关闭后重试。"),
        None if is_dir => "文件夹可能正被其他程序占用，或没有修改权限。".into(),
        None => "文件可能正被其他程序占用，或没有修改权限。".into(),
    }
}

/// 移入回收站失败时，只有系统说是占用或没有权限，才让用户去查这两样；网络盘等位置没有回收站，关掉程序也没用。
#[cfg(any(windows, test))]
pub(super) fn recycle_text(code: Option<i32>, in_use: Option<String>, is_dir: bool) -> String {
    let blocked = matches!(
        code.map(|code| code as u32),
        // 系统错误：没有权限、正被占用、部分内容被锁定
        Some(0x8007_0005 | 0x8007_0020 | 0x8007_0021)
        // 回收站错误（sherrors.h）：要管理员权限、没有权限、正被占用、只读
        | Some(0x8027_0002 | 0x8027_0021 | 0x8027_0022 | 0x8027_0027 | 0x8027_0028 | 0x8027_003F)
    );
    if blocked || in_use.is_some() {
        blocked_text(in_use, is_dir)
    } else {
        "无法放进回收站，收藏库所在的位置可能不支持回收站。".into()
    }
}

#[cfg(windows)]
pub(super) fn in_use(e: &std::io::Error) -> bool {
    e.raw_os_error() == Some(32)
}

/// 要求独占打开，被拒绝的就是正被占用的文件；文件夹里的逐个试。只打开，不读写内容。
#[cfg(windows)]
fn find_file_in_use(path: &Path) -> Option<String> {
    use std::os::windows::fs::OpenOptionsExt;
    let kind = fs::symlink_metadata(path).ok()?.file_type();
    if kind.is_dir() {
        let entries = fs::read_dir(path).ok()?;
        return entries
            .flatten()
            .find_map(|entry| find_file_in_use(&entry.path()));
    }
    let blocked = kind.is_file()
        && fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(path)
            .is_err_and(|e| in_use(&e));
    blocked.then(|| {
        path.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    })
}
