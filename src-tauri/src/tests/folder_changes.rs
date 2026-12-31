use super::*;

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
