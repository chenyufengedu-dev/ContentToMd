use crate::collection_watch::inferred_wiki_cover;
use crate::file_io::{
    check_output_name, ensure_inside, inside_root, io_msg, pending_file, publish_new_file,
    read_msg, text_digest,
};
use crate::note_read::{parse_note_snapshot, split_frontmatter};
use crate::note_save::{check_note_unchanged, replace_note_file};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// 收藏库文件夹是否存在
#[tauri::command]
pub(super) fn dir_exists(path: String) -> bool {
    PathBuf::from(path).is_dir()
}

/// 只有一个位置明确、能确认身份的附件目录才允许移回。
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(super) enum AttachmentsHome {
    Ok,
    Missing,
    Uncertain,
    Moved { folder: String, identity: String },
}

const ATTACHMENTS_CHANGED: &str = "附件文件夹已变化，请重新打开笔记后再试。";
const ATTACHMENTS_EXIST: &str = "收藏库里已经有附件文件夹了。";

fn plain_directory(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return false;
        }
    }
    meta.is_dir()
}

// 不跟随最后一级链接。Windows 还要识别目录联接，移回期间固定上级目录。
fn open_directory(path: &Path, _parent: bool) -> Option<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
            FILE_SHARE_WRITE,
        };
        options
            .access_mode(0)
            .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0);
        if _parent {
            options.share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0);
        }
    }
    #[cfg(target_os = "macos")]
    {
        use rustix::fs::OFlags;
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags((OFlags::NOFOLLOW | OFlags::DIRECTORY).bits() as i32);
    }
    let file = options.open(path).ok()?;
    plain_directory(&file.metadata().ok()?).then_some(file)
}

fn attachment_identity(vault: &fs::File, parent: &fs::File, file: &fs::File) -> Option<String> {
    use crate::note_read::note_file_id;
    let root_id = note_file_id(vault)?;
    let domain_id = note_file_id(parent)?;
    let id = note_file_id(file)?;
    // 同名文件夹被删除再建时，部分文件系统会复用编号。
    let created = file
        .metadata()
        .ok()?
        .created()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |t| t.as_nanos());
    Some(format!("{root_id}/{domain_id}/{id}:{created}"))
}

#[cfg(target_os = "macos")]
fn open_attachments_at(parent: &fs::File) -> std::io::Result<fs::File> {
    use rustix::fs::{openat, Mode, OFlags};
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    Ok(openat(parent, "附件", flags, Mode::empty())?.into())
}

// 无法判断与明确缺失要分开。前者既不建议移动，也不建议清除笔记里的图片。
fn find_attachments(root: &Path) -> Option<AttachmentsHome> {
    match fs::symlink_metadata(root.join("附件")) {
        Ok(meta) => return plain_directory(&meta).then_some(AttachmentsHome::Ok),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return None,
    }
    let mut found = None;
    for entry in fs::read_dir(root).ok()? {
        let entry = entry.ok()?;
        let name = entry.file_name().into_string().ok()?;
        if name.starts_with('.') || entry.file_type().ok()?.is_file() {
            continue;
        }
        // 先检查领域本身，不能先沿着目录链接去库外查找“附件”。
        let domain = entry.path();
        if !plain_directory(&fs::symlink_metadata(&domain).ok()?) {
            return None;
        }
        let source = domain.join("附件");
        let meta = match fs::symlink_metadata(&source) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return None,
        };
        if found.is_some() || !plain_directory(&meta) {
            return None;
        }
        // 只记录候选，不提前选中第一个。同级其余目录也要能确定。
        found = Some(name);
    }
    let Some(folder) = found else {
        return Some(AttachmentsHome::Missing);
    };
    let domain = inside_root(root, &folder).ok()?;
    let source = domain.join("附件");
    ensure_inside(root, &source).ok()?;
    let vault = open_directory(root, true)?;
    let parent = open_directory(&domain, true)?;
    #[cfg(target_os = "macos")]
    let file = open_attachments_at(&parent).ok()?;
    #[cfg(not(target_os = "macos"))]
    let file = open_directory(&source, false)?;
    Some(AttachmentsHome::Moved {
        folder,
        identity: attachment_identity(&vault, &parent, &file)?,
    })
}

#[tauri::command]
pub(super) fn locate_attachments(root: String) -> AttachmentsHome {
    fs::canonicalize(&root)
        .ok()
        .and_then(|root| find_attachments(&root))
        .unwrap_or(AttachmentsHome::Uncertain)
}

/// 只移动弹窗显示的那个目录。确认前可能已同步、改名或换了文件夹，不能沿用上次找到的路径。
#[tauri::command]
pub(super) fn restore_attachments(
    root: String,
    folder: String,
    identity: String,
) -> Result<(), String> {
    let root = fs::canonicalize(&root).map_err(|_| ATTACHMENTS_CHANGED)?;
    let to = root.join("附件");
    if fs::symlink_metadata(&to).is_ok() {
        return Err(ATTACHMENTS_EXIST.into());
    }
    let expected = AttachmentsHome::Moved {
        folder: folder.clone(),
        identity: identity.clone(),
    };
    if find_attachments(&root).as_ref() != Some(&expected) {
        return Err(ATTACHMENTS_CHANGED.into());
    }
    let domain = inside_root(&root, &folder)?;
    let from = domain.join("附件");
    let vault = open_directory(&root, true).ok_or(ATTACHMENTS_CHANGED)?;
    let parent = open_directory(&domain, true).ok_or(ATTACHMENTS_CHANGED)?;
    ensure_inside(&root, &from)?;
    #[cfg(target_os = "macos")]
    let file = open_attachments_at(&parent).map_err(|_| ATTACHMENTS_CHANGED)?;
    #[cfg(not(target_os = "macos"))]
    let file = open_directory(&from, false).ok_or(ATTACHMENTS_CHANGED)?;
    if attachment_identity(&vault, &parent, &file).as_ref() != Some(&identity) {
        return Err(ATTACHMENTS_CHANGED.into());
    }
    #[cfg(target_os = "macos")]
    let result = {
        use rustix::fs::{renameat_with, RenameFlags};
        // 相对于已打开的目录移动，避免改名时重新解析被替换的上级路径。
        match renameat_with(&parent, "附件", &vault, "附件", RenameFlags::NOREPLACE) {
            Err(e) if crate::file_io::lacks_rename_flags(e) => {
                move_to_reserved_home(&vault, &parent, &identity)
            }
            result => result.map_err(Into::into),
        }
    };
    #[cfg(not(target_os = "macos"))]
    let result = publish_new_file(&from, &to);
    result.map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => ATTACHMENTS_EXIST.into(),
        std::io::ErrorKind::InvalidInput | std::io::ErrorKind::NotFound => {
            ATTACHMENTS_CHANGED.into()
        }
        _ => io_msg(&from, e),
    })
}

/// 部分外置盘不支持独占改名。先占住空目录，整个过程都在原先打开的目录内完成。
#[cfg(target_os = "macos")]
pub(super) fn move_to_reserved_home(
    vault: &fs::File,
    parent: &fs::File,
    identity: &str,
) -> std::io::Result<()> {
    use crate::note_read::note_file_id;
    use rustix::fs::{mkdirat, renameat, unlinkat, AtFlags, Mode};
    mkdirat(vault, "附件", Mode::from_raw_mode(0o777))?;
    let reservation = open_attachments_at(vault)?;
    let reserved_id = note_file_id(&reservation).ok_or(std::io::ErrorKind::InvalidInput)?;
    let still_reserved = || {
        open_attachments_at(vault)
            .ok()
            .and_then(|dir| note_file_id(&dir))
            .as_ref()
            == Some(&reserved_id)
    };
    let result = (|| {
        let source = open_attachments_at(parent)?;
        if attachment_identity(vault, parent, &source).as_deref() != Some(identity)
            || !still_reserved()
        {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        renameat(parent, "附件", vault, "附件").map_err(Into::into)
    })();
    if result.is_err() && still_reserved() {
        let _ = unlinkat(vault, "附件", AtFlags::REMOVEDIR);
    }
    result
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CollectionInfo {
    pub(super) domains: Vec<String>,
    pub(super) has_notes: bool,
}

/// 连接收藏库时只检查目录和文件名，不读取或改写笔记正文。
#[tauri::command(async)]
pub(super) fn inspect_collection(root: String) -> Result<CollectionInfo, String> {
    let root = PathBuf::from(root);
    let entries = fs::read_dir(&root).map_err(|e| read_msg(&root, e))?;
    let mut info = CollectionInfo {
        domains: Vec::new(),
        has_notes: false,
    };
    for entry in entries {
        let entry = entry.map_err(|e| read_msg(&root, e))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "附件" {
            continue;
        }
        let path = entry.path();
        // 失效的或指向库外的链接不算领域，也不挡住整个收藏库。
        if ensure_inside(&root, &path).is_err() {
            continue;
        }
        if path.is_dir() {
            info.domains.push(name);
            let tree = domain_tree(&path);
            // 领域本身打不开才算连不上；里面某个子文件夹打不开，由收藏库页提示。
            for (folder, e) in tree.unreadable {
                if folder == path {
                    return Err(read_msg(&folder, e));
                }
            }
            info.has_notes |= tree
                .notes
                .iter()
                .any(|note| ensure_inside(&root, note).is_ok() && note.is_file());
        } else if path
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("md"))
            && path.is_file()
        {
            info.has_notes = true;
        }
    }
    info.domains.sort();
    Ok(info)
}

/// 复用笔记属性解析规则，普通笔记到结束标记就停止，不加载后面的正文。
pub(super) fn read_tag_header(mut reader: impl std::io::BufRead) -> std::io::Result<String> {
    let mut header = String::new();
    let prefix = reader.fill_buf()?;
    if !prefix.starts_with(b"---") && !prefix.starts_with(b"\xef\xbb\xbf") {
        return Ok(header);
    }
    reader.read_line(&mut header)?;
    if !matches!(header.trim_start_matches('\u{feff}'), "---\n" | "---\r\n") {
        return Ok(String::new());
    }
    loop {
        let start = header.len();
        if reader.read_line(&mut header)? == 0 {
            return Ok(String::new());
        }
        if header[start..].trim_end() == "---" {
            return Ok(header);
        }
    }
}

/// 收集收藏库里笔记已用过的标签，按使用次数从多到少（方案第 9.7 节）
#[tauri::command(async)]
pub(super) fn list_vault_tags(vault: String) -> Vec<String> {
    let mut count: HashMap<String, usize> = HashMap::new();
    let _ = visit_notes(Path::new(&vault), |path, rel, _| {
        let file = fs::File::open(path).ok()?;
        let text = read_tag_header(std::io::BufReader::with_capacity(2048, file)).ok()?;
        if !text.is_empty() {
            for tag in parse_note_snapshot(rel, text).ok()?.tags {
                *count.entry(tag).or_default() += 1;
            }
        }
        Some(())
    });
    let mut tags: Vec<_> = count.into_iter().collect();
    tags.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    tags.into_iter().map(|(t, _)| t).collect()
}

// ---------------- 收藏库页（F21） ----------------

/// 隐藏文件不算笔记：Mac 会在 U 盘上给每个文件配一个“._同名”的伴生文件，内容不是文字。
pub(super) fn is_note_path(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        && !path
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with('.'))
}

/// 一个领域文件夹里各层的文件夹和笔记；读不了的文件夹单独列出。
#[derive(Default)]
pub(super) struct DomainTree {
    pub(super) folders: Vec<PathBuf>,
    pub(super) notes: Vec<PathBuf>,
    pub(super) unreadable: Vec<(PathBuf, std::io::Error)>,
}

/// 用户在领域里自建的子文件夹也算。跳过隐藏文件夹、「附件」和子文件夹的链接（链接可能绕回上层）。
pub(super) fn domain_tree(domain: &Path) -> DomainTree {
    let mut tree = DomainTree::default();
    let mut pending = vec![domain.to_owned()];
    while let Some(folder) = pending.pop() {
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(e) => {
                tree.unreadable.push((folder, e));
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(e) => {
                    tree.unreadable.push((folder.clone(), e));
                    continue;
                }
            };
            let path = entry.path();
            let name = entry.file_name();
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                if !name.to_string_lossy().starts_with('.') && name != "附件" {
                    pending.push(path);
                }
            } else if is_note_path(&path) {
                tree.notes.push(path);
            }
        }
        tree.folders.push(folder);
    }
    tree
}

/// 相对收藏库的路径，统一用 /。
pub(super) fn relative_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// 收藏库页的一条笔记。path 相对存放文件夹（领域/文件名.md，领域里可以有子文件夹），cover 相对存放文件夹（附件/年-月/图.png）
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct NoteEntry {
    pub(super) path: String,
    pub(super) version: String,
    pub(super) title: String,
    /// 本软件写的笔记，标题跟着文件名走（见前端 noteTitle）
    pub(super) app_note: bool,
    pub(super) domain: String,
    pub(super) created: String,
    pub(super) collected_at: String,
    pub(super) tags: Vec<String>,
    pub(super) keywords: Vec<String>,
    pub(super) collection_thought: String,
    pub(super) author: String,
    pub(super) platform: String,
    pub(super) source: String,
    pub(super) kind: String,
    pub(super) mode: String,
    // 只返回附件路径，普通浏览不读原文。
    pub(super) transcript: String,
    pub(super) cover: String,
    pub(super) body: String,
}

#[derive(serde::Serialize)]
pub(super) struct NoteList {
    pub(super) notes: Vec<NoteEntry>,
    /// 增量刷新按本次遍历顺序组装，数字指向上次的笔记，空位按顺序取本次新读的笔记。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) order: Vec<Option<usize>>,
    /// 读不出来的文件（相对路径），收藏库页底部提示“有 N 个文件无法读取”
    pub(super) failed: Vec<String>,
}

/// 列表与标签共用同一遍历范围和文件检查，返回无法读取的相对路径。
fn visit_notes(
    root: &Path,
    mut visit: impl FnMut(&Path, &str, &str) -> Option<()>,
) -> Result<Vec<String>, String> {
    let mut failed = Vec::new();
    let mut check = |path: &Path, domain: &str| {
        let rel = relative_path(root, path);
        if ensure_inside(root, path).is_err() || visit(path, &rel, domain).is_none() {
            failed.push(rel);
        }
    };
    let mut unreadable = Vec::new();
    for entry in fs::read_dir(root).map_err(|e| read_msg(root, e))?.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            if is_note_path(&path) {
                check(&path, "其他");
            }
            continue;
        }
        let domain = entry.file_name().to_string_lossy().into_owned();
        if domain.starts_with('.') || domain == "附件" {
            continue;
        }
        if ensure_inside(root, &path).is_err() {
            unreadable.push(domain);
            continue;
        }
        let tree = domain_tree(&path);
        for note in &tree.notes {
            check(note, &domain);
        }
        unreadable.extend(tree.unreadable.iter().map(|(p, _)| relative_path(root, p)));
    }
    failed.append(&mut unreadable);
    Ok(failed)
}

#[derive(serde::Serialize)]
pub(super) struct CollectionFact {
    pub(super) domain: String,
    pub(super) created: String,
    pub(super) kind: String,
}
#[derive(serde::Serialize)]
pub(super) struct CollectionFacts {
    pub(super) notes: Vec<CollectionFact>,
    pub(super) failed: usize,
}

// 和列表走同一套目录边界、解析和失败处理。逐篇释放正文，设置页只接收三个统计字段。
#[tauri::command(async)]
pub(super) fn collection_facts(root: String) -> Result<CollectionFacts, String> {
    let mut notes = Vec::new();
    let failed = visit_notes(Path::new(&root), |path, rel, domain| {
        let note = parse_note_snapshot(rel, fs::read_to_string(path).ok()?).ok()?;
        notes.push(CollectionFact {
            domain: domain.to_owned(),
            created: note.created,
            kind: note.kind,
        });
        Some(())
    })?;
    Ok(CollectionFacts {
        notes,
        failed: failed.len(),
    })
}

// 同步工具可能恢复修改时间，只有同时拿到高精度的状态变更时间和文件标识才跳过正文。
#[cfg(unix)]
pub(super) fn library_version(file: &fs::File) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata().ok()?;
    if m.ctime_nsec() == 0 || m.ino() == 0 {
        return None;
    }
    Some(format!(
        "{:x}:{:x}:{}:{}:{}:{}:{}",
        m.dev(),
        m.ino(),
        m.len(),
        m.mtime(),
        m.mtime_nsec(),
        m.ctime(),
        m.ctime_nsec()
    ))
}

// Windows 稳定版标准库尚不能取得文件状态变更时间。
#[cfg(not(unix))]
pub(super) fn library_version(_file: &fs::File) -> Option<String> {
    None
}

/// 领域按最外层文件夹算，用户在 Obsidian 里挪过文件也对得上
#[tauri::command(async)]
pub(super) fn list_notes(
    root: String,
    known: Option<HashMap<String, (String, usize)>>,
) -> Result<NoteList, String> {
    let mut notes = Vec::new();
    let mut order = Vec::new();
    let failed = visit_notes(Path::new(&root), |path, rel, domain| {
        let file = fs::File::open(path).ok()?;
        let (version, content) = if let Some(version) = library_version(&file) {
            (version, None)
        } else {
            // 无可靠元数据时读一次核对内容，仍可跳过重复解析和传输。
            let text = std::io::read_to_string(&file).ok()?;
            (text_digest(&text), Some(text))
        };
        if let Some((saved, index)) = known.as_ref().and_then(|entries| entries.get(rel)) {
            if &version == saved {
                order.push(Some(*index));
                return Some(());
            }
        }
        let text = content.or_else(|| std::io::read_to_string(file).ok())?;
        let note = parse_note_snapshot(rel, text).ok()?;
        if known.is_some() {
            order.push(None);
        }
        notes.push(NoteEntry {
            version,
            path: rel.to_owned(),
            title: note.title,
            app_note: split_frontmatter(&note.original_text)
                .is_some_and(|fm| fm.lines().any(|line| line.trim_end() == "schema: 1")),
            domain: domain.to_owned(),
            created: note.created,
            collected_at: note.collected_at,
            tags: note.tags,
            keywords: note.keywords,
            collection_thought: note.collection_thought,
            author: note.author,
            platform: note.platform,
            source: note.source,
            kind: note.kind,
            mode: note.mode,
            transcript: note.transcript,
            cover: if note.cover.is_empty() {
                inferred_wiki_cover(&note.content)
            } else {
                note.cover
            },
            body: note.content,
        });
        Some(())
    })?;
    Ok(NoteList {
        notes,
        failed,
        order,
    })
}

/// 选文件夹时先试一次新建、修改和删除，避免整理完、花了钱才发现存不了。
pub(super) fn try_collection_folder(root: &Path) -> Result<(), String> {
    let probe = tempfile::Builder::new()
        .prefix(".contenttomd-check-")
        .tempdir_in(root)
        .map_err(|e| io_msg(root, e))?;
    let dir = probe.path();
    let target = dir.join("检查.md");
    let first = pending_file(dir, b"1")?;
    publish_new_file(&first, &target).map_err(|e| io_msg(&target, e))?;
    let second = pending_file(dir, b"2")?;
    replace_note_file(dir, &target, &second, "1")?;
    check_note_unchanged(&target, "2")
}

#[tauri::command(async)]
pub(super) fn check_collection_folder(root: String) -> bool {
    try_collection_folder(Path::new(&root)).is_ok()
}

/// 仓库里已有的文件夹（最多三层，跳过 .obsidian 这类隐藏文件夹），给设置页“存到哪个文件夹”的下拉框用。
/// 返回相对仓库的路径，用 / 分层，按名称排序
#[tauri::command]
pub(super) fn list_subfolders(vault: String) -> Vec<String> {
    fn walk(
        root: &std::path::Path,
        dir: &std::path::Path,
        prefix: &str,
        depth: usize,
        out: &mut Vec<String>,
    ) {
        if depth == 0 {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.')
                || !e.path().is_dir()
                || ensure_inside(root, &e.path()).is_err()
            {
                continue;
            }
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            walk(root, &e.path(), &rel, depth - 1, out);
            out.push(rel);
        }
    }
    let mut out = Vec::new();
    let root = PathBuf::from(vault);
    walk(&root, &root, "", 3, &mut out);
    out.sort();
    out
}

/// 建好仓库里存笔记的子文件夹（可以多层）；每一层都按名称规则检查，不会建到仓库外面
#[tauri::command]
pub(super) fn ensure_subfolder(vault: String, sub: String) -> Result<(), String> {
    let mut dir = PathBuf::from(&vault);
    if !dir.is_dir() {
        return Err(format!("仓库文件夹“{vault}”找不到了，请重新选择"));
    }
    for part in sub.split(['/', '\\']).map(str::trim) {
        check_output_name(part)?;
        dir.push(part);
    }
    ensure_inside(std::path::Path::new(&vault), &dir)?;
    fs::create_dir_all(&dir).map_err(|e| io_msg(&dir, e))
}
