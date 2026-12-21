// Paper copy: one Letter (short bond, 8.5 x 11 in) PDF page with the front of the card above the back,
// each at the card's real size (CR80 portrait, 2.125 x 3.375 in), with a thin, faint border to cut along.
// It is a copy for the file or for paper, never a card print: nothing goes in the print log.
//
// The pictures are JPEGs drawn by the app's own window from the saved SVGs (the same picture as the
// preview), so the PDF needs no fonts of its own: it only places two JPEGs and draws two boxes.
// A JPEG goes into a PDF as it is (DCTDecode), so no extra library is needed to write the file.

use std::io::Cursor;

/// PDF units are points: 72 to the inch
const PT: f64 = 72.0;
pub const PAGE_W: f64 = 8.5 * PT; // 612
pub const PAGE_H: f64 = 11.0 * PT; // 792
pub const CARD_W: f64 = 2.125 * PT; // 153
pub const CARD_H: f64 = 3.375 * PT; // 243
/// Space between the front and the back
const GAP: f64 = 0.5 * PT;
/// The cut border: 0.5 pt, black at 30% (looks light gray on paper)
const BORDER_WIDTH: f64 = 0.5;
const BORDER_OPACITY: f64 = 0.3;

pub struct Jpeg {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

impl Jpeg {
    /// Checks the bytes are a JPEG and reads its size
    pub fn read(bytes: Vec<u8>) -> Result<Jpeg, String> {
        if !bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            return Err("The card picture is not a JPEG".into());
        }
        let reader = image::ImageReader::with_format(Cursor::new(&bytes), image::ImageFormat::Jpeg);
        let (width, height) = reader.into_dimensions().map_err(|_| "The card picture could not be read".to_string())?;
        if width == 0 || height == 0 {
            return Err("The card picture is empty".into());
        }
        Ok(Jpeg { bytes, width, height })
    }
}

/// Where each card sits on the page, from the bottom left (PDF's origin): (x, y) of the card's bottom left
pub fn card_positions() -> [(f64, f64); 2] {
    let x = (PAGE_W - CARD_W) / 2.0;
    let top = (PAGE_H - (2.0 * CARD_H + GAP)) / 2.0; // the pair is centred on the page
    let front_y = PAGE_H - top - CARD_H;
    let back_y = front_y - GAP - CARD_H;
    [(x, front_y), (x, back_y)]
}

fn num(value: f64) -> String {
    let text = format!("{value:.3}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// The page's drawing: each picture stretched to the card's exact size, then its border on top
fn page_content() -> String {
    let mut ops = String::new();
    for (index, (x, y)) in card_positions().iter().enumerate() {
        ops.push_str(&format!("q {} 0 0 {} {} {} cm /Im{} Do Q\n", num(CARD_W), num(CARD_H), num(*x), num(*y), index + 1));
    }
    ops.push_str(&format!("q /Faint gs 0 0 0 RG {} w\n", num(BORDER_WIDTH)));
    for (x, y) in card_positions() {
        ops.push_str(&format!("{} {} {} {} re S\n", num(x), num(y), num(CARD_W), num(CARD_H)));
    }
    ops.push_str("Q\n");
    // A small note at the foot of the page, so the copy is printed at its real size
    ops.push_str(&format!(
        "BT /F1 7 Tf 0.45 g {} 36 Td (Print at Actual size \\(100%\\) on Letter paper. Each card is 2.125 x 3.375 in.) Tj ET\n",
        num(PAGE_W / 2.0 - 115.0) // the line is about 230 pt wide in Helvetica 7 pt
    ));
    ops
}

/// Writes the one-page PDF
pub fn letter_pdf(front: &Jpeg, back: &Jpeg) -> Vec<u8> {
    let content = page_content();
    // 1 catalog, 2 pages, 3 page, 4 content, 5 front image, 6 back image, 7 font, 8 faint line style
    let mut objects: Vec<Vec<u8>> = Vec::new();
    objects.push(b"<< /Type /Catalog /Pages 2 0 R >>".to_vec());
    objects.push(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec());
    objects.push(
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R /Im2 6 0 R >> /Font << /F1 7 0 R >> /ExtGState << /Faint 8 0 R >> >> >>",
            num(PAGE_W),
            num(PAGE_H)
        )
        .into_bytes(),
    );
    objects.push(stream(&format!("<< /Length {} >>", content.len()), content.as_bytes()));
    for jpeg in [front, back] {
        let dict = format!(
            "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>",
            jpeg.width,
            jpeg.height,
            jpeg.bytes.len()
        );
        objects.push(stream(&dict, &jpeg.bytes));
    }
    objects.push(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec());
    objects.push(format!("<< /Type /ExtGState /CA {} >>", num(BORDER_OPACITY)).into_bytes());

    let mut pdf: Vec<u8> = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut offsets = Vec::new();
    for (index, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n", index + 1).as_bytes());
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).as_bytes());
    pdf
}

fn stream(dict: &str, data: &[u8]) -> Vec<u8> {
    let mut out = format!("{dict}\nstream\n").into_bytes();
    out.extend_from_slice(data);
    out.extend_from_slice(b"\nendstream");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_jpeg(width: u32, height: u32) -> Jpeg {
        let img = image::RgbImage::from_pixel(width, height, image::Rgb([200, 30, 30]));
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Jpeg)
            .unwrap();
        Jpeg::read(bytes).unwrap()
    }

    #[test]
    fn cards_are_real_size_front_above_back_and_centred_on_letter() {
        assert_eq!((PAGE_W, PAGE_H), (612.0, 792.0));
        assert_eq!((CARD_W, CARD_H), (153.0, 243.0));
        let [(fx, fy), (bx, by)] = card_positions();
        assert_eq!(fx, bx);
        assert_eq!(fx + CARD_W / 2.0, PAGE_W / 2.0);
        assert!(fy > by, "the front is above the back");
        assert_eq!(fy - (by + CARD_H), GAP);
        // the same margin above the front as below the back
        assert_eq!(PAGE_H - (fy + CARD_H), by);
    }

    #[test]
    fn the_pdf_places_both_pictures_with_a_faint_border_and_a_good_index() {
        let pdf = letter_pdf(&sample_jpeg(64, 102), &sample_jpeg(60, 96));
        let text = String::from_utf8_lossy(&pdf).to_string();
        assert!(text.starts_with("%PDF-1.4"));
        assert!(text.contains("/MediaBox [0 0 612 792]"));
        assert!(text.contains("/Width 64 /Height 102"));
        assert!(text.contains("/Width 60 /Height 96"));
        assert!(text.contains("q 153 0 0 243 229.5 414 cm /Im1 Do Q"));
        assert!(text.contains("q 153 0 0 243 229.5 135 cm /Im2 Do Q"));
        assert!(text.contains("/ExtGState << /Faint 8 0 R >>") && text.contains("/CA 0.3"));
        assert!(text.contains("229.5 414 153 243 re S"));

        // every object's offset in the index points at that object (byte offsets: the JPEGs are not text)
        let marker = b"startxref\n";
        let start = pdf.windows(marker.len()).rposition(|w| w == marker).unwrap() + marker.len();
        let tail = String::from_utf8(pdf[start..].to_vec()).unwrap();
        let xref: usize = tail.lines().next().unwrap().parse().unwrap();
        assert!(pdf[xref..].starts_with(b"xref"));
        let index = String::from_utf8(pdf[xref..].to_vec()).unwrap();
        let entries: Vec<&str> = index.lines().skip(3).take(8).collect();
        for (index, entry) in entries.iter().enumerate() {
            let offset: usize = entry[..10].parse().unwrap();
            assert!(pdf[offset..].starts_with(format!("{} 0 obj", index + 1).as_bytes()), "object {}", index + 1);
        }
    }

    /// Makes a sample paper copy to look at: OSSI_PAPER_DIR holds front.jpg and back.jpg (drawn the way the
    /// app's window draws them); writes paper-copy.pdf there.
    /// OSSI_PAPER_DIR=<folder> cargo test paper_copy_sample -- --ignored
    #[test]
    #[ignore]
    fn paper_copy_sample() {
        let dir = std::path::PathBuf::from(std::env::var("OSSI_PAPER_DIR").expect("set OSSI_PAPER_DIR"));
        let front = Jpeg::read(std::fs::read(dir.join("front.jpg")).unwrap()).unwrap();
        let back = Jpeg::read(std::fs::read(dir.join("back.jpg")).unwrap()).unwrap();
        std::fs::write(dir.join("paper-copy.pdf"), letter_pdf(&front, &back)).unwrap();
    }

    #[test]
    fn only_a_jpeg_is_accepted() {
        assert!(Jpeg::read(b"\x89PNG\r\n\x1a\nnot a jpeg".to_vec()).is_err());
        assert!(Jpeg::read(vec![0xFF, 0xD8, 0xFF, 0x00]).is_err());
    }
}
