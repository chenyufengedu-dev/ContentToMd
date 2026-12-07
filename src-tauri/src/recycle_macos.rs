use crate::{inside_root, publish_new_file};
use objc2_foundation::{NSFileManager, NSURL};
use std::{
    collections::HashMap,
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

#[derive(Default)]
struct UndoHistory {
    next_id: u64,
    batches: HashMap<String, Vec<TrashedItem>>,
}

static HISTORY: LazyLock<Mutex<UndoHistory>> = LazyLock::new(|| Mutex::new(UndoHistory::default()));

pub struct TrashedItem {
    original: PathBuf,
    trash: PathBuf,
    identity: (u64, u64),
}

fn identity(path: &Path) -> std::io::Result<(u64, u64)> {
    let metadata = fs::symlink_metadata(path)?;
    Ok((metadata.dev(), metadata.ino()))
}

pub fn move_item(path: &Path) -> Result<Option<TrashedItem>, String> {
    // 只认系统这次返回的路径，无需扫描废纸篓，也不会猜同名文件。
    let parent = path.parent().ok_or("找不到文件所在的文件夹。")?;
    let name = path.file_name().ok_or("找不到要删除的文件。")?;
    let original = parent.canonicalize().map_err(|e| e.to_string())?.join(name);
    let before = identity(&original).map_err(|e| e.to_string())?;
    let url = NSURL::from_file_path(&original).ok_or("无法读取文件路径。")?;
    let mut resulting_url = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, Some(&mut resulting_url))
        .map_err(|e| e.to_string())?;
    Ok(resulting_url
        .and_then(|url| url.to_file_path())
        .filter(|trash| identity(trash).ok() == Some(before))
        .map(|trash| TrashedItem {
            original,
            trash,
            identity: before,
        }))
}

pub fn remember(items: Vec<Option<TrashedItem>>) -> Option<Vec<String>> {
    let items = items.into_iter().collect::<Option<Vec<_>>>()?;
    let mut history = HISTORY.lock().ok()?;
    history.next_id = history.next_id.checked_add(1)?;
    let id = history.next_id.to_string();
    history.batches.insert(id.clone(), items);
    Some(vec![id])
}

pub fn restore(root: &Path, paths: &[String], ids: &[String]) -> Result<(), String> {
    let [id] = ids else {
        return Err("无法确认这次删除的文件，请在废纸篓中查看。".into());
    };
    let mut history = HISTORY.lock().map_err(|_| "请从废纸篓恢复文件。")?;
    let items = history
        .batches
        .get(id)
        .ok_or("找不到这次删除的记录，请在废纸篓中查看。")?;
    let targets = paths
        .iter()
        .map(|rel| {
            let path = inside_root(root, rel)?;
            let parent = path.parent().ok_or("找不到原来的文件夹。")?;
            let name = path.file_name().ok_or("找不到原来的文件名。")?;
            Ok(parent
                .canonicalize()
                .map_err(|_| "找不到原来的文件夹。")?
                .join(name))
        })
        .collect::<Result<Vec<_>, String>>()?;
    restore_items(items, &targets)?;
    history.batches.remove(id);
    Ok(())
}

fn restore_items(items: &[TrashedItem], targets: &[PathBuf]) -> Result<(), String> {
    if items.len() != targets.len()
        || items
            .iter()
            .zip(targets)
            .any(|(item, path)| item.original != *path)
    {
        return Err("文件原来的位置已变化，请在废纸篓中查看。".into());
    }
    for item in items {
        match fs::symlink_metadata(&item.original) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Ok(_) => return Err("原位置已有同名文件，请先在访达中检查。".into()),
            Err(e) => return Err(format!("无法检查原来的位置：{e}")),
        }
        if identity(&item.trash).ok() != Some(item.identity) {
            return Err("这次删除的文件已不在废纸篓。".into());
        }
    }
    for (index, item) in items.iter().enumerate() {
        let result = if identity(&item.trash).ok() == Some(item.identity) {
            publish_new_file(&item.trash, &item.original).map_err(|e| e.to_string())
        } else {
            Err("这次删除的文件已不在废纸篓。".into())
        };
        if let Err(error) = result {
            let mut rolled_back = true;
            for restored in items[..index].iter().rev() {
                if identity(&restored.original).ok() != Some(restored.identity)
                    || publish_new_file(&restored.original, &restored.trash).is_err()
                {
                    rolled_back = false;
                }
            }
            return if rolled_back {
                Err(format!("无法恢复文件：{error}"))
            } else {
                Err("只恢复了部分文件，请检查原来的文件夹和废纸篓。".into())
            };
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_conflicting_item_does_not_partially_restore() {
        let dir = tempfile::tempdir().unwrap();
        let make = |name: &str| {
            let original = dir.path().join(name);
            let trash = dir.path().join(format!("{name}.trash"));
            fs::write(&trash, name).unwrap();
            TrashedItem {
                original,
                identity: identity(&trash).unwrap(),
                trash,
            }
        };
        let items = vec![make("笔记.md"), make("附件.png")];
        let targets: Vec<_> = items.iter().map(|item| item.original.clone()).collect();
        let moved = dir.path().join("附件暂存");
        fs::rename(&items[1].trash, &moved).unwrap();
        assert!(restore_items(&items, &targets)
            .unwrap_err()
            .contains("已不在废纸篓"));
        assert!(!targets[0].exists());

        fs::rename(moved, &items[1].trash).unwrap();
        fs::write(&targets[1], "后来创建的附件").unwrap();
        assert!(restore_items(&items, &targets)
            .unwrap_err()
            .contains("同名"));
        assert!(!targets[0].exists());
        assert_eq!(fs::read_to_string(&targets[1]).unwrap(), "后来创建的附件");

        fs::remove_file(&targets[1]).unwrap();
        restore_items(&items, &targets).unwrap();
        assert_eq!(fs::read_to_string(&targets[0]).unwrap(), "笔记.md");
        assert_eq!(fs::read_to_string(&targets[1]).unwrap(), "附件.png");
    }
}
