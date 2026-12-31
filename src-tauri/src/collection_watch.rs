use crate::collection::library_version;
use crate::file_io::{ensure_inside, inside_root, read_msg};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::Emitter;

type PictureIndex = std::collections::HashMap<String, Vec<PathBuf>>;

struct WatchedPictures {
    vault: PathBuf,
    index: std::sync::Mutex<Option<PictureIndex>>,
}

pub(super) struct CollectionWatcher {
    _watch: notify_debouncer_full::Debouncer<
        notify::RecommendedWatcher,
        notify_debouncer_full::RecommendedCache,
    >,
    pictures: std::sync::Arc<WatchedPictures>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum CollectionChange {
    Directories,
    Notes,
    Originals,
}

pub(super) fn collection_watcher(
    root: &std::path::Path,
    changed: impl Fn(CollectionChange) + Send + 'static,
) -> Result<CollectionWatcher, String> {
    use notify::{event::ModifyKind, EventKind, RecursiveMode};
    use notify_debouncer_full::{new_debouncer, DebounceEventResult};
    let location = root.canonicalize().map_err(|e| read_msg(root, e))?;
    let pictures = std::sync::Arc::new(WatchedPictures {
        vault: picture_vault(&location).to_path_buf(),
        index: std::sync::Mutex::new(None),
    });
    let cache = pictures.clone();
    let mut watcher = new_debouncer(
        std::time::Duration::from_millis(180),
        None,
        move |result: DebounceEventResult| {
            let Ok(events) = result else {
                if let Ok(mut index) = cache.index.lock() {
                    *index = None;
                }
                changed(CollectionChange::Directories);
                return;
            };
            let mut domains = false;
            let mut notes = false;
            let mut originals = false;
            let mut assets = false;
            for event in events {
                if !matches!(
                    event.kind,
                    EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                ) {
                    continue;
                }
                for path in &event.paths {
                    let Ok(relative) = path.strip_prefix(&cache.vault) else {
                        continue;
                    };
                    if relative
                        .components()
                        .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
                    {
                        continue;
                    }
                    let markdown = path
                        .extension()
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"));
                    let original = path.strip_prefix(&location).is_ok_and(is_original_path);
                    originals |= original;
                    let folder_change = !markdown
                        && !original
                        && match event.kind {
                            EventKind::Create(_) => path.is_dir(),
                            EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_)) => {
                                !path.is_file()
                            }
                            _ => false,
                        };
                    notes |= markdown && path.starts_with(&location);
                    domains |= folder_change && path.parent() == Some(location.as_path());
                    assets |= is_image_path(path) || folder_change;
                }
            }
            if assets {
                if let Ok(mut index) = cache.index.lock() {
                    *index = None;
                }
            }
            // 完整刷新会同时核对原文，同一批有笔记或图片变化时只发一次通知。
            if domains {
                changed(CollectionChange::Directories);
            } else if notes || assets {
                changed(CollectionChange::Notes);
            } else if originals {
                changed(CollectionChange::Originals);
            }
        },
    )
    .map_err(|e| e.to_string())?;
    watcher
        .watch(&pictures.vault, RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    Ok(CollectionWatcher {
        _watch: watcher,
        pictures,
    })
}

#[tauri::command]
pub(super) fn watch_collection(
    app: tauri::AppHandle,
    watchers: tauri::State<'_, std::sync::Mutex<Option<CollectionWatcher>>>,
    root: String,
) -> Result<(), String> {
    let mut watcher = watchers.lock().map_err(|e| e.to_string())?;
    *watcher = if root.is_empty() {
        None
    } else {
        let location = root.clone();
        Some(collection_watcher(
            std::path::Path::new(&root),
            move |change| {
                let _ = app.emit("collection-changed", (&location, change));
            },
        )?)
    };
    Ok(())
}

/// 封面图只能从存放文件夹的“附件”里读，路径里不能有“..”
pub(super) fn attachment_path(root: &str, rel_path: &str) -> Result<PathBuf, String> {
    let rel = std::path::Path::new(rel_path);
    if !rel.starts_with("附件")
        || rel
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("只能读附件文件夹里的图片".into());
    }
    inside_root(std::path::Path::new(root), rel_path)
}

fn is_original_path(path: &Path) -> bool {
    path.starts_with("附件")
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("txt"))
}

// 只在搜索时核对原文。同步工具可能保留修改时间和长度，优先复用笔记的版本判断。
#[tauri::command(async)]
pub(super) fn original_versions(root: String, paths: Vec<String>) -> Vec<Option<String>> {
    paths
        .iter()
        .map(|rel| {
            if !is_original_path(Path::new(rel)) {
                return None;
            }
            let path = attachment_path(&root, rel).ok()?;
            if !path.is_file() {
                return None;
            }
            let mut file = fs::File::open(path).ok()?;
            library_version(&file).or_else(|| {
                // 拿不到可靠的文件标识时分块核对，避免把整份转写稿再放进内存。
                use sha2::{Digest, Sha256};
                let mut hash = Sha256::new();
                std::io::copy(&mut file, &mut hash).ok()?;
                Some(format!("{:x}", hash.finalize()))
            })
        })
        .collect()
}

pub(super) fn cover_bytes(root: &str, rel_path: &str) -> Result<Vec<u8>, String> {
    let path = attachment_path(root, rel_path)?;
    fs::read(&path).map_err(|e| read_msg(&path, e))
}

fn is_image_path(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            [
                "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico",
            ]
            .iter()
            .any(|kind| ext.eq_ignore_ascii_case(kind))
        })
}

fn picture_vault(root: &std::path::Path) -> &std::path::Path {
    root.ancestors()
        .find(|path| path.join(".obsidian").is_dir())
        .unwrap_or(root)
}

fn build_picture_index(vault: &std::path::Path) -> PictureIndex {
    let mut index = PictureIndex::new();
    for item in walkdir::WalkDir::new(vault)
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0 || !entry.file_name().to_string_lossy().starts_with('.')
        })
        .flatten()
    {
        if item.file_type().is_file() && is_image_path(item.path()) {
            index
                .entry(item.file_name().to_string_lossy().to_lowercase())
                .or_default()
                .push(item.into_path());
        }
    }
    for paths in index.values_mut() {
        paths.sort_by(|a, b| {
            a.components()
                .count()
                .cmp(&b.components().count())
                .then(a.as_os_str().len().cmp(&b.as_os_str().len()))
                .then(a.cmp(b))
        });
    }
    index
}

fn note_picture_path(
    root: &std::path::Path,
    note: &str,
    image: &str,
    wiki: bool,
    pictures: Option<&WatchedPictures>,
) -> Result<PathBuf, String> {
    let image_path = std::path::Path::new(image);
    if !is_image_path(image_path) {
        return Err("这不是支持的图片文件。".into());
    }
    if !wiki {
        return inside_root(root, image);
    }
    let note_dir = inside_root(root, note)?
        .parent()
        .ok_or("找不到笔记的文件夹。")?
        .to_path_buf();
    let vault = picture_vault(root);
    let local = inside_root(&note_dir, image)?;
    if local.is_file() {
        ensure_inside(vault, &local)?;
        return Ok(local);
    }
    let direct = inside_root(vault, image)?;
    if direct.is_file() {
        return Ok(direct);
    }
    if image_path.components().count() == 1 {
        let vault = vault.canonicalize().map_err(|e| read_msg(vault, e))?;
        let note_dir = note_dir
            .canonicalize()
            .map_err(|e| read_msg(&note_dir, e))?;
        let name = image.to_lowercase();
        let select = |index: &PictureIndex| {
            let paths = index.get(&name)?;
            paths
                .iter()
                .find(|path| path.parent() == Some(&note_dir))
                .or_else(|| paths.first())
                .cloned()
        };
        let valid = |path: &PathBuf| path.is_file() && ensure_inside(&vault, path).is_ok();
        let found = if let Some(cache) = pictures.filter(|cache| cache.vault == vault) {
            let mut index = cache.index.lock().map_err(|e| e.to_string())?;
            let selected = select(index.get_or_insert_with(|| build_picture_index(&vault)));
            if selected.as_ref().is_some_and(|path| !valid(path)) {
                *index = Some(build_picture_index(&vault));
                index.as_ref().and_then(select)
            } else {
                selected
            }
        } else {
            select(&build_picture_index(&vault))
        };
        if let Some(path) = found.filter(valid) {
            return Ok(path);
        }
    }
    Err("找不到这张图片。".into())
}

#[tauri::command(async)]
pub(super) fn read_cover(
    watcher: tauri::State<'_, std::sync::Mutex<Option<CollectionWatcher>>>,
    root: String,
    rel_path: String,
    offset: Option<u64>,
    note_path: Option<String>,
    wiki: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    use std::io::{Read, Seek, SeekFrom};
    if let Some(offset) = offset {
        let path = attachment_path(&root, &rel_path)?;
        let mut file = fs::File::open(&path).map_err(|e| read_msg(&path, e))?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| read_msg(&path, e))?;
        let mut bytes = Vec::new();
        file.take(4 * 1024 * 1024)
            .read_to_end(&mut bytes)
            .map_err(|e| read_msg(&path, e))?;
        return Ok(tauri::ipc::Response::new(bytes));
    }
    if let Some(note) = note_path {
        let pictures = watcher
            .lock()
            .map_err(|e| e.to_string())?
            .as_ref()
            .map(|watch| watch.pictures.clone());
        let path = note_picture_path(
            std::path::Path::new(&root),
            &note,
            &rel_path,
            wiki.unwrap_or(false),
            pictures.as_deref(),
        )?;
        let bytes = fs::read(&path).map_err(|e| read_msg(&path, e))?;
        return Ok(tauri::ipc::Response::new(bytes));
    }
    Ok(tauri::ipc::Response::new(cover_bytes(&root, &rel_path)?))
}

pub(super) fn inferred_wiki_cover(content: &str) -> String {
    use pulldown_cmark::{Event, LinkType, Options, Parser, Tag};
    Parser::new_ext(content, Options::ENABLE_WIKILINKS)
        .into_offset_iter()
        .find_map(|(event, span)| {
            let Event::Start(Tag::Image {
                link_type: LinkType::WikiLink { .. },
                dest_url,
                ..
            }) = event
            else {
                return None;
            };
            let path = dest_url.split('|').next().unwrap_or_default();
            let raw = content.get(span)?;
            (raw.starts_with("![[") && is_image_path(std::path::Path::new(path)))
                .then(|| raw.to_string())
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collection::{list_notes, list_subfolders};
    use crate::note_read::parse_note_snapshot;
    #[test]
    fn obsidian_images_resolve_from_note_folder_then_vault_and_reject_escape() {
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path();
        let collection = root.join("收藏");
        fs::create_dir(root.join(".obsidian")).unwrap();
        fs::create_dir_all(collection.join("设计")).unwrap();
        fs::create_dir(root.join("相册")).unwrap();
        fs::write(root.join("相册/Pasted image.png"), b"vault").unwrap();
        let rel = "设计/a.md";
        let image = "Pasted image.png";
        let find = |path| note_picture_path(&collection, rel, path, true, None);
        assert_eq!(fs::read(find(image).unwrap()).unwrap(), b"vault");
        fs::write(collection.join("设计/Pasted image.png"), b"local").unwrap();
        assert_eq!(fs::read(find(image).unwrap()).unwrap(), b"local");
        assert_eq!(
            fs::read(find("相册/Pasted image.png").unwrap()).unwrap(),
            b"vault"
        );
        assert!(find("../相册/Pasted image.png").is_err());
        let note = parse_note_snapshot(rel, format!("首段\n\n![[{image}|280]]")).unwrap();
        assert_eq!(
            inferred_wiki_cover(&note.content),
            format!("![[{image}|280]]")
        );
    }

    #[test]
    fn obsidian_cover_lookup_prefers_the_shortest_path() {
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path();
        fs::create_dir_all(root.join("A/更深/更多")).unwrap();
        fs::create_dir(root.join("B")).unwrap();
        fs::write(root.join("A/更深/更多/封面.png"), b"deep").unwrap();
        fs::write(root.join("B/封面.PNG"), b"short").unwrap();
        let found = note_picture_path(root, "笔记.md", "封面.png", true, None).unwrap();
        assert_eq!(fs::read(found).unwrap(), b"short");
    }

    #[test]
    #[ignore = "5000 个合成文件的耗时对比，单独运行"]
    fn obsidian_cover_lookup_benchmark() {
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path();
        fs::create_dir(root.join("A")).unwrap();
        fs::create_dir(root.join("Z")).unwrap();
        for i in 0..4900 {
            fs::write(root.join("A").join(format!("{i:04}.txt")), b"fixture").unwrap();
        }
        for i in 0..100 {
            fs::write(root.join("Z").join(format!("{i:03}.png")), [i]).unwrap();
        }
        let watch = collection_watcher(root, |_| {}).unwrap();
        let elapsed = std::time::Instant::now();
        for i in 0..100 {
            let path = note_picture_path(
                root,
                "笔记.md",
                &format!("{i:03}.png"),
                true,
                Some(&watch.pictures),
            )
            .unwrap();
            assert_eq!(fs::read(path).unwrap(), [i]);
        }
        eprintln!(
            "5000 文件，100 张封面：{} ms",
            elapsed.elapsed().as_millis()
        );
    }

    #[test]
    fn obsidian_cover_index_follows_image_changes_outside_the_collection() {
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path();
        let collection = root.join("收藏");
        for dir in [".obsidian", "收藏", "相册", "备用", "备用/子目录"] {
            fs::create_dir(root.join(dir)).unwrap();
        }
        let original = root.join("备用/子目录/图.png");
        fs::write(&original, b"old").unwrap();
        let (send, recv) = std::sync::mpsc::channel();
        let watch = collection_watcher(&collection, move |_| {
            let _ = send.send(());
        })
        .unwrap();
        let find =
            |name| note_picture_path(&collection, "笔记.md", name, true, Some(&watch.pictures));
        assert_eq!(fs::read(find("图.png").unwrap()).unwrap(), b"old");
        fs::remove_file(&original).unwrap();
        // 收到防抖事件之前，查到的旧路径如果已失效，也会重新找。
        assert!(find("图.png").is_err());
        recv.recv_timeout(std::time::Duration::from_secs(3))
            .unwrap();
        // 让一次查询把空结果建成索引，新增后由文件事件失效。
        assert!(find("图.png").is_err());
        let new = root.join("相册/图.png");
        fs::write(&new, b"new").unwrap();
        recv.recv_timeout(std::time::Duration::from_secs(3))
            .unwrap();
        assert_eq!(fs::read(find("图.png").unwrap()).unwrap(), b"new");
        fs::rename(&new, root.join("相册/改名.png")).unwrap();
        recv.recv_timeout(std::time::Duration::from_secs(3))
            .unwrap();
        assert!(find("图.png").is_err());
        assert_eq!(fs::read(find("改名.png").unwrap()).unwrap(), b"new");
    }

    #[test]
    fn collection_watch_observes_new_nested_notes_and_batches_writes() {
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path();
        fs::create_dir(root.join(".hidden")).unwrap();
        let (send, recv) = std::sync::mpsc::channel();
        let _watch = collection_watcher(root, move |change| {
            let _ = send.send(change);
        })
        .unwrap();
        fs::create_dir_all(root.join("新领域/子文件夹")).unwrap();
        assert_eq!(
            recv.recv_timeout(std::time::Duration::from_secs(3)),
            Ok(CollectionChange::Directories)
        );
        for value in 0..20u8 {
            fs::write(root.join("新领域/子文件夹/笔记.md"), [value]).unwrap();
        }
        assert_eq!(
            recv.recv_timeout(std::time::Duration::from_secs(3)),
            Ok(CollectionChange::Notes)
        );
        let mut batches = 1;
        while recv
            .recv_timeout(std::time::Duration::from_millis(500))
            .is_ok()
        {
            batches += 1;
        }
        assert!(batches <= 4, "20 次写入触发 {batches} 批");
        eprintln!("20 次连续写入，触发 {batches} 批");
        fs::write(root.join(".hidden/笔记.md"), "隐藏目录").unwrap();
        assert_eq!(
            recv.recv_timeout(std::time::Duration::from_millis(650)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        );
    }

    #[test]
    fn collection_watch_tracks_text_only_in_its_attachments() {
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path();
        let (send, recv) = std::sync::mpsc::channel();
        let _watch = collection_watcher(root, move |change| {
            let _ = send.send(change);
        })
        .unwrap();
        // macOS 可能迟报监听前的创建事件。逐项确认准备工作，再检查无关文件。
        let timeout = std::time::Duration::from_secs(4);
        fs::create_dir(root.join("附件")).unwrap();
        assert_eq!(
            recv.recv_timeout(timeout),
            Ok(CollectionChange::Directories)
        );
        let path = root.join("附件/原文.TXT");
        fs::write(&path, "周五开会").unwrap();
        assert_eq!(recv.recv_timeout(timeout), Ok(CollectionChange::Originals));

        fs::write(root.join("无关.txt"), "无关文字").unwrap();
        assert_eq!(
            recv.recv_timeout(std::time::Duration::from_millis(650)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        );
        fs::write(&path, "周六开会").unwrap();
        assert_eq!(recv.recv_timeout(timeout), Ok(CollectionChange::Originals));
    }

    #[test]
    fn collection_watch_reports_replaced_notes_and_folder_changes() {
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path();
        fs::create_dir(root.join("设计")).unwrap();
        let (send, recv) = std::sync::mpsc::channel();
        let _watch = collection_watcher(root, move |change| {
            let _ = send.send(change);
        })
        .unwrap();
        fs::write(root.join("设计/a.tmp"), "新文").unwrap();
        fs::rename(root.join("设计/a.tmp"), root.join("设计/a.md")).unwrap();
        let change = recv
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        // Mac 会把监听开始前刚建的文件夹也报上来，多刷新一次领域，不影响结果。
        assert!(
            change == CollectionChange::Notes
                || cfg!(target_os = "macos") && change == CollectionChange::Directories
        );
        fs::create_dir(root.join("新领域")).unwrap();
        assert!(
            (0..3).any(|_| recv.recv_timeout(std::time::Duration::from_secs(5))
                == Ok(CollectionChange::Directories))
        );
    }

    #[test]
    fn collection_refreshes_when_a_domain_is_moved_outside() {
        let sandbox = tempfile::tempdir().unwrap();
        let root = sandbox.path().join("收藏库");
        let domain = root.join("阅读");
        let moved = sandbox.path().join("阅读");
        fs::create_dir_all(&domain).unwrap();
        let note = "---\ntitle: 样本\ndomain: 阅读\n---\n\n正文\n";
        fs::write(domain.join("样本.md"), note).unwrap();
        let root_name = root.to_string_lossy().into_owned();
        assert_eq!(list_notes(root_name.clone(), None).unwrap().notes.len(), 1);
        let (send, recv) = std::sync::mpsc::channel();
        let _watch = collection_watcher(&root, move |change| {
            let _ = send.send(change);
        })
        .unwrap();
        fs::rename(domain, &moved).unwrap();
        // macOS 可能先单独报告笔记变化，仍须在同一超时内收到目录变化。
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while recv
            .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
            .expect("未收到目录变化通知")
            != CollectionChange::Directories
        {}
        assert!(list_notes(root_name.clone(), None)
            .unwrap()
            .notes
            .is_empty());
        assert!(list_subfolders(root_name).is_empty());
        assert_eq!(fs::read_to_string(moved.join("样本.md")).unwrap(), note);
    }
}
