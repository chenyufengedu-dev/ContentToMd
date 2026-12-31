// 发布版不弹出控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_log;
#[cfg(target_os = "macos")]
#[path = "clipboard_macos.rs"]
mod clipboard;
#[cfg(not(target_os = "macos"))]
mod clipboard;
mod config_store;
#[cfg(any(windows, target_os = "macos"))]
mod media;
mod onboarding;
#[cfg(target_os = "macos")]
mod recycle_macos;
#[cfg(any(target_os = "macos", test))]
mod secret_file;
#[cfg(any(windows, test))]
mod uninstall;
mod update_download;
mod update_policy;
mod upload;
mod window_state;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(serde::Serialize)]
struct ClipboardText {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<String>,
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn list_system_fonts(app: tauri::AppHandle) -> Result<Vec<Vec<String>>, String> {
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    app.run_on_main_thread(move || {
        let families = objc2::MainThreadMarker::new().map(|main_thread| {
            objc2_app_kit::NSFontManager::sharedFontManager(main_thread)
                .availableFontFamilies()
                .iter()
                .map(|name| vec![name.to_string()])
                .collect()
        });
        let _ = sender.try_send(families);
    })
    .map_err(|e| e.to_string())?;
    receiver
        .recv()
        .await
        .flatten()
        .ok_or_else(|| "无法读取系统字体。".into())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn list_system_fonts() -> Result<Vec<Vec<String>>, String> {
    #[cfg(windows)]
    {
        use windows::core::{w, BOOL};
        use windows::Win32::Graphics::DirectWrite::{
            DWriteCreateFactory, IDWriteFactory, DWRITE_FACTORY_TYPE_SHARED,
        };

        // 系统字体集合提供每个字体家族的本地化名称，无需 WebView 授权。
        let families = unsafe {
            let factory: IDWriteFactory =
                DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED).map_err(|e| e.to_string())?;
            let mut collection = None;
            factory
                .GetSystemFontCollection(&mut collection, true)
                .map_err(|e| e.to_string())?;
            let collection = collection.ok_or("无法读取系统字体。")?;
            (0..collection.GetFontFamilyCount())
                .filter_map(|index| {
                    let names = collection
                        .GetFontFamily(index)
                        .ok()?
                        .GetFamilyNames()
                        .ok()?;
                    let mut english = 0;
                    let mut exists = BOOL(0);
                    let _ = names.FindLocaleName(w!("en-us"), &mut english, &mut exists);
                    let preferred = if exists.as_bool() { english } else { 0 };
                    let mut aliases = Vec::new();
                    for index in std::iter::once(preferred)
                        .chain((0..names.GetCount()).filter(|&i| i != preferred))
                    {
                        let Ok(length) = names.GetStringLength(index) else {
                            continue;
                        };
                        let mut buffer = vec![0; length as usize + 1];
                        if names.GetString(index, &mut buffer).is_ok() && length > 0 {
                            let name = String::from_utf16_lossy(&buffer[..length as usize]);
                            if !aliases.contains(&name) {
                                aliases.push(name);
                            }
                        }
                    }
                    (!aliases.is_empty()).then_some(aliases)
                })
                .collect()
        };
        Ok(families)
    }
    #[cfg(not(windows))]
    Ok(Vec::new())
}
#[cfg(all(test, windows))]
#[test]
#[ignore = "在安装苹方的 Windows 验收机上执行"]
fn directwrite_finds_installed_pingfang() {
    let families = list_system_fonts().unwrap();
    let pingfang: Vec<_> = families
        .iter()
        .filter(|family| {
            family
                .iter()
                .any(|name| name.to_lowercase().contains("pingfang") || name.contains("苹方"))
        })
        .collect();
    assert!(
        pingfang.iter().any(|family| family
            .iter()
            .any(|name| name.eq_ignore_ascii_case("PingFang SC"))),
        "未发现 PingFang SC，已读到：{pingfang:?}"
    );
    println!("DirectWrite 字体名称：{pingfang:?}");
}

use tauri::{Emitter, Manager};
use tauri_plugin_window_state::AppHandleExt;

// 软件名还没定（方案第 17 节），先用 ContentToMd
const APP_DIR: &str = "ContentToMd";
// 运行窗口与桌面共用白底主题色图标，避免透明白色标记受任务栏背景影响。
const WINDOW_ICON: tauri::image::Image<'_> = tauri::include_image!("icons/128x128.png");

#[cfg(target_os = "macos")]
fn application_data_dir() -> Result<PathBuf, String> {
    // 临时验收目录隔离配置，保留真实 HOME 让系统能找到登录钥匙串。
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("CONTENTTOMD_DEV_APP_DATA").filter(|dir| !dir.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    let home = std::env::var_os("HOME").ok_or("找不到用户主目录。")?;
    Ok(PathBuf::from(home).join("Library/Application Support"))
}

#[cfg(not(target_os = "macos"))]
fn application_data_dir() -> Result<PathBuf, String> {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| "找不到 APPDATA 目录".into())
}

fn data_dir() -> Result<PathBuf, String> {
    Ok(application_data_dir()?.join(APP_DIR))
}

/// 读取 config.json；还没有配置过时返回 None
#[tauri::command]
fn load_config() -> Result<config_store::Loaded, String> {
    config_store::load(&data_dir()?)
}

/// 设置损坏且没有备份时重新开始：坏文件改名留着，不删除
#[tauri::command]
fn reset_config() -> Result<(), String> {
    config_store::set_aside(&data_dir()?)
}

#[tauri::command]
fn open_data_folder(logs: bool) -> Result<(), String> {
    let dir = data_dir()?;
    let dir = if logs { app_log::folder(&dir) } else { dir };
    fs::create_dir_all(&dir).map_err(|e| io_msg(&dir, e))?;
    open_system_path(&dir)
}

/// 先写临时文件再改名，避免写到一半中断导致配置损坏（方案第 10.5 节）
#[tauri::command]
fn save_config(json: String) -> Result<(), String> {
    config_store::save(&data_dir()?, &json)
}

#[tauri::command]
fn store_interface_font(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("字体数据格式不正确。".into());
    };
    config_store::store_font(&data_dir()?, bytes)
}

#[tauri::command]
fn read_interface_font(id: String) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(config_store::read_font(
        &data_dir()?,
        &id,
    )?))
}

/// 收藏库文件夹是否存在
#[tauri::command]
fn dir_exists(path: String) -> bool {
    PathBuf::from(path).is_dir()
}

/// 收藏库最外层的“附件”文件夹在不在；不在时看是不是被挪进了某个领域文件夹
#[derive(serde::Serialize)]
struct AttachmentsHome {
    /// ok：在原处；moved：在 folder 里找到；missing：找不到
    kind: &'static str,
    folder: Option<String>,
}

#[tauri::command]
fn locate_attachments(root: String) -> AttachmentsHome {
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
fn restore_attachments(root: String, folder: String) -> Result<(), String> {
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

// ---------------- 整理指令（方案第 9.7 节） ----------------

/// 把内置默认指令写进 %APPDATA%\ContentToMd\prompts\；用户改过的文件不覆盖
#[tauri::command]
fn ensure_prompts(defaults: HashMap<String, String>) -> Result<HashMap<String, String>, String> {
    let dir = data_dir()?.join("prompts");
    let failed = |action, path: &Path, e| app_file_msg(action, "整理指令", path, e);
    fs::create_dir_all(&dir).map_err(|e| failed("写入", &dir, e))?;
    let mut out = HashMap::new();
    for (name, text) in defaults {
        let path = dir.join(format!("{name}.md"));
        let current = match fs::read_to_string(&path) {
            Ok(current)
                if current != text
                    && !path.is_symlink()
                    && is_legacy_default_prompt(&name, &current) =>
            {
                let pending = pending_file(&dir, text.as_bytes())?;
                // 写临时文件期间用户可能刚好保存了自己的指令。
                let latest = fs::read_to_string(&path).map_err(|e| failed("读取", &path, e))?;
                if latest == current && !path.is_symlink() {
                    fs::rename(&pending, &path).map_err(|e| failed("写入", &path, e))?;
                    text
                } else {
                    latest
                }
            }
            Ok(current) => current,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                fs::write(&path, &text).map_err(|e| failed("写入", &path, e))?;
                text
            }
            Err(e) => return Err(failed("读取", &path, e)),
        };
        out.insert(name, current);
    }
    Ok(out)
}

fn is_legacy_default_prompt(name: &str, current: &str) -> bool {
    let current = current.replace("\r\n", "\n");
    // 只升级与历史内置文件逐字一致的指令，保留用户改写的版本。
    // 与分段草稿续做共用一份历史指令清单。只登记曾经实际写入的旧版。
    static KNOWN: std::sync::LazyLock<HashMap<&str, Vec<&str>>> = std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("../../src/prompts/legacy.json"))
            .expect("内置的旧版整理指令清单格式有误")
    });
    let hash = text_digest(&current);
    if KNOWN
        .get(name)
        .is_some_and(|hashes| hashes.contains(&hash.as_str()))
    {
        return true;
    }
    match name {
        "_通用" => {
            let old = include_str!("legacy-_通用.md").replace("\r\n", "\n");
            let domain = include_str!("../../src/prompts/_领域建议.md").replace("\r\n", "\n");
            current == old || current == old.replace("{{领域建议}}", domain.trim())
        }
        "要点提炼" => current == include_str!("legacy-要点提炼.md").replace("\r\n", "\n"),
        _ => false,
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CollectionInfo {
    domains: Vec<String>,
    has_notes: bool,
}

/// 连接收藏库时只检查目录和文件名，不读取或改写笔记正文。
#[tauri::command(async)]
fn inspect_collection(root: String) -> Result<CollectionInfo, String> {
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

type PictureIndex = std::collections::HashMap<String, Vec<PathBuf>>;

struct WatchedPictures {
    vault: PathBuf,
    index: std::sync::Mutex<Option<PictureIndex>>,
}

struct CollectionWatcher {
    _watch: notify_debouncer_full::Debouncer<
        notify::RecommendedWatcher,
        notify_debouncer_full::RecommendedCache,
    >,
    pictures: std::sync::Arc<WatchedPictures>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum CollectionChange {
    Directories,
    Notes,
    Originals,
}

fn collection_watcher(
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
fn watch_collection(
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
fn latest_draft_file(dir: &std::path::Path, name: &str) -> Result<(u64, PathBuf), String> {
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

fn put_draft_file(dir: &std::path::Path, name: &str, bytes: &[u8]) -> Result<(), String> {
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

fn list_draft_files(dir: &std::path::Path) -> Result<Vec<String>, String> {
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
fn draft_write(request: tauri::ipc::Request<'_>) -> Result<(), String> {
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
fn draft_list() -> Result<Vec<String>, String> {
    list_draft_files(&draft_dir()?)
}

#[tauri::command]
fn draft_read(name: String) -> Result<tauri::ipc::Response, String> {
    check_segment(&name)?;
    let (_, path) = latest_draft_file(&draft_dir()?, &name)?;
    let bytes = fs::read(&path).map_err(|e| read_msg(&path, e))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 保存或放弃后删掉草稿（只删 drafts\current 这一个文件夹）
#[tauri::command]
fn draft_clear() -> Result<(), String> {
    let dir = draft_dir()?;
    match fs::remove_dir_all(&dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(io_msg(&dir, e)),
        _ => Ok(()),
    }
}

// 已有笔记的恢复副本独立于导入草稿；串行更新，避免多个笔记的读改写互相覆盖。
static EDIT_RECOVERY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 每篇笔记的恢复副本各存一个文件，一份写坏了不连累其他笔记。键是笔记位置的编号，也是文件名。
fn read_edit_recoveries_at(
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

fn text_digest(key: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(key.as_bytes()))
}

fn edit_recovery_id(root: &str, path: &str) -> Result<String, String> {
    Ok(text_digest(&edit_recovery_key(root, path)?))
}

fn edit_recovery_key(root: &str, path: &str) -> Result<String, String> {
    serde_json::to_string(&(root, path)).map_err(|_| "无法识别笔记恢复位置".into())
}

fn edit_recovery_media_dir(
    dir: &std::path::Path,
    root: &str,
    path: &str,
) -> Result<PathBuf, String> {
    Ok(dir.join("media").join(edit_recovery_id(root, path)?))
}

#[tauri::command]
fn edit_recovery_media(root: String, path: String) -> Result<PathBuf, String> {
    let data = data_dir()?;
    fs::create_dir_all(&data).map_err(|e| io_msg(&data, e))?;
    let media = edit_recovery_media_dir(&data.join("recovery"), &root, &path)?;
    ensure_inside(&data, &media)?;
    fs::create_dir_all(&media).map_err(|e| io_msg(&media, e))?;
    Ok(media)
}

fn write_edit_recovery_at(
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
fn edit_recovery_list() -> Result<Vec<String>, String> {
    let _guard = EDIT_RECOVERY_LOCK
        .lock()
        .map_err(|_| "笔记恢复副本暂时无法读取")?;
    Ok(read_edit_recoveries_at(&data_dir()?.join("recovery"))?
        .into_values()
        .collect())
}

#[tauri::command]
fn edit_recovery_write(root: String, path: String, json: Option<String>) -> Result<(), String> {
    let _guard = EDIT_RECOVERY_LOCK
        .lock()
        .map_err(|_| "笔记恢复副本暂时无法保存")?;
    write_edit_recovery_at(&data_dir()?.join("recovery"), &root, &path, json)
}

// ---------------- 费用记录（F14，方案第 10.1 节） ----------------
// %APPDATA%\ContentToMd\usage.jsonl，每次调用服务追加一行 JSON（不含密钥，只有密钥编号）

fn append_line(path: &std::path::Path, line: &str) -> Result<(), String> {
    use std::io::Write;
    if line.contains('\n') {
        return Err("一条记录只能有一行".into());
    }
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| io_msg(dir, e))?;
    }
    let mut f = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| io_msg(path, e))?;
    writeln!(f, "{line}").map_err(|e| io_msg(path, e))
}

#[tauri::command]
fn usage_append(line: String) -> Result<(), String> {
    append_line(&data_dir()?.join("usage.jsonl"), &line)
}

/// 全部记录；还没有记录时是空的
#[tauri::command]
fn usage_read() -> Result<String, String> {
    let path = data_dir()?.join("usage.jsonl");
    match fs::read_to_string(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        r => r.map_err(|e| read_msg(&path, e)),
    }
}

// ---------------- 收藏库 ----------------

/// 名字里不能带路径分隔符或“..”，保证只写在收藏库里面（方案第 10.5 节）
fn check_segment(s: &str) -> Result<(), String> {
    if s.is_empty() || s.contains(['\\', '/', ':']) || s == "." || s == ".." {
        return Err(format!("名称“{s}”不合法"));
    }
    Ok(())
}

fn check_output_name(name: &str) -> Result<(), String> {
    check_segment(name)?;
    let base = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(
        base.as_str(),
        "CON" | "PRN" | "NUL" | "AUX" | "CONIN$" | "CONOUT$"
    ) || base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"))
        .is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    if device
        || name.starts_with('.')
        || name.ends_with(['.', ' '])
        || name.contains(['*', '?', '"', '<', '>', '|'])
        || name.chars().any(|c| c < ' ')
    {
        return Err(format!("名称“{name}”无法在两端使用，请换一个名称。"));
    }
    Ok(())
}

fn check_domain_target(name: &str) -> Result<(), String> {
    if name == "附件" {
        return Err("“附件”不能用作领域，请选择其他领域。".into());
    }
    check_output_name(name)
}

/// 另存副本时可以放在领域的子文件夹里。子文件夹是用户自己建的，名称不要求两端通用。
fn check_note_folder(folder: &str) -> Result<(), String> {
    let mut parts = folder.split('/');
    check_domain_target(parts.next().unwrap_or_default())?;
    for part in parts {
        check_segment(part)?;
        if part == "附件" || part.starts_with('.') {
            return Err(format!("名称“{part}”不合法"));
        }
    }
    Ok(())
}

/// 新文件尚不存在时检查最近的已存在上级；目录链接和文件链接都按真实位置判断。
fn ensure_inside(root: &std::path::Path, path: &std::path::Path) -> Result<(), String> {
    let canonical_root = root.canonicalize().map_err(|e| read_msg(root, e))?;
    let mut existing = path;
    loop {
        match fs::symlink_metadata(existing) {
            Ok(_) => {
                let resolved = existing.canonicalize().map_err(|e| read_msg(existing, e))?;
                return if resolved.starts_with(&canonical_root) {
                    Ok(())
                } else {
                    Err("目标位置不在收藏库里".into())
                };
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                existing = existing.parent().ok_or("目标位置不在收藏库里")?;
            }
            Err(e) => return Err(read_msg(existing, e)),
        }
    }
}

/// 把写好的临时文件改名成正式文件；目标已存在时报错，不覆盖。
fn publish_new_file(tmp: &std::path::Path, target: &std::path::Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};
        let from: Vec<_> = tmp.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<_> = target.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe {
            MoveFileExW(
                PCWSTR(from.as_ptr()),
                PCWSTR(to.as_ptr()),
                MOVE_FILE_FLAGS(0),
            )
        }
        .map_err(|e| std::io::Error::from_raw_os_error(e.code().0 & 0xffff))
    }
    #[cfg(target_os = "macos")]
    {
        use rustix::fs::{renameat_with, RenameFlags, CWD};
        match renameat_with(CWD, tmp, CWD, target, RenameFlags::NOREPLACE) {
            Err(e) if lacks_rename_flags(e) => publish_by_reserving(tmp, target),
            result => result.map_err(Into::into),
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        fs::hard_link(tmp, target)?;
        let _ = fs::remove_file(tmp);
        Ok(())
    }
}

/// U 盘等磁盘的格式（exFAT、FAT32、部分网络盘）不支持“不覆盖地改名”和“交换”。
#[cfg(target_os = "macos")]
fn lacks_rename_flags(error: rustix::io::Errno) -> bool {
    use rustix::io::Errno;
    matches!(error, Errno::NOTSUP | Errno::OPNOTSUPP | Errno::NOSYS)
}

/// 先独占建一个空的占住名字，再把写好的内容换上去：别的程序抢先建了同名文件时报错，不覆盖。
#[cfg(any(target_os = "macos", test))]
fn publish_by_reserving(tmp: &Path, target: &Path) -> std::io::Result<()> {
    // 只改大小写时新旧名字是同一个文件夹，直接改名。
    if matches!((tmp.canonicalize(), target.canonicalize()), (Ok(a), Ok(b)) if a == b) {
        return fs::rename(tmp, target);
    }
    if fs::symlink_metadata(tmp)?.is_dir() {
        fs::create_dir(target)?;
        return fs::rename(tmp, target).inspect_err(|_| {
            let _ = fs::remove_dir(target);
        });
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)?;
    if fs::metadata(target)?.len() != 0 {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    fs::rename(tmp, target).inspect_err(|_| {
        if fs::metadata(target).is_ok_and(|meta| meta.len() == 0) {
            let _ = fs::remove_file(target);
        }
    })
}

/// 写好并落盘的文件换掉旧的一份，中途断电也不会留下半个文件。
pub(crate) fn write_durable(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = target.parent().ok_or("保存位置无效")?;
    fs::create_dir_all(dir).map_err(|e| io_msg(dir, e))?;
    let tmp = pending_file(dir, bytes)?;
    fs::rename(&tmp, target).map_err(|e| io_msg(target, e))
}

fn pending_file(dir: &std::path::Path, bytes: &[u8]) -> Result<tempfile::TempPath, String> {
    use std::io::Write;
    let mut file = tempfile::Builder::new()
        .prefix(".pending-")
        .suffix(".tmp")
        .tempfile_in(dir)
        .map_err(|e| io_msg(dir, e))?;
    file.write_all(bytes).map_err(|e| io_msg(dir, e))?;
    // 改名之前先落盘，否则断电后可能只剩一个空文件。个别网络盘不支持，不影响保存。
    let _ = file.as_file().sync_all();
    // 临时文件默认只有本人可读，发布成笔记和附件后按普通文件的权限。
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(file.path(), fs::Permissions::from_mode(0o644));
    }
    Ok(file.into_temp_path())
}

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

fn publish_numbered(
    root: &std::path::Path,
    dir: &std::path::Path,
    tmp: &std::path::Path,
    name: impl Fn(u32) -> String,
) -> Result<String, String> {
    for n in 1.. {
        let file = name(n);
        let target = dir.join(&file);
        ensure_inside(root, &target)?;
        match publish_new_file(tmp, &target) {
            Ok(()) => return Ok(file),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(io_msg(&target, e)),
        }
    }
    unreachable!()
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

#[cfg(all(test, target_os = "macos"))]
#[test]
fn saving_keeps_creation_date_finder_tags_and_permissions() {
    use std::os::{darwin::fs::FileTimesExt, unix::fs::PermissionsExt};
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    let created = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
    let tag = "com.apple.metadata:_kMDItemUserTags";
    fs::create_dir(root.join("设计")).unwrap();
    let note = root.join("甲.md");
    fs::write(&note, "旧").unwrap();
    fs::set_permissions(&note, fs::Permissions::from_mode(0o640)).unwrap();
    rustix::fs::setxattr(&note, tag, b"tag", rustix::fs::XattrFlags::empty()).unwrap();
    let file = fs::OpenOptions::new().write(true).open(&note).unwrap();
    file.set_times(fs::FileTimes::new().set_created(created))
        .unwrap();
    drop(file);
    let check = |path: &str| {
        let path = root.join(path);
        let meta = fs::metadata(&path).unwrap();
        assert_eq!(meta.created().unwrap(), created);
        assert!(meta.modified().unwrap().elapsed().unwrap().as_secs() < 60);
        assert_eq!(meta.permissions().mode() & 0o777, 0o640);
        let mut value = [0u8; 16];
        let len = rustix::fs::getxattr(&path, tag, &mut value[..]).unwrap();
        assert_eq!(&value[..len], b"tag");
    };
    save_note_at(root, "甲.md", "其他", "甲", "新", "旧").unwrap();
    check("甲.md");
    save_note_at(root, "甲.md", "设计", "乙", "再改", "新").unwrap();
    check("设计/乙.md");
}

#[cfg(not(target_os = "macos"))]
fn keep_file_metadata(_from: &Path, _to: &Path) {}

fn numbered_filename(name: &str, n: u32) -> String {
    if n == 1 {
        return name.to_string();
    }
    match name.rsplit_once('.') {
        Some((stem, ext)) => format!("{stem}-{n}.{ext}"),
        None => format!("{name}-{n}"),
    }
}

#[cfg(test)]
#[test]
fn publishing_new_file_preserves_existing_destination() {
    let dir = std::env::temp_dir().join(format!("contenttomd-publish-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let tmp = dir.join("pending");
    let target = dir.join("existing");
    fs::write(&tmp, "new").unwrap();
    fs::write(&target, "existing").unwrap();
    let result = publish_new_file(&tmp, &target);
    let existing = fs::read_to_string(&target).unwrap();
    let pending = fs::read_to_string(&tmp).ok();
    fs::remove_dir_all(&dir).unwrap();
    assert_eq!(existing, "existing");
    assert_eq!(pending.as_deref(), Some("new"));
    assert_eq!(
        result.unwrap_err().kind(),
        std::io::ErrorKind::AlreadyExists
    );
}

/// 先写临时文件再改名（方案第 10.5 节）。返回相对收藏库的路径
#[tauri::command]
fn write_note(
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

/// 写入一张图片：收藏库/附件/年-月/文件名（方案第 10.2、10.4 节）。重名时在扩展名前加 -2、-3……绝不覆盖；
/// 先写临时文件再改名。返回相对收藏库的路径，比如 附件/2026-10/2026-10-20-标题-1.png
fn save_attachment(vault: &str, month: &str, name: &str, bytes: &[u8]) -> Result<String, String> {
    check_segment(month)?;
    check_segment(name)?;
    let vault = PathBuf::from(vault);
    if !vault.is_dir() {
        return Err(format!(
            "收藏库文件夹“{}”找不到了，请重新选择",
            vault.display()
        ));
    }
    let dir = vault.join("附件").join(month);
    ensure_inside(&vault, &dir)?;
    fs::create_dir_all(&dir).map_err(|e| io_msg(&dir, e))?;
    let tmp = pending_file(&dir, bytes)?;
    let file = publish_numbered(&vault, &dir, &tmp, |n| numbered_filename(name, n))?;
    Ok(format!("附件/{month}/{file}"))
}

fn attachment_upload_id(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn cleanup_attachment_parts_at(root: &std::path::Path) -> Result<(), String> {
    let attachments = root.join("附件");
    let metadata = match fs::symlink_metadata(&attachments) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(read_msg(&attachments, e)),
        Ok(metadata) => metadata,
    };
    if !metadata.file_type().is_dir() {
        return Ok(());
    }
    ensure_inside(root, &attachments)?;
    let months = fs::read_dir(&attachments).map_err(|e| read_msg(&attachments, e))?;
    for month in months.flatten() {
        let name = month.file_name();
        let Some((year, number)) = name.to_str().and_then(|name| name.split_once('-')) else {
            continue;
        };
        if year.len() != 4
            || !year.bytes().all(|b| b.is_ascii_digit())
            || number.len() != 2
            || !number.parse::<u8>().is_ok_and(|n| (1..=12).contains(&n))
            || !month.file_type().is_ok_and(|kind| kind.is_dir())
            || ensure_inside(root, &month.path()).is_err()
        {
            continue;
        }
        let Ok(entries) = fs::read_dir(month.path()) else {
            continue;
        };
        for entry in entries.flatten() {
            if entry
                .file_name()
                .to_str()
                .and_then(|name| name.strip_prefix('.')?.strip_suffix(".part"))
                .is_some_and(attachment_upload_id)
                && entry.file_type().is_ok_and(|kind| kind.is_file())
            {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn cleanup_attachment_parts(root: String) -> Result<(), String> {
    cleanup_attachment_parts_at(std::path::Path::new(&root))
}

#[test]
fn startup_cleanup_removes_only_generated_attachment_parts() {
    let vault = tempfile::tempdir().unwrap();
    let month = vault.path().join("附件/2026-11");
    fs::create_dir_all(&month).unwrap();
    let stale = month.join(".0123456789abcdef0123456789abcdef.part");
    let user_file = month.join(".notes.part");
    let attachment = month.join("完整.mp4");
    for path in [&stale, &user_file, &attachment] {
        fs::write(path, b"keep").unwrap();
    }
    cleanup_attachment_parts_at(vault.path()).unwrap();
    assert!(!stale.exists());
    assert!(user_file.exists());
    assert!(attachment.exists());
}

/// 大附件逐块写入同一临时文件，最后一块才发布。
fn write_attachment_chunk(
    vault: &str,
    month: &str,
    name: &str,
    upload: &str,
    offset: u64,
    last: bool,
    bytes: &[u8],
) -> Result<String, String> {
    use std::io::Write;
    check_segment(month)?;
    check_segment(name)?;
    if !attachment_upload_id(upload) {
        return Err("附件上传编号无效".into());
    }
    let root = PathBuf::from(vault);
    if !root.is_dir() {
        return Err("收藏库文件夹找不到了".into());
    }
    let dir = root.join("附件").join(month);
    ensure_inside(&root, &dir)?;
    fs::create_dir_all(&dir).map_err(|e| io_msg(&dir, e))?;
    let tmp = dir.join(format!(".{upload}.part"));
    ensure_inside(&root, &tmp)?;
    let mut file = fs::OpenOptions::new()
        .append(true)
        .create_new(offset == 0)
        .open(&tmp)
        .map_err(|e| io_msg(&tmp, e))?;
    if file.metadata().map_err(|e| io_msg(&tmp, e))?.len() != offset {
        return Err("附件分块顺序不正确".into());
    }
    if let Err(e) = file.write_all(bytes) {
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err(io_msg(&tmp, e));
    }
    if last {
        let _ = file.sync_all();
    }
    drop(file);
    if !last {
        return Ok(String::new());
    }
    let result = publish_numbered(&root, &dir, &tmp, |n| numbered_filename(name, n));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    let filename = result?;
    Ok(format!("附件/{month}/{filename}"))
}

/// 图片内容直接放在请求体里（不转成 JSON 数组，几 MB 的图也快），其余参数放在请求头里，经过 encodeURIComponent
#[tauri::command]
fn write_attachment(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("图片数据格式不对".into());
    };
    let header = |k: &str| -> Result<String, String> {
        let v = request
            .headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .ok_or(format!("缺少参数 {k}"))?;
        percent_decode(v)
    };
    if request.headers().contains_key("upload") {
        return write_attachment_chunk(
            &header("vault")?,
            &header("month")?,
            &header("name")?,
            &header("upload")?,
            header("offset")?.parse().map_err(|_| "附件偏移无效")?,
            header("last")? == "1",
            bytes,
        );
    }
    save_attachment(
        &header("vault")?,
        &header("month")?,
        &header("name")?,
        bytes,
    )
}

/// 保存笔记失败时，删掉刚写进去的图片，不在收藏库里留下没人引用的文件。只能删“附件”文件夹里的
#[tauri::command]
fn remove_attachment(vault: String, rel_path: String) -> Result<(), String> {
    let rel = std::path::Path::new(&rel_path);
    if !rel.starts_with("附件")
        || rel
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("只能删除附件文件夹里的图片".into());
    }
    let path = inside_root(std::path::Path::new(&vault), &rel_path)?;
    fs::remove_file(&path).map_err(|e| io_msg(&path, e))
}

fn percent_decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let h = std::str::from_utf8(&b[i + 1..i + 3]).map_err(|_| "参数编码不对")?;
            out.push(u8::from_str_radix(h, 16).map_err(|_| "参数编码不对")?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "参数编码不对".into())
}

fn io_msg(path: &std::path::Path, e: std::io::Error) -> String {
    use std::io::ErrorKind::*;
    let why = match e.kind() {
        PermissionDenied => "没有权限".to_string(),
        StorageFull => "磁盘空间不足".to_string(),
        _ if e.raw_os_error() == Some(32) => "文件正在被其他程序使用，请关闭后重试".to_string(),
        _ => return format!("无法写入“{}”\n{e}", path.display()),
    };
    format!("无法写入“{}”：{why}", path.display())
}

/// 补一句必须让用户看到的话。界面只显示第一行，所以接在第一行后面，不能直接加在末尾。
fn add_notice(message: &str, notice: &str) -> String {
    let (first, detail) = message.split_once('\n').unwrap_or((message, ""));
    let first = first.trim_end_matches('。');
    let gap = if detail.is_empty() { "" } else { "\n" };
    format!("{first}。{notice}{gap}{detail}")
}

/// 第一行给用户看，第二行起是系统给的原因，由界面放进“复制错误信息”。
fn read_msg(path: &std::path::Path, e: std::io::Error) -> String {
    format!(
        "无法读取文件，请检查文件是否已移动或被占用。\n{}：{e}",
        path.display()
    )
}

/// 软件自己的文件（设置、密钥、整理指令、引导记录）读写失败，多半发生在启动时，那时只能靠这句话知道怎么办。
/// action 是“读取”或“写入”；第二行起是系统给的原因。
fn app_file_msg(action: &str, what: &str, path: &Path, e: std::io::Error) -> String {
    use std::io::ErrorKind::*;
    let why = match e.kind() {
        PermissionDenied => format!("没有权限{action}{what}，请修改权限后重试。"),
        StorageFull => format!("磁盘空间不足，无法{action}{what}，请清理后重试。"),
        _ if e.raw_os_error() == Some(32) => format!("{what}正被其他程序占用，请关闭后重试。"),
        _ => format!("无法{action}{what}，请重试。"),
    };
    format!("{why}\n{}：{e}", path.display())
}

/// 复用笔记属性解析规则，普通笔记到结束标记就停止，不加载后面的正文。
fn read_tag_header(mut reader: impl std::io::BufRead) -> std::io::Result<String> {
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
fn list_vault_tags(vault: String) -> Vec<String> {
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
fn is_note_path(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        && !path
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with('.'))
}

/// 一个领域文件夹里各层的文件夹和笔记；读不了的文件夹单独列出。
#[derive(Default)]
struct DomainTree {
    folders: Vec<PathBuf>,
    notes: Vec<PathBuf>,
    unreadable: Vec<(PathBuf, std::io::Error)>,
}

/// 用户在领域里自建的子文件夹也算。跳过隐藏文件夹、「附件」和子文件夹的链接（链接可能绕回上层）。
fn domain_tree(domain: &Path) -> DomainTree {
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
fn relative_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// 收藏库页的一条笔记。path 相对存放文件夹（领域/文件名.md，领域里可以有子文件夹），cover 相对存放文件夹（附件/年-月/图.png）
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteEntry {
    path: String,
    version: String,
    title: String,
    /// 本软件写的笔记，标题跟着文件名走（见前端 noteTitle）
    app_note: bool,
    domain: String,
    created: String,
    collected_at: String,
    tags: Vec<String>,
    keywords: Vec<String>,
    collection_thought: String,
    author: String,
    platform: String,
    source: String,
    kind: String,
    mode: String,
    // 只返回附件路径，普通浏览不读原文。
    transcript: String,
    cover: String,
    body: String,
}

#[derive(serde::Serialize)]
struct NoteList {
    notes: Vec<NoteEntry>,
    /// 增量刷新按本次遍历顺序组装，数字指向上次的笔记，空位按顺序取本次新读的笔记。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    order: Vec<Option<usize>>,
    /// 读不出来的文件（相对路径），收藏库页底部提示“有 N 个文件无法读取”
    failed: Vec<String>,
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
struct CollectionFact {
    domain: String,
    created: String,
    kind: String,
}
#[derive(serde::Serialize)]
struct CollectionFacts {
    notes: Vec<CollectionFact>,
    failed: usize,
}

// 和列表走同一套目录边界、解析和失败处理。逐篇释放正文，设置页只接收三个统计字段。
#[tauri::command(async)]
fn collection_facts(root: String) -> Result<CollectionFacts, String> {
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
fn library_version(file: &fs::File) -> Option<String> {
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
fn library_version(_file: &fs::File) -> Option<String> {
    None
}

/// 领域按最外层文件夹算，用户在 Obsidian 里挪过文件也对得上
#[tauri::command(async)]
fn list_notes(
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

/// 封面图只能从存放文件夹的“附件”里读，路径里不能有“..”
fn attachment_path(root: &str, rel_path: &str) -> Result<PathBuf, String> {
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
fn original_versions(root: String, paths: Vec<String>) -> Vec<Option<String>> {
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

fn cover_bytes(root: &str, rel_path: &str) -> Result<Vec<u8>, String> {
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
fn read_cover(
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

fn inferred_wiki_cover(content: &str) -> String {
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

// ---------------- 笔记查看和编辑（F22） ----------------

/// 打开一条笔记：属性拆开给界面，`extra` 是属性里别的程序加的行（Obsidian 的 aliases 等），保存时原样带回去
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteFile {
    title: String,
    domain: String,
    stem: String,
    kind: String,
    mode: String,
    tags: Vec<String>,
    keywords: Vec<String>,
    collection_thought: String,
    source: String,
    platform: String,
    author: String,
    created: String,
    collected_at: String,
    cover: String,
    transcript: String,
    video: String,
    audio: String,
    media_size: Option<u64>,
    media_range: Option<serde_json::Value>,
    extra: String,
    property_issues: Vec<String>,
    content: String,
    original_text: String,
    file_id: Option<String>,
    assets_revision: Option<String>,
    modified_at: Option<u64>,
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
}

const KNOWN_KEYS: [&str; 19] = [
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
fn split_frontmatter(text: &str) -> Option<&str> {
    note_parts(text).map(|(attributes, _)| attributes)
}

fn note_parts(text: &str) -> Option<(&str, &str)> {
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

/// 相对存放文件夹的路径必须落在存放文件夹里面（不能有“..”、不能是绝对路径）
fn inside_root(root: &std::path::Path, rel: &str) -> Result<PathBuf, String> {
    let r = std::path::Path::new(rel);
    if rel.is_empty()
        || r.is_absolute()
        || r.components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err("笔记的位置不合法".into());
    }
    let path = root.join(r);
    ensure_inside(root, &path)?;
    Ok(path)
}

fn read_note_at(root: &std::path::Path, rel: &str) -> Result<NoteFile, String> {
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
fn parse_note_snapshot(rel: &str, text: String) -> Result<NoteFile, String> {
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
        extra,
        property_issues,
        content,
        original_text: text,
        file_id: None,
        assets_revision: None,
        modified_at: None,
    })
}

fn validate_note_output(text: &str) -> Result<(), String> {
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
fn read_note(root: String, rel_path: String) -> Result<NoteFile, String> {
    read_note_at(&PathBuf::from(root), &rel_path)
}

fn read_note_revision(path: &std::path::Path) -> Result<String, String> {
    fs::read_to_string(path).map_err(|e| note_io_error(path, e))
}

fn note_io_error(path: &std::path::Path, error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::NotFound && path.parent().is_some() {
        "找不到这条笔记了，可能已经被移走或删除".into()
    } else {
        read_msg(path, error)
    }
}

#[cfg(windows)]
fn note_file_id(file: &fs::File) -> Option<String> {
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
fn note_file_id(file: &fs::File) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata().ok()?;
    Some(format!("{:x}:{:x}", meta.dev(), meta.ino()))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn note_file_id(_file: &fs::File) -> Option<String> {
    None
}

#[tauri::command]
fn find_moved_note(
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

fn check_note_unchanged(path: &std::path::Path, expected: &str) -> Result<(), String> {
    let current = read_note_revision(path)?;
    if current != expected {
        return Err("这条笔记已被其他程序修改，未覆盖文件".into());
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(untagged)]
enum NoteSaveResult {
    Saved(String),
    BothKept { path: String, notice: String },
}

/// 同路径保存时保留 Windows 实际替换掉的那一份，覆盖最后一次比较与替换之间的变化。
#[cfg(windows)]
fn replace_note_file(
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
fn replace_after_backup(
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
fn replace_note_file(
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
fn replace_note_file(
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
fn save_note_at(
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
fn clean_attachments_at(root: &Path, candidates: Vec<String>, drafts: &[String]) -> Vec<String> {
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
fn clean_replaced_attachments() {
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
fn save_note(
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

fn check_file_identity(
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

/// 笔记里引用的收藏库内图片（相对存放文件夹，如 附件/2026-10/a.png）：认标准图片写法和属性里的 cover，
/// 写法里的 ../ 去掉；网址和别处的图不算
fn attachment_refs(text: &str) -> Vec<String> {
    let body = note_parts(text).map_or(text, |(_, body)| body);
    // 属性里的示例链接（比如收藏时的想法）不能作为删除附件的依据。
    attachment_links(text, body)
}

fn attachment_links(text: &str, markdown: &str) -> Vec<String> {
    use pulldown_cmark::{Event, Parser, Tag};
    let mut out: Vec<String> = Vec::new();
    let mut add = |raw: &str| {
        let decoded = percent_decode(raw).unwrap_or_else(|_| raw.to_string());
        let p = decoded.trim().trim_matches(['<', '>', '"']);
        let p = p.trim_start_matches("../").trim_start_matches("./");
        if p.starts_with("附件/")
            && !p.split('/').any(|part| part == "..")
            && !out.iter().any(|x| x == p)
        {
            out.push(p.to_string());
        }
    };
    for event in Parser::new(markdown) {
        match event {
            Event::Start(Tag::Image { dest_url, .. } | Tag::Link { dest_url, .. }) => {
                add(&dest_url)
            }
            Event::Html(html) | Event::InlineHtml(html) => {
                // 裁剪原图的链接写在 ContentToMd 自己的注释里。
                if let Some((_, original)) = html.split_once("<!-- contenttomd-crop ") {
                    if let Some((_, link)) = original.split_once("[原图](<") {
                        if let Some((path, _)) = link.split_once(">)") {
                            add(path);
                        }
                    }
                }
                for token in html5gum::Tokenizer::new(html.as_ref()).flatten() {
                    if let html5gum::Token::StartTag(tag) = token {
                        for attr in [b"src".as_slice(), b"href".as_slice(), b"poster".as_slice()] {
                            if let Some(link) = tag
                                .attributes
                                .get(attr)
                                .and_then(|raw| std::str::from_utf8(raw).ok())
                            {
                                add(link);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if split_frontmatter(text).is_some() {
        if let Ok(parsed) = gray_matter::Matter::<gray_matter::engine::YAML>::new()
            .parse::<serde_json::Value>(text.trim_start_matches('\u{feff}'))
        {
            if let Some(props) = parsed.data {
                for key in ["cover", "video", "transcript", "contenttomd_audio"] {
                    if let Some(link) = props.get(key).and_then(serde_json::Value::as_str) {
                        add(link);
                    }
                }
            }
        }
    }
    out
}

/// 遍历收藏库里指定扩展名的文件（跳过隐藏项和顶层「附件」目录）。
fn all_vault_paths(root: &std::path::Path, extensions: &[&str]) -> Result<Vec<String>, String> {
    let mut v = Vec::new();
    let mut directories = vec![root.to_path_buf()];
    let mut visited = std::collections::HashSet::new();
    while let Some(dir) = directories.pop() {
        let real = dir.canonicalize().map_err(|e| read_msg(&dir, e))?;
        if !visited.insert(real) {
            continue;
        }
        for file in fs::read_dir(&dir).map_err(|e| read_msg(&dir, e))? {
            let file = file.map_err(|e| read_msg(&dir, e))?;
            let path = file.path();
            let name = file.file_name();
            if name.to_string_lossy().starts_with('.') || (dir == root && name == "附件") {
                continue;
            }
            // 失效的链接里没有内容可查；指向库外的仍然报错，不能当作里面没有引用附件。
            if matches!(path.try_exists(), Ok(false)) {
                continue;
            }
            ensure_inside(root, &path)?;
            let meta = fs::metadata(&path).map_err(|e| read_msg(&path, e))?;
            if meta.is_dir() {
                directories.push(path);
            } else if meta.is_file()
                && path.extension().is_some_and(|x| {
                    extensions
                        .iter()
                        .any(|expected| x.eq_ignore_ascii_case(expected))
                })
            {
                let rel = path.strip_prefix(root).map_err(|_| "笔记的位置不合法")?;
                v.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    Ok(v)
}

/// 清理附件时也检查未显示在收藏库列表里的笔记。
fn all_note_paths(root: &std::path::Path) -> Result<Vec<String>, String> {
    all_vault_paths(root, &["md"])
}

/// 一批笔记和白板引用到的附件。先整理成清单再逐张查，笔记和图片再多也只解析一遍。
/// 不分英文大小写：完整路径，或 Obsidian 只写文件名的引用。
#[derive(Default)]
struct ReferenceIndex {
    paths: std::collections::HashSet<String>,
    names: std::collections::HashSet<String>,
}

impl ReferenceIndex {
    fn read<'a>(root: &Path, files: impl IntoIterator<Item = &'a String>) -> Result<Self, String> {
        let mut index = Self::default();
        for rel in files {
            let path = inside_root(root, rel)?;
            let text = fs::read_to_string(&path).map_err(|e| read_msg(&path, e))?;
            if Path::new(rel)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("canvas"))
            {
                index.add_canvas(&text)?;
            } else {
                index.add_note(&text);
            }
        }
        Ok(index)
    }

    fn add_note(&mut self, text: &str) {
        // 保护其他笔记用到的文件时，连同属性区中的链接一起检查。
        for reference in attachment_links(text, text) {
            self.paths.extend(
                reference_readings(&reference)
                    .iter()
                    .map(|reading| reading.to_ascii_lowercase()),
            );
        }
        // Obsidian 可用不带完整路径的文件名嵌入附件；同名时保留所有候选。
        for tail in text.split("[[").skip(1) {
            let Some((target, _)) = tail.split_once("]]") else {
                continue;
            };
            let target = target.split('|').next().unwrap_or_default();
            self.names
                .extend(reference_readings(target).iter().filter_map(|reading| {
                    reading
                        .rsplit(['/', '\\'])
                        .next()
                        .map(str::to_ascii_lowercase)
                }));
        }
    }

    fn add_canvas_file(&mut self, raw: &str) {
        for reading in reference_readings(raw) {
            let normalized = reading.replace('\\', "/");
            let mut normalized = normalized.as_str();
            while let Some(rest) = normalized
                .strip_prefix("../")
                .or_else(|| normalized.strip_prefix("./"))
                .or_else(|| normalized.strip_prefix('/'))
            {
                normalized = rest;
            }
            if !normalized.contains('/') {
                self.names.insert(normalized.to_ascii_lowercase());
            }
            self.paths.insert(normalized.to_ascii_lowercase());
        }
    }

    fn add_canvas(&mut self, text: &str) -> Result<(), String> {
        let damaged = || "白板文件格式损坏".to_string();
        let parsed: serde_json::Value =
            serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| damaged())?;
        let Some(nodes) = parsed.as_object().ok_or_else(damaged)?.get("nodes") else {
            return Ok(());
        };
        for node in nodes.as_array().ok_or_else(damaged)? {
            let node = node.as_object().ok_or_else(damaged)?;
            for key in ["file", "background", "text"] {
                match node.get(key) {
                    None | Some(serde_json::Value::Null) => {}
                    Some(serde_json::Value::String(value)) if key == "text" => self.add_note(value),
                    Some(serde_json::Value::String(value)) => self.add_canvas_file(value),
                    Some(_) => return Err(damaged()),
                }
            }
        }
        Ok(())
    }

    fn uses(&self, path: &str) -> bool {
        let path = path.to_ascii_lowercase();
        let name = path.rsplit('/').next().unwrap_or(&path);
        self.names.contains(name) || self.paths.contains(&path)
    }
}

/// 引用里的 # 可能是跳到某一节，也可能是文件名的一部分（C# 入门）；% 同理可能是编码。
/// 各种读法都算，有一种对得上就当作在用，宁可少清理。
fn reference_readings(raw: &str) -> Vec<String> {
    let mut out = vec![raw.trim().to_string()];
    out.extend(
        raw.match_indices('#')
            .map(|(at, _)| raw[..at].trim().to_string()),
    );
    let decoded: Vec<_> = out.iter().filter_map(|s| percent_decode(s).ok()).collect();
    out.extend(decoded);
    out
}

/// 删除这条笔记时该一起删的图片：它引用的、文件还在、别的笔记都没用到的
#[cfg(test)]
fn unused_attachments(root: &std::path::Path, rel: &str) -> Result<Vec<String>, String> {
    let path = inside_root(root, rel)?;
    let text = fs::read_to_string(&path).map_err(|e| read_msg(&path, e))?;
    unreferenced_attachments(root, &text, rel)
}

fn unreferenced_attachments(
    root: &std::path::Path,
    text: &str,
    excluded_note: &str,
) -> Result<Vec<String>, String> {
    unreferenced_paths(root, attachment_refs(text), excluded_note)
}

fn unreferenced_paths(
    root: &Path,
    candidates: Vec<String>,
    excluded_note: &str,
) -> Result<Vec<String>, String> {
    if candidates.is_empty() || !can_scan_attachment_scope(root) {
        return Ok(Vec::new());
    }
    let paths = all_vault_paths(root, &["md", "canvas"])?;
    let others = ReferenceIndex::read(root, paths.iter().filter(|p| *p != excluded_note))?;
    Ok(candidates
        .into_iter()
        .filter(|a| inside_root(root, a).is_ok_and(|p| p.is_file()))
        .filter(|a| !others.uses(a))
        .collect())
}

fn can_scan_attachment_scope(root: &std::path::Path) -> bool {
    // 收藏库只是 Obsidian 仓库中的子文件夹时，其他笔记也可能引用这些附件。
    root.ancestors()
        .skip(1)
        .filter(|dir| !dir.as_os_str().is_empty())
        .all(|dir| {
            fs::metadata(dir.join(".obsidian"))
                .is_err_and(|err| err.kind() == std::io::ErrorKind::NotFound)
        })
}

/// 删除笔记：笔记和只被它用的图片放进 Windows 回收站（方案 US10），返回一起放进去的图片（相对存放文件夹），撤销时要用
fn delete_note_at(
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
fn delete_note(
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
struct RecycleBatch(Option<std::collections::HashSet<std::ffi::OsString>>);

#[cfg(not(target_os = "macos"))]
impl RecycleBatch {
    fn start() -> Self {
        Self(recycle_ids())
    }

    fn move_item(&mut self, path: &Path) -> Result<(), String> {
        trash::delete(path).map_err(|e| {
            let code = match &e {
                trash::Error::Os { code, .. } => Some(*code),
                _ => None,
            };
            let why = recycle_text(code, find_file_in_use(path), path.is_dir());
            format!("{why}\n无法放进回收站：{e}")
        })
    }

    fn finish(self, root: &Path, relative: &str, images: &[String]) -> Option<Vec<String>> {
        deleted_recycle_ids(root, relative, images, self.0)
    }
}

#[cfg(target_os = "macos")]
struct RecycleBatch(Vec<Option<recycle_macos::TrashedItem>>);

#[cfg(target_os = "macos")]
impl RecycleBatch {
    fn start() -> Self {
        Self(Vec::new())
    }

    fn move_item(&mut self, path: &Path) -> Result<(), String> {
        let item = recycle_macos::move_item(path).map_err(|e| format!("无法移入废纸篓：{e}"))?;
        self.0.push(item);
        Ok(())
    }

    fn finish(self, _root: &Path, _relative: &str, _images: &[String]) -> Option<Vec<String>> {
        recycle_macos::remember(self.0)
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DeletedNote {
    images: Vec<String>,
    recycle_ids: Option<Vec<String>>,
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
fn restore_note_at(root: &std::path::Path, rel: &str, images: &[String]) -> Result<(), String> {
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
fn restore_note(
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
fn restore_note(
    root: String,
    rel_path: String,
    images: Vec<String>,
    recycle_ids: Vec<String>,
) -> Result<(), String> {
    let paths: Vec<_> = std::iter::once(rel_path).chain(images).collect();
    recycle_macos::restore(Path::new(&root), &paths, &recycle_ids)
}

#[derive(serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct DomainContents {
    notes: usize,
    other_files: usize,
    revision: String,
}

/// 统计整棵目录。确认删除时比较同一个目录及其条目，避免删除后来移入的文件。
fn domain_contents(root: &std::path::Path, domain: &str) -> Result<DomainContents, String> {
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
fn count_domain_notes(root: String, domain: String) -> Result<DomainContents, String> {
    domain_contents(&PathBuf::from(root), &domain)
}

/// 删除领域时一起放进回收站的图片：这个领域里的笔记用到的、别的领域的笔记都没用到的
fn images_only_in_domain(root: &std::path::Path, domain: &str) -> Vec<String> {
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
struct DeletedDomain {
    notes: usize,
    images: Vec<String>,
    existed: bool,
    recycle_ids: Option<Vec<String>>,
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
fn domain_rename_error(from: &Path, to: &Path, e: std::io::Error) -> String {
    if e.kind() != std::io::ErrorKind::PermissionDenied && !in_use(&e) {
        return io_msg(to, e);
    }
    blocked_msg(from)
}

/// 改名、删除被系统拒绝时，说清是哪个文件挡住了；查不出来时，两种可能都说。
#[cfg(windows)]
fn blocked_msg(path: &Path) -> String {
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
fn recycle_text(code: Option<i32>, in_use: Option<String>, is_dir: bool) -> String {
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

#[cfg(not(windows))]
fn domain_rename_error(_from: &Path, to: &Path, e: std::io::Error) -> String {
    io_msg(to, e)
}

#[cfg(windows)]
fn in_use(e: &std::io::Error) -> bool {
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

fn rename_domain_at(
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
fn put_back_domain_note(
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

fn replace_domain_note(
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
fn restore_renamed_notes_at(root: &Path) -> usize {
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
fn restore_renamed_notes(root: String) -> usize {
    restore_renamed_notes_at(Path::new(&root))
}

#[test]
fn interrupted_domain_rename_is_put_back_without_overwriting() {
    let vault = tempfile::tempdir().unwrap();
    let dir = vault.path().join("新领域");
    let stage = |id: &str, name: &str, text: &str| {
        let staging = dir.join(format!(".domain-note-{id}"));
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join(name), text).unwrap();
        staging
    };
    let lost = stage("a", "丢失.md", "---\ndomain: 旧\n---\n原文");
    let old = stage("b", "原笔记.md", "---\ntitle: 旧版:备份\n---\n旧版原文");
    let done = stage("c", "已写好.md", "---\ndomain: 旧\n---\n甲");
    fs::write(dir.join("已写好.md"), "---\ndomain: \"新领域\"\n---\n甲").unwrap();
    let conflict = stage("d", "冲突.md", "另一份");
    fs::write(dir.join("冲突.md"), "现在的").unwrap();
    assert_eq!(restore_renamed_notes_at(vault.path()), 2);
    let read = |name: &str| fs::read_to_string(dir.join(name)).unwrap();
    assert!(read("丢失.md").ends_with("原文"));
    assert!(read("旧版备份.md").ends_with("旧版原文"));
    assert_eq!(read("冲突.md"), "现在的");
    assert_eq!(
        fs::read_to_string(conflict.join("冲突.md")).unwrap(),
        "另一份"
    );
    assert!(!lost.exists() && !old.exists() && !done.exists());
    assert_eq!(restore_renamed_notes_at(vault.path()), 0);
}

/// 选文件夹时先试一次新建、修改和删除，避免整理完、花了钱才发现存不了。
fn try_collection_folder(root: &Path) -> Result<(), String> {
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
fn check_collection_folder(root: String) -> bool {
    try_collection_folder(Path::new(&root)).is_ok()
}

#[test]
fn notes_can_be_saved_where_exclusive_rename_is_unsupported() {
    let dir = tempfile::tempdir().unwrap();
    let path = |name: &str| dir.path().join(name);
    fs::write(path("新"), "新").unwrap();
    fs::write(path("已有"), "已有").unwrap();
    let taken = publish_by_reserving(&path("新"), &path("已有")).unwrap_err();
    assert_eq!(taken.kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read_to_string(path("已有")).unwrap(), "已有");
    publish_by_reserving(&path("新"), &path("目标")).unwrap();
    assert_eq!(fs::read_to_string(path("目标")).unwrap(), "新");
    assert!(!path("新").exists());

    fs::create_dir(path("旧领域")).unwrap();
    fs::write(path("旧领域/a.md"), "a").unwrap();
    publish_by_reserving(&path("旧领域"), &path("新领域")).unwrap();
    assert!(path("新领域/a.md").is_file() && !path("旧领域").exists());

    fs::write(path("改后"), "改后").unwrap();
    let changed =
        replace_after_backup(&path("目标"), &path("改后"), &path("备份"), "别的").unwrap_err();
    assert!(changed.contains("已被其他程序修改"));
    assert_eq!(fs::read_to_string(path("目标")).unwrap(), "新");
    replace_after_backup(&path("目标"), &path("改后"), &path("备份"), "新").unwrap();
    assert_eq!(fs::read_to_string(path("目标")).unwrap(), "改后");
    assert_eq!(fs::read_to_string(path("备份")).unwrap(), "新");
}

#[test]
fn collection_folder_check_leaves_nothing_behind() {
    let dir = tempfile::tempdir().unwrap();
    assert!(try_collection_folder(dir.path()).is_ok());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    assert!(try_collection_folder(&dir.path().join("不存在")).is_err());
}

/// 领域里还有子文件夹时：笔记归到最外层的领域，没换领域就留在原处。
#[cfg(test)]
fn nested_vault() -> tempfile::TempDir {
    let vault = tempfile::tempdir().unwrap();
    let write = |rel: &str, text: &str| {
        let path = vault.path().join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    write("工作/周报.md", "---\ntags: [周报]\n---\n甲");
    write(
        "工作/项目A/会议.md",
        "---\ndomain: 工作\ntags: [会议]\n---\n乙",
    );
    write("工作/项目A/存档/旧会议.md", "丙");
    write("工作/附件/转写.md", "不是笔记");
    write("工作/项目A/附件/转写.md", "不是笔记");
    write("工作/.trash/删掉的.md", "不是笔记");
    vault
}

#[test]
fn notes_in_subfolders_are_listed_under_their_domain() {
    let vault = nested_vault();
    let root = vault.path().to_string_lossy().into_owned();
    let list = list_notes(root.clone(), None).unwrap();
    let mut found: Vec<_> = list
        .notes
        .iter()
        .map(|note| (note.path.as_str(), note.domain.as_str()))
        .collect();
    found.sort_unstable();
    assert_eq!(
        found,
        [
            ("工作/周报.md", "工作"),
            ("工作/项目A/会议.md", "工作"),
            ("工作/项目A/存档/旧会议.md", "工作"),
        ]
    );
    assert!(list.failed.is_empty());
    assert!(list_vault_tags(root).contains(&"会议".to_string()));
    let opened = read_note_at(vault.path(), "工作/项目A/存档/旧会议.md").unwrap();
    assert_eq!(opened.domain, "工作");
}

#[test]
fn subfolder_notes_alone_count_as_existing_notes() {
    let vault = tempfile::tempdir().unwrap();
    fs::create_dir_all(vault.path().join("工作/项目A")).unwrap();
    let has_notes = || {
        inspect_collection(vault.path().to_string_lossy().into_owned())
            .unwrap()
            .has_notes
    };
    assert!(!has_notes());
    fs::write(vault.path().join("工作/项目A/会议.md"), "乙").unwrap();
    assert!(has_notes());
}

#[cfg(unix)]
#[test]
fn an_unreadable_subfolder_is_reported_without_blocking_the_rest() {
    use std::os::unix::fs::PermissionsExt;
    let vault = nested_vault();
    let root = vault.path().to_string_lossy().into_owned();
    let locked = vault.path().join("工作/项目A/存档");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let list = list_notes(root.clone(), None);
    let info = inspect_collection(root);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    let list = list.unwrap();
    assert_eq!(
        (list.notes.len(), list.failed),
        (2, vec!["工作/项目A/存档".to_string()])
    );
    assert!(info.unwrap().has_notes);
}

#[test]
fn saving_a_subfolder_note_keeps_its_place_unless_the_domain_changes() {
    let vault = nested_vault();
    let root = vault.path();
    let old = fs::read_to_string(root.join("工作/项目A/会议.md")).unwrap();
    let save = |rel: &str, folder: &str, stem: &str, text: &str, old: &str| {
        save_note_at(root, rel, folder, stem, text, old).unwrap()
    };
    let saved = |path: &str| NoteSaveResult::Saved(path.into());
    assert_eq!(
        save("工作/项目A/会议.md", "工作/项目A", "会议", "改后", &old),
        saved("工作/项目A/会议.md")
    );
    assert_eq!(
        save("工作/项目A/会议.md", "工作/项目A", "纪要", "改名", "改后"),
        saved("工作/项目A/纪要.md")
    );
    assert!(!root.join("工作/项目A/会议.md").exists());
    fs::create_dir(root.join("生活")).unwrap();
    assert_eq!(
        save("工作/项目A/纪要.md", "生活", "纪要", "搬走", "改名"),
        saved("生活/纪要.md")
    );
    assert!(!root.join("工作/项目A/纪要.md").exists());
    // 只认笔记现在所在的子文件夹，不能借这个入口写到别的层级。
    assert!(save_note_at(root, "生活/纪要.md", "工作/项目A", "纪要", "x", "搬走").is_err());
}

#[test]
fn a_copy_stays_beside_the_subfolder_note() {
    let vault = nested_vault();
    let root = vault.path().to_string_lossy().into_owned();
    let copy = |folder: &str| write_note(root.clone(), folder.into(), "副本".into(), "x".into());
    assert_eq!(copy("工作/项目A").unwrap(), "工作/项目A/副本.md");
    // 原来的子文件夹刚被删掉时也要能存下来，但不凭空新建领域。
    fs::remove_dir_all(vault.path().join("工作/项目A")).unwrap();
    assert_eq!(copy("工作/项目A").unwrap(), "工作/项目A/副本.md");
    assert!(copy("没有/项目A").is_err());
    for bad in ["工作/../外面", "工作/附件", "工作/.隐藏", "工作//x"] {
        assert!(copy(bad).is_err(), "{bad}");
    }
}

#[test]
fn renaming_a_domain_updates_and_restores_subfolder_notes() {
    let vault = nested_vault();
    let root = vault.path();
    let warnings = rename_domain_at(root, "工作", "职场", || Ok(())).unwrap();
    assert!(warnings.is_empty(), "{warnings:?}");
    let note = fs::read_to_string(root.join("职场/项目A/会议.md")).unwrap();
    assert!(note.contains("domain: \"职场\""), "{note}");
    assert_eq!(
        fs::read_to_string(root.join("职场/项目A/附件/转写.md")).unwrap(),
        "不是笔记"
    );
    let staging = root.join("职场/项目A/.domain-note-x");
    fs::create_dir(&staging).unwrap();
    fs::write(staging.join("丢失.md"), "原文").unwrap();
    assert_eq!(restore_renamed_notes_at(root), 1);
    assert!(root.join("职场/项目A/丢失.md").exists() && !staging.exists());
}

/// 用真实的外接磁盘格式验证：CONTENTTOMD_DISK_TEST 指向挂载好的临时磁盘。
#[test]
#[ignore = "需要手动挂载 exFAT、FAT32 或 HFS+ 临时磁盘"]
fn external_disk_supports_the_whole_note_lifecycle() {
    let root = PathBuf::from(std::env::var_os("CONTENTTOMD_DISK_TEST").unwrap());
    try_collection_folder(&root).unwrap();
    let vault = root.to_string_lossy().into_owned();
    fs::create_dir(root.join("旧领域")).unwrap();
    let text = "---\ntitle: 甲\ndomain: 旧领域\n---\n正文";
    let write = || write_note(vault.clone(), "旧领域".into(), "甲".into(), text.into()).unwrap();
    assert_eq!(write(), "旧领域/甲.md");
    assert_eq!(write(), "旧领域/甲-2.md");
    save_attachment(&vault, "2026-12", "图.png", b"png").unwrap();
    save_note_at(&root, "旧领域/甲.md", "旧领域", "甲", "改后", text).unwrap();
    assert!(save_note_at(&root, "旧领域/甲.md", "旧领域", "甲", "再改", text).is_err());
    save_note_at(&root, "旧领域/甲.md", "旧领域", "乙", "改名", "改后").unwrap();
    assert!(!root.join("旧领域/甲.md").exists());
    assert!(rename_domain_at(&root, "旧领域", "新领域", || Ok(()))
        .unwrap()
        .is_empty());
    rename_domain_at(&root, "新领域", "新领域A", || Ok(())).unwrap();
    rename_domain_at(&root, "新领域A", "新领域a", || Ok(())).unwrap();
    assert!(fs::read_to_string(root.join("新领域a/乙.md"))
        .unwrap()
        .contains("新领域a"));
    let listed = list_notes(vault, None).unwrap();
    assert_eq!((listed.notes.len(), listed.failed.len()), (2, 0));
    let hidden = fs::read_dir(root.join("新领域a"))
        .unwrap()
        .flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.starts_with('.') && !name.starts_with("._")
        })
        .count();
    assert_eq!(hidden, 0);
}

#[tauri::command]
fn rename_domain(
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

#[test]
fn notice_stays_on_the_line_users_see() {
    assert_eq!(
        add_notice("无法写入“甲”\nAccess denied", "原文件备份在「乙」"),
        "无法写入“甲”。原文件备份在「乙」\nAccess denied"
    );
    assert_eq!(
        add_notice("没有权限。", "原文件备份在「乙」"),
        "没有权限。原文件备份在「乙」"
    );
}

#[test]
fn failed_rename_tells_where_the_folder_was() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir(root.join("旧领域")).unwrap();
    let error = rename_domain_at(root, "旧领域", "新领域", || {
        // 原处又出现同名文件夹，移不回去
        fs::create_dir(root.join("旧领域")).unwrap();
        fs::write(root.join("旧领域/占位.md"), "").unwrap();
        Err("设置没有保存\nos error 5".into())
    })
    .unwrap_err();
    let first = error.lines().next().unwrap();
    assert!(
        first.contains("设置没有保存。无法将文件夹移回「"),
        "{error}"
    );
}

#[test]
fn domain_rename_updates_notes_and_rolls_back_on_config_failure() {
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    fs::create_dir(root.join("旧领域")).unwrap();
    let original = "---\r\ntitle: A\r\ndomain: 旧领域\r\ntags: [a]\r\n---\r\n正文\r\n";
    fs::write(root.join("旧领域/a.md"), original).unwrap();
    let updated = original.replace("domain: 旧领域", "domain: \"新领域\"");
    let result = rename_domain_at(root, "旧领域", "新领域", || {
        assert_eq!(
            fs::read_to_string(root.join("新领域/a.md")).unwrap(),
            original
        );
        fs::write(
            root.join("新领域/a.md"),
            original.replace("正文", "外部新正文"),
        )
        .unwrap();
        Err("模拟配置写入失败".into())
    });
    assert!(result.unwrap_err().contains("模拟配置写入失败"));
    assert!(!root.join("新领域").exists());
    assert_eq!(
        fs::read_to_string(root.join("旧领域/a.md")).unwrap(),
        original.replace("正文", "外部新正文")
    );
    fs::write(root.join("旧领域/a.md"), original).unwrap();

    fs::create_dir(root.join("新领域")).unwrap();
    assert!(rename_domain_at(root, "旧领域", "新领域", || panic!("不应提交配置")).is_err());
    assert_eq!(
        fs::read_to_string(root.join("旧领域/a.md")).unwrap(),
        original
    );
    fs::remove_dir(root.join("新领域")).unwrap();

    rename_domain_at(root, "旧领域", "新领域", || Ok(())).unwrap();
    assert!(!root.join("旧领域").exists());
    assert_eq!(
        fs::read_to_string(root.join("新领域/a.md")).unwrap(),
        updated
    );
}

#[test]
fn domain_rename_allows_case_only_change() {
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    fs::create_dir(root.join("ai")).unwrap();
    fs::write(root.join("ai/a.md"), "---\ndomain: ai\n---\n正文\n").unwrap();
    rename_domain_at(root, "ai", "AI", || Ok(())).unwrap();
    let names: Vec<_> = fs::read_dir(root)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().into_string().unwrap())
        .filter(|n| !n.starts_with('.'))
        .collect();
    assert_eq!(names, ["AI"]);
    assert_eq!(
        fs::read_to_string(root.join("AI/a.md")).unwrap(),
        "---\ndomain: \"AI\"\n---\n正文\n"
    );
}

#[cfg(windows)]
#[test]
fn domain_rename_keeps_config_and_other_notes_when_one_file_is_locked() {
    use std::os::windows::fs::OpenOptionsExt;
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    fs::create_dir(root.join("原领域")).unwrap();
    fs::write(root.join("原领域/锁住.md"), "原先").unwrap();
    fs::write(root.join("原领域/可写.md"), "内容").unwrap();
    let mut lock = None;
    let warnings = rename_domain_at(root, "原领域", "新领域", || {
        let path = root.join("新领域/锁住.md");
        fs::write(&path, "外部最新").unwrap();
        lock = Some(
            fs::OpenOptions::new()
                .read(true)
                .share_mode(3)
                .open(path)
                .unwrap(),
        );
        Ok(())
    })
    .unwrap();
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].starts_with("锁住.md"));
    assert_eq!(
        fs::read_to_string(root.join("新领域/锁住.md")).unwrap(),
        "外部最新"
    );
    assert!(fs::read_to_string(root.join("新领域/可写.md"))
        .unwrap()
        .contains("新领域"));
    assert!(!root.join("原领域").exists());
    drop(lock);
}

#[cfg(windows)]
#[test]
fn domain_rename_names_the_file_that_blocks_it() {
    use std::os::windows::fs::OpenOptionsExt;
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    fs::create_dir_all(root.join("原领域/子文件夹")).unwrap();
    fs::write(root.join("原领域/可写.md"), "内容").unwrap();
    let path = root.join("原领域/子文件夹/占用.md");
    fs::write(&path, "原先").unwrap();
    // 0：不许别人读写；7：别人都能用，文件夹照样改不了名
    for share in [0, 7] {
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(share)
            .open(&path)
            .unwrap();
        let error =
            rename_domain_at(root, "原领域", "新领域", || panic!("不应提交配置")).unwrap_err();
        assert_eq!(error, "「占用.md」正被其他程序占用，请关闭后重试。");
        drop(lock);
        assert_eq!(fs::read_to_string(&path).unwrap(), "原先");
        assert!(!root.join("新领域").exists());
    }

    // 查不出是哪个文件时，两种可能都说。
    let error = domain_rename_error(
        &root.join("原领域"),
        &root.join("新领域"),
        std::io::Error::from_raw_os_error(5),
    );
    assert_eq!(error, "文件夹可能正被其他程序占用，或没有修改权限。");
    rename_domain_at(root, "原领域", "新领域", || Ok(())).unwrap();
}

#[test]
fn recycle_failures_blame_other_programs_only_when_that_is_the_reason() {
    let blocked = "文件可能正被其他程序占用，或没有修改权限。";
    let unsupported = "无法放进回收站，收藏库所在的位置可能不支持回收站。";
    let text = |code: u32| recycle_text(Some(code as i32), None, false);
    // 没有权限、正被占用（系统错误和回收站自己的错误各一种写法）
    for code in [0x8007_0005, 0x8007_0020, 0x8027_0021, 0x8027_0027] {
        assert_eq!(text(code), blocked, "{code:x}");
    }
    // 没有回收站、文件太大、路径太深、找不到回收站
    for code in [0x8027_0036, 0x8027_0037, 0x8027_0038, 0x8027_003A] {
        assert_eq!(text(code), unsupported, "{code:x}");
    }
    assert_eq!(recycle_text(None, None, true), unsupported);
    // 只要查到确实有文件被占用，就说是哪个。
    assert_eq!(
        recycle_text(None, Some("占用.md".into()), true),
        "「占用.md」正被其他程序占用，请关闭后重试。"
    );
}

#[cfg(windows)]
#[test]
fn deleting_names_the_file_that_blocks_it() {
    use std::os::windows::fs::OpenOptionsExt;
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    fs::create_dir_all(root.join("领域/子文件夹")).unwrap();
    fs::write(root.join("领域/其他.md"), "内容").unwrap();
    let path = root.join("领域/子文件夹/占用.md");
    fs::write(&path, "原先").unwrap();
    // 1：别人只能读，不能删
    let lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&path)
        .unwrap();
    let revision = domain_contents(root, "领域").unwrap().revision;
    let expected = "「占用.md」正被其他程序占用，请关闭后重试。";
    let error = delete_domain_at(root, "领域", &revision).err().unwrap();
    assert_eq!(error.lines().next(), Some(expected));
    let note = "领域/子文件夹/占用.md";
    let error = delete_note_at(root, note, "原先", &mut RecycleBatch::start()).unwrap_err();
    assert_eq!(error.lines().next(), Some(expected));
    drop(lock);
    assert_eq!(fs::read_to_string(&path).unwrap(), "原先");
    assert!(root.join("领域/其他.md").exists());

    // 查不出是哪个文件时，两种可能都说。
    assert_eq!(
        blocked_msg(&root.join("领域")),
        "文件夹可能正被其他程序占用，或没有修改权限。"
    );
    assert_eq!(
        blocked_msg(&path),
        "文件可能正被其他程序占用，或没有修改权限。"
    );
}

#[test]
fn app_file_failures_say_what_to_do_and_keep_the_system_reason() {
    use std::io::{Error, ErrorKind};
    let path = Path::new("config.json");
    let first = |action, e| {
        let text = app_file_msg(action, "设置文件", path, e);
        let (first, detail) = text.split_once('\n').unwrap();
        assert!(detail.starts_with("config.json："));
        first.to_string()
    };
    let denied = || Error::from(ErrorKind::PermissionDenied);
    assert_eq!(
        first("读取", denied()),
        "没有权限读取设置文件，请修改权限后重试。"
    );
    assert_eq!(
        first("写入", denied()),
        "没有权限写入设置文件，请修改权限后重试。"
    );
    assert_eq!(
        first("读取", Error::from_raw_os_error(32)),
        "设置文件正被其他程序占用，请关闭后重试。"
    );
    assert_eq!(
        first("写入", Error::from(ErrorKind::StorageFull)),
        "磁盘空间不足，无法写入设置文件，请清理后重试。"
    );
    assert_eq!(
        first("读取", Error::other("x")),
        "无法读取设置文件，请重试。"
    );
}

#[test]
fn obsidian_scalar_labels_are_available_to_notes_and_filters() {
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    let sample = "---\ntags: '读书, #方法'\nkeywords: '#工作'\n---\n正文";
    fs::write(root.join("a.md"), sample).unwrap();
    let note = parse_note_snapshot("a.md", sample.into()).unwrap();
    assert_eq!(note.tags, ["读书", "方法"]);
    assert_eq!(note.keywords, ["工作"]);
    assert!(note.property_issues.is_empty());
}

#[test]
fn unsupported_property_value_keeps_its_original_yaml() {
    let note = parse_note_snapshot(
        "a.md",
        "---\ntags:\n  source: Obsidian\ncustom: '照原样'\n---\n原文".into(),
    )
    .unwrap();
    assert_eq!(note.property_issues, ["tags"]);
    assert_eq!(note.extra, "tags:\n  source: Obsidian\ncustom: '照原样'");
}

#[test]
fn frontmatter_comments_are_preserved_in_extra() {
    let sample = "---\n# 顶部备注\ntitle: 笔记\n# 跟在标题后的备注\ntags: [读书]\n# 跟在标签后的备注\n---\n\n正文\n";
    let note = parse_note_snapshot("其他/笔记.md", sample.into()).unwrap();
    assert!(note.property_issues.is_empty());
    assert_eq!(
        note.extra,
        "# 顶部备注\n# 跟在标题后的备注\n# 跟在标签后的备注"
    );
}

#[test]
fn web_clipper_author_list_is_preserved_and_valid() {
    let sample = "---\ntitle: \"文章标题\"\nsource: \"https://example.com/post\"\nauthor:\n  - \"[[作者甲]]\"\n  - \"[[作者乙]]\"\npublished: 2026-12-01\ncreated: 2026-12-22\ntags:\n  - \"clippings\"\n---\n\n正文\n";
    let note = parse_note_snapshot("其他/文章标题.md", sample.into()).unwrap();
    assert!(note.property_issues.is_empty());
    assert_eq!(note.author, "");
    assert_eq!(
        note.extra,
        "author:\n  - \"[[作者甲]]\"\n  - \"[[作者乙]]\"\npublished: 2026-12-01"
    );
    assert!(validate_note_output(sample).is_ok());

    let json_sample = "---\n{\"title\":\"剪藏\",\"author\":[\"[[作者甲]]\"],\"tags\":[\"clippings\"]}\n---\n\n正文\n";
    let json_note = parse_note_snapshot("其他/剪藏.md", json_sample.into()).unwrap();
    assert!(json_note.property_issues.is_empty());
    assert!(json_note.extra.contains("\"author\": [\"[[作者甲]]\"]"));
}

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
    let find = |name| note_picture_path(&collection, "笔记.md", name, true, Some(&watch.pictures));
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

#[test]
fn saving_refuses_to_recreate_a_missing_domain() {
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    fs::write(root.join("根笔记.md"), "旧").unwrap();
    assert!(save_note_at(root, "根笔记.md", "已移走", "根笔记", "新", "旧").is_err());
    assert!(!root.join("已移走").exists());
    assert_eq!(fs::read_to_string(root.join("根笔记.md")).unwrap(), "旧");
}

#[test]
fn new_other_note_creates_the_other_folder() {
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    fs::write(root.join("笔记.md"), "旧").unwrap();
    let name = root.to_string_lossy().into_owned();
    let rel = write_note(name, "其他".into(), "新笔记".into(), "正文".into()).unwrap();
    assert_eq!(rel, "其他/新笔记.md");
    assert_eq!(fs::read_to_string(root.join("笔记.md")).unwrap(), "旧");
}

#[test]
fn domain_note_that_cannot_go_back_says_where_it_is() {
    let vault = tempfile::tempdir().unwrap();
    let target = vault.path().join("笔记.md");
    let put_back = || {
        let staging = tempfile::tempdir_in(vault.path()).unwrap();
        let backup = staging.path().join("笔记.md");
        fs::write(&backup, "原文").unwrap();
        let message =
            put_back_domain_note(staging, &backup, &target, "没有写入\nos error 5".into());
        (backup, message)
    };
    let (backup, message) = put_back();
    assert_eq!(message, "没有写入\nos error 5");
    assert_eq!(fs::read_to_string(&target).unwrap(), "原文");
    assert!(!backup.exists());

    fs::write(&target, "别处新写的").unwrap();
    let (backup, message) = put_back();
    let first = message.lines().next().unwrap();
    assert_eq!(
        first,
        format!("没有写入。另一份已保留在「{}」。", backup.display())
    );
    assert_eq!(fs::read_to_string(&backup).unwrap(), "原文");
    assert_eq!(fs::read_to_string(&target).unwrap(), "别处新写的");
}

#[cfg(windows)]
#[test]
fn domain_attribute_skips_revision_replaced_after_comparison() {
    let vault = tempfile::tempdir().unwrap();
    let target = vault.path().join("笔记.md");
    let original = "---\ndomain: 原来\n---\n旧正文";
    let external = "---\ndomain: 原来\n---\n外部最新正文";
    fs::write(&target, original).unwrap();
    let next = pending_file(vault.path(), b"app version").unwrap();
    check_note_unchanged(&target, original).unwrap();
    let other = pending_file(vault.path(), external.as_bytes()).unwrap();
    fs::rename(&other, &target).unwrap();
    let result = replace_domain_note(vault.path(), &target, &next, original);
    assert!(result.is_err());
    assert_eq!(fs::read_to_string(&target).unwrap(), external);
}

#[cfg(windows)]
#[test]
#[ignore = "需要已连接的 OneDrive 测试路径"]
fn sync_folder_late_arrival_conflict_and_lock() {
    use std::os::windows::fs::OpenOptionsExt;
    let location = std::env::var_os("CONTENTTOMD_SYNC_TEST_ROOT").unwrap();
    let vault = tempfile::Builder::new()
        .prefix("ContentToMd-同步测试-")
        .tempdir_in(location)
        .unwrap();
    let root = vault.path();
    let (send, recv) = std::sync::mpsc::channel();
    let _watcher = collection_watcher(root, move |_| {
        let _ = send.send(());
    })
    .unwrap();
    let original = root.join("笔记.md");
    let other = root.join("笔记-同步冲突.md");
    fs::write(root.join("late.tmp"), "云盘晚到").unwrap();
    fs::rename(root.join("late.tmp"), &original).unwrap();
    recv.recv_timeout(std::time::Duration::from_secs(7))
        .unwrap();
    assert_eq!(read_note_at(root, "笔记.md").unwrap().content, "云盘晚到");
    fs::write(&other, "其他设备的内容").unwrap();
    let entries = list_notes(root.to_string_lossy().into_owned(), None).unwrap();
    assert_eq!(entries.notes.len(), 2);
    let locked = fs::OpenOptions::new()
        .read(true)
        .share_mode(3)
        .open(&original)
        .unwrap();
    assert!(save_note_at(root, "笔记.md", "其他", "笔记", "本地正文", "云盘晚到").is_err());
    assert_eq!(fs::read_to_string(&original).unwrap(), "云盘晚到");
    assert_eq!(fs::read_to_string(&other).unwrap(), "其他设备的内容");
    drop(locked);
}

fn delete_domain_at(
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
fn delete_domain(root: String, domain: String, revision: String) -> Result<DeletedDomain, String> {
    delete_domain_at(&PathBuf::from(root), &domain, &revision)
}

/// 撤销删除领域：把文件夹和图片从回收站还原
#[tauri::command]
fn restore_domain(
    root: String,
    domain: String,
    images: Vec<String>,
    recycle_ids: Vec<String>,
) -> Result<(), String> {
    check_segment(&domain)?;
    restore_note(root, domain, images, recycle_ids)
}

#[derive(serde::Serialize)]
struct ObsidianVault {
    name: String,
    path: String,
}

/// Obsidian 自己记的仓库清单里，文件夹还在且包含 .obsidian 的仓库。
fn parse_obsidian_vaults(json: &str) -> Vec<ObsidianVault> {
    #[derive(serde::Deserialize)]
    struct Entry {
        path: String,
    }
    #[derive(serde::Deserialize)]
    struct List {
        vaults: HashMap<String, Entry>,
    }
    let Ok(list) = serde_json::from_str::<List>(json) else {
        return Vec::new();
    };
    let mut vaults: Vec<ObsidianVault> = list
        .vaults
        .into_values()
        .filter(|e| PathBuf::from(&e.path).join(".obsidian").is_dir())
        .map(|e| ObsidianVault {
            name: PathBuf::from(&e.path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| e.path.clone()),
            path: e.path,
        })
        .collect();
    vaults.sort_by(|a, b| a.name.cmp(&b.name));
    vaults
}

/// 列出电脑上的 Obsidian 仓库；没装过 Obsidian 时是空的
#[tauri::command]
fn list_obsidian_vaults() -> Vec<ObsidianVault> {
    application_data_dir()
        .map(|dir| obsidian_vaults_at(&dir))
        .unwrap_or_default()
}

fn obsidian_vaults_at(application_data: &Path) -> Vec<ObsidianVault> {
    fs::read_to_string(application_data.join("obsidian/obsidian.json"))
        .map(|json| parse_obsidian_vaults(&json))
        .unwrap_or_default()
}

/// 仓库里已有的文件夹（最多三层，跳过 .obsidian 这类隐藏文件夹），给设置页“存到哪个文件夹”的下拉框用。
/// 返回相对仓库的路径，用 / 分层，按名称排序
#[tauri::command]
fn list_subfolders(vault: String) -> Vec<String> {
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
fn ensure_subfolder(vault: String, sub: String) -> Result<(), String> {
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

/// 打开笔记：连接的是 Obsidian 仓库时在 Obsidian 里打开，否则用系统默认程序（F13、F31）
#[tauri::command]
fn open_note(vault: String, rel_path: String, in_obsidian: bool) -> Result<(), String> {
    let path = inside_root(std::path::Path::new(&vault), &rel_path)?;
    if !path.is_file() {
        return Err(format!("找不到这篇笔记：{}", path.display()));
    }
    let opened = if in_obsidian {
        open_system_url(&obsidian_note_url(&path))
    } else {
        open_system_path(&path)
    };
    opened.map_err(|e| format!("无法打开笔记：{e}"))
}

fn obsidian_note_url(path: &Path) -> String {
    format!(
        "obsidian://open?path={}",
        percent_encode(&path.to_string_lossy())
    )
}

#[cfg(windows)]
fn open_windows_target(target: impl AsRef<std::ffi::OsStr>) -> Result<(), String> {
    // 文件路径可能包含空格。FileProtocolHandler 交由默认程序打开文件或链接。
    std::process::Command::new("rundll32")
        .arg("url.dll,FileProtocolHandler")
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
fn open_system_url(url: &str) -> Result<(), String> {
    open_windows_target(url)
}

#[cfg(not(windows))]
fn open_system_url(url: &str) -> Result<(), String> {
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn open_system_path(path: &Path) -> Result<(), String> {
    open_windows_target(path)
}

#[cfg(not(windows))]
fn open_system_path(path: &Path) -> Result<(), String> {
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
}

fn markdown_to_reveal(vault: &std::path::Path, rel_path: &str) -> Result<PathBuf, String> {
    let path = inside_root(vault, rel_path)?;
    let markdown = path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"));
    if !markdown || !path.is_file() {
        return Err("找不到这篇笔记。".into());
    }
    Ok(path)
}

#[tauri::command]
fn reveal_note_file(vault: String, rel_path: String) -> Result<(), String> {
    let path = markdown_to_reveal(std::path::Path::new(&vault), &rel_path)?;
    let app = if cfg!(target_os = "macos") {
        "访达"
    } else {
        "资源管理器"
    };
    tauri_plugin_opener::reveal_item_in_dir(path)
        .map_err(|_| format!("无法在{app}中显示这篇笔记。"))
}

#[test]
fn reveal_requires_an_existing_markdown_file_inside_the_collection() {
    let vault = tempfile::tempdir().unwrap();
    let domain = vault.path().join("设计 UI");
    fs::create_dir(&domain).unwrap();
    let note = domain.join("网页动效.md");
    fs::write(&note, "正文").unwrap();
    assert_eq!(
        markdown_to_reveal(vault.path(), "设计 UI/网页动效.md").unwrap(),
        note
    );
    assert!(markdown_to_reveal(vault.path(), "设计 UI/缺失.md").is_err());
    assert!(markdown_to_reveal(vault.path(), "../网页动效.md").is_err());
    fs::write(domain.join("网页动效.png"), []).unwrap();
    assert!(markdown_to_reveal(vault.path(), "设计 UI/网页动效.png").is_err());
}

/// 关于卡片里的外部链接（博客、GitHub）：只认 https 网页地址，不带空白、引号和控制字符
fn check_link(url: &str) -> Result<(), String> {
    let ok = url.starts_with("https://")
        && url.len() > "https://".len()
        && url.len() <= 2048
        && !url
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '"');
    if ok {
        Ok(())
    } else {
        Err("只能打开 https 开头的网页链接。".to_string())
    }
}

/// 用系统默认浏览器打开网页
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    check_link(&url)?;
    open_system_url(&url).map_err(|e| format!("无法打开链接：{e}"))
}

fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[tauri::command]
fn destroy_window(window: tauri::Window) -> tauri::Result<()> {
    // 确认关闭会直接销毁窗口，必须在窗口消失前保存最大化等状态。
    if let Err(error) = window.app_handle().save_window_state(window_state::flags()) {
        eprintln!("无法保存窗口状态：{error}");
    }
    window.destroy()
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn restart_after_update(app: tauri::AppHandle) {
    if let Err(error) = app.save_window_state(window_state::flags()) {
        eprintln!("无法保存窗口状态：{error}");
    }
    app.request_restart();
}

/// 系统自带的「退出」直接结束程序，不问未保存的修改；换成关闭窗口，走同一套询问。
#[cfg(target_os = "macos")]
fn app_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let quit = MenuItemBuilder::with_id("quit", "退出 ContentToMd")
        .accelerator("Cmd+Q")
        .build(app)?;
    let main = SubmenuBuilder::new(app, "ContentToMd")
        .hide_with_text("隐藏 ContentToMd")
        .hide_others_with_text("隐藏其他")
        .show_all_with_text("全部显示")
        .separator()
        .item(&quit)
        .build()?;
    // 系统自带的撤销不认识编辑器用程序做的修改（如删图），改由网页执行。
    let undo = MenuItemBuilder::with_id("undo", "撤销")
        .accelerator("Cmd+Z")
        .build(app)?;
    let redo = MenuItemBuilder::with_id("redo", "重做")
        .accelerator("Cmd+Shift+Z")
        .build(app)?;
    // WebKit 只在菜单有对应项时才响应粘贴快捷键；原样粘贴由网页从剪贴板读文字执行。
    let paste_plain = MenuItemBuilder::with_id("paste_plain", "粘贴为纯文本")
        .accelerator("Cmd+Shift+V")
        .build(app)?;
    // 系统自带的全选在正文以小标题开头时选不中（起点落在不可编辑的序号上），改由网页执行。
    let select_all = MenuItemBuilder::with_id("select_all", "全选")
        .accelerator("Cmd+A")
        .build(app)?;
    let edit = SubmenuBuilder::new(app, "编辑")
        .items(&[&undo, &redo])
        .separator()
        .cut_with_text("剪切")
        .copy_with_text("复制")
        .paste_with_text("粘贴")
        .item(&paste_plain)
        .item(&select_all)
        .build()?;
    let window = SubmenuBuilder::new(app, "窗口")
        .minimize_with_text("最小化")
        .maximize_with_text("缩放")
        .fullscreen_with_text("全屏")
        .separator()
        .close_window_with_text("关闭窗口")
        .build()?;
    MenuBuilder::new(app)
        .items(&[&main, &edit, &window])
        .build()
}

#[cfg(target_os = "macos")]
fn quit_from_menu(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return app.exit(0);
    };
    // 最小化时先放出来，不然看不到询问。
    let _ = window.unminimize();
    let _ = window.set_focus();
    if let Err(error) = window.close() {
        eprintln!("无法关闭窗口：{error}");
    }
}

fn main() {
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--uninstall-cleanup")) {
        let result = uninstall::run();
        if let Err(error) = &result {
            eprintln!("{error}");
        }
        std::process::exit(if result.is_ok() { 0 } else { 1 });
    }
    let context = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    let context = {
        let mut context = context;
        if let Some(window) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|window| window.label == "main")
        {
            window.decorations = true;
            // 沉浸式标题栏：网页内容铺到窗口最顶部，原生红绿灯浮在顶栏左侧。
            window.title_bar_style = tauri::TitleBarStyle::Overlay;
            window.hidden_title = true;
            // 网页顶栏高 52，红黄绿按钮下移到和导航同一条中线。
            window.traffic_light_position =
                Some(tauri::utils::config::LogicalPosition { x: 16.0, y: 28.0 });
        }
        context
    };
    let builder = tauri::Builder::default();
    #[cfg(any(windows, target_os = "macos"))]
    let builder = builder.manage(media::MediaImports::default());
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(app_menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "quit" => quit_from_menu(app),
            action @ ("undo" | "redo") => {
                if let Err(error) = app.emit("menu-history", action) {
                    eprintln!("无法执行菜单操作：{error}");
                }
            }
            action @ ("paste_plain" | "select_all") => {
                if let Err(error) = app.emit(&format!("menu-{}", action.replace('_', "-")), ()) {
                    eprintln!("无法执行菜单操作：{error}");
                }
            }
            _ => {}
        });
    builder
        .manage(std::sync::Mutex::new(None::<CollectionWatcher>))
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let result = window
                    .show()
                    .and_then(|_| window.unminimize())
                    .and_then(|_| window.set_focus());
                if let Err(error) = result {
                    eprintln!("无法切回已有窗口：{error}");
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(window_state::flags())
                .skip_initial_state("main")
                .build(),
        )
        .setup(|app| {
            app_log::start();
            #[cfg(windows)]
            tauri::async_runtime::spawn_blocking(media::cleanup_stale_movies);
            if let Some(window) = app.get_webview_window("main") {
                window.set_icon(WINDOW_ICON)?;
                // 无边框窗口显示后系统才完成边框计算；先显示再恢复，避免每次启动累加标题栏高度。
                window.show()?;
                if let Err(error) = window_state::restore(&window) {
                    eprintln!("无法恢复窗口状态：{error}");
                }
                window_state::track(&window);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_system_fonts,
            store_interface_font,
            read_interface_font,
            clipboard::read_clipboard,
            clipboard::write_clipboard,
            #[cfg(any(windows, target_os = "macos"))]
            media::stage_movie_chunk,
            #[cfg(any(windows, target_os = "macos"))]
            media::finish_movie_audio,
            #[cfg(any(windows, target_os = "macos"))]
            media::discard_movie_audio,
            #[cfg(any(windows, target_os = "macos"))]
            media::read_movie_audio,
            destroy_window,
            #[cfg(target_os = "macos")]
            restart_after_update,
            load_config,
            update_policy::verify_update_policy,
            update_download::download_update,
            update_download::install_update,
            upload::open_upload,
            upload::send_upload,
            onboarding::load_onboarding,
            onboarding::save_onboarding,
            onboarding::default_collection_folder,
            save_config,
            dir_exists,
            locate_attachments,
            restore_attachments,
            inspect_collection,
            watch_collection,
            ensure_prompts,
            write_note,
            write_attachment,
            cleanup_attachment_parts,
            restore_renamed_notes,
            check_collection_folder,
            reset_config,
            open_data_folder,
            app_log::write_log,
            remove_attachment,
            list_vault_tags,
            open_note,
            reveal_note_file,
            open_link,
            list_obsidian_vaults,
            ensure_subfolder,
            list_subfolders,
            list_notes,
            collection_facts,
            original_versions,
            read_cover,
            read_note,
            parse_note_snapshot,
            find_moved_note,
            save_note,
            clean_replaced_attachments,
            delete_note,
            restore_note,
            count_domain_notes,
            rename_domain,
            delete_domain,
            restore_domain,
            draft_write,
            draft_list,
            draft_read,
            draft_clear,
            edit_recovery_list,
            edit_recovery_write,
            edit_recovery_media,
            usage_append,
            usage_read
        ])
        .build(context)
        .expect("启动失败")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                #[cfg(any(windows, target_os = "macos"))]
                app.state::<media::MediaImports>().shutdown();
                clean_replaced_attachments();
            }
        });
}

#[cfg(test)]
mod tests {

    #[test]
    fn attachments_folder_found_and_moved_back() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().into_owned();
        assert_eq!(super::locate_attachments(root.clone()).kind, "missing");
        std::fs::create_dir_all(dir.path().join("工作/附件/2026-12")).unwrap();
        let found = super::locate_attachments(root.clone());
        assert_eq!(
            (found.kind, found.folder.as_deref()),
            ("moved", Some("工作"))
        );
        assert!(super::restore_attachments(root.clone(), "../工作".into()).is_err());
        super::restore_attachments(root.clone(), "工作".into()).unwrap();
        assert!(dir.path().join("附件/2026-12").is_dir());
        assert_eq!(super::locate_attachments(root.clone()).kind, "ok");
        std::fs::create_dir_all(dir.path().join("工作/附件")).unwrap();
        assert!(super::restore_attachments(root, "工作".into()).is_err());
    }

    #[test]
    fn legacy_prompt_matches_only_unedited_defaults() {
        let points = include_str!("legacy-要点提炼.md");
        assert!(is_legacy_default_prompt("要点提炼", points));
        assert!(!is_legacy_default_prompt(
            "要点提炼",
            &format!("{points}\n自定义要求")
        ));
        let common = include_str!("legacy-_通用.md");
        let domain = include_str!("../../src/prompts/_领域建议.md");
        assert!(is_legacy_default_prompt("_通用", common));
        assert!(is_legacy_default_prompt(
            "_通用",
            &common.replace("{{领域建议}}", domain.trim())
        ));
        assert!(!is_legacy_default_prompt(
            "_通用",
            &format!("{common}自定义")
        ));
        assert!(!is_legacy_default_prompt(
            "_通用",
            include_str!("../../src/prompts/_通用.md")
        ));
    }

    #[test]
    fn upgrades_only_unedited_common_prompt_from_1_5() {
        // 这两版实际落盘的通用指令只改过摘要一行。
        let saved = include_str!("legacy-1.3.2-_通用.md").replace(
            "- summary：用一句话概括完整内容，保留改变结论的例外，写清哪种情况对应哪种结果",
            "- summary：一句话，不超过 50 字，直接写最重要的结论或做法，不用“作者分享”“汇总”这类开头，不写“视情况而定”这类空话。内容有好几个不相干的话题时，不挑其中一个下结论，只写讲了哪几件事。结论有适用条件时带上条件，其余细节留在正文",
        );
        assert!(saved.contains("视情况而定"));
        assert!(is_legacy_default_prompt(
            "_通用",
            &saved.replace('\n', "\r\n")
        ));
        assert!(!is_legacy_default_prompt(
            "_通用",
            &saved.replace("50 字", "80 字")
        ));
        assert!(!is_legacy_default_prompt("要点提炼", &saved));
    }

    /// 直接使用 1.3.2 实际写入的指令，避免新版措辞变化时连带改写历史样本。
    #[test]
    fn upgrades_common_prompt_saved_by_1_3() {
        let current = include_str!("../../src/prompts/_通用.md")
            .replace("\r\n", "\n")
            .replace(
                "{{领域建议}}",
                include_str!("../../src/prompts/_领域建议.md").trim(),
            )
            .replace(
                "{{表述规则}}",
                include_str!("../../src/prompts/_表述规则.md").trim(),
            );
        let saved = include_str!("legacy-1.3.2-_通用.md");
        assert!(is_legacy_default_prompt("_通用", saved));
        assert!(!is_legacy_default_prompt("_通用", &current));
        assert!(!is_legacy_default_prompt(
            "_通用",
            &format!("{saved}自定义")
        ));
    }

    use super::*;

    #[test]
    fn window_uses_desktop_icon() {
        let desktop = tauri::include_image!("icons/128x128.png");
        let window = WINDOW_ICON;
        assert_eq!((window.width(), window.height()), (128, 128));
        let top_middle = (128 * 2 + 64) * 4;
        assert_eq!(
            &desktop.rgba()[top_middle..top_middle + 4],
            &[255, 255, 255, 255]
        );
        assert_eq!(window.rgba(), desktop.rgba());
    }

    /// 每个用例一个独立的临时收藏库，测完删掉
    pub(super) struct TempVault(pub(super) PathBuf);
    impl TempVault {
        pub(super) fn new(name: &str) -> Self {
            let p = std::env::temp_dir()
                .join(format!("contenttomd-test-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&p);
            fs::create_dir_all(&p).unwrap();
            TempVault(p)
        }
        fn path(&self) -> String {
            self.0.to_string_lossy().into_owned()
        }
    }
    impl Drop for TempVault {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    #[ignore = "大附件手工检查，需要约 500 MiB 临时磁盘空间"]
    fn near_limit_attachment_round_trip() {
        let vault = TempVault::new("large-attachment");
        let bytes = vec![0x5au8; 499 * 1024 * 1024];
        let started = std::time::Instant::now();
        let path = save_attachment(&vault.path(), "2026-11", "大附件.mp4", &bytes).unwrap();
        eprintln!("写入 {:?}", started.elapsed());
        drop(bytes);
        let started = std::time::Instant::now();
        let saved = cover_bytes(&vault.path(), &path).unwrap();
        eprintln!("读取 {:?}", started.elapsed());
        assert_eq!(saved.len(), 499 * 1024 * 1024);
        assert!(saved.iter().all(|&byte| byte == 0x5a));
    }

    fn write(v: &TempVault, domain: &str, title: &str, content: &str) -> Result<String, String> {
        check_segment(domain)?;
        check_segment(title)?;
        fs::create_dir_all(v.0.join(domain)).unwrap();
        write_note(v.path(), domain.into(), title.into(), content.into())
    }

    #[test]
    fn link_only_https_web_addresses() {
        assert!(check_link("https://chenyu-blog.vercel.app/").is_ok());
        assert!(check_link("https://github.com/someone/repo").is_ok());
        for bad in [
            "http://example.com",
            "https://",
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
            "C:\\Windows\\notepad.exe",
            "https://a.com/x y",
            "https://a.com/\"&calc",
            "https://a.com/\nx",
        ] {
            assert!(check_link(bad).is_err(), "{bad} 不该被放行");
        }
    }

    #[cfg(windows)]
    #[test]
    fn path_boundary_junction_cannot_escape_vault() {
        use std::os::windows::process::CommandExt;
        let v = TempVault::new("path-boundary");
        let base = v.0.canonicalize().unwrap();
        let root = base.join("vault");
        let outside = base.join("outside");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let inside = root.join("safe");
        fs::create_dir_all(&inside).unwrap();
        fs::write(outside.join("a.md"), "---\ntags: [outside]\n---\nexternal").unwrap();
        fs::write(outside.join("a.png"), b"outside").unwrap();
        for (name, target) in [
            ("domain", &outside),
            ("附件", &outside),
            ("internal", &inside),
        ] {
            let link = root.join(name);
            assert!(link.starts_with(&base) && target.starts_with(&base));
            let result = std::process::Command::new("cmd.exe")
                .args(["/C", "mklink", "/J"])
                .arg(&link)
                .arg(target)
                .creation_flags(0x08000000)
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
        }
        assert!(inside_root(&root, "domain/a.md").is_err());
        assert!(inside_root(&root, "internal/new.md").is_ok());
        assert!(read_note_at(&root, "domain/a.md").is_err());
        assert!(save_note_at(&root, "domain/a.md", "safe", "a", "bad", "").is_err());
        assert!(cover_bytes(&root.to_string_lossy(), "附件/a.png").is_err());
        assert!(save_attachment(&root.to_string_lossy(), "2026-10", "x.png", b"bad").is_err());
        assert!(domain_contents(&root, "domain").is_err());
        assert!(delete_domain_at(&root, "domain", "").is_err());
        assert!(
            delete_note_at(&root, "domain/a.md", "external", &mut RecycleBatch::start()).is_err()
        );
        assert!(restore_domain(
            root.to_string_lossy().into_owned(),
            "domain".into(),
            vec![],
            vec![]
        )
        .is_err());
        assert!(list_notes(root.to_string_lossy().into_owned(), None)
            .unwrap()
            .notes
            .is_empty());
        assert!(list_vault_tags(root.to_string_lossy().into_owned()).is_empty());
        assert!(!list_subfolders(root.to_string_lossy().into_owned()).contains(&"domain".into()));
        assert!(
            ensure_subfolder(root.to_string_lossy().into_owned(), "domain/new".into()).is_err()
        );
        assert!(!outside.join("2026-10").exists());
        assert!(!outside.join("new").exists());
        assert_eq!(fs::read(outside.join("a.png")).unwrap(), b"outside");
        assert!(fs::read_to_string(outside.join("a.md"))
            .unwrap()
            .contains("external"));
    }

    #[test]
    fn path_boundary_normal_nested_paths_and_absent_domain() {
        let v = TempVault::new("path-boundary-normal");
        ensure_subfolder(v.path(), "safe/nested".into()).unwrap();
        write(&v, "safe", "a", "inside").unwrap();
        assert_eq!(read_note_at(&v.0, "safe/a.md").unwrap().content, "inside");
        fs::create_dir(v.0.join("new-domain")).unwrap();
        save_note_at(&v.0, "safe/a.md", "new-domain", "b", "updated", "inside").unwrap();
        let image = save_attachment(&v.path(), "2026-10", "a.png", b"image").unwrap();
        assert_eq!(cover_bytes(&v.path(), &image).unwrap(), b"image");
        assert!(inside_root(&v.0, "../outside.md").is_err());
        assert!(!delete_domain_at(&v.0, "absent", "").unwrap().existed);
    }

    #[test]
    fn 重名时依次加序号_已有文件不被覆盖() {
        let v = TempVault::new("dup");
        assert_eq!(
            write(&v, "为人处世", "阅读计划", "第一篇").unwrap(),
            "为人处世/阅读计划.md"
        );
        assert_eq!(
            write(&v, "为人处世", "阅读计划", "第二篇").unwrap(),
            "为人处世/阅读计划-2.md"
        );
        assert_eq!(
            write(&v, "为人处世", "阅读计划", "第三篇").unwrap(),
            "为人处世/阅读计划-3.md"
        );
        let dir = v.0.join("为人处世");
        assert_eq!(
            fs::read_to_string(dir.join("阅读计划.md")).unwrap(),
            "第一篇"
        );
        assert_eq!(
            fs::read_to_string(dir.join("阅读计划-2.md")).unwrap(),
            "第二篇"
        );
        // 不留下临时文件
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 3);
    }

    #[test]
    fn 读笔记_拆出属性和别的程序加的行() {
        let v = TempVault::new("read-note");
        write(
            &v,
            "设计UI",
            "配色",
            "---
title: \"配色\"
type: 图片
mode: 视觉收藏
tags: [\"a\"]
source: \"\"
created: 2026-10-20
cover: \"\"
schema: 1
aliases:
  - 别名
---

正文
",
        )
        .unwrap();
        let n = read_note_at(&PathBuf::from(v.path()), "设计UI/配色.md").unwrap();
        assert_eq!(n.title, "配色");
        assert_eq!(n.domain, "设计UI");
        assert_eq!(n.kind, "图片");
        assert_eq!(n.stem, "配色");
        assert_eq!(
            n.extra,
            "aliases:
  - 别名"
        );
        assert_eq!(n.content.trim(), "正文");
    }

    #[test]
    fn save_note_revision_rejects_external_frontmatter_changes() {
        let v = TempVault::new("revision-meta");
        let original = "---\ntitle: 原始\n---\n\n正文\n";
        let rel = write(&v, "其他", "原始", original).unwrap();
        let opened = read_note_at(&v.0, &rel).unwrap();
        assert_eq!(opened.original_text, original);
        let external = "---\ntitle: 外部\n---\n\n正文\n";
        fs::write(v.0.join(&rel), external).unwrap();
        let result = save_note_at(
            &v.0,
            &rel,
            "其他",
            "原始",
            "本地修改",
            &opened.original_text,
        );
        assert!(result.unwrap_err().contains("已被其他程序修改"));
        assert_eq!(fs::read_to_string(v.0.join(rel)).unwrap(), external);
        assert!(!v.0.join("其他/.原始.md.tmp").exists());
    }

    #[test]
    fn save_note_revision_rejects_stale_move_without_creating_destination() {
        let v = TempVault::new("revision-move");
        let rel = write(&v, "其他", "原始", "打开时原文").unwrap();
        let opened = read_note_at(&v.0, &rel).unwrap();
        fs::write(v.0.join(&rel), "外部新内容").unwrap();
        assert!(save_note_at(&v.0, &rel, "新领域", "新名", "本地", &opened.original_text).is_err());
        assert_eq!(fs::read_to_string(v.0.join(rel)).unwrap(), "外部新内容");
        assert!(!v.0.join("新领域").exists());
    }

    #[test]
    fn save_note_revision_deleted_file_is_not_recreated() {
        let v = TempVault::new("revision-deleted");
        let rel = write(&v, "其他", "原始", "原始内容").unwrap();
        let opened = read_note_at(&v.0, &rel).unwrap();
        fs::remove_file(v.0.join(&rel)).unwrap();
        assert!(save_note_at(
            &v.0,
            &rel,
            "新领域",
            "新名",
            "本地内容",
            &opened.original_text
        )
        .is_err());
        assert!(!v.0.join(rel).exists());
        assert!(!v.0.join("新领域").exists());
    }

    #[test]
    fn save_note_revision_new_baseline_allows_second_save_and_move() {
        let v = TempVault::new("revision-repeat");
        let rel = write(&v, "其他", "原始", "打开时原文").unwrap();
        let opened = read_note_at(&v.0, &rel).unwrap();
        save_note_at(
            &v.0,
            &rel,
            "其他",
            "原始",
            "第一次保存",
            &opened.original_text,
        )
        .unwrap();
        let latest = read_note_at(&v.0, &rel).unwrap();
        assert_eq!(latest.original_text, "第一次保存");
        fs::create_dir(v.0.join("新领域")).unwrap();
        let moved = save_note_at(
            &v.0,
            &rel,
            "新领域",
            "新名",
            "第二次保存",
            &latest.original_text,
        )
        .unwrap();
        assert_eq!(moved, NoteSaveResult::Saved("新领域/新名.md".into()));
        assert_eq!(
            fs::read_to_string(v.0.join("新领域/新名.md")).unwrap(),
            "第二次保存"
        );
        assert!(!v.0.join(rel).exists());
    }

    #[cfg(windows)]
    #[test]
    fn save_note_move_with_locked_source_reports_saved_copy() {
        use std::os::windows::fs::OpenOptionsExt;
        let v = TempVault::new("move-locked-source");
        let rel = write(&v, "其他", "记录", "原版").unwrap();
        let old = v.0.join(&rel);
        fs::create_dir(v.0.join("新领域")).unwrap();
        // 允许读写，拒绝删除及重命名，模拟另一软件仍打开原文件。
        let _opened = fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&old)
            .unwrap();
        let saved = save_note_at(&v.0, &rel, "新领域", "记录", "另版", "原版");
        assert!(
            matches!(saved, Ok(NoteSaveResult::BothKept { path, .. }) if path == "新领域/记录.md")
        );
        assert_eq!(fs::read_to_string(&old).unwrap(), "原版");
        assert_eq!(
            fs::read_to_string(v.0.join("新领域/记录.md")).unwrap(),
            "另版"
        );
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn final_note_replacement_retains_the_actual_external_revision() {
        let vault = tempfile::tempdir().unwrap();
        let target = vault.path().join("记录.md");
        fs::write(&target, "外部最后一刻保存").unwrap();
        let next = pending_file(vault.path(), "本地修改".as_bytes()).unwrap();
        assert!(
            replace_note_file(vault.path(), &target, &next, "已打开版本")
                .unwrap()
                .is_some()
        );
        assert_eq!(fs::read_to_string(target).unwrap(), "本地修改");
        let dir = fs::read_dir(vault.path())
            .unwrap()
            .flatten()
            .find(|entry| entry.path().is_dir())
            .unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join("原笔记.md")).unwrap(),
            "外部最后一刻保存"
        );
    }

    #[test]
    fn stale_delete_refuses_a_newer_file_at_the_original_path() {
        let vault = tempfile::tempdir().unwrap();
        let file = vault.path().join("笔记.md");
        fs::write(&file, "外部版本").unwrap();
        assert!(delete_note_at(
            vault.path(),
            "笔记.md",
            "打开时的版本",
            &mut RecycleBatch::start()
        )
        .unwrap_err()
        .contains("已被其他程序修改"));
        assert_eq!(fs::read_to_string(file).unwrap(), "外部版本");
    }

    #[test]
    fn collected_time_is_not_an_external_property() {
        let md = "---\ncollected_at: \"2026-12-28T16:12:11.123Z\"\nowner: Sam\n---\n正文";
        let note = parse_note_snapshot("设计/笔记.md", md.to_owned()).unwrap();
        assert_eq!(note.collected_at, "2026-12-28T16:12:11.123Z");
        assert_eq!(note.extra.trim(), "owner: Sam");
    }

    #[test]
    fn retained_media_and_selection_survive_reopen() {
        let md = "---\ncontenttomd_audio: ../附件/访谈.m4a\ncontenttomd_range: [2.5, 10]\n---\n"
            .to_owned();
        let note = parse_note_snapshot("设计/访谈.md", md.clone()).unwrap();
        assert_eq!(note.audio, "../附件/访谈.m4a");
        assert_eq!(note.media_range, Some(serde_json::json!([2.5, 10])));
        assert!(note_uses_attachment(&md, "附件/访谈.m4a"));
    }

    #[test]
    fn external_note_properties_allow_empty_tags_and_preserve_json_extras() {
        let note = parse_note_snapshot(
            "设计/属性.md",
            "---\ntags:\nkeywords: [新词]\n---\n正文".into(),
        )
        .unwrap();
        assert!(note.tags.is_empty());
        assert_eq!(note.keywords, ["新词"]);
        let note = parse_note_snapshot(
            "设计/属性.md",
            "---\n{\"tags\":[\"新标签\"],\"reviewed\":false}\n---\n正文".into(),
        )
        .unwrap();
        let saved = format!("---\ntags: [新标签]\n{}\n---\n正文", note.extra);
        let reread = parse_note_snapshot("设计/属性.md", saved).unwrap();
        assert_eq!(reread.tags, ["新标签"]);
        assert!(reread.extra.contains("reviewed"));
    }

    #[test]
    fn reference_links_and_image_titles_protect_shared_attachments() {
        let path = "附件/共享 图.png";
        assert!(note_uses_attachment(
            "![图](<../附件/共享 图.png> \"标题\")",
            path
        ));
        assert!(note_uses_attachment(
            "![图][素材]\n\n[素材]: ../附件/共享%20图.png \"标题\"",
            path
        ));
        assert!(!note_uses_attachment(
            "```\n![图](<../附件/共享 图.png>)\n```",
            path
        ));
    }

    #[test]
    fn deleting_a_domain_requires_reviewing_the_current_tree() {
        let v = TempVault::new("domain-delete-reviewed");
        fs::create_dir_all(v.0.join("设计/归档")).unwrap();
        fs::write(v.0.join("设计/归档/原来.md"), "已有笔记").unwrap();
        fs::write(v.0.join("设计/样式.css"), "style").unwrap();
        let reviewed = domain_contents(&v.0, "设计").unwrap();
        assert_eq!(reviewed.notes, 1);
        assert_eq!(reviewed.other_files, 1);
        let added = v.0.join("设计/确认后新增.md");
        fs::write(&added, "后加的笔记").unwrap();
        assert!(delete_domain_at(&v.0, "设计", &reviewed.revision)
            .err()
            .unwrap()
            .contains("重新确认"));
        assert!(added.is_file());
        assert!(v.0.join("设计/归档/原来.md").is_file());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "操作真实 Windows 回收站，仅显式验收时运行"]
    fn domain_undo_restores_the_exact_folder() {
        let v = TempVault::new("exact-domain-undo");
        let dir = v.0.join("工作");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("原来的笔记.md"), "原件").unwrap();
        let reviewed = domain_contents(&v.0, "工作").unwrap();
        let first = delete_domain_at(&v.0, "工作", &reviewed.revision).unwrap();
        assert!(serde_json::to_value(&first).unwrap()["recycleIds"].is_array());
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("后来的笔记.md"), "第二份").unwrap();
        let reviewed = domain_contents(&v.0, "工作").unwrap();
        let second = delete_domain_at(&v.0, "工作", &reviewed.revision).unwrap();
        restore_domain(
            v.path(),
            "工作".into(),
            first.images,
            first.recycle_ids.unwrap(),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("原来的笔记.md")).unwrap(),
            "原件"
        );
        let conflict = restore_domain(
            v.path(),
            "工作".into(),
            second.images.clone(),
            second.recycle_ids.clone().unwrap(),
        );
        assert!(conflict.unwrap_err().contains("同名文件"));
        fs::rename(&dir, v.0.join("恢复第一份")).unwrap();
        restore_domain(
            v.path(),
            "工作".into(),
            second.images,
            second.recycle_ids.unwrap(),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("后来的笔记.md")).unwrap(),
            "第二份"
        );
    }

    #[test]
    fn recovery_keeps_only_media_referenced_by_the_published_record() {
        let v = TempVault::new("edit-recovery-media");
        let root = "isolated";
        let path = "设计/草稿.md";
        let media = edit_recovery_media_dir(&v.0, root, path)
            .unwrap()
            .join("附件/编辑");
        fs::create_dir_all(&media).unwrap();
        fs::write(media.join("附件样本"), "附件").unwrap();
        fs::write(media.join("帧样本"), "帧").unwrap();
        fs::write(media.join("正文图片样本"), "图").unwrap();
        fs::write(media.join("旧截帧"), "已经移除").unwrap();
        let json = serde_json::json!({
            "pendingAttachments": [{"path":"附件/编辑/附件样本"}],
            "frames": [{"asset":{"path":"附件/编辑/帧样本"}}],
            "inlineImages": [{"src":"附件/正文图片.png","asset":{"path":"附件/编辑/正文图片样本"}}]
        });
        write_edit_recovery_at(&v.0, root, path, Some(json.to_string())).unwrap();
        assert!(media.join("附件样本").is_file());
        assert!(media.join("帧样本").is_file());
        assert!(media.join("正文图片样本").is_file());
        assert!(!media.join("旧截帧").exists());
        write_edit_recovery_at(&v.0, root, path, None).unwrap();
        assert!(!media.exists());
    }

    #[test]
    fn root_note_stays_at_root_and_nested_notes_protect_shared_attachments() {
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path();
        fs::create_dir(root.join("附件")).unwrap();
        fs::create_dir_all(root.join("设计/项目")).unwrap();
        fs::write(root.join("附件/共享.png"), "image").unwrap();
        let original = "![](附件/共享.png)\n\n原正文";
        fs::write(root.join("笔记.md"), original).unwrap();
        fs::write(root.join("设计/项目/另一个引用.md"), "![[共享.png|240]]").unwrap();
        let collection = list_notes(root.to_string_lossy().into_owned(), None).unwrap();
        assert_eq!(collection.notes.len(), 2);
        let at_root = collection.notes.iter().find(|n| n.path == "笔记.md");
        assert_eq!(at_root.unwrap().domain, "其他");
        assert!(unused_attachments(root, "笔记.md").unwrap().is_empty());
        let result = save_note_at(root, "笔记.md", "其他", "笔记", "新正文", original).unwrap();
        assert_eq!(result, NoteSaveResult::Saved("笔记.md".into()));
        assert_eq!(fs::read_to_string(root.join("笔记.md")).unwrap(), "新正文");
        assert!(root.join("附件/共享.png").is_file());
    }

    #[test]
    fn 保存笔记_同位置覆盖_换领域和文件名会挪动() {
        let v = TempVault::new("save-note");
        let root = PathBuf::from(v.path());
        write(&v, "其他", "旧名", "旧").unwrap();
        let r = save_note_at(&root, "其他/旧名.md", "其他", "旧名", "新", "旧").unwrap();
        assert_eq!(r, NoteSaveResult::Saved("其他/旧名.md".into()));
        assert_eq!(fs::read_to_string(root.join("其他/旧名.md")).unwrap(), "新");
        fs::create_dir(root.join("设计UI")).unwrap();
        let r = save_note_at(&root, "其他/旧名.md", "设计UI", "新名", "更新", "新").unwrap();
        assert_eq!(r, NoteSaveResult::Saved("设计UI/新名.md".into()));
        assert!(!root.join("其他/旧名.md").exists());
        assert_eq!(
            fs::read_to_string(root.join("设计UI/新名.md")).unwrap(),
            "更新"
        );
    }

    #[test]
    fn 保存笔记_目标已有同名笔记时换编号() {
        let v = TempVault::new("save-conflict");
        let root = PathBuf::from(v.path());
        write(&v, "其他", "甲", "甲的内容").unwrap();
        write(&v, "设计UI", "甲", "别人的").unwrap();
        let next = "---\ntitle: \"甲\"\n---\n更新";
        let rel = save_note_at(&root, "其他/甲.md", "设计UI", "甲", next, "甲的内容").unwrap();
        assert_eq!(rel, NoteSaveResult::Saved("设计UI/甲-2.md".into()));
        assert_eq!(
            fs::read_to_string(root.join("设计UI/甲-2.md")).unwrap(),
            "---\ntitle: \"甲-2\"\n---\n更新"
        );
        assert!(!root.join("其他/甲.md").exists());
        assert_eq!(
            fs::read_to_string(root.join("设计UI/甲.md")).unwrap(),
            "别人的"
        );
        assert!(save_note_at(&root, "其他/甲.md", "..", "甲", "x", "甲的内容").is_err());
        assert!(save_note_at(&root, "../外面.md", "其他", "甲", "x", "").is_err());
    }

    #[test]
    fn 保存后仅清理被替换且不再引用的附件() {
        let v = TempVault::new("replaced-images");
        fs::create_dir_all(v.0.join("附件")).unwrap();
        for name in ["旧图", "共享", "新图", "无关"] {
            fs::write(v.0.join(format!("附件/{name}.png")), b"image").unwrap();
        }
        let old = "![](../附件/旧图.png)\n![](../附件/共享.png)";
        let rel = write(&v, "其他", "甲", old).unwrap();
        write(&v, "其他", "乙", "![](../附件/共享.png)").unwrap();
        let new = "![](../附件/新图.png)";
        assert!(save_note_at(&v.0, &rel, "其他", "甲", new, "过期内容").is_err());
        assert!(v.0.join("附件/旧图.png").exists());
        fs::create_dir(v.0.join("新领域")).unwrap();
        save_note_at(&v.0, &rel, "新领域", "甲", new, old).unwrap();
        // 编辑器还能撤销，保存时不动旧图；没保存的修改还在用时也留着。
        assert!(v.0.join("附件/旧图.png").exists());
        let draft = r#"{"draft":{"body":"![](../附件/旧图.png)"}}"#.to_string();
        let kept = clean_attachments_at(&v.0, attachment_refs(old), &[draft]);
        assert_eq!(kept, ["附件/旧图.png"]);
        assert!(v.0.join("附件/旧图.png").exists());
        assert!(clean_attachments_at(&v.0, attachment_refs(old), &[]).is_empty());
        assert!(!v.0.join("附件/旧图.png").exists());
        for name in ["共享", "新图", "无关"] {
            assert!(v.0.join(format!("附件/{name}.png")).exists());
        }
        fs::write(v.0.join("附件/再裁剪.png"), b"cropped").unwrap();
        save_note_at(
            &v.0,
            "新领域/甲.md",
            "新领域",
            "甲",
            "![](../附件/再裁剪.png)",
            new,
        )
        .unwrap();
        clean_attachments_at(&v.0, attachment_refs(new), &[]);
        assert!(!v.0.join("附件/新图.png").exists());
        assert!(v.0.join("附件/再裁剪.png").exists());
    }

    #[test]
    fn 保存时无法读取其他笔记就保留旧附件() {
        let v = TempVault::new("unreadable-image-reference");
        fs::create_dir_all(v.0.join("附件")).unwrap();
        fs::write(v.0.join("附件/旧图.png"), b"image").unwrap();
        let old = "![](../附件/旧图.png)";
        let rel = write(&v, "其他", "甲", old).unwrap();
        fs::write(v.0.join("其他/无法读取.md"), [0xff]).unwrap();
        save_note_at(&v.0, &rel, "其他", "甲", "新正文", old).unwrap();
        clean_attachments_at(&v.0, attachment_refs(old), &[]);
        assert!(v.0.join("附件/旧图.png").exists());
        assert_eq!(fs::read_to_string(v.0.join(rel)).unwrap(), "新正文");
    }

    #[test]
    fn 带括号的共享附件不会列入回收() {
        let v = TempVault::new("shared-parenthesized-attachment");
        fs::create_dir_all(v.0.join("附件")).unwrap();
        fs::write(v.0.join("附件/共享 (原图).png"), b"shared").unwrap();
        let link = "![原图](<../附件/共享 (原图).png>)";
        let target = write(&v, "其他", "甲", link).unwrap();
        assert_eq!(
            unused_attachments(&v.0, &target).unwrap(),
            vec!["附件/共享 (原图).png"]
        );
        let sized = "<img width='220' src='../%E9%99%84%E4%BB%B6/%E5%85%B1%E4%BA%AB%20(%E5%8E%9F%E5%9B%BE).png' />";
        write(&v, "设计UI", "乙", sized).unwrap();
        assert!(unused_attachments(&v.0, &target).unwrap().is_empty());
    }

    #[test]
    fn 白板在用的图片在删笔记换图删领域时都保留_闲置图片照常清理() {
        let v = TempVault::new("canvas-attachment-refs");
        fs::create_dir_all(v.0.join("附件/2026-10")).unwrap();
        for name in ["文件节点", "文字节点", "分组背景", "闲置"] {
            fs::write(v.0.join(format!("附件/2026-10/{name}.png")), b"img").unwrap();
        }
        let body = [
            "![](../附件/2026-10/文件节点.png)",
            "![](../附件/2026-10/文字节点.png)",
            "![](../附件/2026-10/分组背景.png)",
            "![](../附件/2026-10/闲置.png)",
        ]
        .join("\n\n");
        let rel = write(&v, "其他", "甲", &body).unwrap();
        fs::write(
            v.0.join("灵感.canvas"),
            r#"{
              "nodes": [
                {"id": "1", "type": "file", "file": "附件/2026-10/文件节点.png"},
                {"id": "2", "type": "text", "text": "说明 ![[文字节点.png]]"},
                {"id": "3", "type": "group", "background": "附件/2026-10/分组背景.png"}
              ],
              "edges": []
            }"#,
        )
        .unwrap();

        // 删笔记路径：只清理闲置图，白板在用的三张全部留下
        assert_eq!(
            unused_attachments(&v.0, &rel).unwrap(),
            vec!["附件/2026-10/闲置.png"]
        );

        // 删领域路径：白板在领域外，领域外的白板在用的三张图不能清理
        assert_eq!(
            images_only_in_domain(&v.0, "其他"),
            vec!["附件/2026-10/闲置.png"]
        );

        // 换图路径：把笔记里的四张图全部换掉，白板在用的三张仍保留，只有闲置图待清理
        save_note_at(&v.0, &rel, "其他", "甲", "换图后的正文", &body).unwrap();
        assert_eq!(
            unreferenced_paths(&v.0, attachment_refs(&body), "").unwrap(),
            vec!["附件/2026-10/闲置.png"]
        );
        // 确认白板引用的图片不会在 clean_attachments_at 中被移走
        clean_attachments_at(
            &v.0,
            vec![
                "附件/2026-10/文件节点.png".into(),
                "附件/2026-10/文字节点.png".into(),
                "附件/2026-10/分组背景.png".into(),
            ],
            &[],
        );
        for name in ["文件节点", "文字节点", "分组背景"] {
            assert!(v.0.join(format!("附件/2026-10/{name}.png")).exists());
        }
    }

    #[test]
    fn 文件名带井号或百分号的图片_白板和别的笔记在用时保留() {
        let v = TempVault::new("canvas-hash-names");
        fs::create_dir_all(v.0.join("附件/2026-12")).unwrap();
        let names = [
            "C# 文件",
            "C# 背景",
            "C# 文字",
            "C# 笔记",
            "50%25 图",
            "C# 闲置",
        ];
        for name in names {
            fs::write(v.0.join(format!("附件/2026-12/{name}.png")), b"img").unwrap();
        }
        let body = names
            .map(|name| format!("![](<../附件/2026-12/{}.png>)", percent_encode(name)))
            .join("\n\n");
        let rel = write(&v, "其他", "C# 入门", &body).unwrap();
        write(&v, "其他", "乙", "![[C# 笔记.png]]").unwrap();
        fs::write(
            v.0.join("灵感.canvas"),
            r#"{"nodes": [
                {"type": "file", "file": "附件/2026-12/C# 文件.png"},
                {"type": "group", "background": "附件/2026-12/C# 背景.png"},
                {"type": "text", "text": "![[C# 文字.png|200]]"},
                {"type": "file", "file": "附件/2026-12/50%25 图.png"}
            ]}"#,
        )
        .unwrap();
        assert_eq!(attachment_refs(&body).len(), names.len());
        assert_eq!(
            unused_attachments(&v.0, &rel).unwrap(),
            vec!["附件/2026-12/C# 闲置.png"]
        );
    }

    #[test]
    fn 图片引用带井号后缀或百分号编码时_仍算在用() {
        let path = "附件/2026-12/C# 图 1.png";
        let other = "附件/2026-12/C# 图 2.png";
        for raw in [
            "附件/2026-12/C# 图 1.png",
            "附件/2026-12/C# 图 1.png#right",
            "附件/2026-12/C# 图 1.png#a#b",
            "附件/2026-12/C%23%20图%201.png",
            "附件/2026-12/C%23%20图%201.png#right",
            "C# 图 1.png#right",
        ] {
            assert!(canvas_file_matches(raw, path), "白板 {raw}");
            assert!(!canvas_file_matches(raw, other), "白板 {raw}");
            for text in [format!("![[{raw}]]"), format!("![[{raw}|200]]")] {
                assert!(note_uses_attachment(&text, path), "{text}");
                assert!(!note_uses_attachment(&text, other), "{text}");
            }
        }
        for text in [
            "![](<../附件/2026-12/C%23 图 1.png#right>)",
            "![](<../附件/2026-12/C# 图 1.png#right>)",
            "<img src=\"../附件/2026-12/C%23%20图%201.png#right\">",
        ] {
            assert!(note_uses_attachment(text, path), "{text}");
            assert!(!note_uses_attachment(text, other), "{text}");
        }
        // 编码过的普通文件名，没有 # 也要认得
        assert!(canvas_file_matches("附件/a%20b.png", "附件/a b.png"));
        assert!(canvas_file_matches("附件/a.png#right", "附件/a.png"));
    }

    fn note_uses_attachment(text: &str, path: &str) -> bool {
        let mut index = ReferenceIndex::default();
        index.add_note(text);
        index.uses(path)
    }

    fn canvas_file_matches(raw: &str, path: &str) -> bool {
        let mut index = ReferenceIndex::default();
        index.add_canvas_file(raw);
        index.uses(path)
    }

    #[test]
    fn 笔记很多时_删除领域要清理的图片很快算完且一张不错() {
        let v = TempVault::new("large-domain-delete");
        fs::create_dir_all(v.0.join("附件/2026-12")).unwrap();
        for domain in ["要删", "留下"] {
            fs::create_dir_all(v.0.join(domain)).unwrap();
        }
        let filler = "一段普通的正文，用来凑出真实笔记的长度。\n\n".repeat(40);
        let mut wanted = Vec::new();
        for i in 0..500 {
            let own = format!("附件/2026-12/自用{i:03}.png");
            let shared = format!("附件/2026-12/共用{i:03}.png");
            fs::write(v.0.join(&own), b"img").unwrap();
            fs::write(v.0.join(&shared), b"img").unwrap();
            fs::write(
                v.0.join(format!("要删/{i:03}.md")),
                format!("{filler}![](../{own})\n\n![](../{shared})\n"),
            )
            .unwrap();
            fs::write(
                v.0.join(format!("留下/{i:03}.md")),
                format!("{filler}![[共用{i:03}.PNG]]\n"),
            )
            .unwrap();
            wanted.push(own);
        }
        let started = std::time::Instant::now();
        let mut found = images_only_in_domain(&v.0, "要删");
        let elapsed = started.elapsed();
        found.sort();
        assert_eq!(found, wanted);
        println!("1000 篇用时 {elapsed:?}");
        // 以前按图片数乘笔记数增长，要几十秒；开发版未优化，这里只防止退回那种写法。
        assert!(elapsed.as_secs() < 5, "用时 {elapsed:?}");
    }

    #[test]
    fn 白板损坏或无法读取时不清理任何图片() {
        let v = TempVault::new("corrupted-canvas-protects-attachments");
        fs::create_dir_all(v.0.join("附件/2026-10")).unwrap();
        fs::write(v.0.join("附件/2026-10/图.png"), b"img").unwrap();
        let body = "![](../附件/2026-10/图.png)";
        let rel = write(&v, "其他", "甲", body).unwrap();

        // 1. JSON 损坏的白板
        fs::write(v.0.join("损坏.canvas"), "{ \"nodes\": [").unwrap();
        assert!(unused_attachments(&v.0, &rel).is_err());
        assert!(images_only_in_domain(&v.0, "其他").is_empty());
        save_note_at(&v.0, &rel, "其他", "甲", "正文", body).unwrap();
        assert!(unreferenced_paths(&v.0, attachment_refs(body), "").is_err());
        clean_attachments_at(&v.0, attachment_refs(body), &[]);
        assert!(v.0.join("附件/2026-10/图.png").exists());

        // 2. nodes 结构异常的白板
        fs::write(v.0.join("损坏.canvas"), r#"{"nodes": "not-an-array"}"#).unwrap();
        assert!(unreferenced_paths(&v.0, attachment_refs(body), "").is_err());

        // 3. 无法按 UTF-8 读取的白板
        fs::write(v.0.join("损坏.canvas"), [0xff, 0xfe]).unwrap();
        assert!(unreferenced_paths(&v.0, attachment_refs(body), "").is_err());
        clean_attachments_at(&v.0, attachment_refs(body), &[]);
        assert!(v.0.join("附件/2026-10/图.png").exists());

        // 4. 正常的空白板不影响清理闲置图片
        fs::write(v.0.join("损坏.canvas"), r#"{"nodes": [], "edges": []}"#).unwrap();
        assert_eq!(
            unreferenced_paths(&v.0, attachment_refs(body), "").unwrap(),
            vec!["附件/2026-10/图.png"]
        );
    }

    #[test]
    fn 收藏想法中的示例链接不能成为删除附件的依据() {
        let v = TempVault::new("thought-link");
        fs::create_dir_all(v.0.join("附件")).unwrap();
        for name in ["仅想法", "正文", "封面"] {
            fs::write(v.0.join(format!("附件/{name}.png")), "test").unwrap();
        }
        let text = concat!(
            "---\r\ncollection_thought: \"参考 ![样例](../附件/仅想法.png)\"\r\n",
            "cover: ../附件/封面.png\r\n---\r\n\r\n![](../附件/正文.png)"
        );
        let rel = write(&v, "设计", "测试", text).unwrap();
        let paths = unused_attachments(&v.0, &rel).unwrap();
        assert!(!paths.contains(&"附件/仅想法.png".to_string()));
        assert!(paths.contains(&"附件/正文.png".to_string()));
        assert!(paths.contains(&"附件/封面.png".to_string()));
        let mut index = ReferenceIndex::default();
        index.add_note(text);
        assert!(index.uses("附件/仅想法.png"));
    }

    #[test]
    fn 笔记里引用的附件_认出各种写法() {
        let text = "---
cover: \"../附件/2026-10/a.png\"
---

![](../附件/2026-10/a.png)

![说明](<../附件/2026-10/b c.png>)

![说明|330](<../附件/2026-10/b c.png>)

![网图](https://x.com/y.png)";
        assert_eq!(
            attachment_refs(text),
            vec!["附件/2026-10/a.png", "附件/2026-10/b c.png"]
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "操作真实 Mac 废纸篓，仅显式验收时运行"]
    fn native_mac_trash_restores_note_and_domain() {
        let vault = TempVault::new("native-mac-trash");
        let note = write(&vault, "其他", "Mac 撤销验收", "笔记正文").unwrap();
        let deleted = delete_note(vault.path(), note.clone(), "笔记正文".into(), None).unwrap();
        assert!(!vault.0.join(&note).exists());
        restore_note(
            vault.path(),
            note.clone(),
            deleted.images,
            deleted.recycle_ids.unwrap(),
        )
        .unwrap();
        assert_eq!(fs::read_to_string(vault.0.join(&note)).unwrap(), "笔记正文");

        let revision = domain_contents(&vault.0, "其他").unwrap().revision;
        let deleted = delete_domain_at(&vault.0, "其他", &revision).unwrap();
        assert!(!vault.0.join("其他").exists());
        restore_domain(
            vault.path(),
            "其他".into(),
            deleted.images,
            deleted.recycle_ids.unwrap(),
        )
        .unwrap();
        assert_eq!(fs::read_to_string(vault.0.join(note)).unwrap(), "笔记正文");
    }

    #[test]
    fn obsidian_registration_only_lists_existing_vaults() {
        let dir = tempfile::tempdir().unwrap();
        let obsidian = dir.path().join("obsidian");
        assert!(obsidian_vaults_at(dir.path()).is_empty());
        fs::create_dir(&obsidian).unwrap();
        let valid = dir.path().join("临时 Obsidian 库");
        fs::create_dir_all(valid.join(".obsidian")).unwrap();
        let json = serde_json::json!({"vaults": {
            "current": {"path": valid},
            "stale": {"path": dir.path().join("已移走的库")}
        }});
        fs::write(obsidian.join("obsidian.json"), json.to_string()).unwrap();
        let vaults = obsidian_vaults_at(dir.path());
        assert_eq!(vaults.len(), 1);
        assert_eq!(vaults[0].name, "临时 Obsidian 库");
        assert_eq!(Path::new(&vaults[0].path), valid);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn 删除笔记_进回收站后能原样还原_图片也回来() {
        let v = TempVault::new("trash-restore");
        let root = PathBuf::from(v.path());
        fs::create_dir_all(root.join("附件/2026-10")).unwrap();
        fs::write(root.join("附件/2026-10/还原测试.png"), b"img").unwrap();
        write(
            &v,
            "其他",
            "还原测试笔记",
            "![](../附件/2026-10/还原测试.png)

正文",
        )
        .unwrap();
        let expected = fs::read_to_string(root.join("其他/还原测试笔记.md")).unwrap();
        let images = delete_note_at(
            &root,
            "其他/还原测试笔记.md",
            &expected,
            &mut RecycleBatch::start(),
        )
        .unwrap();
        assert_eq!(images, vec!["附件/2026-10/还原测试.png".to_string()]);
        assert!(!root.join("其他/还原测试笔记.md").exists());
        assert!(!root.join("附件/2026-10/还原测试.png").exists());
        restore_note_at(&root, "其他/还原测试笔记.md", &images).unwrap();
        assert!(root.join("其他/还原测试笔记.md").is_file());
        assert_eq!(
            fs::read(root.join("附件/2026-10/还原测试.png")).unwrap(),
            b"img"
        );
        assert!(restore_note_at(&root, "../外面.md", &[]).is_err());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "操作真实 Windows 回收站，仅显式验收时运行"]
    fn native_recycle_domain_round_trip() {
        let v = TempVault::new("native-recycle-domain");
        let root = &v.0;
        fs::create_dir_all(root.join("附件/2026-10")).unwrap();
        fs::write(root.join("附件/2026-10/独占.png"), b"own-image").unwrap();
        fs::write(root.join("附件/2026-10/共享.png"), b"shared-image").unwrap();
        let text =
            "![独占](../附件/2026-10/独占.png)\n\n![共享](../附件/2026-10/共享.png)\n\n原始正文";
        let rel = write(&v, "待恢复领域", "恢复测试", text).unwrap();
        write(&v, "保留领域", "引用共享", "![](../附件/2026-10/共享.png)").unwrap();
        let original = fs::read(root.join(&rel)).unwrap();
        let revision = domain_contents(root, "待恢复领域").unwrap().revision;
        let deleted = delete_domain_at(root, "待恢复领域", &revision).unwrap();
        let dir_gone = !root.join("待恢复领域").exists();
        let own_gone = !root.join("附件/2026-10/独占.png").exists();
        let shared = fs::read(root.join("附件/2026-10/共享.png")).unwrap();
        restore_domain(
            v.path(),
            "待恢复领域".into(),
            deleted.images.clone(),
            deleted.recycle_ids.unwrap(),
        )
        .unwrap();
        assert!(deleted.existed);
        assert_eq!(deleted.notes, 1);
        assert_eq!(deleted.images, vec!["附件/2026-10/独占.png".to_string()]);
        assert!(dir_gone && own_gone);
        assert_eq!(shared, b"shared-image");
        assert_eq!(fs::read(root.join(rel)).unwrap(), original);
        assert_eq!(
            fs::read(root.join("附件/2026-10/独占.png")).unwrap(),
            b"own-image"
        );
        assert!(root.join("保留领域/引用共享.md").is_file());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "操作真实 Windows 回收站，仅显式验收时运行"]
    fn native_recycle_collision_preserves_new_file_and_allows_retry() {
        let v = TempVault::new("native-recycle-collision");
        let rel = write(&v, "其他", "同名测试", "原始内容").unwrap();
        let path = v.0.join(&rel);
        let original = fs::read(&path).unwrap();
        let images = delete_note_at(&v.0, &rel, "原始内容", &mut RecycleBatch::start()).unwrap();
        fs::write(&path, b"new-content").unwrap();
        let conflict = restore_note_at(&v.0, &rel, &images);
        let new_content = fs::read(&path).unwrap();
        // 移除的仅是本用例写入的冲突文件，随后还原回收站中的原件。
        fs::remove_file(&path).unwrap();
        restore_note_at(&v.0, &rel, &images).unwrap();
        assert!(conflict.is_err());
        assert_eq!(new_content, b"new-content");
        assert_eq!(fs::read(path).unwrap(), original);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "操作真实 Windows 回收站，仅显式验收时运行"]
    fn native_recycle_undo_restores_the_exact_deletion() {
        let vault = TempVault::new("native-recycle-exact");
        let rel = write(&vault, "其他", "同名笔记", "较早的内容").unwrap();
        let path = vault.0.join(&rel);
        let first = delete_note(vault.path(), rel.clone(), "较早的内容".into(), None).unwrap();
        fs::write(&path, "较新的内容").unwrap();
        let second = delete_note(vault.path(), rel.clone(), "较新的内容".into(), None).unwrap();
        let first_ids = first.recycle_ids.unwrap();
        let second_ids = second.recycle_ids.unwrap();
        assert_ne!(first_ids, second_ids);
        restore_note(vault.path(), rel.clone(), first.images, first_ids).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "较早的内容");
        assert!(restore_note(vault.path(), rel.clone(), vec![], second_ids.clone()).is_err());
        fs::rename(&path, vault.0.join("已恢复.md")).unwrap();
        restore_note(vault.path(), rel, second.images, second_ids).unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "较新的内容");
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "操作真实 Windows 回收站，仅显式验收时运行"]
    fn native_recycle_missing_item_does_not_partially_restore() {
        let v = TempVault::new("native-recycle-missing");
        let rel = write(&v, "其他", "缺项测试", "原始内容").unwrap();
        let original = fs::read(v.0.join(&rel)).unwrap();
        let images = delete_note_at(&v.0, &rel, "原始内容", &mut RecycleBatch::start()).unwrap();
        let missing = restore_note_at(&v.0, &rel, &["附件/从未存在.png".into()]);
        let note_still_deleted = !v.0.join(&rel).exists();
        restore_note_at(&v.0, &rel, &images).unwrap();
        assert!(missing.is_err());
        assert!(note_still_deleted);
        assert_eq!(fs::read(v.0.join(rel)).unwrap(), original);
    }

    #[test]
    fn 删除笔记_只被它用的图片一起删_别的笔记也在用的留下() {
        let v = TempVault::new("delete-note");
        let root = PathBuf::from(v.path());
        fs::create_dir_all(root.join("附件/2026-10")).unwrap();
        fs::write(root.join("附件/2026-10/own.png"), b"1").unwrap();
        fs::write(root.join("附件/2026-10/shared.png"), b"2").unwrap();
        write(
            &v,
            "其他",
            "甲",
            "![](../附件/2026-10/own.png)

![](../附件/2026-10/shared.png)",
        )
        .unwrap();
        write(&v, "设计UI", "乙", "![](../附件/2026-10/shared.png)").unwrap();
        let gone = unused_attachments(&root, "其他/甲.md").unwrap();
        assert_eq!(gone, vec!["附件/2026-10/own.png".to_string()]);
        assert!(unused_attachments(&root, "../外面.md").is_err());
    }

    #[test]
    fn edit_recovery_isolated_records_survive_reopen_and_clear_only_target() {
        let v = TempVault::new("edit-recovery");
        let dir = v.0.join("recovery");
        assert!(read_edit_recoveries_at(&dir).unwrap().is_empty());
        write_edit_recovery_at(&dir, "root-a", "note.md", Some("edit-a".into())).unwrap();
        write_edit_recovery_at(&dir, "root-b", "note.md", Some("edit-b".into())).unwrap();
        let records = read_edit_recoveries_at(&dir).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(
            records[&edit_recovery_id("root-a", "note.md").unwrap()],
            "edit-a"
        );
        write_edit_recovery_at(&dir, "root-a", "note.md", None).unwrap();
        let records = read_edit_recoveries_at(&dir).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(
            records[&edit_recovery_id("root-b", "note.md").unwrap()],
            "edit-b"
        );
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    }

    #[test]
    fn edit_recovery_corrupt_file_is_preserved_and_not_overwritten() {
        let v = TempVault::new("edit-recovery-corrupt");
        let dir = v.0.join("recovery");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("note-edits.json"), b"corrupt").unwrap();
        write_edit_recovery_at(&dir, "root", "note.md", Some("edit".into())).unwrap();
        assert_eq!(fs::read(dir.join("note-edits.json")).unwrap(), b"corrupt");
        let records = read_edit_recoveries_at(&dir).unwrap();
        assert_eq!(
            records[&edit_recovery_id("root", "note.md").unwrap()],
            "edit"
        );
        assert_eq!(records["note-edits"], "corrupt");
    }

    #[test]
    fn edit_recovery_splits_the_old_shared_file_and_isolates_damage() {
        let v = TempVault::new("edit-recovery-split");
        let dir = v.0.join("recovery");
        fs::create_dir_all(&dir).unwrap();
        let old = serde_json::json!({
            edit_recovery_key("root", "甲.md").unwrap(): "甲的修改",
            edit_recovery_key("root", "乙.md").unwrap(): "乙的修改",
        });
        fs::write(dir.join("note-edits.json"), old.to_string()).unwrap();
        assert_eq!(read_edit_recoveries_at(&dir).unwrap().len(), 2);
        assert!(!dir.join("note-edits.json").exists());
        let first = edit_recovery_id("root", "甲.md").unwrap();
        fs::write(dir.join(format!("{first}.json")), b"\xff\0").unwrap();
        write_edit_recovery_at(&dir, "root", "丙.md", Some("丙的修改".into())).unwrap();
        let records = read_edit_recoveries_at(&dir).unwrap();
        assert_eq!(records.len(), 3);
        assert_eq!(
            records[&edit_recovery_id("root", "乙.md").unwrap()],
            "乙的修改"
        );
    }

    #[test]
    fn edit_recovery_survives_process_exit() {
        if let Ok(dir) = std::env::var("CONTENTTOMD_RECOVERY_TEST_DIR") {
            let dir = PathBuf::from(dir);
            if std::env::var("CONTENTTOMD_RECOVERY_TEST_PHASE").unwrap() == "write" {
                write_edit_recovery_at(
                    &dir,
                    "isolated-vault",
                    "note.md",
                    Some("unsaved-edit".into()),
                )
                .unwrap();
                // 直接退出，不运行编辑器卸载或额外清理，验证已落盘的检查点。
                std::process::exit(0);
            }
            let records = read_edit_recoveries_at(&dir).unwrap();
            assert_eq!(
                records[&edit_recovery_id("isolated-vault", "note.md").unwrap()],
                "unsaved-edit"
            );
            return;
        }
        let v = TempVault::new("edit-recovery-process");
        for phase in ["write", "read"] {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "tests::edit_recovery_survives_process_exit",
                    "--nocapture",
                ])
                .env("CONTENTTOMD_RECOVERY_TEST_DIR", v.0.join("recovery"))
                .env("CONTENTTOMD_RECOVERY_TEST_PHASE", phase)
                .status()
                .unwrap();
            assert!(status.success());
        }
    }

    #[test]
    fn 草稿文件_写入后能列出和读回_覆盖时不留临时文件() {
        let v = TempVault::new("draft");
        let dir = v.0.join("current");
        assert!(list_draft_files(&dir).unwrap().is_empty());
        put_draft_file(&dir, "draft.json", b"{\"a\":1}").unwrap();
        put_draft_file(&dir, "image-0", b"png").unwrap();
        put_draft_file(&dir, "draft.json", b"{\"a\":2}").unwrap();
        assert_eq!(
            list_draft_files(&dir).unwrap(),
            vec!["draft.json", "image-0"]
        );
        assert_eq!(
            fs::read(latest_draft_file(&dir, "draft.json").unwrap().1).unwrap(),
            b"{\"a\":2}"
        );
        assert_eq!(
            fs::read_dir(dir.join(".versions/draft.json"))
                .unwrap()
                .count(),
            1
        );
    }

    #[test]
    fn 费用记录_逐行追加_不接受多行() {
        let v = TempVault::new("usage");
        let path = v.0.join("usage.jsonl");
        append_line(&path, "{\"a\":1}").unwrap();
        append_line(&path, "{\"a\":2}").unwrap();
        assert!(append_line(&path, "x\ny").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"a\":1}\n{\"a\":2}\n");
    }

    #[test]
    fn 草稿文件名带路径时拒绝() {
        let v = TempVault::new("draft-escape");
        let dir = v.0.join("current");
        for name in ["..", r"..\x", "a/b", ""] {
            assert!(put_draft_file(&dir, name, b"x").is_err(), "应拒绝 {name}");
        }
    }

    #[test]
    fn 名称里带路径时拒绝写入_不越出收藏库() {
        let v = TempVault::new("escape");
        for (domain, title) in [
            ("..", "x"),
            ("为人处世", r"..\..\x"),
            ("a/b", "x"),
            ("为人处世", "C:x"),
            ("", "x"),
        ] {
            assert!(
                write(&v, domain, title, "内容").is_err(),
                "应拒绝 {domain} / {title}"
            );
        }
        assert_eq!(fs::read_dir(&v.0).unwrap().count(), 0);
    }

    #[test]
    fn 收藏库文件夹不存在时报错() {
        let err = write_note(
            r"Z:\不存在的收藏库".into(),
            "其他".into(),
            "t".into(),
            "c".into(),
        );
        assert!(err.unwrap_err().contains("找不到了"));
    }

    #[test]
    fn tag_scan_stops_at_frontmatter_boundary() {
        let header = "\u{feff}---\r\ntags: '#笔记，#设计'\r\n---\r\n";
        let text = format!("{header}正文\n---\ntags: [正文中的示例]");
        let mut reader = std::io::Cursor::new(text);
        let properties = read_tag_header(&mut reader).unwrap();
        assert_eq!(reader.position() as usize, header.len());
        assert_eq!(
            parse_note_snapshot("笔记.md", properties).unwrap().tags,
            ["笔记", "设计"]
        );
        assert!(read_tag_header(&b"---\ntags: [a]"[..]).unwrap().is_empty());
    }

    #[test]
    fn 读取已有标签_按使用次数排序() {
        let v = TempVault::new("tags");
        write(
            &v,
            "为人处世",
            "a",
            "---\ntitle: \"a\"\ntags: [\"读书笔记\", \"职场沟通\"]\n---\n\n正文",
        )
        .unwrap();
        write(
            &v,
            "品牌商业",
            "b",
            "---\ntags:\n  - 读书笔记\n  - 品牌营销\n---\n正文",
        )
        .unwrap();
        write(&v, "其他", "c", "没有 frontmatter 的笔记").unwrap();
        fs::write(v.0.join("其他/d.md"), "---\ntags: '#单个标签'\n---\n").unwrap();
        assert_eq!(
            list_vault_tags(v.path()),
            vec!["读书笔记", "单个标签", "品牌营销", "职场沟通"]
        );
    }

    #[test]
    fn collection_inspection_reads_names_without_changing_notes() {
        let v = TempVault::new("inspect-collection");
        let empty = inspect_collection(v.path()).unwrap();
        assert!(!empty.has_notes);
        assert!(empty.domains.is_empty());
        for name in ["设计UI", "其他", "附件", ".obsidian"] {
            fs::create_dir_all(v.0.join(name)).unwrap();
        }
        fs::write(v.0.join("附件/忽略.md"), "附件不是笔记").unwrap();
        fs::write(v.0.join(".obsidian/忽略.md"), "内部文件").unwrap();
        let dirs = inspect_collection(v.path()).unwrap();
        assert_eq!(dirs.domains, vec!["其他", "设计UI"]);
        assert!(!dirs.has_notes);
        let note = v.0.join("设计UI/已有.MD");
        fs::write(&note, [0xff, 0xfe]).unwrap();
        assert!(inspect_collection(v.path()).unwrap().has_notes);
        assert_eq!(fs::read(&note).unwrap(), vec![0xff, 0xfe]);
        fs::remove_file(note).unwrap();
        fs::write(v.0.join("根目录.md"), "已有根目录笔记").unwrap();
        assert!(inspect_collection(v.path()).unwrap().has_notes);
        assert!(inspect_collection(v.0.join("不存在").to_string_lossy().into_owned()).is_err());
    }

    #[test]
    fn obsidian_链接里的路径被完整编码() {
        assert_eq!(
            percent_encode(r"D:\库\a b.md"),
            "D%3A%5C%E5%BA%93%5Ca%20b.md"
        );
        assert_eq!(
            obsidian_note_url(Path::new("/Users/test/示例库/a b#1.md")),
            "obsidian://open?path=%2FUsers%2Ftest%2F%E7%A4%BA%E4%BE%8B%E5%BA%93%2Fa%20b%231.md"
        );
    }

    #[test]
    fn 图片写进附件按月分文件夹_重名不覆盖() {
        let v = TempVault::new("att");
        let a = save_attachment(&v.path(), "2026-10", "2026-10-20-标题-1.png", b"one").unwrap();
        let b = save_attachment(&v.path(), "2026-10", "2026-10-20-标题-1.png", b"two").unwrap();
        assert_eq!(a, "附件/2026-10/2026-10-20-标题-1.png");
        assert_eq!(b, "附件/2026-10/2026-10-20-标题-1-2.png");
        assert_eq!(fs::read(v.0.join(&a)).unwrap(), b"one");
        assert!(save_attachment(&v.path(), "..", "x.png", b"x").is_err());
        assert!(save_attachment(&v.path(), "2026-10", "../x.png", b"x").is_err());
    }

    #[test]
    fn 只能删除附件里的图片() {
        let v = TempVault::new("rm");
        let a = save_attachment(&v.path(), "2026-10", "a.png", b"x").unwrap();
        fs::write(v.0.join("笔记.md"), "x").unwrap();
        assert!(remove_attachment(v.path(), "笔记.md".into()).is_err());
        assert!(remove_attachment(v.path(), "附件/../笔记.md".into()).is_err());
        remove_attachment(v.path(), a.clone()).unwrap();
        assert!(!v.0.join(&a).exists());
    }

    #[test]
    fn 请求头参数解码() {
        assert_eq!(
            percent_decode("%E9%99%84%E4%BB%B6-1.png").unwrap(),
            "附件-1.png"
        );
        assert_eq!(percent_decode("a%20b").unwrap(), "a b");
    }

    #[test]
    fn 仓库清单只列出还在且有_obsidian_的文件夹() {
        let v = TempVault::new("obsidian-list");
        let good = v.0.join("我的笔记");
        fs::create_dir_all(good.join(".obsidian")).unwrap();
        let plain = v.0.join("普通");
        fs::create_dir_all(&plain).unwrap();
        let json = serde_json::json!({ "vaults": {
            "a": { "path": good.to_string_lossy(), "ts": 1 },
            "b": { "path": plain.to_string_lossy(), "ts": 2 },
            "c": { "path": v.0.join("删掉了").to_string_lossy(), "ts": 3 }
        }})
        .to_string();
        let list = parse_obsidian_vaults(&json);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "我的笔记");
        assert_eq!(list[0].path, good.to_string_lossy());
        assert!(parse_obsidian_vaults("不是 json").is_empty());
    }

    #[test]
    fn 收藏库原文版本只检查文字附件并识别变化() {
        let v = TempVault::new("original-versions");
        fs::create_dir_all(v.0.join("附件")).unwrap();
        let path = v.0.join("附件/原文.txt");
        fs::write(&path, "首次").unwrap();
        let versions = || {
            original_versions(
                v.path(),
                vec![
                    "附件/原文.txt".into(),
                    "附件/丢失.txt".into(),
                    "附件/../附件/原文.txt".into(),
                    "附件/图片.png".into(),
                ],
            )
        };
        let first = versions();
        assert!(first[0].is_some());
        assert_eq!(first[1..], [None, None, None]);
        assert_eq!(first, versions());
        // 同步软件可能就地修改，也可能用同名新文件替换，并把时间恢复成原值。
        let time = path.metadata().unwrap().modified().unwrap();
        let synced = |dest: &Path, content: &str| {
            fs::write(dest, content).unwrap();
            fs::File::options()
                .write(true)
                .open(dest)
                .unwrap()
                .set_modified(time)
                .unwrap();
        };
        synced(&path, "改写");
        let second = versions();
        assert_ne!(first[0], second[0]);
        let temp = path.with_extension("part");
        synced(&temp, "替换");
        fs::rename(temp, &path).unwrap();
        assert_ne!(second[0], versions()[0]);
        fs::write(&path, "增加一句话").unwrap();
        assert_ne!(first[0], versions()[0]);
    }

    #[test]
    fn list_reuses_only_unchanged_readable_notes() {
        let v = TempVault::new("note-refresh");
        for name in ["未变", "修改", "移走", "删除", "损坏"] {
            fs::write(v.0.join(format!("{name}.md")), "第一版").unwrap();
        }
        let first = list_notes(v.path(), None).unwrap();
        let known: HashMap<_, _> = first
            .notes
            .iter()
            .enumerate()
            .map(|(i, n)| (n.path.clone(), (n.version.clone(), i)))
            .collect();
        let same = list_notes(v.path(), Some(known.clone())).unwrap();
        assert!(same.notes.is_empty());
        assert_eq!(same.order.iter().flatten().count(), 5);
        // 同步工具原位改成等长内容后，有时会把修改时间恢复到原值。
        let path = v.0.join("修改.md");
        let time = path.metadata().unwrap().modified().unwrap();
        fs::write(&path, "第二版").unwrap();
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
        fs::rename(v.0.join("移走.md"), v.0.join("新名.md")).unwrap();
        fs::remove_file(v.0.join("删除.md")).unwrap();
        fs::write(v.0.join("损坏.md"), [0xff]).unwrap();
        fs::write(v.0.join("新增.md"), "新正文").unwrap();
        let diff = list_notes(v.path(), Some(known)).unwrap();
        let reused: Vec<_> = diff
            .order
            .iter()
            .flatten()
            .map(|&i| first.notes[i].path.as_str())
            .collect();
        assert_eq!(reused, ["未变.md"]);
        assert_eq!(diff.failed, ["损坏.md"]);
        assert_eq!(diff.order.len(), 4);
        let changed: HashMap<_, _> = diff
            .notes
            .iter()
            .map(|n| (n.path.as_str(), n.body.trim()))
            .collect();
        assert_eq!(
            changed,
            HashMap::from([
                ("修改.md", "第二版"),
                ("新名.md", "第一版"),
                ("新增.md", "新正文")
            ])
        );
    }

    #[test]
    fn collection_facts_match_list_without_private_content() {
        let v = TempVault::new("collection-facts");
        write(
            &v,
            "设计",
            "标题",
            "---\ncreated: 2024-02-29\ntype: 图片\n---\n正文",
        )
        .unwrap();
        let facts = collection_facts(v.path()).unwrap();
        let list = list_notes(v.path(), None).unwrap();
        assert_eq!(facts.failed, list.failed.len());
        assert_eq!(facts.notes.len(), 1);
        let n = &list.notes[0];
        assert_eq!(
            serde_json::to_value(&facts.notes[0]).unwrap(),
            serde_json::json!({"domain":n.domain,"created":n.created,"kind":n.kind})
        );
    }

    #[test]
    fn 收藏时的想法保留多行且不混入正文和其他属性() {
        let v = TempVault::new("collection-thought");
        let thought = "  留下这一点\n---\n# 引号 \" 和路径 \\\n";
        let text = format!(
            "---\ncollection_thought: {}\naliases: [别名]\n---\n\n正文",
            serde_json::to_string(thought).unwrap()
        );
        write(&v, "设计", "测试", &text).unwrap();
        let note = parse_note_snapshot("设计/测试.md", text).unwrap();
        assert_eq!(
            serde_json::to_value(&note).unwrap()["collectionThought"],
            thought
        );
        assert_eq!(note.extra.trim(), "aliases: [别名]");
        let list = list_notes(v.path(), None).unwrap();
        assert_eq!(
            serde_json::to_value(&list.notes[0]).unwrap()["collectionThought"],
            thought
        );
        assert_eq!(list.notes[0].body.trim(), "正文");
    }

    #[test]
    fn 收藏库列表读取根目录和领域文件夹的笔记() {
        let v = TempVault::new("list-notes");
        write(
            &v,
            "设计UI",
            "配色",
            "---\ntitle: \"Dribbble 配色\"\ndomain: \"设计UI\"\ntags: [\"配色\", \"UI\"]\nkeywords: [\"仪表盘\"]\nauthor: 林夏\nplatform: 设计周报\nsource: https://example.org/design\ntranscript: ../附件/2026-10/原文.txt\ntype: 视频\nmode: 要点提炼\ncreated: 2026-10-18\ncover: \"附件/2026-10/a.png\"\n---\n\n正文第一段",
        )
        .unwrap();
        write(&v, "为人处世", "没有属性", "只有正文").unwrap();
        fs::create_dir_all(v.0.join("附件").join("2026-10")).unwrap();
        fs::write(v.0.join("附件").join("2026-10").join("说明.md"), "不是笔记").unwrap();
        fs::create_dir_all(v.0.join(".obsidian")).unwrap();
        fs::write(v.0.join(".obsidian").join("x.md"), "隐藏").unwrap();
        fs::write(v.0.join("最外层.md"), "不在领域文件夹里").unwrap();
        fs::write(v.0.join("设计UI").join("坏的.md"), [0xff, 0xfe, 0x00]).unwrap();

        let list = list_notes(v.path(), None).unwrap();
        let mut notes = list.notes;
        notes.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(notes.len(), 3);
        let n = &notes[0];
        assert_eq!(n.path, "为人处世/没有属性.md");
        assert_eq!(n.title, "没有属性"); // 没有 frontmatter 时用文件名
        assert_eq!(n.domain, "为人处世");
        assert_eq!(n.body, "只有正文");
        assert_eq!(notes[1].path, "最外层.md");
        assert_eq!(notes[1].domain, "其他");
        let n = &notes[2];
        assert_eq!(n.path, "设计UI/配色.md");
        assert_eq!(n.title, "Dribbble 配色");
        assert_eq!(n.tags, ["配色", "UI"]);
        assert_eq!(n.keywords, ["仪表盘"]);
        assert_eq!(n.author, "林夏");
        assert_eq!(n.platform, "设计周报");
        assert_eq!(n.source, "https://example.org/design");
        assert_eq!(n.transcript, "../附件/2026-10/原文.txt");
        assert_eq!((n.kind.as_str(), n.mode.as_str()), ("视频", "要点提炼"));
        assert_eq!(n.created, "2026-10-18");
        assert_eq!(n.cover, "附件/2026-10/a.png");
        assert_eq!(n.body.trim(), "正文第一段");
        assert_eq!(list.failed, ["设计UI/坏的.md"]);
        assert!(list_notes(v.0.join("不存在").to_string_lossy().into_owned(), None).is_err());
    }

    #[test]
    fn 封面只能读附件文件夹里的() {
        let v = TempVault::new("read-cover");
        fs::create_dir_all(v.0.join("附件").join("2026-10")).unwrap();
        fs::write(v.0.join("附件").join("2026-10").join("a.png"), [1u8, 2, 3]).unwrap();
        fs::write(v.0.join("秘密.txt"), "x").unwrap();
        assert_eq!(
            cover_bytes(&v.path(), "附件/2026-10/a.png").unwrap(),
            [1u8, 2, 3]
        );
        assert!(cover_bytes(&v.path(), "秘密.txt").is_err());
        assert!(cover_bytes(&v.path(), "附件/../秘密.txt").is_err());
    }

    #[test]
    fn 列出仓库里的文件夹_跳过隐藏的() {
        let v = TempVault::new("list-folders");
        for d in [
            ".obsidian/plugins",
            ".trash",
            "收藏/抖音",
            "工作",
            "a/b/c/d",
        ] {
            fs::create_dir_all(v.0.join(d)).unwrap();
        }
        fs::write(v.0.join("笔记.md"), "x").unwrap();
        assert_eq!(
            list_subfolders(v.path()),
            ["a", "a/b", "a/b/c", "工作", "收藏", "收藏/抖音"]
        );
    }

    #[test]
    fn 子文件夹建在仓库里_不能跳出去() {
        let v = TempVault::new("subfolder");
        ensure_subfolder(v.path(), "收藏/抖音".into()).unwrap();
        assert!(v.0.join("收藏").join("抖音").is_dir());
        assert!(ensure_subfolder(v.path(), "../外面".into()).is_err());
        assert!(ensure_subfolder(v.path(), "C:/Windows".into()).is_err());
        assert!(!v.0.parent().unwrap().join("外面").exists());
    }
}

#[test]
fn reject_hidden_and_reserved_note_targets() {
    for name in ["附件", ".学习", "AUX", "CoN.txt", "LPT².log", "资料."] {
        assert!(check_domain_target(name).is_err(), "{name}");
    }
    assert!(check_domain_target("COM10").is_ok());
}
