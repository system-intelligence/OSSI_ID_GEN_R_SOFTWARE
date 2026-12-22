// Rust (Tauri) back end for the ID Card Generator - a one-to-one port of main.js from the Electron app.
// The UI in ../ui is the same HTML/CSS/JS; it calls these commands through window.__TAURI__.core.invoke.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod edit;
mod format;
mod images;
mod paper;
mod paths;
mod printer;
mod qr;
mod textfit;
mod transfer;
mod website;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde_json::{json, Value};
use std::fs;
use std::path::{Component, Path, PathBuf};
use tauri::{Manager, State};

use db::{Db, IdRecord};
use format::{format_address_line1, format_contact_number};
use paths::Paths;

struct AppState {
    db: Db,
    paths: Paths,
}

// ---------- helpers for the loosely typed data object sent by the UI ----------

// data.key as a string ("" when missing, null or not a string - like `data.key || ''`)
fn text<'a>(data: &'a Value, key: &str) -> &'a str {
    data.get(key).and_then(Value::as_str).unwrap_or("")
}

// Text typed in the form, made safe to put inside an SVG element ("A & B" would otherwise break the file)
fn xml_text(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

// JavaScript truthiness for flags such as data.isRehire
fn flag(data: &Value, key: &str) -> bool {
    match data.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
        _ => false,
    }
}

// JavaScript String(value), used for PIN comparison
fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    }
}

// ---------- PIN lock (data/pin-config.json, same format as the Electron app's src/pin-config.json) ----------

fn load_pin_config(state: &AppState) -> Value {
    fs::read_to_string(&state.paths.pin_config)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({ "pin": null, "setupComplete": false }))
}

fn save_pin_config(state: &AppState, config: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    fs::write(&state.paths.pin_config, text).map_err(|e| e.to_string())
}

#[tauri::command]
fn check_pin_setup(state: State<AppState>) -> Value {
    let config = load_pin_config(&state);
    json!({ "setupComplete": config.get("setupComplete").cloned().unwrap_or(Value::Bool(false)) })
}

#[tauri::command]
fn setup_pin(state: State<AppState>, pin: Value) -> Value {
    let mut config = load_pin_config(&state);
    config["pin"] = Value::String(js_string(Some(&pin)));
    config["setupComplete"] = Value::Bool(true);
    match save_pin_config(&state, &config) {
        Ok(()) => json!({ "success": true }),
        Err(error) => {
            eprintln!("setup-pin error: {error}");
            json!({ "success": false, "error": error })
        }
    }
}

#[tauri::command]
fn verify_pin(state: State<AppState>, pin: Value) -> Value {
    let config = load_pin_config(&state);
    json!({ "success": js_string(Some(&pin)) == js_string(config.get("pin")) })
}

// ---------- records ----------

#[tauri::command]
fn get_all_records(state: State<AppState>) -> Vec<Value> {
    state.db.get_all_id_records().unwrap_or_else(|err| {
        eprintln!("get-all-records error: {err}");
        Vec::new()
    })
}

#[tauri::command]
fn reset_database(state: State<AppState>) -> Value {
    match state.db.reset_database() {
        Ok(()) => json!({ "success": true }),
        Err(err) => json!({ "success": false, "error": err.to_string() }),
    }
}

// ---------- ID card generation ----------

// Authorized representative's signature printed on the back ID: VP-SIGNATURE.png in the working folder
// (so it can be swapped without reinstalling), else the copy bundled with the installer
fn load_authorized_signature(state: &AppState) -> Result<String, String> {
    let paths = &state.paths;
    let image = fs::read(&paths.authorized_signature)
        .or_else(|_| fs::read(&paths.bundled_signature))
        .map_err(|_| {
            format!("Authorized signature not found - copy VP-SIGNATURE.png to {}", paths.authorized_signature.display())
        })?;
    Ok(format!("data:image/png;base64,{}", BASE64.encode(image)))
}

// Longest ID number accepted: 20 letters/digits/dashes still fit a version 1 QR code (21 x 21, see qr.rs)
const ID_NUMBER_MAX_LEN: usize = 20;

// The employee's ID number as pasted from the employee ID system (this app no longer generates numbers).
// Spaces are dropped and letters uppercased, so " 260627pam-0950 " becomes 260627PAM-0950. Only letters,
// digits and single dashes between them are accepted: the number is also the card's folder name and QR code.
fn normalize_id_number(raw: &str) -> Result<String, String> {
    let id: String = raw.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_uppercase();
    if id.is_empty() {
        return Err("Paste the employee's ID number from the employee ID system".into());
    }
    let valid = id.len() <= ID_NUMBER_MAX_LEN
        && id.split('-').all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric()));
    if !valid {
        return Err(format!(
            "\"{id}\" is not a valid ID number - use letters, digits and dashes only (e.g. 260627PAM-0950), at most {ID_NUMBER_MAX_LEN} characters"
        ));
    }
    Ok(id)
}

// "If found, please contact" on the back (the owner, 2026-12-21): field staff's cards one number, office staff's
// another. The Front ID has a Field staff / Office staff switch that follows the position (the guard ranks are
// field, any other office) and can be flipped by hand: an Others position may be field work (the owner: "what if
// others position included not from the choices"). The front record keeps the choice; the back prints its number.
const FIELD_FOUND_CONTACT: &str = "+63 927-430-1483";
const OFFICE_FOUND_CONTACT: &str = "+63 917-567-9888";
pub const STAFF_FIELD: &str = "field";
pub const STAFF_OFFICE: &str = "office";

// The switch's starting point for a position
fn staff_group_for_position(position: &str) -> &'static str {
    match position.trim().to_uppercase().as_str() {
        // An unknown position (a card made before positions were saved) keeps the number every card had
        "SECURITY GUARD" | "SECURITY OFFICER" | "" => STAFF_FIELD,
        _ => STAFF_OFFICE,
    }
}

// The card's group: what was chosen, else what its position suggests (cards made before v1.6.3)
pub fn staff_group(chosen: &str, position: &str) -> &'static str {
    match chosen {
        STAFF_FIELD => STAFF_FIELD,
        STAFF_OFFICE => STAFF_OFFICE,
        _ => staff_group_for_position(position),
    }
}

fn found_contact_for(group: &str) -> &'static str {
    if group == STAFF_OFFICE { OFFICE_FOUND_CONTACT } else { FIELD_FOUND_CONTACT }
}

fn generate_card(state: &AppState, data: &Value) -> Result<Value, String> {
    let db = &state.db;
    let err = |e: rusqlite::Error| e.to_string();
    let template;
    let replacements: Vec<(&str, String)>;
    let folder: String;
    let file_name;
    let mut issued_control_number = Value::Null;

    if flag(data, "isFront") {
        template = &state.paths.front_template;
        let (last_name, first_name) = (text(data, "lastName"), text(data, "firstName"));
        let (suffix, middle_initial) = (text(data, "suffix"), text(data, "middleInitial"));
        let last_name_with_suffix = if suffix.is_empty() { last_name.to_string() } else { format!("{last_name} {suffix}") };
        let first_name_with_middle =
            if middle_initial.is_empty() { first_name.to_string() } else { format!("{first_name} {middle_initial}") };

        // The ID number comes from the employee ID system. One card per number: a number that already has a
        // card here is refused, except when that same card is being regenerated (`existingCard`: downloaded
        // again in the same session, or corrected through Edit) - then the stored number is kept exactly,
        // so cards made before v1.5.0 stay editable whatever their number looks like.
        let control_number = if flag(data, "existingCard") {
            let existing = text(data, "controlNumber").trim().to_string();
            if existing.is_empty() || db.card_owner(&existing).map_err(err)?.is_none() {
                return Err(format!("No card with ID number {existing} on this PC to regenerate"));
            }
            existing
        } else {
            let id = normalize_id_number(text(data, "controlNumber"))?;
            if let Some(owner) = db.card_owner(&id).map_err(err)? {
                return Err(format!(
                    "ID number {id} already has a card on this PC ({owner}). To correct that card, open it in Records and use Edit."
                ));
            }
            id
        };

        replacements = vec![
            // Box sizes match the <image> elements in templates/front-id.svg
            ("{{ID_PICTURE}}", images::photo_for_box(text(data, "idPicture"), 972.0, 982.0)),
            ("{{SIGNATURE_PICTURE}}", images::signature_for_box(text(data, "signaturePicture"), 1125.0, 250.0)),
            ("{{CONTROL_NUMBER}}", xml_text(&control_number)),
            ("{{LAST_NAME}}", xml_text(&last_name_with_suffix.to_uppercase())),
            ("{{FIRST_NAME}}", xml_text(&first_name_with_middle.to_uppercase())),
            ("{{POSITION}}", xml_text(text(data, "position"))),
        ];
        folder = format!("{control_number}_{last_name}_{first_name}");
        file_name = "front-id.svg";
        issued_control_number = Value::String(control_number.clone());
        let group = staff_group(text(data, "staffGroup"), text(data, "position"));

        db.save_id_record(
            "front",
            &IdRecord {
                first_name,
                last_name,
                middle_initial,
                suffix,
                position: text(data, "position"),
                control_number: &control_number,
                staff_group: group,
                file_path: &format!("{folder}/{file_name}"),
                ..Default::default()
            },
        )
        .map_err(err)?;
    } else {
        template = &state.paths.back_template;
        // The back is filed under the ID number of the front downloaded before it
        let control_number = text(data, "controlNumber");
        if control_number.is_empty() {
            return Err("Download the Front ID first - the back is filed under its ID number".into());
        }
        let authorized_signature = load_authorized_signature(state)?;
        // The front is made first and keeps the Field / Office choice (Edit regenerates the front before the back too)
        let front = db.latest_card_record(control_number, "front").map_err(err)?.unwrap_or_default();
        let front_text = |key: &str| front.get(key).and_then(Value::as_str).unwrap_or("").to_string();
        let group = staff_group(&front_text("staff_group"), &front_text("position"));
        let (address1, address2) = (text(data, "addressLine1"), text(data, "addressLine2"));
        folder = format!("{control_number}_{}_{}", text(data, "surname"), text(data, "firstName"));
        file_name = "back-id.svg";

        db.save_id_record(
            "back",
            &IdRecord {
                first_name: text(data, "firstName"),
                last_name: text(data, "surname"),
                employee_name: text(data, "name"),
                address1,
                address2,
                relationship: text(data, "relationship"),
                contact: text(data, "contact"),
                control_number,
                file_path: &format!("{folder}/{file_name}"),
                ..Default::default()
            },
        )
        .map_err(err)?;

        replacements = vec![
            ("{{NAME}}", xml_text(text(data, "name"))),
            ("{{RELATIONSHIP}}", xml_text(text(data, "relationship"))),
            ("{{ADDRESS}}", xml_text(&format_address_line1(address1, address2))),
            ("{{ADDRESS_LINE2}}", xml_text(address2)),
            ("{{CONTACT_NO}}", xml_text(&format_contact_number(text(data, "contact")))),
            ("{{AUTHORIZED_SIGNATURE}}", authorized_signature),
            ("{{FOUND_CONTACT}}", found_contact_for(group).to_string()),
            // QR of the card's ID number, so scanning it identifies the employee record
            ("{{QR_CODE}}", qr::qr_svg_path(control_number, qr::QR_X, qr::QR_Y, qr::QR_SIZE)?),
        ];
    }

    let mut svg = fs::read_to_string(template).map_err(|e| format!("{e}: {}", template.display()))?;
    for (key, value) in &replacements {
        svg = svg.replace(key, value);
    }
    // Centred lines get an exact left position measured with the installed fonts, so CorelDRAW shows
    // them exactly where the browser does (see textfit.rs)
    let svg = textfit::left_align_centred_text_with_installed_fonts(&svg);

    let output_dir = state.paths.id_output.join(&folder);
    fs::create_dir_all(&output_dir).map_err(|e| e.to_string())?;
    let save_path = output_dir.join(file_name);
    fs::write(&save_path, &svg).map_err(|e| e.to_string())?;

    Ok(json!({
        "success": true,
        "svgData": format!("data:image/svg+xml;base64,{}", BASE64.encode(svg.as_bytes())),
        "savePath": save_path.display().to_string(),
        "controlNumber": issued_control_number,
    }))
}

#[tauri::command]
fn generate_svg(state: State<AppState>, data: Value) -> Value {
    generate_card(&state, &data).unwrap_or_else(|error| json!({ "success": false, "error": error }))
}

// ---------- viewing generated cards from Records ----------

// A stored file_path may only point inside ID/ (plain folder/file names, no "..", drive or root)
fn is_safe_relative(path: &Path) -> bool {
    path.components().all(|c| matches!(c, Component::Normal(_)))
}

// The saved SVG for one side of a card: the path recorded in the database, or - for cards made before
// paths were recorded, or folders that were renamed - the newest <control number>_*/<file> under ID/
fn find_card_file(state: &AppState, control_number: &str, record_type: &str, file_name: &str) -> Option<PathBuf> {
    let id_output = &state.paths.id_output;
    if let Ok(Some(relative)) = state.db.latest_card_file(control_number, record_type) {
        let relative = PathBuf::from(relative);
        if is_safe_relative(&relative) && id_output.join(&relative).is_file() {
            return Some(id_output.join(relative));
        }
    }
    let folder_prefix = format!("{control_number}_");
    fs::read_dir(id_output)
        .ok()?
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(&folder_prefix))
        .map(|entry| entry.path().join(file_name))
        .filter_map(|path| Some((fs::metadata(&path).ok()?.modified().ok()?, path)))
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, path)| path)
}

fn card_side(path: Option<PathBuf>) -> Value {
    let Some(path) = path else { return Value::Null };
    match fs::read(&path) {
        Ok(svg) => json!({
            "svgData": format!("data:image/svg+xml;base64,{}", BASE64.encode(svg)),
            "path": path.display().to_string(),
        }),
        Err(_) => Value::Null,
    }
}

#[tauri::command]
fn get_card_preview(state: State<AppState>, control_number: String) -> Value {
    if control_number.trim().is_empty() {
        return json!({ "success": false, "error": "This record has no ID number" });
    }
    json!({
        "success": true,
        "front": card_side(find_card_file(&state, &control_number, "front", "front-id.svg")),
        "back": card_side(find_card_file(&state, &control_number, "back", "back-id.svg")),
    })
}

// ---------- print log ----------

#[tauri::command]
fn log_print(state: State<AppState>, control_number: String, side: String, reason: Option<String>, printer: Option<String>) -> Value {
    if control_number.trim().is_empty() || !matches!(side.as_str(), "front" | "back") {
        return json!({ "success": false, "error": "A print needs an ID number and a side (front or back)" });
    }
    match state.db.log_print(&control_number, &side, reason.as_deref().unwrap_or(""), printer.as_deref().unwrap_or("")) {
        Ok(entry) => json!({ "success": true, "entry": entry }),
        Err(err) => json!({ "success": false, "error": err.to_string() }),
    }
}

#[tauri::command]
fn get_print_history(state: State<AppState>, control_number: String) -> Value {
    match (state.db.print_history(&control_number), state.db.card_transfers(&control_number)) {
        (Ok(history), Ok(transfers)) => json!({
            "success": true,
            "history": history,
            "transfers": transfers,
            "edits": state.db.card_edits(&control_number).unwrap_or_default(),
        }),
        (Err(err), _) | (_, Err(err)) => json!({ "success": false, "error": err.to_string() }),
    }
}

#[tauri::command]
fn get_print_log(state: State<AppState>) -> Value {
    match state.db.print_log_entries() {
        Ok(entries) => json!({ "success": true, "entries": entries }),
        Err(err) => json!({ "success": false, "error": err.to_string() }),
    }
}

#[tauri::command]
fn get_print_summary(state: State<AppState>) -> Value {
    state.db.print_summary().map(Value::Object).unwrap_or_else(|err| {
        eprintln!("get-print-summary error: {err}");
        json!({})
    })
}

// Asking Windows takes about a second, so it runs off the main thread to keep the window responsive
#[tauri::command]
async fn get_printer_status() -> Value {
    tauri::async_runtime::spawn_blocking(printer::status)
        .await
        .unwrap_or_else(|err| json!({ "state": "unknown", "error": err.to_string() }))
}

#[tauri::command]
fn open_card_folder(state: State<AppState>, control_number: String) -> Value {
    let folder = find_card_file(&state, &control_number, "front", "front-id.svg")
        .or_else(|| find_card_file(&state, &control_number, "back", "back-id.svg"))
        .and_then(|file| file.parent().map(Path::to_path_buf));
    let Some(folder) = folder else {
        return json!({ "success": false, "error": "Card folder not found in the ID folder" });
    };
    open_in_file_manager(&folder)
}

// Paper copy (paper.rs): a Letter PDF with the front above the back at real card size, saved in the
// card's folder and shown in File Explorer. A copy, not a card print: nothing goes in the print log.
fn save_paper_copy_file(state: &AppState, control_number: &str, front_jpeg: &str, back_jpeg: &str) -> Result<PathBuf, String> {
    // Also keeps the file name to plain letters, digits and dashes
    let control_number = &normalize_id_number(control_number)?;
    let folder = find_card_file(state, control_number, "front", "front-id.svg")
        .and_then(|file| file.parent().map(Path::to_path_buf))
        .ok_or("Card folder not found in the ID folder")?;
    if find_card_file(state, control_number, "back", "back-id.svg").is_none() {
        return Err("Generate the back ID first: the paper copy has both sides".into());
    }
    let decode = |data: &str| BASE64.decode(data.trim()).map_err(|_| "The card picture could not be read".to_string());
    let front = paper::Jpeg::read(decode(front_jpeg)?)?;
    let back = paper::Jpeg::read(decode(back_jpeg)?)?;
    let path = folder.join(format!("{control_number}-paper-copy-letter.pdf"));
    fs::write(&path, paper::letter_pdf(&front, &back)).map_err(|e| format!("Could not save the paper copy: {e}"))?;
    Ok(path)
}

#[tauri::command]
fn save_paper_copy(state: State<AppState>, control_number: String, front_jpeg: String, back_jpeg: String) -> Value {
    match save_paper_copy_file(&state, &control_number, &front_jpeg, &back_jpeg) {
        Ok(path) => {
            #[cfg(windows)]
            let _ = std::process::Command::new("explorer").arg(format!("/select,{}", path.display())).spawn();
            json!({ "success": true, "path": path.display().to_string() })
        }
        Err(error) => json!({ "success": false, "error": error }),
    }
}

fn open_in_file_manager(folder: &Path) -> Value {
    #[cfg(windows)]
    let opener = "explorer";
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let opener = "xdg-open";
    // explorer.exe reports a non-zero exit code even when it opens the folder, so only a failed launch is an error
    match std::process::Command::new(opener).arg(folder).spawn() {
        Ok(_) => json!({ "success": true }),
        Err(err) => json!({ "success": false, "error": err.to_string() }),
    }
}

// ---------- sending unprinted cards to another PC for printing ----------

fn this_pc_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "another PC".into())
}

#[tauri::command]
fn get_export_candidates(state: State<AppState>) -> Value {
    match state.db.export_candidates() {
        Ok(cards) => json!({ "success": true, "cards": cards }),
        Err(err) => json!({ "success": false, "error": err.to_string() }),
    }
}

fn new_batch_id() -> String {
    let mut bytes = [0u8; 6];
    let _ = getrandom::getrandom(&mut bytes);
    bytes.iter().map(|b| format!("{b:02X}")).collect()
}

// Packs the cards the operator picked into one encrypted .ossi file in Documents\OSSI ID Generator\exports,
// then marks them "sent to other PC" so they are not printed here too. A card may be sent again (v1.7.0):
// each send is its own line in the history, with the file name and the cards it carried.
fn export_cards(state: &AppState, password: &str, control_numbers: &[String]) -> Result<Value, String> {
    if let Some(problem) = transfer::password_problem(password) {
        return Err(problem);
    }
    let mut chosen: Vec<String> = Vec::new();
    for control in control_numbers.iter().map(|c| c.trim().to_uppercase()).filter(|c| !c.is_empty()) {
        if !chosen.contains(&control) {
            chosen.push(control);
        }
    }
    if chosen.is_empty() {
        return Err("Choose the cards to send: check the box next to each one".into());
    }
    let candidates = state.db.export_candidates().map_err(|e| e.to_string())?;
    let mut cards = Vec::new();
    let mut skipped = Vec::new();
    for control in &chosen {
        let Some(candidate) = candidates.iter().find(|c| c["controlNumber"].as_str() == Some(control.as_str())) else {
            skipped.push(json!({ "controlNumber": control, "name": "", "reason": "not on this PC" }));
            continue;
        };
        let control = control.clone();
        let mut files = Vec::new();
        for (side, name) in [("front", "front-id.svg"), ("back", "back-id.svg")] {
            if let Some(path) = find_card_file(state, &control, side, name) {
                let folder = path.parent().and_then(|p| p.file_name()).map(|f| f.to_string_lossy().into_owned());
                if let (Some(folder), Ok(svg)) = (folder, fs::read_to_string(&path)) {
                    files.push(transfer::CardFile { folder, name: name.to_string(), svg });
                }
            }
        }
        if files.is_empty() {
            // Without the saved SVGs the other PC could not print it, so it stays here
            skipped.push(json!({ "controlNumber": control, "name": candidate["name"], "reason": "card files not found" }));
            continue;
        }
        cards.push(transfer::Card {
            records: state.db.card_records(&control).map_err(|e| e.to_string())?,
            reservations: state.db.card_reservations(&control).map_err(|e| e.to_string())?,
            control_number: control,
            files,
        });
    }
    if cards.is_empty() {
        return Err("None of the chosen cards can be sent: their card files were not found in the ID folder".into());
    }

    let package = transfer::Package {
        format: transfer::FORMAT.into(),
        version: 1,
        exported_at: chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(),
        source_pc: this_pc_name(),
        batch_id: new_batch_id(),
        cards,
    };
    let plain = serde_json::to_vec(&package).map_err(|e| e.to_string())?;
    let encrypted = transfer::encrypt(&plain, password)?;

    fs::create_dir_all(&state.paths.exports_dir).map_err(|e| e.to_string())?;
    let mut file_name = format!(
        "OSSI-print-transfer_{}_{}_{}-cards.ossi",
        package.source_pc,
        chrono::Local::now().format("%Y%m%d-%H%M%S"),
        package.cards.len()
    );
    if state.paths.exports_dir.join(&file_name).exists() {
        // Two sends in the same second: never replace the first file
        file_name = file_name.replace(".ossi", &format!("_{}.ossi", package.batch_id));
    }
    let path = state.paths.exports_dir.join(&file_name);
    fs::write(&path, encrypted).map_err(|e| e.to_string())?;

    // Only after the file is safely written: these cards are now the other PC's to print
    let sent: Vec<String> = package.cards.iter().map(|c| c.control_number.clone()).collect();
    state.db.mark_sent_out(&sent, "", &package.batch_id).map_err(|e| e.to_string())?;
    let sent_before = package
        .cards
        .iter()
        .filter(|c| {
            candidates
                .iter()
                .any(|k| k["controlNumber"] == c.control_number.as_str() && k["timesSent"].as_i64().unwrap_or(0) > 0)
        })
        .count();
    let note = if sent_before > 0 { format!("{sent_before} sent before") } else { String::new() };
    let _ = state.db.log_transfer(&package.batch_id, "out", &file_name, "", sent.len(), sent.len(), skipped.len(), &note);
    let names: Vec<Value> = package
        .cards
        .iter()
        .map(|c| {
            let name = candidates.iter().find(|k| k["controlNumber"] == c.control_number.as_str()).map(|k| k["name"].clone());
            json!({ "controlNumber": c.control_number, "name": name.unwrap_or(Value::Null) })
        })
        .collect();
    Ok(json!({
        "success": true,
        "path": path.display().to_string(),
        "fileName": file_name,
        "batchId": package.batch_id,
        "sent": names,
        "skipped": skipped,
    }))
}

#[tauri::command]
fn export_for_printing(state: State<AppState>, password: String, control_numbers: Vec<String>) -> Value {
    export_cards(&state, &password, &control_numbers).unwrap_or_else(|error| json!({ "success": false, "error": error }))
}

// Adds the cards from a .ossi file, and writes the attempt in the send / receive history whatever happens
// (a file that could not be opened too, with the reason), so a failed hand-off can be traced.
fn import_cards(state: &AppState, data_base64: &str, password: &str, file_name: &str) -> Result<Value, String> {
    let result = add_cards_from_file(state, data_base64, password);
    let file_name: String = file_name.chars().filter(|c| !c.is_control()).take(200).collect();
    let _ = match &result {
        Ok(done) => state.db.log_transfer(
            done["batchId"].as_str().unwrap_or_default(),
            "in",
            &file_name,
            done["sourcePc"].as_str().unwrap_or_default(),
            done["cardCount"].as_u64().unwrap_or(0) as usize,
            done["imported"].as_array().map_or(0, Vec::len),
            done["skipped"].as_array().map_or(0, Vec::len),
            "",
        ),
        Err(error) => state.db.log_transfer("", "in_failed", &file_name, "", 0, 0, 0, error),
    };
    result
}

// Never overwrites: a control number already used here is skipped (as "already on this PC" when it is the
// same person, otherwise reported as a conflict).
fn add_cards_from_file(state: &AppState, data_base64: &str, password: &str) -> Result<Value, String> {
    let data = BASE64.decode(data_base64.trim()).map_err(|_| "The selected file could not be read".to_string())?;
    if data.is_empty() {
        return Err("The selected file is empty (0 bytes): the copy did not finish. Copy it again from the sending PC.".into());
    }
    let plain = transfer::decrypt(&data, password)?;
    if serde_json::from_slice::<Value>(&plain).ok().and_then(|v| v.get("format").and_then(Value::as_str).map(str::to_string)).as_deref() == Some(website::FORMAT) {
        return Err("This is an ID card file from the website: open it with Import from website, below the form".into());
    }
    let package: transfer::Package =
        serde_json::from_slice(&plain).map_err(|_| "The transfer file is damaged".to_string())?;
    if package.format != transfer::FORMAT {
        return Err("This is not an OSSI print transfer file".into());
    }

    let mut imported = Vec::new();
    let mut skipped = Vec::new();
    for card in &package.cards {
        let control = card.control_number.trim();
        let front = card.records.iter().find(|r| r.get("type").and_then(Value::as_str) == Some("front"));
        let name = front
            .map(|r| {
                ["first_name", "middle_initial", "last_name", "suffix"]
                    .iter()
                    .filter_map(|k| r.get(*k).and_then(Value::as_str))
                    .filter(|s| !s.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .unwrap_or_default();
        if control.is_empty() || card.records.is_empty() {
            skipped.push(json!({ "controlNumber": control, "name": name, "reason": "incomplete card" }));
            continue;
        }
        if let Some(owner) = state.db.card_owner(control).map_err(|e| e.to_string())? {
            let incoming = front
                .map(|r| {
                    format!(
                        "{} {}",
                        r.get("first_name").and_then(Value::as_str).unwrap_or(""),
                        r.get("last_name").and_then(Value::as_str).unwrap_or("")
                    )
                    .trim()
                    .to_string()
                })
                .unwrap_or_default();
            let reason = if owner.eq_ignore_ascii_case(&incoming) {
                "already on this PC".to_string()
            } else {
                format!("ID number already used here by {owner}")
            };
            skipped.push(json!({ "controlNumber": control, "name": name, "reason": reason }));
            continue;
        }
        if !card.files.iter().all(transfer::is_safe_card_file) {
            skipped.push(json!({ "controlNumber": control, "name": name, "reason": "unexpected file in transfer" }));
            continue;
        }
        for file in &card.files {
            let folder = state.paths.id_output.join(&file.folder);
            fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            fs::write(folder.join(&file.name), &file.svg).map_err(|e| e.to_string())?;
        }
        state
            .db
            .import_card(control, &card.records, &card.reservations, &package.source_pc, &package.batch_id)
            .map_err(|e| e.to_string())?;
        imported.push(json!({ "controlNumber": control, "name": name }));
    }
    Ok(json!({
        "success": true,
        "sourcePc": package.source_pc,
        "exportedAt": package.exported_at,
        "batchId": package.batch_id,
        "cardCount": package.cards.len(),
        "imported": imported,
        "skipped": skipped,
    }))
}

#[tauri::command]
fn import_print_transfer(state: State<AppState>, data_base64: String, password: String, file_name: String) -> Value {
    import_cards(&state, &data_base64, &password, &file_name).unwrap_or_else(|error| json!({ "success": false, "error": error }))
}

#[tauri::command]
fn get_transfer_history(state: State<AppState>) -> Value {
    match state.db.transfer_history(200) {
        Ok(entries) => json!({ "success": true, "entries": entries }),
        Err(err) => json!({ "success": false, "error": err.to_string() }),
    }
}

// ---------- Import from website: fill the form from the employee record's ID card file (website.rs) ----------

#[tauri::command]
fn read_website_card(data_base64: String, password: String) -> Value {
    let card = BASE64
        .decode(data_base64.trim())
        .map_err(|_| "The selected file could not be read".to_string())
        .and_then(|data| website::read(&data, &password));
    match card {
        Ok(card) => json!({ "success": true, "card": card }),
        Err(error) => json!({ "success": false, "error": error }),
    }
}

// ---------- QR scan: does this control number belong to a card on this PC? ----------

#[tauri::command]
fn find_card(state: State<AppState>, control_number: String) -> Value {
    let control = control_number.trim().to_uppercase();
    match state.db.card_owner(&control) {
        Ok(Some(name)) => json!({ "found": true, "controlNumber": control, "name": name }),
        Ok(None) => json!({ "found": false, "controlNumber": control }),
        Err(err) => json!({ "found": false, "controlNumber": control, "error": err.to_string() }),
    }
}

// ---------- correcting a saved card (see edit.rs) ----------

#[tauri::command]
fn get_card_for_edit(state: State<AppState>, control_number: String) -> Value {
    match edit::load(&state, &control_number) {
        Ok(card) => json!({ "success": true, "card": card }),
        Err(error) => json!({ "success": false, "error": error }),
    }
}

#[tauri::command]
fn update_card(state: State<AppState>, control_number: String, changes: Value) -> Value {
    edit::save(&state, &control_number, &changes).unwrap_or_else(|error| json!({ "success": false, "error": error }))
}

#[tauri::command]
fn open_exports_folder(state: State<AppState>) -> Value {
    if let Err(err) = fs::create_dir_all(&state.paths.exports_dir) {
        return json!({ "success": false, "error": err.to_string() });
    }
    open_in_file_manager(&state.paths.exports_dir)
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let (resources, work) = paths::locate(app.path().document_dir().ok());
            let paths = Paths::new(resources, work);
            fs::create_dir_all(&paths.data_dir)?;
            fs::create_dir_all(&paths.id_output)?;
            let db = Db::open(&paths.database)?;
            app.manage(AppState { db, paths });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            check_pin_setup,
            setup_pin,
            verify_pin,
            get_all_records,
            reset_database,
            generate_svg,
            get_card_preview,
            open_card_folder,
            save_paper_copy,
            get_printer_status,
            log_print,
            get_print_history,
            get_print_summary,
            get_print_log,
            get_export_candidates,
            export_for_printing,
            import_print_transfer,
            get_transfer_history,
            read_website_card,
            open_exports_folder,
            get_card_for_edit,
            update_card,
            find_card
        ])
        .run(tauri::generate_context!())
        .expect("error while running ID Card Generator");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pasted_id_numbers_are_cleaned_and_checked() {
        assert_eq!(normalize_id_number(" 260627pam-0950 ").unwrap(), "260627PAM-0950");
        assert_eq!(normalize_id_number("270223CAB-9671-RH").unwrap(), "270223CAB-9671-RH");
        assert_eq!(normalize_id_number("2606 27PAM-0950\n").unwrap(), "260627PAM-0950");
        assert!(normalize_id_number("   ").unwrap_err().contains("Paste the employee's ID number"));
        for bad in ["260627/PAM", "-0950", "0950-", "26--0950", "../ID", "ÑAME-1", "123456789012345678901"] {
            assert!(normalize_id_number(bad).unwrap_err().contains("not a valid ID number"), "{bad}");
        }
        // 20 characters is the longest accepted, and still a version 1 QR
        assert!(normalize_id_number("ABCDEFGHIJ-123456789").is_ok());
    }

    // Parity check against the Electron app: OSSI_PARITY_BASE is a throwaway project folder
    // (templates/, VP-SIGNATURE.png) and OSSI_PARITY_CASES a JSON list of {label, data} inputs.
    // Run with: cargo test parity -- --ignored
    #[test]
    #[ignore]
    fn parity() {
        let base = std::path::PathBuf::from(std::env::var("OSSI_PARITY_BASE").expect("OSSI_PARITY_BASE"));
        let cases: Vec<Value> =
            serde_json::from_str(&fs::read_to_string(std::env::var("OSSI_PARITY_CASES").expect("OSSI_PARITY_CASES")).unwrap())
                .unwrap();
        let paths = Paths::new(base.clone(), base.clone());
        fs::create_dir_all(&paths.data_dir).unwrap();
        let state = AppState { db: Db::open(&paths.database).unwrap(), paths };
        let mut results: Vec<Value> = cases
            .iter()
            .map(|c| {
                let mut r = generate_card(&state, &c["data"]).unwrap_or_else(|error| json!({ "success": false, "error": error }));
                r.as_object_mut().unwrap().insert("label".into(), c["label"].clone());
                r
            })
            .collect();
        results.push(json!({ "label": "records", "records": state.db.get_all_id_records().unwrap() }));
        fs::write(base.join("results.json"), serde_json::to_string_pretty(&results).unwrap()).unwrap();
    }

    // Two "PCs" (separate databases and ID folders) using the real templates
    fn test_pc(name: &str) -> (AppState, std::path::PathBuf) {
        let project = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let work = std::env::temp_dir().join(format!("ossi-transfer-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&work);
        let paths = Paths::new(project.to_path_buf(), work.clone());
        fs::create_dir_all(&paths.data_dir).unwrap();
        (AppState { db: Db::open(&paths.database).unwrap(), paths }, work)
    }

    // Generates the front and back of a card with the given ID number on `pc` and returns that number
    fn make_card(pc: &AppState, id_number: &str, first: &str, last: &str) -> String {
        let front = generate_card(
            pc,
            &json!({ "isFront": true, "controlNumber": id_number, "firstName": first, "lastName": last,
                     "position": "SECURITY GUARD" }),
        )
        .unwrap();
        let control = front["controlNumber"].as_str().unwrap().to_string();
        generate_card(
            pc,
            &json!({ "isFront": false, "controlNumber": control, "name": "Maria Cruz", "relationship": "Mother",
                     "addressLine1": "123 Rizal St", "addressLine2": "Quezon City", "contact": "09171234567",
                     "surname": last, "firstName": first }),
        )
        .unwrap();
        control
    }

    #[test]
    fn chosen_cards_move_to_another_pc_and_can_be_sent_again() {
        if !std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../VP-SIGNATURE.png").is_file() {
            return; // the back ID needs the signature, which is not in git
        }
        let (pc_a, work_a) = test_pc("a");
        let (pc_b, work_b) = test_pc("b");
        let unprinted = make_card(&pc_a, "260627PAM-0950", "JUAN", "DELA CRUZ");
        let printed = make_card(&pc_a, "260627PAM-0951", "PEDRO", "SANTOS");
        pc_a.db.log_print(&printed, "front", "", "SMART-51").unwrap();

        // Every card is offered, with what happened to it; nothing goes unless it is chosen
        let candidates = pc_a.db.export_candidates().unwrap();
        assert_eq!(candidates.len(), 2);
        let pedro = candidates.iter().find(|c| c["controlNumber"] == printed.as_str()).unwrap();
        assert_eq!(pedro["timesPrinted"], 1);
        assert_eq!(pedro["timesSent"], 0);
        let pass = "office-pass-2026";
        assert!(export_cards(&pc_a, "short", &[unprinted.clone()]).unwrap_err().contains("at least 8"));
        assert!(export_cards(&pc_a, " office-pass-2026", &[unprinted.clone()]).unwrap_err().contains("space"));
        assert!(export_cards(&pc_a, pass, &[]).unwrap_err().contains("Choose the cards"));
        let exported = export_cards(&pc_a, pass, &[unprinted.to_lowercase(), "999999XXX-0000".into()]).unwrap();
        assert_eq!(exported["sent"].as_array().unwrap().len(), 1, "only the chosen card");
        assert_eq!(exported["sent"][0]["controlNumber"], unprinted.as_str());
        assert_eq!(exported["skipped"][0]["reason"], "not on this PC");
        let file = std::path::PathBuf::from(exported["path"].as_str().unwrap());
        let bytes = fs::read(&file).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("DELA CRUZ"), "names must not be readable in the file");

        // PC A: the card is marked as sent (so it is not printed here too), and the send is in the history
        assert_eq!(pc_a.db.card_transfers(&unprinted).unwrap()[0]["direction"], "out");
        let history = pc_a.db.transfer_history(10).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0]["direction"], "out");
        assert_eq!(history[0]["fileName"], file.file_name().unwrap().to_str().unwrap());
        assert_eq!(history[0]["cards"][0]["name"], "JUAN DELA CRUZ");

        // PC B: a file cut short or a wrong password adds nothing, and each attempt is in B's history
        let data = BASE64.encode(&bytes);
        let cut = import_cards(&pc_b, &BASE64.encode(&bytes[..bytes.len() / 2]), pass, "cut.ossi").unwrap_err();
        assert!(cut.contains("incomplete"), "{cut}");
        assert_eq!(import_cards(&pc_b, &data, "wrong-password", "a.ossi").unwrap_err(), transfer::WRONG_PASSWORD);
        assert!(import_cards(&pc_b, "", pass, "empty.ossi").unwrap_err().contains("empty"));
        assert!(pc_b.db.card_owner(&unprinted).unwrap().is_none());
        let failed = pc_b.db.transfer_history(10).unwrap();
        assert_eq!(failed.len(), 3);
        assert!(failed.iter().all(|e| e["direction"] == "in_failed"));
        assert_eq!(failed[1]["note"], transfer::WRONG_PASSWORD);
        let imported = import_cards(&pc_b, &data, pass, "a.ossi").unwrap();
        assert_eq!(imported["imported"][0]["controlNumber"], unprinted.as_str());
        assert_eq!(imported["imported"][0]["name"], "JUAN DELA CRUZ");
        assert!(find_card_file(&pc_b, &unprinted, "front", "front-id.svg").is_some());
        assert!(find_card_file(&pc_b, &unprinted, "back", "back-id.svg").is_some());
        assert_eq!(pc_b.db.card_records(&unprinted).unwrap().len(), 2);
        assert_eq!(pc_b.db.card_transfers(&unprinted).unwrap()[0]["direction"], "in");
        // ...and B refuses a new card with that number
        assert!(generate_card(&pc_b, &json!({ "isFront": true, "controlNumber": unprinted, "firstName": "X", "lastName": "Y" }))
            .unwrap_err()
            .contains("already has a card on this PC (JUAN DELA CRUZ)"));

        let received = &pc_b.db.transfer_history(10).unwrap()[0];
        assert_eq!(received["direction"], "in");
        assert_eq!(received["batchId"], exported["batchId"], "the same send on both PCs");
        assert_eq!(received["addedCount"], 1);

        // Importing the same file again adds nothing, but is still in the history
        let again = import_cards(&pc_b, &data, pass, "a.ossi").unwrap();
        assert!(again["imported"].as_array().unwrap().is_empty());
        assert_eq!(again["skipped"][0]["reason"], "already on this PC");
        assert_eq!(pc_b.db.transfer_history(10).unwrap()[0]["skippedCount"], 1);

        // A can send the same card again (e.g. B could not open the first file): a second file, a second line
        let resent = export_cards(&pc_a, pass, &[unprinted.clone(), printed.clone()]).unwrap();
        assert_eq!(resent["sent"].as_array().unwrap().len(), 2);
        assert_ne!(resent["path"], exported["path"], "the first file is never replaced");
        let juan = pc_a.db.export_candidates().unwrap().into_iter().find(|c| c["controlNumber"] == unprinted.as_str()).unwrap();
        assert_eq!(juan["timesSent"], 2);
        let history = pc_a.db.transfer_history(10).unwrap();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0]["note"], "1 sent before");
        assert_eq!(history[0]["cards"].as_array().unwrap().len(), 2);

        // A received card can be sent onward from B too, and shows where it came from
        let on_b = pc_b.db.export_candidates().unwrap();
        assert_eq!(on_b[0]["receivedFrom"], this_pc_name());

        // close the databases first: Windows cannot delete a file that is still open
        drop((pc_a, pc_b));
        let _ = fs::remove_dir_all(work_a);
        let _ = fs::remove_dir_all(work_b);
    }

    #[test]
    fn correcting_a_printed_card_keeps_its_number_and_photo() {
        if !std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../VP-SIGNATURE.png").is_file() {
            return;
        }
        let (pc, work) = test_pc("edit");
        // A card with a photo, already printed
        let photo = {
            let mut png = std::io::Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(40, 40).write_to(&mut png, image::ImageFormat::Png).unwrap();
            format!("data:image/png;base64,{}", BASE64.encode(png.into_inner()))
        };
        let front = generate_card(
            &pc,
            &json!({ "isFront": true, "controlNumber": "260627PAM-0950", "firstName": "JUAN", "lastName": "DELA CRSU",
                     "position": "SECURITY GUARD", "idPicture": photo }),
        )
        .unwrap();
        let control = front["controlNumber"].as_str().unwrap().to_string();
        generate_card(
            &pc,
            &json!({ "isFront": false, "controlNumber": control, "name": "Maria Cruz", "relationship": "Mother",
                     "addressLine1": "123 Rizal St", "addressLine2": "Quezon City", "contact": "0917123456",
                     "surname": "DELA CRSU", "firstName": "JUAN" }),
        )
        .unwrap();
        pc.db.log_print(&control, "front", "", "SMART-51").unwrap();
        let old_front = find_card_file(&pc, &control, "front", "front-id.svg").unwrap();

        // The edit form gets the current values and the photo back from the saved card
        let loaded = edit::load(&pc, &control).unwrap();
        assert_eq!(loaded["front"]["lastName"], "DELA CRSU");
        assert_eq!(loaded["back"]["contact"], "0917123456");
        assert!(loaded["idPicture"].as_str().unwrap().starts_with("data:image/jpeg;base64,"));
        assert_eq!(loaded["timesPrinted"], 1);

        // Nothing changed -> nothing regenerated or logged
        assert!(edit::save(&pc, &control, &json!({})).unwrap()["changed"].as_array().unwrap().is_empty());

        // Fix the surname typo and the contact number; a different ID number in the request is ignored (locked)
        let saved = edit::save(
            &pc,
            &control,
            &json!({ "lastName": "dela cruz", "contact": "09171234567", "controlNumber": "999999XXX-0000" }),
        )
        .unwrap();
        assert_eq!(saved["needsReprint"], true);
        let changed: Vec<String> = saved["changed"].as_array().unwrap().iter()
            .map(|c| format!("{}: {} -> {}", c["field"].as_str().unwrap(), c["oldValue"].as_str().unwrap(), c["newValue"].as_str().unwrap()))
            .collect();
        assert_eq!(changed, vec!["Last name: DELA CRSU -> DELA CRUZ", "Contact number: 0917123456 -> 09171234567"]);

        // Same control number, regenerated in the corrected folder, old folder gone, photo kept
        let new_front = find_card_file(&pc, &control, "front", "front-id.svg").unwrap();
        let new_back = find_card_file(&pc, &control, "back", "back-id.svg").unwrap();
        assert!(new_front.to_string_lossy().contains(&format!("{control}_DELA CRUZ_JUAN")), "{new_front:?}");
        assert_eq!(new_front.parent(), new_back.parent());
        assert!(!old_front.exists() && !old_front.parent().unwrap().exists(), "outdated card files must be removed");
        let svg = fs::read_to_string(&new_front).unwrap();
        assert!(svg.contains("DELA CRUZ") && !svg.contains("DELA CRSU") && svg.contains(&control));
        assert!(edit::image_href(&svg, "id-pic").unwrap().starts_with("data:image/jpeg;base64,"));
        assert!(fs::read_to_string(&new_back).unwrap().contains("+63 917-123-4567"));
        assert!(pc.db.card_owner("999999XXX-0000").unwrap().is_none());
        assert_eq!(pc.db.card_edits(&control).unwrap().len(), 2);
        assert_eq!(pc.db.export_candidates().unwrap()[0]["timesPrinted"], 1, "offered, marked as printed here");

        drop(pc);
        let _ = fs::remove_dir_all(work);
    }

    #[test]
    fn a_card_sent_to_another_pc_cannot_be_edited_here() {
        let (pc, work) = test_pc("edit-sent");
        let record = IdRecord {
            first_name: "ANA",
            last_name: "REYES",
            control_number: "260627PAM-0001",
            ..Default::default()
        };
        pc.db.save_id_record("front", &record).unwrap();
        pc.db.mark_sent_out(&["260627PAM-0001".to_string()], "", "").unwrap();
        assert_eq!(edit::load(&pc, "260627PAM-0001").unwrap()["sentOut"], true);
        let refused = edit::save(&pc, "260627PAM-0001", &json!({ "lastName": "REYES-CRUZ" })).unwrap_err();
        assert!(refused.contains("sent to another PC"), "{refused}");
        assert!(pc.db.card_edits("260627PAM-0001").unwrap().is_empty());
        drop(pc);
        let _ = fs::remove_dir_all(work);
    }

    #[test]
    fn import_never_overwrites_a_different_card_with_the_same_number() {
        if !std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../VP-SIGNATURE.png").is_file() {
            return;
        }
        let (pc_a, work_a) = test_pc("conflict-a");
        let (pc_b, work_b) = test_pc("conflict-b");
        let control = make_card(&pc_a, "260627PAM-0950", "JUAN", "DELA CRUZ");
        let exported = export_cards(&pc_a, "office-pass-2026", &[control.clone()]).unwrap();
        // PC B already has someone else under that number
        pc_b.db
            .save_id_record("front", &IdRecord { first_name: "ANA", last_name: "REYES", control_number: &control, ..Default::default() })
            .unwrap();
        let data = BASE64.encode(fs::read(exported["path"].as_str().unwrap()).unwrap());
        let result = import_cards(&pc_b, &data, "office-pass-2026", "conflict.ossi").unwrap();
        assert!(result["imported"].as_array().unwrap().is_empty());
        assert_eq!(result["skipped"][0]["reason"], "ID number already used here by ANA REYES");
        assert_eq!(pc_b.db.card_owner(&control).unwrap().as_deref(), Some("ANA REYES"));
        // close the databases first: Windows cannot delete a file that is still open
        drop((pc_a, pc_b));
        let _ = fs::remove_dir_all(work_a);
        let _ = fs::remove_dir_all(work_b);
    }

    #[test]
    fn front_uses_the_pasted_id_number_once() {
        let (pc, work) = test_pc("id-number");
        let front = |extra: Value| {
            let mut data = json!({ "isFront": true, "firstName": "JUAN", "lastName": "CRUZ", "position": "SECURITY OFFICER" });
            data.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            generate_card(&pc, &data)
        };
        // The pasted number is used as is (cleaned up), on the card, in the folder name and in the record
        let made = front(json!({ "controlNumber": " 260627pam-0950 " })).unwrap();
        assert_eq!(made["controlNumber"], "260627PAM-0950");
        assert!(made["savePath"].as_str().unwrap().contains("260627PAM-0950_CRUZ_JUAN"));
        let record = pc.db.latest_card_record("260627PAM-0950", "front").unwrap().unwrap();
        assert!(record["hire_date"].is_null() && record["city_of_birth"].is_null() && record["is_rehire"] == 0);

        // No number, or a malformed one, makes no card
        assert!(front(json!({})).unwrap_err().contains("Paste the employee's ID number"));
        assert!(front(json!({ "controlNumber": "260627 / PAM" })).unwrap_err().contains("not a valid ID number"));

        // The same number again is refused, naming whose card it is...
        let refused = front(json!({ "controlNumber": "260627PAM-0950" })).unwrap_err();
        assert!(refused.contains("already has a card on this PC (JUAN CRUZ)"), "{refused}");
        // ...unless that same card is being regenerated
        assert!(front(json!({ "controlNumber": "260627PAM-0950", "existingCard": true })).is_ok());
        // "Regenerating" a number with no card here is not a way around the checks
        assert!(front(json!({ "controlNumber": "NOT/A-CARD", "existingCard": true })).unwrap_err().contains("No card with ID number"));

        drop(pc);
        let _ = fs::remove_dir_all(work);
    }

    #[test]
    fn field_staff_and_office_staff_have_their_own_if_found_number() {
        assert_eq!(found_contact_for(STAFF_FIELD), "+63 927-430-1483");
        assert_eq!(found_contact_for(STAFF_OFFICE), "+63 917-567-9888");
        // The switch starts from the position...
        assert_eq!(staff_group("", "SECURITY GUARD"), STAFF_FIELD);
        assert_eq!(staff_group("", "Security Officer "), STAFF_FIELD);
        assert_eq!(staff_group("", "INFORMATION TECHNOLOGY"), STAFF_OFFICE);
        assert_eq!(staff_group("", "HR OFFICER"), STAFF_OFFICE); // Others, with its title
        assert_eq!(staff_group("", ""), STAFF_FIELD, "an old card without a position keeps the old number");
        // ...and what was chosen wins: an Others position that is field work, or the other way round
        assert_eq!(staff_group(STAFF_FIELD, "SHIFT-IN-CHARGE"), STAFF_FIELD);
        assert_eq!(staff_group(STAFF_OFFICE, "SECURITY GUARD"), STAFF_OFFICE);
        assert_eq!(staff_group("anything else", "SHIFT-IN-CHARGE"), STAFF_OFFICE);
        let template = fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("templates").join("back-id.svg")).unwrap();
        assert!(template.contains("{{FOUND_CONTACT}}") && !template.contains("927-430-1483"), "the number comes from the app, not the template");
    }

    #[test]
    fn form_text_is_escaped_for_svg() {
        assert_eq!(xml_text("Bldg A & B <2F>"), "Bldg A &amp; B &lt;2F&gt;");
        assert_eq!(xml_text("JUAN DELA CRUZ"), "JUAN DELA CRUZ");
    }

    // Writes each template twice with sample text - browser-centred (text-anchor) and left-aligned by
    // textfit - so the two can be rendered and compared pixel by pixel.
    // Run with: OSSI_TEXTFIT_OUT=<folder> cargo test textfit_comparison -- --ignored
    #[test]
    #[ignore]
    fn textfit_comparison() {
        let out = std::path::PathBuf::from(std::env::var("OSSI_TEXTFIT_OUT").expect("OSSI_TEXTFIT_OUT"));
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("templates");
        let usual = [
            ("{{CONTROL_NUMBER}}", "270223CAB-9671-RH"),
            ("{{LAST_NAME}}", "DELA CRUZ JR."),
            ("{{FIRST_NAME}}", "JUAN MIGUEL D."),
            ("{{POSITION}}", "SECURITY GUARD"),
            ("{{NAME}}", "Maria S. Dela Cruz"),
            ("{{RELATIONSHIP}}", "Mother"),
            ("{{ADDRESS}}", "123 Rizal St, Brgy. Baesa,"),
            ("{{ADDRESS_LINE2}}", "Quezon City"),
            ("{{CONTACT_NO}}", "+63 917-123-4567"),
            ("{{FOUND_CONTACT}}", FIELD_FOUND_CONTACT),
        ];
        // Long text, to see it get smaller instead of running off the card (v1.6.2)
        let long = [
            ("{{CONTROL_NUMBER}}", "270223CAB-9671-RH"),
            ("{{LAST_NAME}}", "VILLANUEVA-MACAPAGAL III"),
            ("{{FIRST_NAME}}", "MARIA CHRISTINA ALEXANDRA D."),
            ("{{POSITION}}", "SATELLITE OPERATIONS OFFICER"),
            ("{{NAME}}", "Ma. Concepcion Villanueva-Macapagal"),
            ("{{RELATIONSHIP}}", "Godmother (Ninang)"),
            ("{{ADDRESS}}", "123 Rizal St, Brgy. Baesa,"),
            ("{{ADDRESS_LINE2}}", "Quezon City"),
            ("{{CONTACT_NO}}", "+63 917-123-4567"),
            ("{{FOUND_CONTACT}}", OFFICE_FOUND_CONTACT),
        ];
        for (prefix, sample) in [("", usual), ("long-", long)] {
            for name in ["front-id.svg", "back-id.svg"] {
                let mut svg = fs::read_to_string(base.join(name)).unwrap();
                for (key, value) in sample {
                    svg = svg.replace(key, value);
                }
                fs::write(out.join(format!("{prefix}centred-{name}")), &svg).unwrap();
                fs::write(out.join(format!("{prefix}textfit-{name}")), textfit::left_align_centred_text_with_installed_fonts(&svg))
                    .unwrap();
            }
        }
    }

    #[test]
    fn stored_card_paths_stay_inside_id_folder() {
        assert!(is_safe_relative(Path::new("260627ANG-0950_DELA CRUZ_JUAN/front-id.svg")));
        assert!(!is_safe_relative(Path::new("../data/id-generator.db")));
        assert!(!is_safe_relative(Path::new("C:/Windows/win.ini")));
        assert!(!is_safe_relative(Path::new("/etc/passwd")));
    }

    #[test]
    fn js_truthiness() {
        let data = json!({ "a": true, "b": false, "c": "", "d": "x", "e": 0, "f": 1 });
        assert!(flag(&data, "a") && !flag(&data, "b") && !flag(&data, "c") && flag(&data, "d"));
        assert!(!flag(&data, "e") && flag(&data, "f") && !flag(&data, "missing"));
        assert_eq!(js_string(Some(&json!(1234))), "1234");
        assert_eq!(js_string(Some(&json!("1234"))), "1234");
        assert_eq!(js_string(None), "undefined");
    }
}
