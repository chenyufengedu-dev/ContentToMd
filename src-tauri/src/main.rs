// 发布版不弹出控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_log;
mod attachments;
mod collection;
mod collection_watch;
mod domains;
mod drafts;
mod external;
mod file_io;
mod note_read;
mod note_save;
mod recycle;
mod usage;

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

use attachments::attachment_upload_id;
use collection_watch::CollectionWatcher;
#[cfg(target_os = "macos")]
use file_io::inside_root;
use file_io::{
    add_notice, app_file_msg, io_msg, pending_file, publish_new_file, text_digest, write_durable,
};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use usage::append_line;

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

#[cfg(target_os = "macos")]
use tauri::Emitter;
use tauri::Manager;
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
    external::open_system_path(&dir)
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
            collection::dir_exists,
            collection::locate_attachments,
            collection::restore_attachments,
            collection::inspect_collection,
            collection_watch::watch_collection,
            ensure_prompts,
            note_save::write_note,
            attachments::write_attachment,
            attachments::cleanup_attachment_parts,
            domains::restore_renamed_notes,
            collection::check_collection_folder,
            reset_config,
            open_data_folder,
            app_log::write_log,
            attachments::remove_attachment,
            collection::list_vault_tags,
            external::open_note,
            external::reveal_note_file,
            external::open_link,
            external::list_obsidian_vaults,
            collection::ensure_subfolder,
            collection::list_subfolders,
            collection::list_notes,
            collection::collection_facts,
            collection_watch::original_versions,
            collection_watch::read_cover,
            note_read::read_note,
            note_read::parse_note_snapshot,
            note_read::find_moved_note,
            note_save::save_note,
            note_save::clean_replaced_attachments,
            recycle::delete_note,
            recycle::restore_note,
            domains::count_domain_notes,
            domains::rename_domain,
            domains::delete_domain,
            domains::restore_domain,
            drafts::draft_write,
            drafts::draft_list,
            drafts::draft_read,
            drafts::draft_clear,
            drafts::edit_recovery_list,
            drafts::edit_recovery_write,
            drafts::edit_recovery_media,
            usage::usage_append,
            usage::usage_read
        ])
        .build(context)
        .expect("启动失败")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                #[cfg(any(windows, target_os = "macos"))]
                app.state::<media::MediaImports>().shutdown();
                note_save::clean_replaced_attachments();
            }
        });
}

#[cfg(test)]
mod tests;
