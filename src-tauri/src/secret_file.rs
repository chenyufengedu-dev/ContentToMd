//! Mac 没有固定的苹果签名，每个新版本读钥匙串都要重新授权，所以密钥加密后存进本机文件。
//! 加密钥匙由这台电脑的硬件编号现算：能防文件单独泄露，防不住在同一账户下运行的恶意程序。
use aes_gcm::{
    aead::{Aead, AeadCore, KeyInit, OsRng},
    Aes256Gcm, Nonce,
};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};

const MAGIC: &[u8] = b"CTMKEY1";
const NONCE_LEN: usize = 12;
const SALT_LEN: usize = 16;

fn cipher(machine: &str, salt: &[u8]) -> Aes256Gcm {
    let key = Sha256::new()
        .chain_update(b"ContentToMd secrets")
        .chain_update(salt)
        .chain_update(machine.as_bytes())
        .finalize();
    Aes256Gcm::new(&key)
}

#[derive(Debug, PartialEq)]
pub enum Stored {
    /// 还没有这个文件
    Missing,
    /// 文件合法且用户清空了密钥
    Empty,
    Unreadable,
    Value(String),
}

pub fn read(path: &Path, machine: &str) -> Result<Stored, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Stored::Missing),
        Err(e) => return Err(crate::app_file_msg("读取", "密钥文件", path, e)),
    };
    let Some(plain) = bytes
        .strip_prefix(MAGIC)
        .filter(|rest| rest.len() > SALT_LEN + NONCE_LEN)
        .and_then(|rest| {
            let (salt, rest) = rest.split_at(SALT_LEN);
            let (nonce, data) = rest.split_at(NONCE_LEN);
            cipher(machine, salt)
                .decrypt(Nonce::from_slice(nonce), data)
                .ok()
        })
        .and_then(|plain| String::from_utf8(plain).ok())
    else {
        return Ok(Stored::Unreadable);
    };
    Ok(if plain.is_empty() {
        Stored::Empty
    } else {
        Stored::Value(plain)
    })
}

/// 清空时也写一份空内容，避免下次又去钥匙串里找回旧密钥。
pub fn write(path: &Path, machine: &str, value: &str) -> Result<(), String> {
    let failed = || "无法保存密钥文件，请检查磁盘空间或权限。".to_string();
    let dir = path.parent().ok_or_else(failed)?;
    fs::create_dir_all(dir).map_err(|_| failed())?;
    // 换电脑或文件损坏时，普通设置保存不能把原文件覆盖成空密钥。
    if read(path, machine)? == Stored::Unreadable {
        if value.is_empty() {
            return Ok(());
        }
        let mut backup = tempfile::Builder::new()
            .prefix("secrets-recovery-")
            .suffix(".bin")
            .tempfile_in(dir)
            .map_err(|_| failed())?;
        std::io::copy(
            &mut fs::File::open(path).map_err(|_| failed())?,
            &mut backup,
        )
        .map_err(|_| failed())?;
        backup.as_file().sync_all().map_err(|_| failed())?;
        backup.keep().map_err(|_| failed())?;
    }
    let salt = Aes256Gcm::generate_key(OsRng);
    let salt = &salt[..SALT_LEN];
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let data = cipher(machine, salt)
        .encrypt(&nonce, value.as_bytes())
        .map_err(|_| failed())?;
    // 临时文件只有当前账户可读写（0600），改名后权限不变。
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| failed())?;
    for part in [MAGIC, salt, nonce.as_slice(), &data] {
        file.write_all(part).map_err(|_| failed())?;
    }
    file.as_file().sync_all().map_err(|_| failed())?;
    file.persist(path).map(|_| ()).map_err(|_| failed())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_encrypted_and_only_open_on_the_same_machine() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.bin");
        assert_eq!(read(&path, "甲").unwrap(), Stored::Missing);
        write(&path, "甲", "sk-test-secret").unwrap();
        let first = fs::read(&path).unwrap();
        assert!(!first.windows(7).any(|part| part == b"sk-test"));
        assert_eq!(
            read(&path, "甲").unwrap(),
            Stored::Value("sk-test-secret".into())
        );
        assert_eq!(read(&path, "乙").unwrap(), Stored::Unreadable);
        write(&path, "乙", "").unwrap();
        assert_eq!(fs::read(&path).unwrap(), first);
        write(&path, "甲", "sk-test-secret").unwrap();
        assert_ne!(fs::read(&path).unwrap(), first);
        write(&path, "甲", "").unwrap();
        assert_eq!(read(&path, "甲").unwrap(), Stored::Empty);
        fs::write(&path, "坏文件").unwrap();
        assert_eq!(read(&path, "甲").unwrap(), Stored::Unreadable);
        write(&path, "甲", "新内容").unwrap();
        assert!(fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .any(|f| fs::read(f.path()).unwrap() == "坏文件".as_bytes()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            write(&path, "甲", "x").unwrap();
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }
}
