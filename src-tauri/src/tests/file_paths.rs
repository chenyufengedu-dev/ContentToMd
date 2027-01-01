use super::*;

#[test]
fn attachment_open_only_launches_recognized_documents_and_media() {
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    fs::create_dir(root.join("附件")).unwrap();
    for name in [
        "会议纪要.pdf.BaT",
        "工具.exe",
        "工具.cmd",
        "运行.ps1",
        "脚本.vbs",
        "网页.hta",
        "快捷方式.lnk",
        "链接.url",
        "安装.msi",
        "启动.command",
        "设置.terminal",
        "脚本.sh",
        "安装.pkg",
        "脚本.js",
        "未标注",
        "未知.abc",
        "表格.xlsm",
        "网页.html",
    ] {
        let rel = format!("附件/{name}");
        fs::write(root.join(&rel), []).unwrap();
        for obsidian in [false, true] {
            assert_eq!(
                note_target(root, &rel, obsidian).unwrap().1,
                NoteAction::Reveal,
                "{name}"
            );
        }
    }
    for name in [
        "会议 纪要.PDF",
        "记录.docx",
        "文稿.txt",
        "笔记.md",
        "示意图.JpEg",
        "照片.png",
        "原声.m4a",
        "片段.mp3",
        "会议.wav",
        "教程.mp4",
        "拍摄.MOV",
    ] {
        let rel = format!("附件/{name}");
        let file = root.join(&rel);
        fs::write(&file, []).unwrap();
        assert_eq!(
            note_target(root, &rel, false).unwrap(),
            (file, NoteAction::Open)
        );
    }
    fs::write(root.join("自用笔记.MD"), []).unwrap();
    assert_eq!(
        note_target(root, "自用笔记.MD", true).unwrap().1,
        NoteAction::Obsidian
    );
    assert!(note_target(root, "附件/缺失.pdf", false).is_err());
    assert!(note_target(root, "附件/../自用笔记.MD", false).is_err());
}

#[cfg(target_os = "macos")]
#[test]
fn attachment_open_does_not_launch_finder_aliases_named_like_documents() {
    use rustix::fs::{lsetxattr, XattrFlags};
    let vault = tempfile::tempdir().unwrap();
    let file = vault.path().join("别名.pdf");
    fs::write(&file, []).unwrap();
    let mut info = [0; 32];
    info[8] = 0x80;
    lsetxattr(&file, "com.apple.FinderInfo", &info, XattrFlags::empty()).unwrap();
    assert_eq!(
        note_target(vault.path(), "别名.pdf", false).unwrap().1,
        NoteAction::Reveal
    );
}

#[cfg(windows)]
#[test]
fn attachment_open_does_not_treat_url_syntax_as_a_document() {
    let vault = tempfile::tempdir().unwrap();
    for name in ["记录#旧版.pdf", "记录%20旧版.pdf"] {
        fs::write(vault.path().join(name), []).unwrap();
        assert_eq!(
            note_target(vault.path(), name, false).unwrap().1,
            NoteAction::Reveal
        );
    }
}

#[cfg(unix)]
#[test]
fn attachment_open_handles_bundles_executable_permissions_and_links() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let vault = tempfile::tempdir().unwrap();
    let root = vault.path();
    fs::create_dir_all(root.join("附件/会议.pdf.app")).unwrap();
    let file = root.join("附件/标记为可执行.pdf");
    fs::write(&file, []).unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    symlink(&file, root.join("附件/链接.pdf")).unwrap();
    for rel in [
        "附件/会议.pdf.app",
        "附件/标记为可执行.pdf",
        "附件/链接.pdf",
    ] {
        assert_eq!(
            note_target(root, rel, false).unwrap().1,
            NoteAction::Reveal,
            "{rel}"
        );
    }
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("测试.pdf"), []).unwrap();
    symlink(outside.path(), root.join("附件/库外")).unwrap();
    assert!(note_target(root, "附件/库外/测试.pdf", false).is_err());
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

#[cfg(unix)]
pub(super) fn directory_link(target: &Path, link: &Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[cfg(windows)]
pub(super) fn directory_link(target: &Path, link: &Path) {
    use std::os::windows::process::CommandExt;
    let result = std::process::Command::new("cmd.exe")
        .args(["/C", "mklink", "/J"])
        .arg(link)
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

#[cfg(windows)]
#[test]
fn path_boundary_junction_cannot_escape_vault() {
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
        directory_link(target, &link);
    }
    assert!(inside_root(&root, "domain/a.md").is_err());
    assert!(inside_root(&root, "internal/new.md").is_ok());
    assert!(read_note_at(&root, "domain/a.md").is_err());
    assert!(save_note_at(&root, "domain/a.md", "safe", "a", "bad", "").is_err());
    assert!(cover_bytes(&root.to_string_lossy(), "附件/a.png").is_err());
    assert!(save_attachment(&root.to_string_lossy(), "2026-10", "x.png", b"bad").is_err());
    assert!(domain_contents(&root, "domain").is_err());
    assert!(delete_domain_at(&root, "domain", "").is_err());
    assert!(delete_note_at(&root, "domain/a.md", "external", &mut RecycleBatch::start()).is_err());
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
    assert!(ensure_subfolder(root.to_string_lossy().into_owned(), "domain/new".into()).is_err());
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
fn reject_hidden_and_reserved_note_targets() {
    for name in ["附件", ".学习", "AUX", "CoN.txt", "LPT².log", "资料."] {
        assert!(check_domain_target(name).is_err(), "{name}");
    }
    assert!(check_domain_target("COM10").is_ok());
}
