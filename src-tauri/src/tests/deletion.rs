use super::*;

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
    let text = "![独占](../附件/2026-10/独占.png)\n\n![共享](../附件/2026-10/共享.png)\n\n原始正文";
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
