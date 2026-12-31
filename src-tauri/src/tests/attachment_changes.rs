use super::*;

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
