use std::{
    collections::HashMap,
    fs::{self, File},
    io::Write,
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::{ipc, State};
use tempfile::TempDir;

const MAX_VIDEO_BYTES: u64 = 500 * 1024 * 1024;
const MAX_CHUNK_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default)]
pub struct MediaImports(Mutex<HashMap<String, Import>>);

struct Import {
    directory: TempDir,
    file: File,
    offset: u64,
}

#[tauri::command]
pub fn stage_movie_chunk(
    state: State<'_, MediaImports>,
    request: ipc::Request<'_>,
) -> Result<(), String> {
    let header = |name| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
    };
    let id = header("upload")
        .filter(|id| super::attachment_upload_id(id))
        .ok_or("视频编号无效。")?;
    let offset: u64 = header("offset")
        .and_then(|value| value.parse().ok())
        .ok_or("视频分块位置无效。")?;
    let ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("无法读取视频数据。".into());
    };
    let mut imports = state.0.lock().map_err(|_| "视频导入暂时不可用，请重试。")?;
    if offset == 0 && !imports.contains_key(id) {
        let directory = tempfile::tempdir().map_err(|_| "无法创建视频临时文件。")?;
        let file = File::create(directory.path().join("source.mov"))
            .map_err(|_| "无法创建视频临时文件。")?;
        imports.insert(
            id.to_string(),
            Import {
                directory,
                file,
                offset: 0,
            },
        );
    }
    let upload = imports.get_mut(id).ok_or("找不到这次导入的视频。")?;
    let result = upload.append(offset, bytes);
    if result.is_err() {
        imports.remove(id);
    }
    result
}

impl Import {
    fn append(&mut self, offset: u64, bytes: &[u8]) -> Result<(), String> {
        if offset != self.offset
            || bytes.is_empty()
            || bytes.len() > MAX_CHUNK_BYTES
            || self.offset + bytes.len() as u64 > MAX_VIDEO_BYTES
        {
            return Err("视频分块不完整或超过大小限制。".into());
        }
        self.file
            .write_all(bytes)
            .map_err(|_| "无法写入视频临时文件。")?;
        self.offset += bytes.len() as u64;
        Ok(())
    }

    fn extract(self) -> Result<ipc::Response, String> {
        let Self {
            directory, file, ..
        } = self;
        drop(file);
        let output = directory.path().join("audio.wav");
        // 只运行系统自带的转换器，输入、输出均是本次导入的临时文件。
        let status = Command::new("/usr/bin/afconvert")
            .args(["-f", "WAVE", "-d", "LEI16@16000", "-c", "1"])
            .arg(directory.path().join("source.mov"))
            .arg(&output)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| "无法读取 MOV 视频的声音。")?;
        if !status.success() {
            return Err("无法读取 MOV 视频的声音。".into());
        }
        fs::read(output)
            .map(ipc::Response::new)
            .map_err(|_| "无法读取转换后的声音。".into())
    }
}

#[tauri::command]
pub async fn finish_movie_audio(
    state: State<'_, MediaImports>,
    upload: String,
) -> Result<ipc::Response, String> {
    let item = state
        .0
        .lock()
        .map_err(|_| "视频导入暂时不可用，请重试。")?
        .remove(&upload)
        .ok_or("找不到这次导入的视频。")?;
    tauri::async_runtime::spawn_blocking(move || item.extract())
        .await
        .map_err(|_| "无法读取 MOV 视频的声音。")?
}

#[tauri::command]
pub fn discard_movie_audio(state: State<'_, MediaImports>, upload: String) {
    if let Ok(mut imports) = state.0.lock() {
        imports.remove(&upload);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_must_arrive_in_order_and_respect_the_video_limit() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("source.mov");
        let mut import = Import {
            file: File::create(&path).unwrap(),
            directory,
            offset: 0,
        };
        assert!(import.append(1, b"later").is_err());
        import.append(0, b"first").unwrap();
        assert!(import.append(0, b"duplicate").is_err());
        import.append(5, b"second").unwrap();
        assert_eq!(fs::read(path).unwrap(), b"firstsecond");
        import.offset = MAX_VIDEO_BYTES;
        assert!(import.append(MAX_VIDEO_BYTES, b"too much").is_err());
    }
}
