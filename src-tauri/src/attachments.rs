use crate::file_io::{
    check_segment, ensure_inside, inside_root, io_msg, numbered_filename, pending_file,
    publish_numbered, read_msg,
};
use crate::note_read::{note_parts, split_frontmatter};
use std::fs;
use std::path::{Path, PathBuf};

/// 写入一张图片：收藏库/附件/年-月/文件名（方案第 10.2、10.4 节）。重名时在扩展名前加 -2、-3……绝不覆盖；
/// 先写临时文件再改名。返回相对收藏库的路径，比如 附件/2026-10/2026-10-20-标题-1.png
pub(super) fn save_attachment(
    vault: &str,
    month: &str,
    name: &str,
    bytes: &[u8],
) -> Result<String, String> {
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

pub(super) fn attachment_upload_id(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(super) fn cleanup_attachment_parts_at(root: &std::path::Path) -> Result<(), String> {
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
pub(super) fn cleanup_attachment_parts(root: String) -> Result<(), String> {
    cleanup_attachment_parts_at(std::path::Path::new(&root))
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
pub(super) fn write_attachment(request: tauri::ipc::Request<'_>) -> Result<String, String> {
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
pub(super) fn remove_attachment(vault: String, rel_path: String) -> Result<(), String> {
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

pub(super) fn percent_decode(s: &str) -> Result<String, String> {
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

/// 笔记里引用的收藏库内图片（相对存放文件夹，如 附件/2026-10/a.png）：认标准图片写法和属性里的 cover，
/// 写法里的 ../ 去掉；网址和别处的图不算
pub(super) fn attachment_refs(text: &str) -> Vec<String> {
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
                // 只认软件写出的回听文件，错误的自定义属性不能让普通附件随笔记一起被移走。
                if let Some(link) = props
                    .get("contenttomd_timing")
                    .and_then(serde_json::Value::as_str)
                {
                    if link
                        .rsplit_once("/回听-")
                        .and_then(|(_, name)| name.strip_suffix(".json"))
                        .is_some_and(attachment_upload_id)
                    {
                        add(link);
                    }
                }
            }
        }
    }
    out
}

/// 遍历收藏库里指定扩展名的文件（跳过隐藏项和顶层「附件」目录）。
pub(super) fn all_vault_paths(
    root: &std::path::Path,
    extensions: &[&str],
) -> Result<Vec<String>, String> {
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
pub(super) fn all_note_paths(root: &std::path::Path) -> Result<Vec<String>, String> {
    all_vault_paths(root, &["md"])
}

/// 一批笔记和白板引用到的附件。先整理成清单再逐张查，笔记和图片再多也只解析一遍。
/// 不分英文大小写：完整路径，或 Obsidian 只写文件名的引用。
#[derive(Default)]
pub(super) struct ReferenceIndex {
    pub(super) paths: std::collections::HashSet<String>,
    pub(super) names: std::collections::HashSet<String>,
}

impl ReferenceIndex {
    pub(super) fn read<'a>(
        root: &Path,
        files: impl IntoIterator<Item = &'a String>,
    ) -> Result<Self, String> {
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

    pub(super) fn add_note(&mut self, text: &str) {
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

    pub(super) fn add_canvas_file(&mut self, raw: &str) {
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

    pub(super) fn add_canvas(&mut self, text: &str) -> Result<(), String> {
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

    pub(super) fn uses(&self, path: &str) -> bool {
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
pub(super) fn unused_attachments(root: &std::path::Path, rel: &str) -> Result<Vec<String>, String> {
    let path = inside_root(root, rel)?;
    let text = fs::read_to_string(&path).map_err(|e| read_msg(&path, e))?;
    unreferenced_attachments(root, &text, rel)
}

pub(super) fn unreferenced_attachments(
    root: &std::path::Path,
    text: &str,
    excluded_note: &str,
) -> Result<Vec<String>, String> {
    unreferenced_paths(root, attachment_refs(text), excluded_note)
}

pub(super) fn unreferenced_paths(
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

pub(super) fn can_scan_attachment_scope(root: &std::path::Path) -> bool {
    // 收藏库只是 Obsidian 仓库中的子文件夹时，其他笔记也可能引用这些附件。
    root.ancestors()
        .skip(1)
        .filter(|dir| !dir.as_os_str().is_empty())
        .all(|dir| {
            fs::metadata(dir.join(".obsidian"))
                .is_err_and(|err| err.kind() == std::io::ErrorKind::NotFound)
        })
}
