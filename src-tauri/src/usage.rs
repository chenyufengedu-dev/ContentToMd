use crate::data_dir;
use crate::file_io::{io_msg, read_msg};
use std::fs;

// ---------------- 费用记录（F14，方案第 10.1 节） ----------------
// %APPDATA%\ContentToMd\usage.jsonl，每次调用服务追加一行 JSON（不含密钥，只有密钥编号）

pub(super) fn append_line(path: &std::path::Path, line: &str) -> Result<(), String> {
    use std::io::Write;
    if line.contains('\n') {
        return Err("一条记录只能有一行".into());
    }
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| io_msg(dir, e))?;
    }
    let mut f = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| io_msg(path, e))?;
    writeln!(f, "{line}").map_err(|e| io_msg(path, e))
}

#[tauri::command]
pub(super) fn usage_append(line: String) -> Result<(), String> {
    append_line(&data_dir()?.join("usage.jsonl"), &line)
}

/// 全部记录；还没有记录时是空的
#[tauri::command]
pub(super) fn usage_read() -> Result<String, String> {
    let path = data_dir()?.join("usage.jsonl");
    match fs::read_to_string(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        r => r.map_err(|e| read_msg(&path, e)),
    }
}
