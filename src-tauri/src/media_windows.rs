use super::{Import, OUTPUT, SOURCE};
use std::{
    fs::{self, File},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, SystemTime},
};
use tempfile::TempDir;
use windows::{
    core::HSTRING,
    Media::{
        MediaProperties::{AudioEncodingProperties, AudioEncodingQuality, MediaEncodingProfile},
        Transcoding::MediaTranscoder,
    },
    Storage::StorageFile,
    Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
};
use windows_future::AsyncStatus;

const PREFIX: &str = "movie-";
const RANDOM_LEN: usize = 32;

fn root() -> PathBuf {
    std::env::temp_dir().join(crate::APP_DIR)
}

fn local_directory(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|m| m.is_dir() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0)
}

pub(super) fn movie_directory() -> std::io::Result<TempDir> {
    let root = root();
    fs::create_dir_all(&root)?;
    if !local_directory(&root) {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    tempfile::Builder::new()
        .prefix(PREFIX)
        .rand_bytes(RANDOM_LEN)
        .tempdir_in(root)
}

pub fn cleanup_stale_movies() {
    cleanup(&root(), SystemTime::now());
}

// 仅处理进程异常退出时留下的转码文件，不跟随目录链接，也不递归删除。
fn cleanup(root: &Path, now: SystemTime) {
    if !local_directory(root) {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|name| name.strip_prefix(PREFIX)) else {
            continue;
        };
        let path = entry.path();
        if id.len() != RANDOM_LEN
            || !id.bytes().all(|b| b.is_ascii_alphanumeric())
            || !local_directory(&path)
        {
            continue;
        }
        let Ok(modified) = entry.metadata().and_then(|m| m.modified()) else {
            continue;
        };
        if now.duration_since(modified).unwrap_or_default() < Duration::from_secs(7 * 86400) {
            continue;
        }
        for file in [SOURCE, OUTPUT] {
            let _ = fs::remove_file(path.join(file));
        }
        let _ = fs::remove_dir(path);
    }
}

fn transcode(directory: &Path, cancel: &AtomicBool) -> windows::core::Result<()> {
    let open = |path: &Path| StorageFile::GetFileFromPathAsync(&HSTRING::from(path))?.join();
    let source = open(&directory.join(SOURCE))?;
    let dest = open(&directory.join(OUTPUT))?;
    let profile = MediaEncodingProfile::CreateWav(AudioEncodingQuality::Auto)?;
    profile.SetAudio(&AudioEncodingProperties::CreatePcm(16000, 1, 16)?)?;
    let prepared = MediaTranscoder::new()?
        .PrepareFileTranscodeAsync(&source, &dest, &profile)?
        .join()?;
    if !prepared.CanTranscode()? || cancel.load(Ordering::Relaxed) {
        return Err(windows::core::Error::empty());
    }
    let action = prepared.TranscodeAsync()?;
    while action.Status()? == AsyncStatus::Started {
        if cancel.load(Ordering::Relaxed) {
            action.Cancel()?;
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    action.join()
}

impl Import {
    pub(super) fn extract(self, cancel: &AtomicBool) -> Result<(File, TempDir), String> {
        let Import {
            file, directory, ..
        } = self;
        drop(file);
        let output = directory.path().join(OUTPUT);
        File::create(&output).map_err(|_| "无法创建视频临时文件。")?;
        transcode(directory.path(), cancel).map_err(|_| "无法读取转换后的声音。")?;
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消".into());
        }
        let audio = File::open(output).map_err(|_| "无法读取转换后的声音。")?;
        Ok((audio, directory))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_only_expired_movie_files() {
        let root = tempfile::tempdir().unwrap();
        let movie = root.path().join(format!("movie-{}", "a".repeat(32)));
        let other = root.path().join("other");
        for dir in [&movie, &other] {
            fs::create_dir(dir).unwrap();
            File::create(dir.join(SOURCE)).unwrap();
            File::create(dir.join(OUTPUT)).unwrap();
            File::create(dir.join("note.txt")).unwrap();
        }
        let now = SystemTime::now();
        cleanup(root.path(), now);
        assert!(movie.join(SOURCE).exists());
        cleanup(root.path(), now + Duration::from_secs(8 * 86400));
        assert!(!movie.join(SOURCE).exists());
        assert!(!movie.join(OUTPUT).exists());
        assert!(movie.join("note.txt").exists());
        assert!(other.join(OUTPUT).exists());
    }
}
