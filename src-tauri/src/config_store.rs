use base64::Engine;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[path = "prompt_store.rs"]
mod prompt_store;

// 同一进程只有一个设置目录。锁内只记上次成功加载或保存的指令索引摘要。
static CONFIG_LOCK: Mutex<Option<String>> = Mutex::new(None);
#[cfg(target_os = "macos")]
const CREDENTIAL_STORE: &str = "钥匙串";
#[cfg(not(target_os = "macos"))]
const CREDENTIAL_STORE: &str = "Windows 凭据管理器";

struct NativeSecrets(keyring::Entry);

impl Secrets for NativeSecrets {
    fn read(&self) -> Result<Option<String>, String> {
        match self.0.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(format!("无法从{CREDENTIAL_STORE}读取密钥，请稍后重试。")),
        }
    }
    fn write(&self, value: Option<&str>) -> Result<(), String> {
        let result = match value {
            Some(value) => self.0.set_password(value),
            None => match self.0.delete_credential() {
                Err(keyring::Error::NoEntry) => Ok(()),
                result => result,
            },
        };
        result.map_err(|_| format!("无法保存到{CREDENTIAL_STORE}，原配置未删除，请稍后重试。"))
    }
}

fn native_secrets(dir: &Path) -> Result<NativeSecrets, String> {
    // 凭据随配置目录隔离，测试安装重定向 APPDATA 时不会碰正式用户的密钥。
    let account = dir.to_string_lossy().to_lowercase();
    keyring::Entry::new("ContentToMd", &account)
        .map(NativeSecrets)
        .map_err(|_| format!("无法打开{CREDENTIAL_STORE}。"))
}

/// 硬件编号读取失败时报错，不能当成没有密钥，否则随后的保存会覆盖它。
#[cfg(target_os = "macos")]
fn machine_id() -> Result<String, String> {
    let failed = || "无法读取这台 Mac 的硬件编号，请稍后重试。".to_string();
    let output = std::process::Command::new("/usr/sbin/ioreg")
        .args(["-rd1", "-c", "IOPlatformExpertDevice"])
        .output()
        .map_err(|_| failed())?;
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .find(|line| line.contains("\"IOPlatformUUID\""))
        .and_then(|line| line.split('"').nth(3))
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .ok_or_else(failed)
}

#[cfg(target_os = "macos")]
struct FileSecrets {
    path: PathBuf,
    machine: String,
    keychain: NativeSecrets,
}

#[cfg(target_os = "macos")]
impl Secrets for FileSecrets {
    fn read(&self) -> Result<Option<String>, String> {
        use crate::secret_file::{read, write, Stored};
        match read(&self.path, &self.machine)? {
            Stored::Value(value) => Ok(Some(value)),
            Stored::Empty | Stored::Unreadable => Ok(None),
            Stored::Missing => {
                // 旧版存在钥匙串里：先写好文件，再删掉旧的一份。
                let old = self.keychain.read()?;
                if let Some(value) = &old {
                    write(&self.path, &self.machine, value)?;
                    let _ = self.keychain.write(None);
                }
                Ok(old)
            }
        }
    }
    fn write(&self, value: Option<&str>) -> Result<(), String> {
        crate::secret_file::write(&self.path, &self.machine, value.unwrap_or_default())
    }
}

#[cfg(target_os = "macos")]
fn stored_secrets(dir: &Path) -> Result<impl Secrets, String> {
    Ok(FileSecrets {
        path: dir.join("secrets.bin"),
        machine: machine_id()?,
        keychain: native_secrets(dir)?,
    })
}

#[cfg(not(target_os = "macos"))]
fn stored_secrets(dir: &Path) -> Result<impl Secrets, String> {
    native_secrets(dir)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Ok,
    /// 设置文件坏了，已换成上次可用的一份
    Recovered,
    /// 设置文件不见了，已用上次可用的一份补回
    Restored,
    /// 设置文件坏了，也没有可用的备份
    Damaged,
}

#[derive(serde::Serialize)]
pub struct Loaded {
    pub json: Option<String>,
    pub status: Status,
}

pub const FILE: &str = "config.json";
/// 每次写好设置后同样存一份，设置文件损坏时用它
pub const BACKUP: &str = "config.backup.json";

pub fn load(dir: &Path) -> Result<Loaded, String> {
    let mut stamp = CONFIG_LOCK
        .lock()
        .map_err(|_| "配置正忙，请重启软件后重试。")?;
    load_tracked(dir, &stored_secrets(dir)?, &mut stamp)
}

pub fn save(dir: &Path, json: &str) -> Result<(), String> {
    let mut stamp = CONFIG_LOCK
        .lock()
        .map_err(|_| "配置正忙，请重启软件后重试。")?;
    save_tracked(dir, json, &stored_secrets(dir)?, &mut stamp)
}

#[cfg(any(windows, test))]
pub fn clear_secrets(dir: &Path) -> Result<(), String> {
    native_secrets(dir)?.write(None)
}

pub fn set_aside(dir: &Path) -> Result<(), String> {
    let mut stamp = CONFIG_LOCK
        .lock()
        .map_err(|_| "配置正忙，请重启软件后重试。")?;
    set_aside_at(dir)?;
    *stamp = None;
    Ok(())
}

/// 损坏的设置改名留在原处，方便找回里面的内容。
fn set_aside_at(dir: &Path) -> Result<(), String> {
    let source = dir.join(FILE);
    for n in 1.. {
        let target = dir.join(format!("config.damaged-{n}.json"));
        match super::publish_new_file(&source, &target) {
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            result => {
                return result.map_err(|e| super::app_file_msg("写入", "设置文件", &target, e))
            }
        }
    }
    Ok(())
}

/// 内容不完整或不是配置时返回 None；读不到文件是另一回事，照常报错。
fn read_valid(path: &Path) -> std::io::Result<Option<Value>> {
    let bytes = fs::read(path)?;
    Ok(std::str::from_utf8(&bytes)
        .ok()
        .and_then(|json| parse(json).ok()))
}

/// 没有备份和内容坏了都算没有可用的备份；一时读不到时报错，不能当成没有，否则重新设置会盖掉它。
fn read_backup(dir: &Path) -> Result<Option<Value>, String> {
    let path = dir.join(BACKUP);
    match read_valid(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        result => result.map_err(|e| read_error(&path, e)),
    }
}

fn read_error(path: &Path, e: std::io::Error) -> String {
    super::app_file_msg("读取", "设置文件", path, e)
}

trait Secrets {
    fn read(&self) -> Result<Option<String>, String>;
    fn write(&self, value: Option<&str>) -> Result<(), String>;
}

fn parse(json: &str) -> Result<Value, String> {
    let value: Value =
        serde_json::from_str(json).map_err(|_| "配置文件格式不正确，请检查配置文件。")?;
    if !value.is_object() {
        return Err("配置文件格式不正确，请检查配置文件。".into());
    }
    Ok(value)
}

// 保留旧凭据名。暂存与已启用的配置必须分别取回，避免验证前覆盖旧密钥。
fn visit_credentials(
    config: &mut Value,
    mut visit: impl FnMut(&mut serde_json::Map<String, Value>, &str, String) -> Result<(), String>,
) -> Result<(), String> {
    for (group, prefix) in [("services", ""), ("pendingServices", "pending:")] {
        let Some(services) = config.get_mut(group).and_then(Value::as_object_mut) else {
            continue;
        };
        for (kind, service) in services {
            let Some(fields) = service.as_object_mut() else {
                continue;
            };
            if !matches!(kind.as_str(), "text" | "vision" | "asr") {
                return Err("配置中的服务类型无效。".into());
            }
            visit(fields, "apiKey", format!("{prefix}{kind}"))?;
            visit(fields, "secretId", format!("{prefix}{kind}:id"))?;
        }
    }
    Ok(())
}

fn take_keys(config: &mut Value) -> Result<BTreeMap<String, String>, String> {
    let mut keys = BTreeMap::new();
    visit_credentials(config, |fields, field, name| {
        if let Some(key) = fields.remove(field) {
            keys.insert(
                name,
                key.as_str().ok_or("配置中的密钥格式不正确。")?.to_owned(),
            );
        }
        Ok(())
    })?;
    Ok(keys)
}

fn font_path(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if id.len() != 64
        || !id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err("字体文件编号无效。".into());
    }
    Ok(dir.join("fonts").join(id))
}

pub fn store_font(dir: &Path, bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > 25 * 1024 * 1024
        || !matches!(
            bytes.get(..4),
            Some(b"\0\x01\0\0" | b"OTTO" | b"ttcf" | b"true")
        )
    {
        return Err("字体文件格式无效或超过 25 MB。".into());
    }
    let id = format!("{:x}", Sha256::digest(bytes));
    let path = font_path(dir, &id)?;
    if !path.is_file() {
        let folder = dir.join("fonts");
        fs::create_dir_all(&folder).map_err(|e| format!("无法创建字体目录：{e}"))?;
        let tmp = super::pending_file(&folder, bytes)?;
        if let Err(error) = super::publish_new_file(&tmp, &path) {
            if error.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(format!("无法保存字体文件：{error}"));
            }
        }
    }
    Ok(id)
}

pub fn read_font(dir: &Path, id: &str) -> Result<Vec<u8>, String> {
    fs::read(font_path(dir, id)?).map_err(|e| format!("无法读取字体文件：{e}"))
}

fn migrate_fonts(dir: &Path, config: &mut Value) -> Result<bool, String> {
    let Some(fonts) = config.get("importedFonts").and_then(Value::as_array) else {
        return Ok(false);
    };
    if !fonts.iter().any(|font| font.get("data").is_some()) {
        return Ok(false);
    }
    let mut entries: Vec<Value> = Vec::new();
    let mut selected = config.get("interfaceFont").cloned();
    for mut font in fonts.iter().cloned() {
        if let Some(data) = font.get("data").and_then(Value::as_str) {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|_| "旧版字体文件无法读取。")?;
            let id = store_font(dir, &bytes)?;
            font["fileId"] = Value::String(id);
            if let Some(object) = font.as_object_mut() {
                object.remove("data");
            }
        }
        if let Some(existing) = entries
            .iter()
            .find(|entry| entry["fileId"] == font["fileId"])
        {
            if selected.as_ref() == font.get("family") {
                selected = existing.get("family").cloned();
            }
        } else {
            entries.push(font);
        }
    }
    config["importedFonts"] = Value::Array(entries);
    if let Some(selected) = selected {
        config["interfaceFont"] = selected;
    }
    Ok(true)
}

fn font_ids(config: &Value) -> BTreeSet<&str> {
    config
        .get("importedFonts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|font| font.get("fileId").and_then(Value::as_str))
        .collect()
}

fn load_tracked(
    dir: &Path,
    secrets: &impl Secrets,
    stamp: &mut Option<String>,
) -> Result<Loaded, String> {
    let mut status = Status::Ok;
    let mut config = match read_valid(&dir.join(FILE)) {
        Ok(Some(config)) => config,
        Ok(None) => {
            let Some(config) = read_backup(dir)? else {
                return Ok(Loaded {
                    json: None,
                    status: Status::Damaged,
                });
            };
            status = Status::Recovered;
            config
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let Some(config) = read_backup(dir)? else {
                return Ok(Loaded { json: None, status });
            };
            status = Status::Restored;
            config
        }
        Err(e) => return Err(read_error(&dir.join(FILE), e)),
    };
    // 先读到密钥再写回设置：读不到时什么都不动，下次打开仍会恢复并告诉用户。
    let previous = secrets.read()?;
    let mut keys: BTreeMap<String, String> = match &previous {
        Some(json) => serde_json::from_str(json).map_err(|_| "凭据中的密钥格式不正确。")?,
        None => BTreeMap::new(),
    };
    if status == Status::Recovered {
        set_aside_at(dir)?;
    }
    if status != Status::Ok {
        write_config(dir, &pretty(&config)?)?;
    }
    let legacy = take_keys(&mut config)?;
    // 迁移失败时仍可按旧格式加载，不影响打开其它设置。
    let migrated = migrate_fonts(dir, &mut config).unwrap_or(false);
    if !legacy.is_empty() {
        keys.extend(legacy);
        persist(dir, &config, &keys, previous.as_deref(), secrets)?;
    } else if migrated {
        write_config(dir, &pretty(&config)?)?;
    } else if !dir.join(BACKUP).is_file() {
        // 旧版没有备份，第一次打开时补上。
        let _ = super::write_durable(&dir.join(BACKUP), pretty(&config)?.as_bytes());
    }
    visit_credentials(&mut config, |fields, field, name| {
        if field == "apiKey" || keys.contains_key(&name) {
            fields.insert(
                field.into(),
                keys.get(&name).cloned().unwrap_or_default().into(),
            );
        }
        Ok(())
    })?;
    let index = prompt_store::index(&config);
    prompt_store::load(dir, &mut config)?;
    *stamp = Some(index);
    Ok(Loaded {
        json: Some(config.to_string()),
        status,
    })
}

fn pretty(config: &Value) -> Result<String, String> {
    serde_json::to_string_pretty(config).map_err(|_| "无法保存配置。".into())
}

fn save_tracked(
    dir: &Path,
    json: &str,
    secrets: &impl Secrets,
    stamp: &mut Option<String>,
) -> Result<(), String> {
    let mut config = parse(json)?;
    let keys = take_keys(&mut config)?;
    migrate_fonts(dir, &mut config)?;
    let current = fs::read_to_string(dir.join("config.json"))
        .ok()
        .and_then(|json| parse(&json).ok())
        .unwrap_or_default();
    if stamp
        .as_ref()
        .is_some_and(|old| *old != prompt_store::index(&current))
    {
        return Err(prompt_store::CONFLICT.into());
    }
    let previous = secrets.read()?;
    let pending = prompt_store::prepare(dir, &current, &mut config)?;
    persist(dir, &config, &keys, previous.as_deref(), secrets)?;
    prompt_store::finish(dir, &current, &config, pending);
    *stamp = Some(prompt_store::index(&config));
    for id in font_ids(&current).difference(&font_ids(&config)) {
        if let Ok(path) = font_path(dir, id) {
            let _ = fs::remove_file(path);
        }
    }
    Ok(())
}

fn persist(
    dir: &Path,
    config: &Value,
    keys: &BTreeMap<String, String>,
    previous: Option<&str>,
    secrets: &impl Secrets,
) -> Result<(), String> {
    let keys: BTreeMap<_, _> = keys.iter().filter(|(_, value)| !value.is_empty()).collect();
    let encoded = serde_json::to_string(&keys).map_err(|_| "无法保存密钥。")?;
    let json = pretty(config)?;
    fs::create_dir_all(dir).map_err(|e| super::app_file_msg("写入", "设置文件", dir, e))?;
    secrets.write(if keys.is_empty() {
        None
    } else {
        Some(&encoded)
    })?;
    if let Err(error) = write_config(dir, &json) {
        if secrets.write(previous).is_err() {
            return Err(super::add_notice(
                &error,
                "密钥回退也失败了，请在设置中重新保存密钥。",
            ));
        }
        return Err(error);
    }
    Ok(())
}

fn write_config(dir: &Path, json: &str) -> Result<(), String> {
    use std::io::Write;
    let tmp = dir.join("config.json.tmp");
    fs::File::create(&tmp)
        .and_then(|mut file| {
            file.write_all(json.as_bytes())?;
            // 先落盘再改名，断电后不会只剩一个空的设置文件。
            file.sync_all()
        })
        .and_then(|()| fs::rename(&tmp, dir.join(FILE)))
        .map_err(|e| super::app_file_msg("写入", "设置文件", &dir.join(FILE), e))?;
    // 备份写不进去不影响这次保存，下次保存时再写。
    let _ = super::write_durable(&dir.join(BACKUP), json.as_bytes());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::RefCell,
        path::PathBuf,
        sync::atomic::{AtomicUsize, Ordering},
    };

    fn load_at(dir: &Path, secrets: &impl Secrets) -> Result<Loaded, String> {
        load_tracked(dir, secrets, &mut None)
    }
    fn save_at(dir: &Path, json: &str, secrets: &impl Secrets) -> Result<(), String> {
        save_tracked(dir, json, secrets, &mut None)
    }

    #[test]
    fn external_config_replacement_protects_the_restored_prompt() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        let mut stamp = None;
        let first=serde_json::json!({"promptFiles":[{"id":"one","mode":"原文精修","name":"一","text":"旧窗口"}]}).to_string();
        save_tracked(&dir.0, &first, &secrets, &mut stamp).unwrap();
        let stale = load_tracked(&dir.0, &secrets, &mut stamp)
            .unwrap()
            .json
            .unwrap();
        save_at(&dir.0, &first.replace("旧窗口", "恢复的指令"), &secrets).unwrap();
        assert_eq!(
            save_tracked(&dir.0, &stale, &secrets, &mut stamp).unwrap_err(),
            prompt_store::CONFLICT
        );
        assert!(load_at(&dir.0, &secrets)
            .unwrap()
            .json
            .unwrap()
            .contains("恢复的指令"));
    }

    #[derive(Default)]
    struct FakeSecrets {
        value: RefCell<Option<String>>,
        fail_write: bool,
        fail_read: bool,
    }
    impl Secrets for FakeSecrets {
        fn read(&self) -> Result<Option<String>, String> {
            if self.fail_read {
                return Err("模拟凭据读取失败".into());
            }
            Ok(self.value.borrow().clone())
        }
        fn write(&self, value: Option<&str>) -> Result<(), String> {
            if self.fail_write {
                return Err("模拟凭据写入失败".into());
            }
            *self.value.borrow_mut() = value.map(str::to_owned);
            Ok(())
        }
    }
    struct TempConfig(PathBuf);
    impl TempConfig {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let path = std::env::temp_dir().join(format!(
                "contenttomd-config-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempConfig {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    const LEGACY: &str = r#"{"schema":1,"vaultPath":"test-vault","services":{"text":{"model":"test-text","apiKey":"test-only-text"},"vision":{"apiKey":"test-only-vision"},"asr":{"apiKey":""}}}"#;

    #[test]
    fn an_unreadable_backup_is_named_in_the_error() {
        let dir = TempConfig::new();
        // 备份的位置上是个文件夹，读取一定失败，又不算“没有备份”。
        fs::create_dir(dir.0.join(BACKUP)).unwrap();
        for damaged in [false, true] {
            if damaged {
                fs::write(dir.0.join(FILE), "坏").unwrap();
            }
            let error = load_at(&dir.0, &FakeSecrets::default()).err().unwrap();
            let reason = error.lines().nth(1).unwrap();
            assert!(reason.contains(BACKUP), "{error}");
        }
    }

    #[test]
    fn saved_prompt_has_one_editable_body_and_detects_external_edits() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        let mut config: Value = serde_json::from_str(LEGACY).unwrap();
        config["promptFileSelections"] = serde_json::json!({"要点提炼":"one"});
        config["promptFiles"] = serde_json::json!([
            {"id":"one","mode":"要点提炼","name":"../a.md","text":"先给结论"}
        ]);
        save_at(&dir.0, &config.to_string(), &secrets).unwrap();
        let disk = fs::read_to_string(dir.0.join(FILE)).unwrap();
        assert!(!disk.contains("先给结论"));
        let body = fs::read_dir(dir.0.join("prompts").join("自定义"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(fs::read_to_string(&body).unwrap(), "先给结论");
        let first = load_at(&dir.0, &secrets).unwrap().json.unwrap();
        fs::write(&body, "换一个角度").unwrap();
        assert!(
            save_at(&dir.0, &first.replace("先给结论", "过期草稿"), &secrets)
                .unwrap_err()
                .contains("外部修改")
        );
        assert_eq!(fs::read_to_string(&body).unwrap(), "换一个角度");
        assert_eq!(fs::read_to_string(dir.0.join(FILE)).unwrap(), disk);
        let current = load_at(&dir.0, &secrets).unwrap().json.unwrap();
        assert!(current.contains("换一个角度"));
        save_at(
            &dir.0,
            &current.replace("换一个角度", "最后的指令"),
            &secrets,
        )
        .unwrap();
        assert!(load_at(&dir.0, &secrets)
            .unwrap()
            .json
            .unwrap()
            .contains("最后的指令"));
    }

    #[test]
    fn prompt_names_are_readable_unique_and_old_files_still_load() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        let folder = dir.0.join("prompts/自定义");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("要点提炼-会议纪要.md"), "用户文件").unwrap();
        let mut config: Value = serde_json::from_str(LEGACY).unwrap();
        config["promptFiles"] = serde_json::json!([
            {"id":"one","mode":"要点提炼","name":"会议纪要.md","text":"甲"},
            {"id":"two","mode":"要点提炼","name":"会议纪要","text":"乙"},
            {"id":"three","mode":"原文精修","name":format!("../a:b?{}", "长".repeat(128)),"text":"丙"}
        ]);
        let save = |value: &Value| save_at(&dir.0, &value.to_string(), &secrets).unwrap();
        let read = |path: &Path| serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap();
        let load = || {
            serde_json::from_str::<Value>(&load_at(&dir.0, &secrets).unwrap().json.unwrap())
                .unwrap()
        };
        save(&config);
        let mut disk = read(&dir.0.join(FILE));
        let files = &disk["promptFiles"];
        assert_eq!(files[0]["bodyFile"], "要点提炼-会议纪要-2.md");
        assert_eq!(files[1]["bodyFile"], "要点提炼-会议纪要-3.md");
        let safe = files[2]["bodyFile"].as_str().unwrap();
        assert!(safe.starts_with("原文精修-") && safe.len() < 255);
        crate::file_io::check_output_name(safe).unwrap();
        assert_eq!(load()["promptFiles"][2]["text"], "丙");
        let legacy = "abcdefghijkl1234.md";
        fs::rename(folder.join("要点提炼-会议纪要-2.md"), folder.join(legacy)).unwrap();
        disk["promptFiles"][0]["bodyFile"] = legacy.into();
        fs::write(dir.0.join(FILE), disk.to_string()).unwrap();
        let mut reopened = load();
        assert_eq!(reopened["promptFiles"][0]["text"], "甲");
        reopened["promptFiles"][0]["text"] = "改写".into();
        save(&reopened);
        assert_eq!(
            fs::read_to_string(folder.join("要点提炼-会议纪要.md")).unwrap(),
            "用户文件"
        );
        assert_eq!(
            fs::read_to_string(folder.join("要点提炼-会议纪要-2.md")).unwrap(),
            "改写"
        );
        assert_eq!(load()["promptFiles"][1]["text"], "乙");
    }

    #[test]
    fn prompt_same_session_saves_do_not_reuse_stale_revision() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        let mut config: Value = serde_json::from_str(LEGACY).unwrap();
        config["promptFiles"] = serde_json::json!([
            {"id":"1","mode":"原文精修","name":"校对","text":"原文"}
        ]);
        let save = |c: &Value| save_at(&dir.0, &c.to_string(), &secrets).unwrap();
        let load = || {
            serde_json::from_str::<Value>(&load_at(&dir.0, &secrets).unwrap().json.unwrap())
                .unwrap()
        };
        save(&config);
        let mut current = load();
        for body in ["一", "二", "三", "四"] {
            current["promptFiles"][0]["text"] = body.into();
            save(&current);
        }
        assert_eq!(load()["promptFiles"][0]["text"], "四");
    }

    #[test]
    fn missing_prompt_name_remains_reserved_on_the_current_file_system() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        let folder = dir.0.join("prompts/自定义");
        let mut config: Value = serde_json::from_str(LEGACY).unwrap();
        config["promptFiles"] = serde_json::json!([
            {"id":"1","mode":"原文精修","name":"Check","text":"原文"}
        ]);
        let save = |c: &Value| save_at(&dir.0, &c.to_string(), &secrets).unwrap();
        let load = || {
            serde_json::from_str::<Value>(&load_at(&dir.0, &secrets).unwrap().json.unwrap())
                .unwrap()
        };
        save(&config);
        let active = folder.join("原文精修-Check.md");
        let same = if folder.join("原文精修-ChecK.md").exists() {
            "ChecK"
        } else {
            "Check"
        };
        let moved = dir.0.join("移走.md");
        fs::rename(&active, &moved).unwrap();
        let mut with_missing = load();
        with_missing["promptFiles"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({"id":"2","mode":"原文精修","name":same,"text":"另一份"}));
        save(&with_missing);
        assert!(!active.exists());
        fs::rename(moved, active).unwrap();
        let files = &load()["promptFiles"];
        assert_eq!(files[0]["text"], "原文");
        assert_eq!(files[1]["text"], "另一份");
    }

    #[test]
    fn prompt_failure_rollback_backup_and_temporarily_missing_body() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        let mut config: Value = serde_json::from_str(LEGACY).unwrap();
        config["promptFiles"] =
            serde_json::json!([{"id":"one","mode":"要点提炼","name":"示例","text":"保留步骤"}]);
        let save = |value: &Value| save_at(&dir.0, &value.to_string(), &secrets);
        let load = || {
            serde_json::from_str::<Value>(&load_at(&dir.0, &secrets).unwrap().json.unwrap())
                .unwrap()
        };
        save(&config).unwrap();
        let folder = dir.0.join("prompts/自定义");
        let body = fs::read_dir(&folder)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        config["promptFiles"][0]["text"] = "修改后".into();
        let blocker = dir.0.join("config.json.tmp");
        fs::create_dir(&blocker).unwrap();
        assert!(save(&config).is_err());
        fs::remove_dir(blocker).unwrap();
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        fs::remove_file(dir.0.join(FILE)).unwrap();
        assert_eq!(load()["promptFiles"][0]["text"], "保留步骤");
        let moved = dir.0.join("暂存.md");
        fs::rename(&body, &moved).unwrap();
        let missing = load();
        assert_eq!(missing["promptFiles"][0]["missing"], true);
        save(&missing).unwrap();
        assert!(!body.exists());
        fs::rename(moved, &body).unwrap();
        assert_eq!(load()["promptFiles"][0]["text"], "保留步骤");
        save(&config).unwrap();
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        assert_eq!(load()["promptFiles"][0]["text"], "修改后");
        config["promptFiles"] = serde_json::json!([]);
        save(&config).unwrap();
        assert_eq!(fs::read_dir(folder).unwrap().count(), 0);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn custom_prompt_folder_does_not_follow_links() {
        let dir = TempConfig::new();
        let other = TempConfig::new();
        fs::create_dir(dir.0.join("prompts")).unwrap();
        std::os::unix::fs::symlink(&other.0, dir.0.join("prompts/自定义")).unwrap();
        let json = serde_json::json!({"promptFiles":[{"id":"one","mode":"提取内容","name":"../a.md","text":"提取原文"}]});
        assert!(save_at(&dir.0, &json.to_string(), &FakeSecrets::default()).is_err());
        assert_eq!(fs::read_dir(&other.0).unwrap().count(), 0);
    }

    #[test]
    fn broken_prompt_index_or_body_never_erases_a_sibling() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        let save = |v: &Value| save_at(&dir.0, &v.to_string(), &secrets).unwrap();
        let load = || {
            serde_json::from_str::<Value>(&load_at(&dir.0, &secrets).unwrap().json.unwrap())
                .unwrap()
        };
        let mut v: Value = serde_json::from_str(LEGACY).unwrap();
        v["promptFiles"] = serde_json::json!([
          {"mode":"要点提炼","id":"a","name":"一","text":"正文甲"},
          {"mode":"原文精修","id":"b","name":"二","text":"正文乙"}
        ]);
        save(&v);
        let path = dir.0.join(FILE);
        let disk = || serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap();
        let mut damaged = disk();
        let folder = dir.0.join("prompts/自定义");
        let first = folder.join(damaged["promptFiles"][0]["bodyFile"].as_str().unwrap());
        for invalid in [b"   ".as_slice(), b"a\0b", b"\xff"] {
            fs::write(&first, invalid).unwrap();
            let c = load();
            assert_eq!(c["promptFiles"][0]["missing"], true);
            save(&c);
            assert_eq!(fs::read(&first).unwrap(), invalid);
        }
        fs::write(&first, "正文甲").unwrap();
        damaged["promptFiles"][0]
            .as_object_mut()
            .unwrap()
            .remove("name");
        fs::write(&path, damaged.to_string()).unwrap();
        let mut ui = load();
        assert_eq!(ui["promptFiles"].as_array().unwrap().len(), 1);
        assert_eq!(ui["promptFiles"][0]["text"], "正文乙");
        ui["readingSize"] = 17.into();
        save(&ui);
        assert_eq!(disk()["promptFiles"].as_array().unwrap().len(), 2);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
    }

    #[test]
    fn legacy_config_migrates_then_reloads_without_plaintext() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        let mut config: serde_json::Value = serde_json::from_str(LEGACY).unwrap();
        config["interfaceFont"] = "ctmd-font-test".into();
        config["importedFonts"] = serde_json::json!([
            {"family": "ctmd-font-test", "name": "Example.ttf", "data": "AA=="}
        ]);
        config["promptOverrides"] = serde_json::json!({"要点提炼": "列出步骤"});
        config["promptFileSelections"] = serde_json::json!({"要点提炼": "example"});
        config["promptFiles"] = serde_json::json!([
            {"id": "example", "mode": "要点提炼", "name": "example.md", "text": "列出步骤"}
        ]);
        fs::write(dir.0.join("config.json"), config.to_string()).unwrap();
        let loaded: serde_json::Value =
            serde_json::from_str(&load_at(&dir.0, &secrets).unwrap().json.unwrap()).unwrap();
        assert_eq!(loaded["services"]["text"]["apiKey"], "test-only-text");
        for key in [
            "interfaceFont",
            "importedFonts",
            "promptOverrides",
            "promptFileSelections",
            "promptFiles",
        ] {
            assert_eq!(loaded[key], config[key]);
        }
        let disk = fs::read_to_string(dir.0.join("config.json")).unwrap();
        assert!(!disk.contains("apiKey"));
        assert!(!disk.contains("test-only"));
        assert!(!dir.0.join("config.json.tmp").exists());
        let again: serde_json::Value =
            serde_json::from_str(&load_at(&dir.0, &secrets).unwrap().json.unwrap()).unwrap();
        assert_eq!(again, loaded);
        assert_eq!(again["services"]["vision"]["apiKey"], "test-only-vision");
        assert_eq!(again["vaultPath"], "test-vault");
    }

    #[test]
    fn damaged_config_falls_back_to_last_saved_settings_and_is_kept() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        save_at(&dir.0, LEGACY, &secrets).unwrap();
        for damage in [&b""[..], b"\0\0\0", b"{\"schema\":1", b"\xff"] {
            fs::write(dir.0.join("config.json"), damage).unwrap();
            let loaded = load_at(&dir.0, &secrets).unwrap();
            assert_eq!(loaded.status, Status::Recovered);
            let json = loaded.json.unwrap();
            assert!(json.contains("test-vault") && json.contains("test-only-text"));
            assert_eq!(load_at(&dir.0, &secrets).unwrap().status, Status::Ok);
        }
        assert_eq!(
            fs::read(dir.0.join("config.damaged-4.json")).unwrap(),
            b"\xff"
        );
        fs::write(dir.0.join("config.json"), "坏").unwrap();
        fs::write(dir.0.join("config.backup.json"), "也坏").unwrap();
        let loaded = load_at(&dir.0, &secrets).unwrap();
        assert!(loaded.json.is_none() && loaded.status == Status::Damaged);
        assert_eq!(fs::read_to_string(dir.0.join("config.json")).unwrap(), "坏");
        set_aside_at(&dir.0).unwrap();
        let loaded = load_at(&dir.0, &secrets).unwrap();
        assert!(loaded.json.is_none() && loaded.status == Status::Ok);
        assert!(dir.0.join("config.damaged-5.json").is_file());
    }

    #[test]
    fn missing_config_is_restored_from_backup_with_keys() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        save_at(&dir.0, LEGACY, &secrets).unwrap();
        fs::remove_file(dir.0.join("config.json")).unwrap();
        let loaded = load_at(&dir.0, &secrets).unwrap();
        assert_eq!(loaded.status, Status::Restored);
        let json = loaded.json.unwrap();
        assert!(json.contains("test-vault") && json.contains("test-only-text"));
        assert_eq!(load_at(&dir.0, &secrets).unwrap().status, Status::Ok);

        // 备份也不能用时，照旧当作还没有设置过。
        fs::remove_file(dir.0.join("config.json")).unwrap();
        fs::write(dir.0.join("config.backup.json"), "坏").unwrap();
        let loaded = load_at(&dir.0, &secrets).unwrap();
        assert!(loaded.json.is_none() && loaded.status == Status::Ok);
    }

    #[test]
    fn unreadable_keys_leave_the_recovery_for_the_next_start() {
        for damaged in [false, true] {
            let dir = TempConfig::new();
            let mut secrets = FakeSecrets::default();
            save_at(&dir.0, LEGACY, &secrets).unwrap();
            let config = dir.0.join("config.json");
            fs::remove_file(&config).unwrap();
            if damaged {
                fs::write(&config, "坏").unwrap();
            }
            secrets.fail_read = true;
            assert!(load_at(&dir.0, &secrets).is_err());
            assert_eq!(config.exists(), damaged);
            assert!(!dir.0.join("config.damaged-1.json").exists());

            // 密钥能读到以后照常恢复，并告诉用户恢复过。
            secrets.fail_read = false;
            let expected = if damaged {
                Status::Recovered
            } else {
                Status::Restored
            };
            assert_eq!(load_at(&dir.0, &secrets).unwrap().status, expected);
        }
    }

    #[cfg(windows)]
    #[test]
    fn unreadable_backup_stops_startup_without_changing_anything() {
        use std::os::windows::fs::OpenOptionsExt;
        for damaged in [false, true] {
            let dir = TempConfig::new();
            let secrets = FakeSecrets::default();
            save_at(&dir.0, LEGACY, &secrets).unwrap();
            let config = dir.0.join("config.json");
            let backup = dir.0.join("config.backup.json");
            let saved = fs::read(&backup).unwrap();
            fs::remove_file(&config).unwrap();
            if damaged {
                fs::write(&config, "坏").unwrap();
            }
            let lock = fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&backup)
                .unwrap();
            assert!(load_at(&dir.0, &secrets).is_err());
            assert_eq!(config.exists(), damaged);
            drop(lock);
            assert_eq!(fs::read(&backup).unwrap(), saved);

            // 放开后照常恢复，密钥也在。
            let loaded = load_at(&dir.0, &secrets).unwrap();
            let expected = if damaged {
                Status::Recovered
            } else {
                Status::Restored
            };
            assert_eq!(loaded.status, expected);
            assert!(loaded.json.unwrap().contains("test-only-text"));
        }
    }

    #[test]
    fn credential_failure_preserves_legacy_file() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets {
            fail_write: true,
            ..Default::default()
        };
        fs::write(dir.0.join("config.json"), LEGACY).unwrap();
        assert!(load_at(&dir.0, &secrets).is_err());
        assert_eq!(
            fs::read_to_string(dir.0.join("config.json")).unwrap(),
            LEGACY
        );
    }

    #[test]
    fn pending_and_active_credentials_are_separate_and_not_in_backups() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        let mut config = parse(LEGACY).unwrap();
        config["services"]["asr"]["secretId"] = "example-id".into();
        config["services"]["asr"]["apiKey"] = "example-active".into();
        config["pendingServices"] = config["services"].clone();
        config["pendingServices"]["asr"]["apiKey"] = "example-draft".into();
        save_at(&dir.0, &config.to_string(), &secrets).unwrap();
        for path in ["config.json", BACKUP] {
            let disk = fs::read_to_string(dir.0.join(path)).unwrap();
            assert!(!disk.contains("example-") && !disk.contains("apiKey"));
        }
        let loaded = parse(&load_at(&dir.0, &secrets).unwrap().json.unwrap()).unwrap();
        assert_eq!(loaded["services"], config["services"]);
        assert_eq!(loaded["pendingServices"], config["pendingServices"]);
    }

    #[test]
    fn save_replaces_and_clears_keys_without_plaintext() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        save_at(&dir.0, LEGACY, &secrets).unwrap();
        let mut config: serde_json::Value =
            serde_json::from_str(&load_at(&dir.0, &secrets).unwrap().json.unwrap()).unwrap();
        config["services"]["text"]["apiKey"] = "changed-test-key".into();
        config["services"]["vision"]["apiKey"] = "".into();
        save_at(&dir.0, &config.to_string(), &secrets).unwrap();
        let loaded: serde_json::Value =
            serde_json::from_str(&load_at(&dir.0, &secrets).unwrap().json.unwrap()).unwrap();
        assert_eq!(loaded, config);
        let disk = fs::read_to_string(dir.0.join("config.json")).unwrap();
        assert!(!disk.contains("apiKey"));
        assert!(!disk.contains("changed-test-key"));
    }

    #[test]
    fn missing_config_does_not_access_credentials() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets {
            fail_read: true,
            ..Default::default()
        };
        assert!(load_at(&dir.0, &secrets).unwrap().json.is_none());
    }

    #[test]
    fn failed_file_commit_restores_previous_credentials_and_config() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        save_at(&dir.0, LEGACY, &secrets).unwrap();
        let old_file = fs::read(dir.0.join("config.json")).unwrap();
        let old_secret = secrets.read().unwrap();
        fs::create_dir(dir.0.join("config.json.tmp")).unwrap();
        let changed = LEGACY.replace("test-only-text", "replacement-test-key");
        assert!(save_at(&dir.0, &changed, &secrets).is_err());
        assert_eq!(fs::read(dir.0.join("config.json")).unwrap(), old_file);
        assert_eq!(secrets.read().unwrap(), old_secret);
    }

    #[test]
    fn clearing_all_keys_deletes_credential() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        save_at(&dir.0, LEGACY, &secrets).unwrap();
        let empty = LEGACY
            .replace("test-only-text", "")
            .replace("test-only-vision", "");
        save_at(&dir.0, &empty, &secrets).unwrap();
        assert_eq!(secrets.read().unwrap(), None);
        let loaded: Value =
            serde_json::from_str(&load_at(&dir.0, &secrets).unwrap().json.unwrap()).unwrap();
        assert_eq!(loaded["services"]["text"]["apiKey"], "");
    }

    #[test]
    fn malformed_config_does_not_change_file_or_credentials() {
        let dir = TempConfig::new();
        let secrets = FakeSecrets::default();
        fs::write(dir.0.join("config.json"), "not-json").unwrap();
        assert_eq!(load_at(&dir.0, &secrets).unwrap().status, Status::Damaged);
        assert_eq!(secrets.read().unwrap(), None);
        assert_eq!(
            fs::read_to_string(dir.0.join("config.json")).unwrap(),
            "not-json"
        );
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn native_credentials_use_only_isolated_test_directory() {
        let dir = TempConfig::new();
        let secrets = native_secrets(&dir.0).unwrap();
        assert_eq!(secrets.read().unwrap(), None);
        let outcome = (|| -> Result<_, String> {
            fs::write(dir.0.join("config.json"), LEGACY).map_err(|e| e.to_string())?;
            let loaded = load_at(&dir.0, &secrets)?;
            Ok((
                loaded,
                secrets.read()?,
                fs::read_to_string(dir.0.join("config.json")).map_err(|e| e.to_string())?,
            ))
        })();
        clear_secrets(&dir.0).unwrap();
        let (loaded, credential, disk) = outcome.unwrap();
        let loaded: Value = serde_json::from_str(&loaded.json.unwrap()).unwrap();
        assert_eq!(loaded["services"]["text"]["apiKey"], "test-only-text");
        assert!(credential.unwrap().contains("test-only-text"));
        assert!(!disk.contains("apiKey"));
        assert_eq!(secrets.read().unwrap(), None);
    }
    #[test]
    fn legacy_font_moves_to_file_and_delete_waits_for_successful_save() {
        let dir = tempfile::tempdir().unwrap();
        let secrets = FakeSecrets::default();
        let font =
            serde_json::json!({"family":"ctmd-font-old","name":"old.ttf","data":"AAEAAHRlc3Q="});
        let duplicate =
            serde_json::json!({"family":"ctmd-font-copy","name":"copy.ttf","data":"AAEAAHRlc3Q="});
        let old =
            serde_json::json!({"interfaceFont":"ctmd-font-copy","importedFonts":[font, duplicate]});
        fs::write(dir.path().join("config.json"), old.to_string()).unwrap();
        let config: Value =
            serde_json::from_str(&load_at(dir.path(), &secrets).unwrap().json.unwrap()).unwrap();
        let asset = config["importedFonts"][0]["fileId"]
            .as_str()
            .expect("配置只保留字体文件引用");
        let path = dir.path().join("fonts").join(asset);
        assert_eq!(config["importedFonts"].as_array().unwrap().len(), 1);
        assert_eq!(fs::read_dir(dir.path().join("fonts")).unwrap().count(), 1);
        assert_eq!(fs::read(&path).unwrap(), b"\x00\x01\x00\x00test");
        assert!(!fs::read_to_string(dir.path().join("config.json"))
            .unwrap()
            .contains("AAEAAHRlc3Q="));
        assert_eq!(config["interfaceFont"], "ctmd-font-old");
        fs::create_dir(dir.path().join("config.json.tmp")).unwrap();
        assert!(save_at(dir.path(), "{}", &secrets).is_err());
        assert!(path.is_file());
        fs::remove_dir(dir.path().join("config.json.tmp")).unwrap();
        save_at(dir.path(), "{}", &secrets).unwrap();
        assert!(!path.exists());
    }
}
