use super::*;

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
