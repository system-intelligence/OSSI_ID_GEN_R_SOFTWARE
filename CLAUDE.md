# CLAUDE.md: OSSI ID Card Generator

Read this first, on any machine. It's this project's memory: what the app is, the owner's rules, and how work is done here. `README.md` is the user manual (how to run, build, import, scan, edit, send); this file is for whoever changes the code. Keep both current: when the owner gives a lasting instruction or a lesson is learned, add it here.

## What this is

A Windows desktop app that makes **OSSI (Oriental Sentinel Services Inc.) employee ID cards**, front and back, as SVG files opened in **CorelDRAW** and printed on the office's card printer. A Rust port (2026-09-29) of an older Electron app: same screens, Rust back end on **Tauri 2**.

- **Version:** 1.7.0 (2026-12-22), in `src-tauri/Cargo.toml` (and the installer's name). Each release is one commit titled `vX.Y.Z: what changed`.
- **Git:** `origin` = `github.com/system-intelligence/OSSI_ID_GEN_R_SOFTWARE`, branch `main` (the only one; tag `v1.4.2-full`). The owner commits and pushes; give them a one-line description in a single pair of double quotes, with no double quotes inside.
- **Where it lives:** `C:\Users\IT\Documents\OSSI_ID_GEN_R_SOFTWARE` on the office PC. The website (OSSI Workforce System) is a separate project in `C:\Users\IT\Herd\ossi_official_site`, with its own `CLAUDE.md`.

## Code map

| Path | What |
|---|---|
| `ui/index.html`, `ui/src/renderer.js`, `styles.css`, `phone.js` | The screens (plain HTML/CSS/JS, no build step) |
| `ui/vendor/` | Font Awesome and jsQR, bundled so the app works **offline**: never load anything from the internet |
| `src-tauri/src/main.rs` | Tauri commands (what the screens call) |
| `db.rs` | SQLite (`rusqlite`, bundled): employee records, card history, print log |
| `edit.rs` | Correcting a saved card (Edit): history from → to, regenerates in place |
| `format.rs`, `textfit.rs` | Card text: cleaning and fitting; `rustybuzz` measures centred text with the installed fonts so it's written left-anchored (CorelDRAW imports that exactly); a line with `data-fit-width` in the template gets a smaller font only when it's wider than that (`fit_text_to_width`, v1.6.2), and `data-fit-cap` keeps a name in the middle of its bar |
| `images.rs` | Crops and pads the photo and signatures to their boxes (CorelDRAW ignores `preserveAspectRatio`); cleans the employee's signature first (`clean_signature`, v1.6.1: paper see-through, empty space trimmed) |
| `qr.rs` | The QR on the back (the ID number), drawn as an SVG path |
| `printer.rs` | Finds the card printer (Smart 51 / "S21" setup) |
| `paths.rs` | Where data lives: `Documents\OSSI ID Generator\` when installed, `data/` when run from source, `OSSI_BASE_DIR` to point at the old Electron folder |
| `transfer.rs` | The `.ossi` lock: `OSSIXFER` header, Argon2id key from the password, AES-256-GCM; "Send to other PC" files (`"format": "ossi-print-transfer"`). Writes header version 2 (v1.7.0: ciphertext length + SHA-256, so a bad copy isn't called a wrong password); reads 1 and 2 (the website writes 1) |
| `website.rs` | **Import from website**: opens the website's ID card file (`"format": "ossi-website-id"`, version 1) with the same lock |
| `templates/front-id.svg`, `back-id.svg` | The card designs |
| `src-tauri/tests/website-id-card.ossi` | A file the **website's** code made (sample data, password `sample pass 1`) |

## Owner's rules

- **The ID number comes from the website, never from this app** (since v1.5.0). It's pasted on Front ID: spaces removed, uppercased, letters, digits and dashes only, at most 20 characters (more makes the QR smaller and harder to scan). Hire date, province and Rehire were removed then; old cards keep them hidden. The last version with them is tagged `v1.4.2-full`.
- **One card per number:** a number that already has a card on this PC is refused, naming whose. Fix a card with **Edit**; the number never changes (it's the QR, the folder and the print log).
- **No card is printed twice by accident:** printing a sent card asks for a reprint reason, and Receive only adds, never overwrites. **Send to other PC sends only the cards the operator checks, none checked to start (the owner, 2026-12-22: "select specific ID to be send not everything as default")**, and **a card may be sent again** ("send multiple times with audit log"): each card shows *Printed here N×* / *Sent N×* / *Received from*, an amber note warns when a chosen one was printed or sent before, and every send, receive and failed open is in **History** (`transfer_log`, with a *send no.* shared by both PCs). Until v1.6.8 only never-printed, never-sent cards were offered, all of them at once.
- **Employee data never goes into git:** `data/`, `ID/`, `exports/`, `*.ossi` (except the test file), `*.db`, `pin-config.json`. **`VP-SIGNATURE.png` is the real signature** of the authorized representative: never in git, and `releases/` (kept installers, which bundle it) isn't either. Keep installers inside the office.
- **Passwords travel separately** from the file (never on the same USB), and a `.ossi` file is deleted once imported.
- **Works offline:** fonts, icons and the QR reader are bundled.

## The link with the website (change both sides together)

The website's HR makes the file (**ID card → Prepare ID card file** on the employee record: `app/Actions/People/PrepareIdCardFile.php`, `app/Support/IdCardFile.php`, the signature made see-through by `app/Support/TransparentSignature.php`); this app opens it (`website.rs`). They share the lock and the JSON fields (name in parts, the emergency contact's name in parts and its two address lines of 29 characters, the 1×1 ID photo, the drawn signature).

- **When the format changes, change both projects in the same step**, and bump `version` if old files must still be told apart.
- Each side's test opens a file the other made: here `cargo test website` (`website::tests::opens_a_file_made_by_the_website` reads `tests/website-id-card.ossi`), on the website `tests/Feature/People/IdCardFileTest.php`. **Remake `website-id-card.ossi` with the website's own code** (sample data, no real person, the same password) whenever the format changes, and commit it here.
- Pictures must be real PNG or JPEG (at most 5 MB); text is cut to what the form allows.
- A website file opened with **Receive**, or a transfer file opened with **Import from website**, says which button to use.

## Done means

1. `cd src-tauri` then `cargo test` passes (and `cargo build` has no warnings worth keeping).
2. Try it in the running app (`cargo run`): generate a front and back, open them in CorelDRAW if the layout changed.
3. Bump the version in `Cargo.toml` for a release, build with `cargo tauri build` (needs `VP-SIGNATURE.png` in the root; one-time `cargo install tauri-cli --version "^2" --locked`). The installer is `src-tauri/target/release/bundle/nsis/OSSI ID Card Generator_<version>_x64-setup.exe`; keep a copy in `releases/` (not in git).
4. Update `README.md` for anything a user does differently, and this file for a new rule or lesson.

## Lessons

- **CorelDRAW is the real target, not the browser:** it ignores `preserveAspectRatio` and places centred text differently, so images are cropped to their boxes and text is measured and written left-anchored (v1.0, 2026-10-01).
- **Laptop webcams are blurry:** the QR reader takes a full-resolution centre crop at 1080p with autofocus, then zoom and sharpen passes (v1.4.1, v1.4.2). Test scanning with a real laptop camera, not only a phone.
- **A nested, old git folder exists at `src-tauri/.git`** (one commit, "ID Card - printer S21 setup", from before the port was finished). The real repository is the project root. Run git from the root, never `git -C src-tauri`; ask the owner before deleting it.
- **Text on the card never runs off its edge (the owner, 2026-12-21: a long first name lost its letters):** every field line in `templates/*.svg` carries `data-fit-width` (names, position and ID number 1945 of the card's 2125; the back's fields from where they start to 130 from the right edge). A new text field gets one too. Never shrink every name to the longest one's size: usual names keep the design's size. Check with `OSSI_TEXTFIT_OUT=<folder> cargo test textfit_comparison -- --ignored`, which writes usual and `long-` sample cards.
- **"If found, please contact": Field staff or Office staff (the owner, 2026-12-21, v1.6.3–1.6.4):** field staff **+63 927-430-1483**, office staff **+63 917-567-9888**. The Front ID (and Edit) has a **Lost card contact** switch under Position that **follows the position** (Security Guard, Security Officer → Field staff; Information Technology, Others → Office staff) and **can be switched by hand**, because an Others position may be field work (the owner: "what if others position included not from the choices"). The choice is saved on the front record (`id_records.staff_group`, travels with Send to other PC) and the back prints its number (`staff_group` / `found_contact_for` in `main.rs`, `{{FOUND_CONTACT}}` in the template); a card from before has no saved choice and follows its position. A change in Edit is in the card's history as *Lost card contact*. **The numbers are in `main.rs` (what prints) and `STAFF_CONTACT` in `renderer.js` (the hint): change both, and the test.** Never put them in a commit description.
- **Relationship has Others (v1.6.2):** the words HR types (24 characters) are what's printed and saved, on the Back ID, in Edit and from the website's file (which may now send words not on the list; the website has the same Others). Keep the list the same on both sides (`PrepareIdCardFile::RELATIONSHIPS` on the website).
- **An uploaded signature is cleaned here too, not only on the website (the owner, 2026-12-21):** a signature downloaded from an online tool came out small, its empty space shrinking the ink. `clean_signature` measures the paper's own shade (a photo's paper is grey) and the ink's darkness, makes the paper see-through, trims to the ink with a margin (lone specks ignored) and prints one ink colour, like the website's `TransparentSignature`. Cleaning twice gives the same result (Edit regenerates a saved card). Only the employee's signature, never `VP-SIGNATURE.png`. Windows draws a see-through PNG's background as white in File Explorer: check a picture's corner alpha before calling it "not transparent".
- **Paper copy (PDF) is a copy, never a card print (the owner, 2026-12-21: "short or letter size bond ... original size for paper type print"):** Records → View → **Paper copy (PDF)** writes one Letter page, front above back, each exactly 2.125 × 3.375 in, with a 0.5 pt border at 30% opacity (`paper.rs`). The window draws each saved SVG to a 600 dpi JPEG (same fonts as the preview) and Rust places them in a hand-written PDF (JPEG as DCTDecode; no PDF library). It never touches the print log. Check sizes with `OSSI_PAPER_DIR=<folder> cargo test paper_copy_sample -- --ignored` (front.jpg and back.jpg in the folder) and measure the PDF (PyMuPDF). A PDF's index holds **byte** offsets: never test it through a lossy string.
- **Auto-capitals never lower what was typed (the owner, 2026-12-21: "allow to use capslock for shortcut acronym"):** the Back ID's address lines capitalise each word's first letter only (`capitalizeAddress` in `renderer.js`), so NHA, BLK, GSIS stay; lowercasing first turned "NHA" into "Nha" and HR typed "N H A" to get around it. The contact's name fields still lowercase first (not asked).
- **The front's header text is pictures, not text (company address changed 2026-12-21, v1.6.7):** the company name and address lines in `templates/front-id.svg` are PNGs, so CorelDRAW never swaps their font. The address is now "Unit A #6 St. Peter Street Remerville Subd." / "Brgy. Baesa Quezon City" (the owner: shorten "Subdivision" so the first line keeps its space). Both were redrawn in **Arial Narrow Bold squeezed to about 93–97% width**, sized by fitting the old picture first (letter height, width, baseline), at 4× the old resolution. To change a header line again: rebuild the *old* line with your recipe and compare it with the old picture before drawing the new words; pure black, the old ones only looked grey from blur.
- **"My password is right but the other PC can't open it" (the owner, 2026-12-22, over remote desktop):** the lock hasn't changed since v1.1.0 (argon2 0.5 defaults), so it was never the versions. GCM can't tell a wrong password from a damaged file, and a password field shows only dots. So v1.7.0 writes the ciphertext's length and SHA-256 into the header (checked before the password is tried: *incomplete* / *changed while copied* / *wrong password - the file itself is fine*), adds an **eye** and a **Caps Lock is on** line to every password (remote desktop's Caps Lock can be the other way round), forgives spaces at a typed password's ends, and logs every failed open with its reason. Older files and the website's still say *wrong password, or damaged*. The length is part of the authenticated header (AAD); the hash isn't, but it is compared with the ciphertext, which GCM authenticates, so changing either is still caught.
- **Tauri catches dropped files unless `dragDropEnabled: false`** (`tauri.conf.json`, v1.7.0): with Tauri's default the page's `drop` event never gets the file, so the Front ID's photo drop areas never worked after the port. With it off, a file dropped outside a drop box would open in the window: `renderer.js` cancels drops outside `.file-drop` boxes.
- **A line that disappears on blur moves the button below it (found 2026-12-22):** the Caps Lock line hid when the password lost focus, which happens on mouse-down on *Encrypt & Save*, so the button jumped up and the click missed. Never hide or show something above a button on blur.
- Escape every form value written into the SVG (added 2026-10-01): an `&` or `<` in a name would break the file.

## Moving to a new PC

Not in git, so copy them privately: `VP-SIGNATURE.png`, `data/` (records and PIN), `ID/` (generated cards), `releases/`. On an installed PC the working files are in `Documents\OSSI ID Generator\` (`data\`, `ID\`, an optional `VP-SIGNATURE.png` that replaces the bundled one); copy that folder before starting the app there. To build: Rust (stable, MSVC), Microsoft C++ Build Tools, WebView2, then `cargo install tauri-cli --version "^2" --locked`.
