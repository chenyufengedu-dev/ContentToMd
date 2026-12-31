use crate::collection_watch::inferred_wiki_cover;
use crate::file_io::{
    check_output_name, ensure_inside, io_msg, pending_file, publish_new_file, read_msg, text_digest,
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

/// 收藏库最外层的“附件”文件夹在不在；不在时看是不是被挪进了某个领域文件夹
#[derive(serde::Serialize)]
pub(super) struct AttachmentsHome {
    /// ok：在原处；moved：在 folder 里找到；missing：找不到
    pub(super) kind: &'static str,
    pub(super) folder: Option<String>,
}

#[tauri::command]
pub(super) fn locate_attachments(root: String) -> AttachmentsHome {
    let root = PathBuf::from(root);
    if root.join("附件").is_dir() {
        return AttachmentsHome {
            kind: "ok",
            folder: None,
        };
    }
    let folder = fs::read_dir(&root).ok().and_then(|entries| {
        entries.flatten().find_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            (!name.starts_with('.') && e.path().join("附件").is_dir()).then_some(name)
        })
    });
    AttachmentsHome {
        kind: if folder.is_some() { "moved" } else { "missing" },
        folder,
    }
}

/// 把挪进领域文件夹的“附件”移回收藏库最外层；原处已有同名文件夹时不动
#[tauri::command]
pub(super) fn restore_attachments(root: String, folder: String) -> Result<(), String> {
    let root = PathBuf::from(root);
    let mut parts = std::path::Path::new(&folder).components();
    if !matches!(
        (parts.next(), parts.next()),
        (Some(std::path::Component::Normal(_)), None)
    ) {
        return Err("文件夹名称无效".into());
    }
    let from = root.join(&folder).join("附件");
    let to = root.join("附件");
    if to.exists() {
        return Err("收藏库里已经有附件文件夹了。".into());
    }
    fs::rename(&from, &to).map_err(|e| io_msg(&from, e))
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
