// "Import from website": an ID card file made on the OSSI Workforce System's employee record (HR's
// "Prepare ID card file"). It fills the Front ID and Back ID forms - details, ID photo and signature - so HR
// doesn't type them again. Nothing is saved here: HR checks the form and downloads the card as usual.
//
// Same lock as the "Send to other PC" files (transfer.rs: Argon2id key + AES-256-GCM, "OSSIXFER" header);
// inside is JSON with "format": "ossi-website-id".
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::{Deserialize, Serialize};

use crate::transfer;

pub const FORMAT: &str = "ossi-website-id";
const VERSION: u32 = 1;

// A picture bigger than this isn't an ID photo or a drawn signature (the website sends a 600x600 JPEG and a small PNG)
const MAX_PICTURE_BYTES: usize = 5 * 1024 * 1024;

#[derive(Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Front {
    pub id_number: String,
    pub last_name: String,
    pub first_name: String,
    pub middle_initial: String,
    pub suffix: String,
    pub position: String,
    pub position_other: String,
}

#[derive(Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Back {
    pub first_name: String,
    pub middle_initial: String,
    pub surname: String,
    pub suffix: String,
    pub relationship: String,
    pub contact: String,
    pub address1: String,
    pub address2: String,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WebsiteCard {
    pub format: String,
    pub version: u32,
    #[serde(default)]
    pub exported_at: String,
    #[serde(default)]
    pub front: Front,
    #[serde(default)]
    pub back: Back,
    #[serde(default)]
    pub id_picture: Option<String>,
    #[serde(default)]
    pub signature_picture: Option<String>,
}

// Opens and checks a website ID card file. Errors are in HR's words.
pub fn read(data: &[u8], password: &str) -> Result<WebsiteCard, String> {
    let plain = transfer::decrypt(data, password)?;
    let value: serde_json::Value =
        serde_json::from_slice(&plain).map_err(|_| "The ID card file is damaged".to_string())?;
    match value.get("format").and_then(serde_json::Value::as_str) {
        Some(FORMAT) => {}
        Some(transfer::FORMAT) => {
            return Err("This is a \"Send to other PC\" file: open it with Records → Receive".into())
        }
        _ => return Err("This is not an ID card file from the website".into()),
    }

    let mut card: WebsiteCard =
        serde_json::from_value(value).map_err(|_| "The ID card file is damaged".to_string())?;
    if card.version > VERSION {
        return Err("This ID card file was made by a newer website - update the app on this PC".into());
    }

    card.front.id_number = clean_id_number(&card.front.id_number);
    // Only pictures the form can show; anything else is dropped (HR adds it by hand)
    card.id_picture = card.id_picture.filter(|p| is_picture(p));
    card.signature_picture = card.signature_picture.filter(|p| is_picture(p));
    for field in [
        &mut card.front.last_name,
        &mut card.front.first_name,
        &mut card.front.position_other,
        &mut card.back.first_name,
        &mut card.back.surname,
        &mut card.back.address1,
        &mut card.back.address2,
    ] {
        *field = limit(field, 60);
    }
    card.back.address1 = limit(&card.back.address1, 29);
    card.back.address2 = limit(&card.back.address2, 29);
    // One of the list, or HR's own words for Others (v1.6.2): as long as the form's "Please specify" box
    card.back.relationship = limit(&card.back.relationship, 24);
    card.back.contact = contact_digits(&card.back.contact);
    Ok(card)
}

// A mobile as the Back ID's box wants it (10 digits starting with 9: "+63 917 123 4567" or "0917 123 4567"
// → "9171234567"); a landline keeps its digits, area code first
fn contact_digits(value: &str) -> String {
    let digits: String = value.chars().filter(char::is_ascii_digit).collect();
    let mobile = match digits.len() {
        12 if digits.starts_with("639") => Some(&digits[2..]),
        11 if digits.starts_with("09") => Some(&digits[1..]),
        10 if digits.starts_with('9') => Some(&digits[..]),
        _ => None,
    };
    mobile.map(str::to_string).unwrap_or_else(|| digits.chars().take(11).collect())
}

// As the Front ID's ID Number box cleans a pasted number: no spaces, upper case, letters, digits and dashes, 20 at most
fn clean_id_number(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| c.to_ascii_uppercase())
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(20)
        .collect()
}

fn limit(value: &str, max: usize) -> String {
    // Trimmed again after the cut, so a word cut at a space leaves no space at the end
    value.trim().chars().filter(|c| !c.is_control()).take(max).collect::<String>().trim_end().to_string()
}

// A PNG or JPEG data URL that really decodes, at a sane size
fn is_picture(value: &str) -> bool {
    let Some((head, body)) = value.split_once(',') else { return false };
    if head != "data:image/png;base64" && head != "data:image/jpeg;base64" {
        return false;
    }
    match BASE64.decode(body) {
        Ok(bytes) => {
            bytes.len() <= MAX_PICTURE_BYTES
                && (bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes.starts_with(&[0xFF, 0xD8, 0xFF]))
        }
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Made by the website's own code (App\Support\IdCardFile, PHP: libsodium Argon2id + OpenSSL AES-256-GCM)
    // with sample data, so this proves the two sides agree on the lock and the fields.
    const WEBSITE_FILE: &[u8] = include_bytes!("../tests/website-id-card.ossi");
    const PASSWORD: &str = "sample pass 1";

    #[test]
    fn opens_a_file_made_by_the_website() {
        let card = read(WEBSITE_FILE, PASSWORD).expect("the website's file opens");
        assert_eq!(card.format, FORMAT);
        assert_eq!(card.front.id_number, "261130LEY-0101");
        assert_eq!(card.front.last_name, "DELA CRUZ");
        assert_eq!(card.front.first_name, "JUAN");
        assert_eq!(card.front.middle_initial, "M.");
        assert_eq!(card.front.suffix, "JR.");
        assert_eq!(card.front.position, "SECURITY GUARD");
        assert_eq!(card.back.surname, "Dela Cruz");
        assert_eq!(card.back.relationship, "Mother");
        assert_eq!(card.back.contact, "9171234567");
        assert_eq!(card.back.address1, "123 Rizal St., Brgy. San Jose");
        assert!(card.id_picture.as_deref().is_some_and(|p| p.starts_with("data:image/jpeg;base64,")));
        assert!(card.signature_picture.as_deref().is_some_and(|p| p.starts_with("data:image/png;base64,")));
    }

    #[test]
    fn a_wrong_password_or_another_kind_of_file_is_refused() {
        // The website's files are version 1 (no length and hash), so a failure cannot say which it was
        assert_eq!(read(WEBSITE_FILE, "wrong password").unwrap_err(), transfer::WRONG_PASSWORD_OR_DAMAGED);

        let transfer_file = transfer::encrypt(br#"{"format":"ossi-print-transfer","version":1}"#, "pw").unwrap();
        assert!(read(&transfer_file, "pw").unwrap_err().contains("Records → Receive"));

        let other = transfer::encrypt(br#"{"format":"something-else"}"#, "pw").unwrap();
        assert_eq!(read(&other, "pw").unwrap_err(), "This is not an ID card file from the website");
    }

    #[test]
    fn cleans_what_the_form_would_refuse() {
        let json = br#"{"format":"ossi-website-id","version":1,
            "front":{"idNumber":" 261130ley-0101 <x> ","lastName":"A"},
            "back":{"contact":"+63 917-123-4567","address1":"123456789012345678901234567890123",
                "relationship":"Godmother of the eldest daughter"},
            "idPicture":"data:text/html;base64,PGgxPg==","signaturePicture":"data:image/png;base64,not base64!"}"#;
        let card = read(&transfer::encrypt(json, "pw").unwrap(), "pw").unwrap();
        assert_eq!(card.front.id_number, "261130LEY-0101X");
        assert_eq!(card.back.contact, "9171234567");
        assert_eq!(contact_digits("0917 123 4567"), "9171234567");
        assert_eq!(contact_digits("(032) 234 5678"), "0322345678");
        assert_eq!(card.back.address1.chars().count(), 29);
        // Others' own words, cut to the form's "Please specify" box
        assert_eq!(card.back.relationship, "Godmother of the eldest");
        assert!(card.id_picture.is_none(), "only PNG or JPEG pictures");
        assert!(card.signature_picture.is_none(), "a picture must really decode");
    }
}
