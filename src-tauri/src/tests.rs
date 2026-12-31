mod attachment_changes;
mod collection_changes;
mod deletion;
mod file_paths;
mod folder_changes;
mod note_changes;

use super::*;
use crate::attachments::*;
use crate::collection::*;
use crate::collection_watch::*;
use crate::domains::*;
use crate::drafts::*;
use crate::external::*;
use crate::file_io::*;
use crate::note_read::*;
use crate::note_save::*;
use crate::recycle::*;

#[test]
fn attachments_folder_found_and_moved_back() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_string_lossy().into_owned();
    assert_eq!(locate_attachments(root.clone()).kind, "missing");
    std::fs::create_dir_all(dir.path().join("工作/附件/2026-12")).unwrap();
    let found = locate_attachments(root.clone());
    assert_eq!(
        (found.kind, found.folder.as_deref()),
        ("moved", Some("工作"))
    );
    assert!(restore_attachments(root.clone(), "../工作".into()).is_err());
    restore_attachments(root.clone(), "工作".into()).unwrap();
    assert!(dir.path().join("附件/2026-12").is_dir());
    assert_eq!(locate_attachments(root.clone()).kind, "ok");
    std::fs::create_dir_all(dir.path().join("工作/附件")).unwrap();
    assert!(restore_attachments(root, "工作".into()).is_err());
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
        let p =
            std::env::temp_dir().join(format!("contenttomd-test-{name}-{}", std::process::id()));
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

fn note_uses_attachment(text: &str, path: &str) -> bool {
    let mut index = ReferenceIndex::default();
    index.add_note(text);
    index.uses(path)
}
