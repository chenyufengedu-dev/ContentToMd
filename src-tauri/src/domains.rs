use crate::attachments::{
    all_vault_paths, attachment_refs, can_scan_attachment_scope, ReferenceIndex,
};
use crate::collection::{domain_tree, is_note_path, relative_path};
use crate::file_io::{
    add_notice, check_domain_target, check_output_name, check_segment, ensure_inside, inside_root,
    io_msg, pending_file, publish_new_file, read_msg,
};
use crate::note_read::{parse_note_snapshot, split_frontmatter};
use crate::note_save::check_note_unchanged;
#[cfg(windows)]
use crate::recycle::{blocked_msg, in_use};
use crate::recycle::{restore_note, RecycleBatch};
use crate::{config_store, data_dir};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct DomainContents {
    pub(super) notes: usize,
    pub(super) other_files: usize,
    pub(super) revision: String,
}

/// 统计整棵目录。确认删除时比较同一个目录及其条目，避免删除后来移入的文件。
pub(super) fn domain_contents(
    root: &std::path::Path,
    domain: &str,
) -> Result<DomainContents, String> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    check_segment(domain)?;
    let dir = root.join(domain);
    ensure_inside(root, &dir)?;
    if !dir.try_exists().map_err(|err| read_msg(&dir, err))? {
        return Ok(DomainContents::default());
    }
    let mut result = DomainContents::default();
    let mut pending = vec![dir];
    let mut digest = DefaultHasher::new();
    while let Some(path) = pending.pop() {
        let meta = fs::symlink_metadata(&path).map_err(|err| read_msg(&path, err))?;
        path.hash(&mut digest);
        meta.len().hash(&mut digest);
        meta.modified().ok().hash(&mut digest);
        meta.created().ok().hash(&mut digest);
        meta.file_type().hash(&mut digest);
        if meta.is_dir() {
            ensure_inside(root, &path)?;
            let mut entries = fs::read_dir(&path)
                .map_err(|err| read_msg(&path, err))?
                .map(|entry| entry.map(|e| e.path()))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| read_msg(&path, err))?;
            entries.sort();
            pending.extend(entries);
        } else if meta.is_file() && is_note_path(&path) {
            result.notes += 1;
        } else {
            result.other_files += 1;
        }
    }
    result.revision = format!("{:016x}", digest.finish());
    Ok(result)
}

#[tauri::command(async)]
pub(super) fn count_domain_notes(root: String, domain: String) -> Result<DomainContents, String> {
    domain_contents(&PathBuf::from(root), &domain)
}

/// 删除领域时一起放进回收站的图片：这个领域里的笔记用到的、别的领域的笔记都没用到的
pub(super) fn images_only_in_domain(root: &std::path::Path, domain: &str) -> Vec<String> {
    if !can_scan_attachment_scope(root) {
        return Vec::new();
    }
    let prefix = format!("{domain}/");
    let Ok(paths) = all_vault_paths(root, &["md", "canvas"]) else {
        return Vec::new();
    };
    let (inside, outside): (Vec<String>, Vec<String>) =
        paths.into_iter().partition(|p| p.starts_with(&prefix));
    let Ok(others) = ReferenceIndex::read(root, &outside) else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut images: Vec<String> = Vec::new();
    for p in inside {
        if !Path::new(&p)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        {
            continue;
        }
        let Ok(text) = fs::read_to_string(root.join(&p)) else {
            continue;
        };
        for a in attachment_refs(&text) {
            if seen.insert(a.clone())
                && !others.uses(&a)
                && inside_root(root, &a).is_ok_and(|p| p.is_file())
            {
                images.push(a);
            }
        }
    }
    images
}

/// 删除领域：领域的文件夹（连同里面的笔记）和只有这些笔记在用的图片，一起放进 Windows 回收站
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DeletedDomain {
    pub(super) notes: usize,
    pub(super) images: Vec<String>,
    pub(super) existed: bool,
    pub(super) recycle_ids: Option<Vec<String>>,
}

fn note_with_domain(text: &str, domain: &str) -> Result<String, String> {
    let value = serde_json::to_string(domain).map_err(|e| e.to_string())?;
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let Some(fm) = split_frontmatter(text) else {
        let body = text.trim_start_matches('\u{feff}');
        if body
            .lines()
            .next()
            .is_some_and(|line| line.trim_end() == "---")
        {
            return Err("笔记属性未闭合，无法修改领域".into());
        }
        let bom = &text[..text.len() - body.len()];
        return Ok(format!(
            "{bom}---{newline}domain: {value}{newline}---{newline}{body}"
        ));
    };
    let mut attributes = String::new();
    let mut found = false;
    for line in fm.split_inclusive('\n') {
        let domain_line = line.split_once(':').filter(|(key, _)| {
            !key.starts_with([' ', '\t'])
                && matches!(key.trim_end(), "domain" | "\"domain\"" | "'domain'")
        });
        if let Some((_, before)) = domain_line {
            if found || before.trim_start().starts_with(['|', '>']) {
                return Err("笔记包含重复或多行领域属性，无法安全修改".into());
            }
            found = true;
            attributes.push_str(&format!("domain: {value}{newline}"));
        } else {
            attributes.push_str(line);
        }
    }
    if !found {
        attributes.insert_str(0, &format!("domain: {value}{newline}"));
    }
    let start = text.len() - text.trim_start_matches('\u{feff}').len()
        + text.trim_start_matches('\u{feff}').find('\n').unwrap()
        + 1;
    let updated = format!(
        "{}{}{}",
        &text[..start],
        attributes,
        &text[start + fm.len()..]
    );
    let parsed = gray_matter::Matter::<gray_matter::engine::YAML>::new()
        .parse::<serde_json::Value>(&updated)
        .map_err(|e| format!("笔记属性无法读取：{e}"))?;
    if parsed
        .data
        .as_ref()
        .and_then(|meta| meta.get("domain"))
        .and_then(|value| value.as_str())
        != Some(domain)
    {
        return Err("无法确认笔记的领域属性已更新".into());
    }
    Ok(updated)
}

/// Windows 上文件夹里有文件开着就不能改名，系统却和没有权限报同一个错误，所以要自己找是哪个文件。
#[cfg(windows)]
pub(super) fn domain_rename_error(from: &Path, to: &Path, e: std::io::Error) -> String {
    if e.kind() != std::io::ErrorKind::PermissionDenied && !in_use(&e) {
        return io_msg(to, e);
    }
    blocked_msg(from)
}

#[cfg(not(windows))]
pub(super) fn domain_rename_error(_from: &Path, to: &Path, e: std::io::Error) -> String {
    io_msg(to, e)
}

pub(super) fn rename_domain_at(
    root: &std::path::Path,
    old: &str,
    new: &str,
    persist: impl FnOnce() -> Result<(), String>,
) -> Result<Vec<String>, String> {
    check_segment(old)?;
    if old == "附件" || old.starts_with('.') {
        return Err("不能将附件目录或隐藏目录改名为领域。".into());
    }
    check_domain_target(new)?;
    let from = root.join(old);
    let to = root.join(new);
    ensure_inside(root, &to)?;
    // 只改大小写时（ai → AI），Windows 上新旧名字指向同一个文件夹，不算“已存在”
    let case_only = old != new && old.to_lowercase() == new.to_lowercase();
    match fs::symlink_metadata(&to) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(read_msg(&to, e)),
        Ok(_)
            if case_only
                && matches!((from.canonicalize(), to.canonicalize()), (Ok(a), Ok(b)) if a == b) => {
        }
        Ok(_) => return Err(format!("「{new}」文件夹已存在。")),
    }
    let metadata = match fs::symlink_metadata(&from) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return persist().map(|()| Vec::new())
        }
        Err(e) => return Err(read_msg(&from, e)),
        Ok(metadata) => metadata,
    };
    ensure_inside(root, &from)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("原领域不是普通文件夹。".into());
    }
    publish_new_file(&from, &to).map_err(|e| domain_rename_error(&from, &to, e))?;
    if let Err(error) = persist() {
        publish_new_file(&to, &from).map_err(|e| {
            let notice = format!("无法将文件夹移回「{}」", from.display());
            format!("{}\n{e}", add_notice(&error, &notice))
        })?;
        return Err(error);
    }
    let tree = domain_tree(&to);
    let mut warnings: Vec<String> = tree
        .unreadable
        .into_iter()
        .map(|(folder, e)| read_msg(&folder, e))
        .collect();
    for path in tree.notes {
        let result = (|| {
            let metadata = fs::symlink_metadata(&path).map_err(|e| read_msg(&path, e))?;
            if !metadata.is_file() {
                return Err("无法安全修改链接笔记。".into());
            }
            ensure_inside(root, &path)?;
            let dir = path.parent().ok_or("笔记的位置不合法")?;
            let original = fs::read_to_string(&path).map_err(|e| read_msg(&path, e))?;
            let updated = note_with_domain(&original, new)?;
            let pending = pending_file(dir, updated.as_bytes())?;
            check_note_unchanged(&path, &original)?;
            replace_domain_note(dir, &path, &pending, &original)
        })();
        if let Err(warning) = result {
            warnings.push(format!("{}：{warning}", relative_path(&to, &path)));
        }
    }
    Ok(warnings)
}

/// 改写没成功时把笔记放回原处，返回要告诉用户的话；原处已有别的文件就不覆盖，留下备份并说明位置。
pub(super) fn put_back_domain_note(
    staging: tempfile::TempDir,
    backup: &Path,
    target: &Path,
    error: String,
) -> String {
    if publish_new_file(backup, target).is_ok() {
        return error;
    }
    let _ = staging.keep();
    add_notice(&error, &format!("另一份已保留在「{}」。", backup.display()))
}

pub(super) fn replace_domain_note(
    dir: &std::path::Path,
    target: &std::path::Path,
    next: &std::path::Path,
    expected: &str,
) -> Result<(), String> {
    let staging = tempfile::Builder::new()
        .prefix(".domain-note-")
        .tempdir_in(dir)
        .map_err(|e| io_msg(dir, e))?;
    // 备份沿用原来的文件名，中途被强行关闭时，下次启动能放回原处。
    let backup = staging
        .path()
        .join(target.file_name().ok_or("笔记的位置不合法")?);
    // 核对实际从原路径移出的版本。原路径若被外部重新发布，后续写入和恢复都不能覆盖它。
    publish_new_file(target, &backup).map_err(|e| io_msg(target, e))?;
    let result = (|| {
        ensure_inside(dir, &backup)?;
        if !fs::symlink_metadata(&backup).is_ok_and(|entry| entry.file_type().is_file()) {
            return Err("无法确认原处仍是可更新的笔记。".into());
        }
        // 在 Windows 上拒绝仍持有写入权的程序，并在发布期间禁止它们重新打开备份写入。
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;
            options.share_mode(FILE_SHARE_READ.0);
        }
        let mut actual = String::new();
        let mut file = options.open(&backup).map_err(|e| read_msg(target, e))?;
        std::io::Read::read_to_string(&mut file, &mut actual).map_err(|e| read_msg(target, e))?;
        if actual != expected {
            return Err("这条笔记已被其他程序修改，未覆盖文件".into());
        }
        publish_new_file(next, target).map_err(|e| io_msg(target, e))
    })();
    if let Err(error) = result {
        return Err(put_back_domain_note(staging, &backup, target, error));
    }
    Ok(())
}

/// 上次领域改名时被强行关闭，笔记可能还留在隐藏的临时文件夹里：原处空着就放回去，返回放回了几篇。
/// 原处已经有笔记的不动，可能是当时特意保留的另一份。
pub(super) fn restore_renamed_notes_at(root: &Path) -> usize {
    let folders = |dir: &Path| {
        fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .map(|entry| entry.path())
            .collect::<Vec<_>>()
    };
    let mut restored = 0;
    let places = folders(root).into_iter().flat_map(|domain| {
        let name = domain.file_name().unwrap_or_default().to_owned();
        let tree = domain_tree(&domain);
        tree.folders
            .into_iter()
            .map(move |folder| (name.clone(), folder))
    });
    for (domain_name, folder) in places {
        for staging in folders(&folder) {
            let leftover = staging
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with(".domain-note-"));
            if !leftover {
                continue;
            }
            for entry in fs::read_dir(&staging).into_iter().flatten().flatten() {
                let backup = entry.path();
                if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
                    continue;
                }
                let Some(name) = original_note_name(&backup) else {
                    continue;
                };
                let target = folder.join(&name);
                if publish_new_file(&backup, &target).is_ok() {
                    restored += 1;
                } else if let (Ok(old), Ok(new)) =
                    (fs::read_to_string(&backup), fs::read_to_string(&target))
                {
                    // 新的一份已经写好，只差没来得及清理。
                    let domain_name = domain_name.to_string_lossy();
                    if note_with_domain(&old, &domain_name).is_ok_and(|text| text == new) {
                        let _ = fs::remove_file(&backup);
                    }
                }
            }
            let _ = fs::remove_dir(&staging);
        }
    }
    restored
}

/// 旧版备份一律叫“原笔记.md”，只能按标题推回原来的文件名。
fn original_note_name(backup: &Path) -> Option<String> {
    let name = backup.file_name()?.to_str()?;
    if name != "原笔记.md" {
        return Some(name.to_owned());
    }
    let note = parse_note_snapshot(name, fs::read_to_string(backup).ok()?).ok()?;
    let title: String = note
        .title
        .chars()
        .filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') && *c >= ' ')
        .collect();
    let file = format!("{}.md", title.trim());
    check_output_name(&file).is_ok().then_some(file)
}

#[tauri::command(async)]
pub(super) fn restore_renamed_notes(root: String) -> usize {
    restore_renamed_notes_at(Path::new(&root))
}

#[tauri::command]
pub(super) fn rename_domain(
    root: Option<String>,
    old: String,
    new: String,
    json: String,
) -> Result<Vec<String>, String> {
    let dir = data_dir()?;
    let persist = || config_store::save(&dir, &json);
    match root {
        Some(root) => rename_domain_at(std::path::Path::new(&root), &old, &new, persist),
        None => persist().map(|()| Vec::new()),
    }
}

pub(super) fn delete_domain_at(
    root: &std::path::Path,
    domain: &str,
    revision: &str,
) -> Result<DeletedDomain, String> {
    check_segment(domain)?;
    if domain == "附件" || domain.starts_with('.') {
        return Err("这个文件夹不能当领域删除".into());
    }
    let dir = root.join(domain);
    ensure_inside(root, &dir)?;
    let contents = domain_contents(root, domain)?;
    if contents.revision != revision {
        return Err("领域里的文件有变化，请重新确认。".into());
    }
    if contents.revision.is_empty() {
        return Ok(DeletedDomain {
            notes: 0,
            images: vec![],
            existed: false,
            recycle_ids: None,
        });
    }
    if !fs::symlink_metadata(&dir).is_ok_and(|meta| meta.is_dir()) {
        return Err("这个位置不是普通文件夹。".into());
    }
    let wanted_images = images_only_in_domain(root, domain);
    let mut batch = RecycleBatch::start();
    if domain_contents(root, domain)?.revision != revision {
        return Err("领域里的文件有变化，请重新确认。".into());
    }
    batch.move_item(&dir)?;
    let images: Vec<_> = wanted_images
        .into_iter()
        .filter(|a| inside_root(root, a).is_ok_and(|p| batch.move_item(&p).is_ok()))
        .collect();
    let recycle_ids = batch.finish(root, domain, &images);
    Ok(DeletedDomain {
        notes: contents.notes,
        images,
        existed: true,
        recycle_ids,
    })
}

#[tauri::command(async)]
pub(super) fn delete_domain(
    root: String,
    domain: String,
    revision: String,
) -> Result<DeletedDomain, String> {
    delete_domain_at(&PathBuf::from(root), &domain, &revision)
}

/// 撤销删除领域：把文件夹和图片从回收站还原
#[tauri::command]
pub(super) fn restore_domain(
    root: String,
    domain: String,
    images: Vec<String>,
    recycle_ids: Vec<String>,
) -> Result<(), String> {
    check_segment(&domain)?;
    restore_note(root, domain, images, recycle_ids)
}
