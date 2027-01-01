use super::*;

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
    assert!(matches!(saved, Ok(NoteSaveResult::BothKept { path, .. }) if path == "新领域/记录.md"));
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
    let replay = "附件/2027-01/回听-0123456789abcdef0123456789abcdef.json";
    let md = format!("---\ncontenttomd_audio: ../附件/访谈.m4a\ncontenttomd_range: [2.5, 10]\ncontenttomd_timing: ../{replay}\n---\n");
    let note = parse_note_snapshot("设计/访谈.md", md.clone()).unwrap();
    assert_eq!(note.audio, "../附件/访谈.m4a");
    assert_eq!(note.media_range, Some(serde_json::json!([2.5, 10])));
    assert!(note_uses_attachment(&md, "附件/访谈.m4a"));
    assert!(note_uses_attachment(&md, replay));
    assert_eq!(note.timing_path, format!("../{replay}"));
    assert!(note.extra.is_empty());
    for other in ["附件/文档.pdf", "附件/明细.json"] {
        assert!(!note_uses_attachment(&md.replace(replay, other), other));
    }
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
