// "Send to another PC for printing" files (.ossi): cards that PC A has not printed yet, packed with their
// records and saved card SVGs, encrypted with a password so the personal data and signatures inside are
// unreadable without it.
//
// File layout, version 1 (before v1.7.0, and the website's ID card files):
//   "OSSIXFER" | 1 | salt (16) | nonce (12) | AES-256-GCM ciphertext
// Version 2 (v1.7.0 on) adds the ciphertext's length and SHA-256, so a file that was cut short or changed
// while being copied is told apart from a wrong password (GCM alone cannot say which):
//   "OSSIXFER" | 2 | salt (16) | nonce (12) | ciphertext length (8, little-endian) | SHA-256 of ciphertext (32) | ciphertext
// The key is derived from the password with Argon2id (slow on purpose, so guessing passwords is impractical).
// GCM also authenticates: a wrong password or any change to the file is detected instead of producing garbage.
// The whole header is authenticated too (AAD), so it cannot be swapped or altered.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

const MAGIC: &[u8; 8] = b"OSSIXFER";
const VERSION_1: u8 = 1;
const VERSION: u8 = 2;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const HEADER_V1_LEN: usize = MAGIC.len() + 1 + SALT_LEN + NONCE_LEN;
const HEADER_LEN: usize = HEADER_V1_LEN + 8 + 32;
pub const FORMAT: &str = "ossi-print-transfer";
pub const MIN_PASSWORD_LEN: usize = 8;

pub const WRONG_PASSWORD: &str = "Wrong password - the file itself is fine. Check Caps Lock (on a remote desktop it can be \
     different from your own keyboard) and press the eye to see what you typed.";
pub const WRONG_PASSWORD_OR_DAMAGED: &str = "Wrong password, or the file is damaged. Check Caps Lock (on a remote desktop \
     it can be different from your own keyboard) and press the eye to see what you typed. If it still fails, copy the file again.";
pub const DAMAGED: &str = "The file was changed or damaged while it was being copied - the password was not tried. \
     Copy it again from the sending PC, then try again.";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub format: String,
    pub version: u32,
    pub exported_at: String,
    pub source_pc: String,
    // Same id in both PCs' transfer history, so one send can be matched to its receive (empty before v1.7.0)
    #[serde(default)]
    pub batch_id: String,
    pub cards: Vec<Card>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub control_number: String,
    pub records: Vec<Map<String, Value>>,
    pub reservations: Vec<Map<String, Value>>,
    pub files: Vec<CardFile>,
}

// A saved card side: ID/<folder>/<name>
#[derive(Serialize, Deserialize)]
pub struct CardFile {
    pub folder: String,
    pub name: String,
    pub svg: String,
}

fn derive_key(password: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    let mut key = [0u8; 32];
    argon2::Argon2::default()
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| format!("Could not derive the encryption key: {e}"))?;
    Ok(key)
}

// A password may not start or end with a space: a space copied along with it is invisible, and the
// receiving PC would then need it too (decrypt forgives one, but the rule keeps new files clean)
pub fn password_problem(password: &str) -> Option<String> {
    if password.chars().count() < MIN_PASSWORD_LEN {
        return Some(format!("Use a password of at least {MIN_PASSWORD_LEN} characters"));
    }
    if password != password.trim() {
        return Some("The password cannot start or end with a space".into());
    }
    None
}

pub fn encrypt(plain: &[u8], password: &str) -> Result<Vec<u8>, String> {
    let mut salt = [0u8; SALT_LEN];
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut salt).map_err(|e| e.to_string())?;
    getrandom::getrandom(&mut nonce).map_err(|e| e.to_string())?;
    let key = derive_key(password, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;

    // GCM adds a 16-byte tag, so the ciphertext's length is known before encrypting; its hash is not, so the
    // header is authenticated without it (as AAD) and the hash is put in afterwards
    let ciphertext_len = (plain.len() + 16) as u64;
    let mut out = Vec::with_capacity(HEADER_LEN + plain.len() + 16);
    out.extend_from_slice(MAGIC);
    out.push(VERSION);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext_len.to_le_bytes());
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce), Payload { msg: plain, aad: &out[..HEADER_V1_LEN + 8] })
        .map_err(|_| "Encryption failed".to_string())?;
    out.extend_from_slice(&Sha256::digest(&ciphertext));
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

// Tries the password as typed, then without spaces at its ends (a space pasted along with it is invisible)
pub fn decrypt(data: &[u8], password: &str) -> Result<Vec<u8>, String> {
    let (aad, ciphertext, salt, nonce, wrong) = split(data)?;
    let mut tries = vec![password];
    if password.trim() != password && !password.trim().is_empty() {
        tries.push(password.trim());
    }
    for attempt in tries {
        let key = derive_key(attempt, salt)?;
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        if let Ok(plain) = cipher.decrypt(Nonce::from_slice(nonce), Payload { msg: ciphertext, aad }) {
            return Ok(plain);
        }
    }
    Err(wrong.into())
}

type Parts<'a> = (&'a [u8], &'a [u8], &'a [u8], &'a [u8], &'static str);

// Checks the header (and, from version 2, that the file arrived whole) before any password is tried.
// Returns the authenticated header, the ciphertext, salt, nonce and the message for a failed password.
fn split(data: &[u8]) -> Result<Parts<'_>, String> {
    if data.len() <= HEADER_V1_LEN || &data[..MAGIC.len()] != MAGIC {
        return Err("This is not an OSSI transfer file (.ossi). If it is one, it was cut short: copy it again.".into());
    }
    let salt = &data[MAGIC.len() + 1..MAGIC.len() + 1 + SALT_LEN];
    let nonce = &data[MAGIC.len() + 1 + SALT_LEN..HEADER_V1_LEN];
    match data[MAGIC.len()] {
        VERSION_1 => Ok((&data[..HEADER_V1_LEN], &data[HEADER_V1_LEN..], salt, nonce, WRONG_PASSWORD_OR_DAMAGED)),
        VERSION => {
            if data.len() < HEADER_LEN {
                return Err(incomplete(data.len(), HEADER_LEN));
            }
            let mut len = [0u8; 8];
            len.copy_from_slice(&data[HEADER_V1_LEN..HEADER_V1_LEN + 8]);
            let expected = HEADER_LEN as u64 + u64::from_le_bytes(len);
            if data.len() as u64 != expected {
                return Err(if (data.len() as u64) < expected {
                    incomplete(data.len(), expected as usize)
                } else {
                    DAMAGED.to_string()
                });
            }
            let ciphertext = &data[HEADER_LEN..];
            if Sha256::digest(ciphertext).as_slice() != &data[HEADER_V1_LEN + 8..HEADER_LEN] {
                return Err(DAMAGED.into());
            }
            Ok((&data[..HEADER_V1_LEN + 8], ciphertext, salt, nonce, WRONG_PASSWORD))
        }
        _ => Err("This transfer file was made by a newer version of the app - update the app on this PC".into()),
    }
}

fn incomplete(got: usize, expected: usize) -> String {
    format!(
        "The file is incomplete: it has {} of its {} - the copy did not finish. Copy it again from the sending PC \
         (wait until the copy is done), then try again.",
        size_text(got),
        size_text(expected)
    )
}

fn size_text(bytes: usize) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{} KB", bytes / 1024)
    } else {
        format!("{bytes} bytes")
    }
}

// Only "front-id.svg" / "back-id.svg" inside one plain folder name may be written on import
pub fn is_safe_card_file(file: &CardFile) -> bool {
    let folder = std::path::Path::new(&file.folder);
    let single_folder = folder.components().count() == 1
        && matches!(folder.components().next(), Some(std::path::Component::Normal(_)));
    single_folder
        && matches!(file.name.as_str(), "front-id.svg" | "back-id.svg")
        && file.svg.trim_start().starts_with("<svg")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_with_the_right_password() {
        let encrypted = encrypt(b"card data", "correct horse").unwrap();
        assert!(encrypted.starts_with(MAGIC));
        assert!(!encrypted.windows(9).any(|w| w == b"card data"), "plain text must not appear in the file");
        assert_eq!(decrypt(&encrypted, "correct horse").unwrap(), b"card data");
    }

    #[test]
    fn wrong_password_or_tampering_is_rejected() {
        let mut encrypted = encrypt(b"card data", "correct horse").unwrap();
        assert_eq!(encrypted[MAGIC.len()], VERSION);
        assert_eq!(decrypt(&encrypted, "wrong password").unwrap_err(), WRONG_PASSWORD);
        assert_eq!(decrypt(&encrypted, "Correct horse").unwrap_err(), WRONG_PASSWORD, "case matters (Caps Lock)");
        let last = encrypted.len() - 1;
        encrypted[last] ^= 1;
        assert_eq!(decrypt(&encrypted, "correct horse").unwrap_err(), DAMAGED);
        assert!(decrypt(b"not a transfer file at all, just text", "x").unwrap_err().contains("not an OSSI"));
    }

    // The receiving PC says which went wrong, instead of "wrong password" for a file that did not copy whole
    #[test]
    fn a_file_cut_short_or_changed_is_not_called_a_wrong_password() {
        let encrypted = encrypt(&vec![7u8; 5000], "correct horse").unwrap();
        let cut = decrypt(&encrypted[..3000], "correct horse").unwrap_err();
        assert!(cut.starts_with("The file is incomplete: it has 2 KB of its 4 KB"), "{cut}");
        assert!(decrypt(&encrypted[..50], "correct horse").unwrap_err().contains("incomplete"));
        let mut longer = encrypted.clone();
        longer.push(0);
        assert_eq!(decrypt(&longer, "correct horse").unwrap_err(), DAMAGED);
        let mut changed = encrypted.clone();
        changed[HEADER_LEN + 10] ^= 1;
        assert_eq!(decrypt(&changed, "correct horse").unwrap_err(), DAMAGED);
        // the header is authenticated: a changed length field cannot pass either
        let mut header = encrypted.clone();
        header[MAGIC.len() + 1] ^= 1; // salt
        assert_eq!(decrypt(&header, "correct horse").unwrap_err(), WRONG_PASSWORD);
        assert_eq!(decrypt(&encrypted, "correct horse").unwrap(), vec![7u8; 5000]);
    }

    // A space copied along with the password (from a chat or Notepad) is forgiven when opening
    #[test]
    fn spaces_at_the_ends_of_a_typed_password_are_forgiven() {
        let encrypted = encrypt(b"card data", "correct horse").unwrap();
        assert_eq!(decrypt(&encrypted, " correct horse \r\n").unwrap(), b"card data");
        assert_eq!(decrypt(&encrypted, "correcthorse").unwrap_err(), WRONG_PASSWORD, "spaces inside still count");
        assert!(password_problem(" correct horse").unwrap().contains("space"));
        assert!(password_problem("short").unwrap().contains("at least 8"));
        assert!(password_problem("correct horse").is_none());
    }

    // Files made before v1.7.0 (and the website's ID card files) are version 1 and still open
    #[test]
    fn version_1_files_still_open() {
        let mut salt = [0u8; SALT_LEN];
        let nonce = [3u8; NONCE_LEN];
        salt[0] = 9;
        let key = derive_key("correct horse", &salt).unwrap();
        let mut file = MAGIC.to_vec();
        file.push(VERSION_1);
        file.extend_from_slice(&salt);
        file.extend_from_slice(&nonce);
        let ciphertext = Aes256Gcm::new_from_slice(&key)
            .unwrap()
            .encrypt(Nonce::from_slice(&nonce), Payload { msg: b"old card", aad: &file })
            .unwrap();
        file.extend_from_slice(&ciphertext);
        assert_eq!(decrypt(&file, "correct horse").unwrap(), b"old card");
        assert_eq!(decrypt(&file, "wrong one!").unwrap_err(), WRONG_PASSWORD_OR_DAMAGED);
        let mut newer = file.clone();
        newer[MAGIC.len()] = 9;
        assert!(decrypt(&newer, "correct horse").unwrap_err().contains("newer version"));
    }

    #[test]
    fn each_export_uses_fresh_salt_and_nonce() {
        assert_ne!(encrypt(b"same", "same password").unwrap(), encrypt(b"same", "same password").unwrap());
    }

    #[test]
    fn only_card_svgs_in_a_plain_folder_may_be_written() {
        let file = |folder: &str, name: &str, svg: &str| CardFile { folder: folder.into(), name: name.into(), svg: svg.into() };
        assert!(is_safe_card_file(&file("270223CAB-9671-RH_EDICA_JIRRUM", "front-id.svg", "<svg/>")));
        assert!(!is_safe_card_file(&file("../data", "front-id.svg", "<svg/>")));
        assert!(!is_safe_card_file(&file("a/b", "front-id.svg", "<svg/>")));
        assert!(!is_safe_card_file(&file("C:\\Windows", "front-id.svg", "<svg/>")));
        assert!(!is_safe_card_file(&file("ok", "id-generator.db", "<svg/>")));
        assert!(!is_safe_card_file(&file("ok", "back-id.svg", "MZ executable")));
    }
}
