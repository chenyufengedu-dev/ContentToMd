use std::fs;
use std::path::{Path, PathBuf};

// ---------------- 收藏库 ----------------

/// 名字里不能带路径分隔符或“..”，保证只写在收藏库里面（方案第 10.5 节）
pub(super) fn check_segment(s: &str) -> Result<(), String> {
    if s.is_empty() || s.contains(['\\', '/', ':']) || s == "." || s == ".." {
        return Err(format!("名称“{s}”不合法"));
    }
    Ok(())
}

pub(super) fn check_output_name(name: &str) -> Result<(), String> {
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

pub(super) fn check_domain_target(name: &str) -> Result<(), String> {
    if name == "附件" {
        return Err("“附件”不能用作领域，请选择其他领域。".into());
    }
    check_output_name(name)
}

/// 另存副本时可以放在领域的子文件夹里。子文件夹是用户自己建的，名称不要求两端通用。
pub(super) fn check_note_folder(folder: &str) -> Result<(), String> {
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
pub(super) fn ensure_inside(root: &std::path::Path, path: &std::path::Path) -> Result<(), String> {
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
pub(super) fn publish_new_file(
    tmp: &std::path::Path,
    target: &std::path::Path,
) -> std::io::Result<()> {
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
pub(super) fn lacks_rename_flags(error: rustix::io::Errno) -> bool {
    use rustix::io::Errno;
    matches!(error, Errno::NOTSUP | Errno::OPNOTSUPP | Errno::NOSYS)
}

/// 先独占建一个空的占住名字，再把写好的内容换上去：别的程序抢先建了同名文件时报错，不覆盖。
#[cfg(any(target_os = "macos", test))]
pub(super) fn publish_by_reserving(tmp: &Path, target: &Path) -> std::io::Result<()> {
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

pub(super) fn pending_file(
    dir: &std::path::Path,
    bytes: &[u8],
) -> Result<tempfile::TempPath, String> {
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

pub(super) fn publish_numbered(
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

pub(super) fn numbered_filename(name: &str, n: u32) -> String {
    if n == 1 {
        return name.to_string();
    }
    match name.rsplit_once('.') {
        Some((stem, ext)) => format!("{stem}-{n}.{ext}"),
        None => format!("{name}-{n}"),
    }
}

pub(super) fn io_msg(path: &std::path::Path, e: std::io::Error) -> String {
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
pub(super) fn add_notice(message: &str, notice: &str) -> String {
    let (first, detail) = message.split_once('\n').unwrap_or((message, ""));
    let first = first.trim_end_matches('。');
    let gap = if detail.is_empty() { "" } else { "\n" };
    format!("{first}。{notice}{gap}{detail}")
}

/// 第一行给用户看，第二行起是系统给的原因，由界面放进“复制错误信息”。
pub(super) fn read_msg(path: &std::path::Path, e: std::io::Error) -> String {
    format!(
        "无法读取文件，请检查文件是否已移动或被占用。\n{}：{e}",
        path.display()
    )
}

/// 软件自己的文件（设置、密钥、整理指令、引导记录）读写失败，多半发生在启动时，那时只能靠这句话知道怎么办。
/// action 是“读取”或“写入”；第二行起是系统给的原因。
pub(super) fn app_file_msg(action: &str, what: &str, path: &Path, e: std::io::Error) -> String {
    use std::io::ErrorKind::*;
    let why = match e.kind() {
        PermissionDenied => format!("没有权限{action}{what}，请修改权限后重试。"),
        StorageFull => format!("磁盘空间不足，无法{action}{what}，请清理后重试。"),
        _ if e.raw_os_error() == Some(32) => format!("{what}正被其他程序占用，请关闭后重试。"),
        _ => format!("无法{action}{what}，请重试。"),
    };
    format!("{why}\n{}：{e}", path.display())
}

/// 相对存放文件夹的路径必须落在存放文件夹里面（不能有“..”、不能是绝对路径）
pub(super) fn inside_root(root: &std::path::Path, rel: &str) -> Result<PathBuf, String> {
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

pub(super) fn text_digest(key: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(key.as_bytes()))
}
