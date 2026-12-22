# OSSI ID Card Generator (Rust / Tauri)

Desktop app for creating Oriental Sentinel Services Inc. employee ID cards (front and back) as SVG files for CorelDRAW.
Rust port of the original Electron app: same screens and features, with a Rust back end built on [Tauri 2](https://tauri.app).

## Folder layout

| Path | Contents |
|---|---|
| `ui/` | The app screens (HTML/CSS/JS); `ui/vendor/` holds Font Awesome so icons work offline |
| `src-tauri/` | Rust back end: database, PIN lock, control numbers, card generation |
| `templates/` | `front-id.svg` and `back-id.svg` card designs |
| `VP-SIGNATURE.png` | Authorized representative's signature for the back ID (**not in git** - add it locally) |
| `data/` | Created on first run: `id-generator.db` (employee records) and `pin-config.json` (**not in git**) |
| `ID/` | Generated cards, one folder per control number (**not in git**) |

## Requirements (Windows)

- [Rust](https://rustup.rs) (stable, MSVC toolchain)
- Microsoft C++ Build Tools
- WebView2 Runtime (already installed on most Windows 10/11 PCs)

## Run

```sh
cd src-tauri
cargo run
```

Place `VP-SIGNATURE.png` in the project root before generating back IDs.
To use an existing Electron database, copy its `src/id-generator.db` (and `src/pin-config.json`) into `data/`,
or set `OSSI_BASE_DIR` to the Electron project folder.

## Test

```sh
cd src-tauri
cargo test
```

## Build the Windows installer

One-time setup: `cargo install tauri-cli --version "^2" --locked`

```sh
cd src-tauri
cargo tauri build
```

`VP-SIGNATURE.png` must be in the project root when building: it is bundled into the installer.
The installer is written to `src-tauri/target/release/bundle/nsis/OSSI ID Card Generator_<version>_x64-setup.exe`.
Copy that one file to the other PC and run it. It installs for the current Windows user (no administrator rights needed)
and adds a Start menu shortcut. The card templates and the signature are included in the installer,
so keep the setup file within the office - anyone with a copy can extract the signature from it.

On an installed PC the app keeps its working files in **`Documents\OSSI ID Generator\`**:

| Path | Contents |
|---|---|
| `VP-SIGNATURE.png` | Optional: a signature placed here replaces the bundled one, without reinstalling |
| `data\` | `id-generator.db` and `pin-config.json` - the PIN is set on first start |
| `ID\` | Generated cards for CorelDRAW |

These files survive updates and uninstalling. To move existing records to that PC, copy the `data\` folder
(and `ID\` for the saved cards) into `Documents\OSSI ID Generator\` before starting the app.

## ID number

Since v1.5.0 employee ID numbers are issued by the separate **employee ID system**; this app no longer generates them.
Paste the number into **Front ID → ID Number** (e.g. `260627PAM-0950`). It is printed on the front, encoded in the QR
on the back, and names the card's folder.

- Spaces are removed and letters uppercased. Only letters, digits and dashes are accepted, at most 20 characters
  (the most that keeps the QR at its largest, easiest-to-scan size).
- **One card per number:** a number that already has a card on this PC is refused, naming whose card it is. To fix
  that card, use **Edit** (below). Downloading the same card again in the same session is fine.
- The back ID is filed under the number of the front downloaded just before it.
- Hire date, place of birth and Rehire are no longer asked for. Cards made before v1.5.0 keep those values in the
  database (hidden) and keep their generated numbers; they can still be viewed, printed and edited.
  The last version with them is tagged `v1.4.2-full` in git.

## Import from website (v1.6.0)

Instead of typing a new employee's details, fill the form from the **OSSI Workforce System**:

1. **On the website** (HR): open the employee record → **ID card** → **Prepare ID card file**. Check the
   name parts, the emergency contact and its two address lines (29 characters each), set a password
   (8+ characters) and press **Save and download**. The file (`ID-card_<number>.ossi`) holds the details,
   the 1×1 ID photo HR made and the signature the employee drew.
2. **Here:** **Import from website** (bottom bar), choose the file, enter the password, **Open & Fill**.
   Both tabs and both pictures are filled. Check them, then **Update Data** and download as usual.
   Nothing is saved until the card is downloaded, and the one-card-per-number rule still applies.

The file uses the same lock as *Send to other PC* (Argon2id + AES-256-GCM, `transfer.rs`); inside is JSON
with `"format": "ossi-website-id"` (`website.rs`). Pictures must be real PNG or JPEG; text is cut to what
the form allows. A website file opened with **Receive**, or a transfer file opened here, says which button
to use. The test `website::tests::opens_a_file_made_by_the_website` opens a file the website's own code
made (`tests/website-id-card.ossi`, sample data, password `sample pass 1`), so the two sides can't drift
apart unnoticed. Delete the downloaded file once the card is made.

## Company address on the front (v1.6.7)

The front's header now reads **Unit A #6 St. Peter Street Remerville Subd.** / **Brgy. Baesa Quezon City**
("Subdivision" shortened so the first line keeps its space). Both lines were remade sharper, at the same
size and place as before. Cards made before keep the old address: to update one, open it in **Edit**,
save (both sides are remade) and print it again.

## Address capitals (v1.6.6)

The Back ID's address lines still start each word with a capital, but **capitals you type stay**: type
`balubad NHA` and it reads *Balubad NHA* (it used to become *Nha*). Use Caps Lock for short forms like NHA,
BLK, GSIS or QC. Typed all in capitals, the whole line stays in capitals.

## Paper copy (PDF) on Letter bond (v1.6.5)

In **Records → View**, **Paper copy (PDF)** saves one Letter page (short bond, 8.5 × 11 in) with the
**front above the back**, each at the card's **real size** (2.125 × 3.375 in) with a thin, faint border to
cut along. It is saved in the card's folder as `<ID number>-paper-copy-letter.pdf` and shown in File
Explorer. Use it for the 201 file, a copy to send, or a paper ID while the plastic card is being made.

- **Print it at Actual size / 100%**, never *Fit to page* (that changes the card's size). The app says so
  when the file is saved; the page itself holds only the two cards (v1.6.8 dropped the note at its foot).
- It is **a copy, not a card print**: nothing goes in the print history or the print log, and pressing it
  again replaces the file. Both sides must be made first.
- The pictures are drawn at 600 dots per inch from the saved SVGs, the same picture as the preview.

## Lost card contact: Field staff or Office staff (v1.6.3, switch in v1.6.4)

The back's *if found, please contact* number depends on the **Lost card contact** switch under Position on
the Front ID:

| Switch | Number on the back | Picked by itself for |
|---|---|---|
| **Field staff** | +63 927-430-1483 | Security Guard, Security Officer |
| **Office staff** | +63 917-567-9888 | Information Technology, Others |

It changes by itself when the position changes; **press the other side** when it doesn't fit, for example
an Others position that is field work (Shift-in-Charge). The line under the switch shows the number the
back will print. Make the Front ID first, as always: the back takes the choice from it. To change a card
already made, use **Edit** (same switch; it remakes both sides) and print it again.

## Long names and Relationship: Others (v1.6.2)

- **A long name gets smaller instead of losing letters.** Names, position and ID number on the front, and
  the name, relationship and address on the back, keep their usual size; only a line too long for the card
  is printed in a smaller font, just enough to fit, and a name stays in the middle of its blue bar.
- **Relationship to Employee → Others** shows a *Please specify relationship* box (up to 24 characters,
  e.g. Stepmother, Godparent). Those words are printed on the card. Edit has the same choice, and a website
  file with a relationship not on the list opens on Others with its words (the website's Prepare ID card
  file has Others too).

## Signatures from a file, a scan or a photo (v1.6.1)

Any signature picture can be uploaded, not only the one from the website: one downloaded from an online
signature tool, a scan, or a phone photo of a signature on paper. When the card is made, the app cleans it:

- **The background disappears**, white or grey paper alike, so it never covers the line on the card.
- **The empty space around it is trimmed**, so the signature fills its place instead of coming out small.
- The ink is printed in one dark colour (the same as the website's), with smooth edges.

The uploaded file itself isn't changed. A picture with no clear ink (blank) is used as it is. For the
cleanest result, use a signature on plain paper with even light, or have the employee draw it on the
website (Account Settings → My signature). Windows shows a see-through picture's background as white in
File Explorer; that isn't a white background.

## Scanning an ID card's QR code

The QR on the back of each ID holds its ID number. **Records → Scan QR** opens the camera, reads the QR
and opens that card (preview, history, Edit, Print).

- The button is only usable when a camera is connected; otherwise it is locked with a "No camera found" tooltip.
  Plugging a webcam in unlocks it without restarting. The first scan may ask to allow the camera.
- A USB QR scanner works without a camera: scan into the Records or Print Log search box, or the box in the
  Scan window.
- The QR reader (jsQR, Apache-2.0) is bundled in `ui/vendor/jsqr/`, so scanning works offline.

## Correcting a card (Edit)

**Records → View → Edit** fixes a misspelling or updates details without making a new card:

- The **ID number never changes** (it is the card's identity: QR code, folder, print log). If it is wrong,
  make a new card with the right number instead.
- The photo and signatures are kept from the saved card; **Replace** swaps them.
- Saving regenerates the front and back in place and records every change (from → to) in the card's history.
- If the card was already printed, print it again with the reprint reason **Correction** and collect the old card.
- A card sent to another PC can only be edited on that PC.

## Printing on another PC (Send / Receive)

To print cards made on PC A with the ID printer on PC B, without printing any card twice:

1. **PC A: Records → Send to other PC.** **Check the box** next to each card to send (search by name or ID
   number, *Select all shown*, *Clear*); nothing is chosen for you. Each card shows what already happened to
   it: *Not printed yet*, *Printed here 2×*, *Sent 1× · last …*, *Received from …*. Choose a password (8+
   characters, no space at either end); the encrypted file is saved in `Documents\OSSI ID Generator\exports\`.
   Those cards are then marked **"Sent to other PC"** on PC A, and printing them there asks for a reprint
   reason first.
2. Copy the `.ossi` file to PC B (USB, shared folder or remote desktop). Give the password separately - never
   on the same USB.
3. **PC B: Records → Receive**, **drag the file onto the box** (or click it to choose), and enter the password.
   Cards are only added: nothing on PC B is overwritten, and a card PC B already has is skipped. PC B then
   prints them like its own cards.

Without the password the file cannot be read (Argon2id key + AES-256-GCM). Delete it from the USB once imported.

### Send again, and the history (v1.7.0)

- **A card can be sent more than once**: when PC B could not open the file, a card is needed on a third PC,
  or a card received from another PC is passed on. Choosing a card that was printed here or sent before shows
  an amber note: if both PCs print it there are two cards. Each send is a new file (the first is never
  replaced).
- **History** (in both windows) lists every file this PC sent or received **and every file that could not be
  opened, with the reason**: time, file name, the other PC, how many cards were added or skipped, and a
  *send no.* that is the same on both PCs for one file. Press a line to see its cards; search by file, PC,
  name or ID number. It is kept in the `transfer_log` table (each card's send / receive also stays in the
  Print Log).

### "My password is right but it won't open" (v1.7.0)

The lock is the same on every version since v1.1.0, so two PCs never disagree about it. When the right
password fails, it is almost always one of these, and the app now says which:

| Message | What happened | What to do |
|---|---|---|
| *Wrong password - the file itself is fine* | The typed password differs. On a **remote desktop, Caps Lock can be the other way round from your own keyboard** | Press the **eye** to see what you typed; watch for *Caps Lock is on* |
| *The file is incomplete: it has X of its Y* | The copy did not finish (remote-desktop copy, USB pulled out early) | Copy it again, wait until it finishes |
| *The file was changed or damaged while it was being copied* | The bytes changed on the way | Copy it again from PC A |
| *made by a newer version of the app* | PC B has an older app | Install the same version on both PCs |

- Files from v1.7.0 on carry their length and a SHA-256 check, so a bad copy is never reported as a wrong
  password. Files from older versions (and the website's ID card files) still open, but for them the app
  can only say *Wrong password, or the file is damaged*.
- A space before or after the password (pasted from a chat or Notepad) is forgiven when opening, and not
  allowed when making a password.
- **v1.7.0 files need v1.7.0 or newer to open** (an older app says to update it). Update both PCs.

### The file boxes (v1.7.0)

Receive and Import from website use a box with a dashed line around it: drag the `.ossi` file from File
Explorer onto it (the line moves while the file is over it), or click it to choose. It shows the file name
and size, turns green when a file is chosen and red when the dropped file isn't an `.ossi` file. The window
setting `dragDropEnabled: false` (`tauri.conf.json`) is what lets the page receive dropped files; it also
makes dropping a photo or signature on the Front ID's drop areas work (Tauri caught the drop before).
