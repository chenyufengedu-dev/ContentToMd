#[cfg(target_os = "macos")]
use std::process::{Command, Stdio};
#[cfg(windows)]
#[path = "media_windows.rs"]
mod windows_audio;
use std::{
    collections::HashMap,
    fs::File,
    io::Write,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{ipc, State};
use tempfile::TempDir;

// Mac 的转换器会看扩展名：MOV、MP4、M4A 都能用 .mov 打开，MP3 和 WAV 不行，MOV 不带扩展名也不行。
const SOURCE: &str = "source.mov";
const OUTPUT: &str = "audio.wav";

#[cfg(windows)]
pub use windows_audio::cleanup_stale_movies;

/// 按录音的上限（1 GB）放行；视频的 500 MB 上限在导入时检查
const MAX_MEDIA_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_CHUNK_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default)]
pub struct MediaImports {
    uploads: Mutex<HashMap<String, Import>>,
    #[cfg(windows)]
    audio: Mutex<HashMap<String, (File, TempDir)>>,
    conversions: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

struct Import {
    file: File,
    directory: TempDir,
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
        .ok_or("文件编号无效。")?;
    let offset: u64 = header("offset")
        .and_then(|value| value.parse().ok())
        .ok_or("文件分块位置无效。")?;
    let ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("无法读取文件数据。".into());
    };
    let mut imports = state
        .uploads
        .lock()
        .map_err(|_| "文件导入暂时不可用，请重试。")?;
    if offset == 0 && !imports.contains_key(id) {
        #[cfg(target_os = "macos")]
        let directory = tempfile::tempdir();
        #[cfg(windows)]
        let directory = windows_audio::movie_directory();
        let directory = directory.map_err(|_| "无法创建临时文件。")?;
        let file = File::create(directory.path().join(SOURCE)).map_err(|_| "无法创建临时文件。")?;
        imports.insert(
            id.to_string(),
            Import {
                directory,
                file,
                offset: 0,
            },
        );
    }
    let upload = imports.get_mut(id).ok_or("找不到这次导入的文件。")?;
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
            || self.offset + bytes.len() as u64 > MAX_MEDIA_BYTES
        {
            return Err("文件分块不完整或超过大小限制。".into());
        }
        self.file
            .write_all(bytes)
            .map_err(|_| "无法写入临时文件。")?;
        self.offset += bytes.len() as u64;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn extract(self, cancel: &AtomicBool) -> Result<Vec<u8>, String> {
        let Self {
            directory, file, ..
        } = self;
        drop(file);
        let output = directory.path().join(OUTPUT);
        // 只运行系统自带的转换器，输入、输出均是本次导入的临时文件。
        let mut child = Command::new("/usr/bin/afconvert")
            .args(["-f", "WAVE", "-d", "LEF32@16000", "-c", "1"])
            .arg(directory.path().join(SOURCE))
            .arg(&output)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "无法读取文件里的声音。")?;
        loop {
            if cancel.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("已取消".into());
            }
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
                Ok(Some(_)) => return Err("无法读取文件里的声音。".into()),
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("无法读取文件里的声音。".into());
                }
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("无法读取文件里的声音。".into());
        }
        std::fs::read(output).map_err(|_| "无法读取转换后的声音。".into())
    }
}

#[tauri::command]
pub async fn finish_movie_audio(
    state: State<'_, MediaImports>,
    upload: String,
) -> Result<ipc::Response, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    let item = {
        let mut imports = state
            .uploads
            .lock()
            .map_err(|_| "文件导入暂时不可用，请重试。")?;
        let item = imports.remove(&upload).ok_or("找不到这次导入的文件。")?;
        state
            .conversions
            .lock()
            .map_err(|_| "文件导入暂时不可用，请重试。")?
            .insert(upload.clone(), cancel.clone());
        item
    };
    let result = tauri::async_runtime::spawn_blocking(move || item.extract(&cancel)).await;
    if let Ok(mut active) = state.conversions.lock() {
        active.remove(&upload);
    }
    let output = result.map_err(|_| "无法读取文件里的声音。")??;
    #[cfg(target_os = "macos")]
    {
        Ok(ipc::Response::new(output))
    }
    #[cfg(windows)]
    {
        state
            .audio
            .lock()
            .map_err(|_| "无法读取转换后的声音。")?
            .insert(upload, output);
        Ok(ipc::Response::new(Vec::new()))
    }
}

#[cfg(windows)]
#[tauri::command]
pub fn read_movie_audio(
    state: State<'_, MediaImports>,
    upload: String,
) -> Result<ipc::Response, String> {
    use std::io::Read;
    let mut ready = state.audio.lock().map_err(|_| "无法读取转换后的声音。")?;
    let (file, _) = ready.get_mut(&upload).ok_or("找不到这次导入的文件。")?;
    let mut bytes = Vec::with_capacity(MAX_CHUNK_BYTES);
    file.take(MAX_CHUNK_BYTES as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取转换后的声音。")?;
    Ok(ipc::Response::new(bytes))
}

#[tauri::command]
pub fn discard_movie_audio(state: State<'_, MediaImports>, upload: String) {
    #[cfg(windows)]
    if let Ok(mut ready) = state.audio.lock() {
        ready.remove(&upload);
    }
    if let Ok(mut imports) = state.uploads.lock() {
        imports.remove(&upload);
    }
    if let Ok(active) = state.conversions.lock() {
        if let Some(cancel) = active.get(&upload) {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_must_arrive_in_order_and_respect_the_size_limit() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(SOURCE);
        let mut import = Import {
            file: File::create(&path).unwrap(),
            directory,
            offset: 0,
        };
        assert!(import.append(1, b"later").is_err());
        import.append(0, b"first").unwrap();
        assert!(import.append(0, b"duplicate").is_err());
        import.append(5, b"second").unwrap();
        assert_eq!(std::fs::read(path).unwrap(), b"firstsecond");
        import.offset = MAX_MEDIA_BYTES;
        assert!(import.append(MAX_MEDIA_BYTES, b"too much").is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn m4a_recordings_are_converted_completely() {
        // 两秒 48 kHz 单声道 WAV，先压成 M4A
        let samples = 96_000u32;
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + samples * 2).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        for value in [16u32, 0x0001_0001, 48_000, 96_000, 0x0010_0002] {
            wav.extend_from_slice(&value.to_le_bytes());
        }
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(samples * 2).to_le_bytes());
        wav.resize(wav.len() + samples as usize * 2, 0);
        let directory = tempfile::tempdir().unwrap();
        let recording = directory.path().join("recording.m4a");
        std::fs::write(directory.path().join("recording.wav"), wav).unwrap();
        let status = Command::new("/usr/bin/afconvert")
            .args(["-f", "m4af", "-d", "aac"])
            .arg(directory.path().join("recording.wav"))
            .arg(&recording)
            .status()
            .unwrap();
        assert!(status.success());

        let mut import = Import {
            file: File::create(directory.path().join(SOURCE)).unwrap(),
            directory,
            offset: 0,
        };
        import
            .append(0, &std::fs::read(recording).unwrap())
            .unwrap();
        let audio = import.extract(&AtomicBool::new(false)).unwrap();
        let data = audio
            .windows(4)
            .position(|tag| tag == b"data")
            .expect("转换结果里要有声音数据");
        let converted = (audio.len() - data - 8) / 4;
        assert!(converted.abs_diff(32_000) < 160, "得到 {converted} 个采样");
    }
}
