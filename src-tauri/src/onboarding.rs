use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
use tauri::Manager;

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub struct OnboardingState {
    pub finished: bool,
    pub celebrated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<OnboardingProgress>,
}

/// 引导中途关掉时记下的位置，走完就不再保存。密钥不记。
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OnboardingProgress {
    pub step: u8,
    pub location_kind: String,
    pub folder: String,
    pub vault: String,
    pub subfolder: String,
}

fn read_state(dir: &Path) -> Result<OnboardingState, String> {
    let path = dir.join("onboarding.json");
    match fs::read(&path) {
        // 只记着引导走没走完，损坏时按没有记录处理，不挡住启动。
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(OnboardingState::default()),
        Err(e) => Err(super::app_file_msg("读取", "引导记录", &path, e)),
    }
}

#[tauri::command]
pub fn load_onboarding() -> Result<OnboardingState, String> {
    read_state(&super::data_dir()?)
}

#[tauri::command]
pub fn save_onboarding(state: OnboardingState) -> Result<(), String> {
    let dir = super::data_dir()?;
    let bytes = serde_json::to_vec(&state).map_err(|e| format!("引导记录保存失败：{e}"))?;
    super::write_durable(&dir.join("onboarding.json"), &bytes)
}

/// 默认目录仅在退出引导时创建；路径来自 Windows 文档目录，不接受前端任意路径。
#[tauri::command]
pub fn default_collection_folder(app: tauri::AppHandle, create: bool) -> Result<String, String> {
    let path = app
        .path()
        .document_dir()
        .map_err(|e| e.to_string())?
        .join("收藏库");
    if create {
        fs::create_dir_all(&path).map_err(|e| format!("收藏库创建失败：{e}"))?;
    }
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_record_defaults_and_saved_record_round_trips() {
        let dir =
            std::env::temp_dir().join(format!("contenttomd-onboarding-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert!(!read_state(&dir).unwrap().finished);
        fs::write(
            dir.join("onboarding.json"),
            br#"{"finished":true,"celebrated":true}"#,
        )
        .unwrap();
        let state = read_state(&dir).unwrap();
        assert!(state.finished && state.celebrated && state.progress.is_none());
        let record = r#"{"finished":false,"celebrated":false,"progress":{"step":2,"locationKind":"obsidian","folder":"/a","vault":"/b","subfolder":"收藏"}}"#;
        fs::write(dir.join("onboarding.json"), record).unwrap();
        assert_eq!(
            serde_json::to_string(&read_state(&dir).unwrap()).unwrap(),
            record
        );
        fs::write(dir.join("onboarding.json"), b"\0\0").unwrap();
        assert!(!read_state(&dir).unwrap().finished);
        fs::remove_file(dir.join("onboarding.json")).unwrap();
        fs::remove_dir(&dir).unwrap();
    }
}
