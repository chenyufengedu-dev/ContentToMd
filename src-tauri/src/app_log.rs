//! 意外错误的本机日志：每天一个文件，保留 14 天，只供用户反馈问题时查看，不上传。

use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

const KEEP: Duration = Duration::from_secs(14 * 24 * 60 * 60);

pub fn folder(data: &Path) -> PathBuf {
    data.join("logs")
}

/// 启动时清掉过期日志；程序自身崩溃时只记代码位置，不记内容。
pub fn start() {
    let Ok(data) = super::data_dir() else { return };
    let logs = folder(&data);
    remove_expired(&logs, SystemTime::now());
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(at) = info.location() {
            let line = format!("程序内部错误 {}:{}", at.file(), at.line());
            let _ = super::append_line(&logs.join("crash.log"), &line);
        }
        default(info);
    }));
}

fn remove_expired(logs: &Path, now: SystemTime) {
    for entry in fs::read_dir(logs).into_iter().flatten().flatten() {
        let expired = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age > KEEP));
        if expired && entry.path().extension().is_some_and(|ext| ext == "log") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn write_at(logs: &Path, day: &str, text: &str) -> Result<(), String> {
    if day.len() != 10 || !day.bytes().all(|b| b.is_ascii_digit() || b == b'-') {
        return Err("日志日期无效".into());
    }
    remove_expired(logs, SystemTime::now());
    super::append_line(&logs.join(format!("{day}.log")), &text.replace('\n', " | "))
}

/// text 由界面去掉正文、文件名和密钥后传来。
#[tauri::command(async)]
pub fn write_log(day: String, text: String) -> Result<(), String> {
    write_at(&folder(&super::data_dir()?), &day, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_daily_file_and_removes_only_expired_logs() {
        let dir = tempfile::tempdir().unwrap();
        write_at(dir.path(), "2026-12-23", "第一行\n第二行").unwrap();
        assert!(write_at(dir.path(), "../../外面x", "x").is_err());
        fs::write(dir.path().join("别的.txt"), "保留").unwrap();
        remove_expired(dir.path(), SystemTime::now() + KEEP / 2);
        let log = dir.path().join("2026-12-23.log");
        assert_eq!(fs::read_to_string(&log).unwrap(), "第一行 | 第二行\n");
        remove_expired(dir.path(), SystemTime::now() + KEEP * 2);
        assert!(!log.exists() && dir.path().join("别的.txt").is_file());
    }
}
