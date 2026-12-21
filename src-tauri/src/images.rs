// CorelDRAW X7 ignores preserveAspectRatio on imported SVG images and stretches every picture to its box.
// So the uploaded photo and signature are given the exact shape of their box here, and the template draws
// them with preserveAspectRatio="none": the result is the same in CorelDRAW and in a browser.
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use image::{imageops, imageops::FilterType, DynamicImage, GenericImageView, RgbaImage};
use std::io::Cursor;

// Card units are 1/1000 inch, so a box's size in units is its size in pixels at 1000 dpi - plenty for printing
const MAX_PIXELS_PER_UNIT: f64 = 1.0;

fn decode(data_url: &str) -> Option<DynamicImage> {
    let (_, payload) = data_url.split_once("base64,")?;
    let bytes = BASE64.decode(payload.trim()).ok()?;
    image::load_from_memory(&bytes).ok()
}

fn to_data_url(img: &DynamicImage, as_jpeg: bool) -> Option<String> {
    let mut out = Cursor::new(Vec::new());
    if as_jpeg {
        let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92);
        img.to_rgb8().write_with_encoder(encoder).ok()?;
        Some(format!("data:image/jpeg;base64,{}", BASE64.encode(out.into_inner())))
    } else {
        img.write_to(&mut out, image::ImageFormat::Png).ok()?;
        Some(format!("data:image/png;base64,{}", BASE64.encode(out.into_inner())))
    }
}

// Pixel size for a box, never enlarging the source beyond what it has
fn target_size(box_w: f64, box_h: f64, available_w: u32, available_h: u32) -> (u32, u32) {
    let scale = (available_w as f64 / box_w).min(available_h as f64 / box_h).min(MAX_PIXELS_PER_UNIT);
    (((box_w * scale).round() as u32).max(1), ((box_h * scale).round() as u32).max(1))
}

// Like preserveAspectRatio="xMidYMid slice": centre-crop to the box shape (ID photo)
pub fn crop_to_box(img: &DynamicImage, box_w: f64, box_h: f64) -> DynamicImage {
    let (w, h) = img.dimensions();
    let ratio = box_w / box_h;
    let (crop_w, crop_h) = if w as f64 / h as f64 > ratio {
        (((h as f64 * ratio).round() as u32).clamp(1, w), h)
    } else {
        (w, ((w as f64 / ratio).round() as u32).clamp(1, h))
    };
    let cropped = img.crop_imm((w - crop_w) / 2, (h - crop_h) / 2, crop_w, crop_h);
    let (out_w, out_h) = target_size(box_w, box_h, crop_w, crop_h);
    cropped.resize_exact(out_w, out_h, FilterType::Lanczos3)
}

// Like preserveAspectRatio="xMidYMid meet": fit inside the box shape, centred on transparent padding (signature)
pub fn pad_to_box(img: &DynamicImage, box_w: f64, box_h: f64) -> DynamicImage {
    let (w, h) = img.dimensions();
    // Source image plus the padding it needs, then scaled down to at most 1000 dpi
    let padded_w = w.max((h as f64 * box_w / box_h).ceil() as u32);
    let padded_h = h.max((w as f64 * box_h / box_w).ceil() as u32);
    let (canvas_w, canvas_h) = target_size(box_w, box_h, padded_w, padded_h);
    let scale = (canvas_w as f64 / w as f64).min(canvas_h as f64 / h as f64);
    let fit_w = ((w as f64 * scale).round() as u32).clamp(1, canvas_w);
    let fit_h = ((h as f64 * scale).round() as u32).clamp(1, canvas_h);
    let fitted = img.resize_exact(fit_w, fit_h, FilterType::Lanczos3).to_rgba8();
    let mut canvas = RgbaImage::new(canvas_w, canvas_h);
    imageops::overlay(&mut canvas, &fitted, ((canvas_w - fit_w) / 2) as i64, ((canvas_h - fit_h) / 2) as i64);
    DynamicImage::ImageRgba8(canvas)
}

// True when some pixel is not fully opaque (e.g. a photo with its background removed)
fn has_transparency(img: &DynamicImage) -> bool {
    img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p.0[3] < 255)
}

// ID photo for a slice box: JPEG for ordinary photos (small files), PNG when the photo has transparent
// parts - JPEG cannot store transparency and would turn those parts black. Unreadable input is passed through.
pub fn photo_for_box(data_url: &str, box_w: f64, box_h: f64) -> String {
    decode(data_url)
        .and_then(|img| {
            let cropped = crop_to_box(&img, box_w, box_h);
            to_data_url(&cropped, !has_transparency(&cropped))
        })
        .unwrap_or_else(|| data_url.to_string())
}

// Signature for a meet box, as a PNG data URL (keeps transparency); unreadable input is passed through unchanged.
// Cleaned first (v1.6.1), so a signature downloaded, scanned or photographed on white or grey paper doesn't
// cover the card's line with its background, and isn't shrunk by the empty space around it.
pub fn signature_for_box(data_url: &str, box_w: f64, box_h: f64) -> String {
    decode(data_url)
        .and_then(|img| {
            let cleaned = clean_signature(&img).unwrap_or(img);
            to_data_url(&pad_to_box(&cleaned, box_w, box_h), false)
        })
        .unwrap_or_else(|| data_url.to_string())
}

// One ink colour for every signature, the same the website's signature pad draws (#111827), so no grey or
// coloured fringe is left from the paper
const SIGNATURE_INK: [u8; 3] = [17, 24, 39];

// Wider than this is shrunk first: a phone photo or a pad at 3x density is far more than the card needs
const SIGNATURE_MAX_WIDTH: u32 = 1200;

// 0 (black) to 255 (white) as the eye sees it, a see-through pixel counting as white paper
fn lightness(p: &image::Rgba<u8>) -> f64 {
    let [r, g, b, a] = p.0;
    let luma = 0.299 * r as f64 + 0.587 * g as f64 + 0.114 * b as f64;
    let opacity = a as f64 / 255.0;
    luma * opacity + 255.0 * (1.0 - opacity)
}

// The lightness below which `share` of the pixels fall (0.0 - 1.0)
fn percentile(levels: &[f64], share: f64) -> f64 {
    let mut counts = [0usize; 256];
    for &l in levels {
        counts[l.round().clamp(0.0, 255.0) as usize] += 1;
    }
    let wanted = ((levels.len() as f64) * share).ceil().max(1.0) as usize;
    let mut seen = 0;
    for (level, count) in counts.iter().enumerate() {
        seen += count;
        if seen >= wanted {
            return level as f64;
        }
    }
    255.0
}

// Like the website's TransparentSignature, made to also handle pictures that weren't drawn on the website:
//   - the paper's own shade is measured (a photo's paper is grey, not white), and so is the ink's darkness;
//   - see-through by darkness: the paper disappears, the ink stays solid, soft edges stay smooth;
//   - faint shading of the paper (shadows, texture) below 15% of the way to the ink is dropped;
//   - the empty space around the ink is trimmed with a small margin; lone specks don't count as ink.
// None when there's no clear ink (a blank or unreadable picture): the signature is then used as it was.
pub fn clean_signature(img: &DynamicImage) -> Option<DynamicImage> {
    let img = if img.width() > SIGNATURE_MAX_WIDTH {
        img.resize(SIGNATURE_MAX_WIDTH, u32::MAX, FilterType::Lanczos3)
    } else {
        img.clone()
    };
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let levels: Vec<f64> = rgba.pixels().map(lightness).collect();

    let paper = percentile(&levels, 0.90);
    let ink = percentile(&levels, 0.002);
    if paper - ink < 40.0 {
        return None;
    }

    let alphas: Vec<f64> = levels
        .iter()
        .map(|&l| (((paper - l) / (paper - ink) - 0.15) / 0.85).clamp(0.0, 1.0))
        .collect();

    // Rows and columns with at least 2 clearly inked pixels (half solid or more)
    let mut rows = vec![0u32; h as usize];
    let mut cols = vec![0u32; w as usize];
    for y in 0..h {
        for x in 0..w {
            if alphas[(y * w + x) as usize] >= 0.5 {
                rows[y as usize] += 1;
                cols[x as usize] += 1;
            }
        }
    }
    let top = rows.iter().position(|&c| c >= 2)? as u32;
    let bottom = rows.iter().rposition(|&c| c >= 2)? as u32;
    let left = cols.iter().position(|&c| c >= 2)? as u32;
    let right = cols.iter().rposition(|&c| c >= 2)? as u32;

    let margin = 4u32.max(((bottom - top + 1) as f64 * 0.06).round() as u32);
    let (left, top) = (left.saturating_sub(margin), top.saturating_sub(margin));
    let (right, bottom) = ((right + margin).min(w - 1), (bottom + margin).min(h - 1));

    let mut out = RgbaImage::new(right - left + 1, bottom - top + 1);
    for (x, y, pixel) in out.enumerate_pixels_mut() {
        let alpha = alphas[((top + y) * w + left + x) as usize];
        let [r, g, b] = SIGNATURE_INK;
        *pixel = image::Rgba([r, g, b, (alpha * 255.0).round() as u8]);
    }
    Some(DynamicImage::ImageRgba8(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ratio(img: &DynamicImage) -> f64 {
        img.width() as f64 / img.height() as f64
    }

    #[test]
    fn photo_is_cropped_to_box_shape() {
        // Portrait phone photo into the ~square ID picture box
        let photo = DynamicImage::new_rgb8(3000, 4000);
        let out = crop_to_box(&photo, 972.0, 982.0);
        assert!((ratio(&out) - 972.0 / 982.0).abs() < 0.01);
        assert_eq!((out.width(), out.height()), (972, 982)); // downscaled to 1000 dpi
    }

    #[test]
    fn small_photo_is_not_enlarged() {
        let out = crop_to_box(&DynamicImage::new_rgb8(400, 300), 972.0, 982.0);
        assert!(out.width() <= 400 && out.height() <= 300);
        assert!((ratio(&out) - 972.0 / 982.0).abs() < 0.02);
    }

    #[test]
    fn signature_is_padded_to_box_shape() {
        // Tall-ish signature scan into the wide 1125 x 250 signature box
        let out = pad_to_box(&DynamicImage::new_rgba8(600, 300), 1125.0, 250.0);
        assert!((ratio(&out) - 1125.0 / 250.0).abs() < 0.02);
        assert_eq!(out.height(), 250);
    }

    fn png_data_url(img: &DynamicImage) -> String {
        to_data_url(img, false).unwrap()
    }

    #[test]
    fn transparent_photo_keeps_its_transparency() {
        // Background-removed photo: transparent everywhere except an opaque square in the middle
        let mut rgba = RgbaImage::new(400, 400);
        for (x, y, pixel) in rgba.enumerate_pixels_mut() {
            if (150..250).contains(&x) && (150..250).contains(&y) {
                *pixel = image::Rgba([40, 40, 40, 255]);
            }
        }
        let out = photo_for_box(&png_data_url(&DynamicImage::ImageRgba8(rgba)), 972.0, 982.0);
        assert!(out.starts_with("data:image/png;base64,"), "transparent photo must stay PNG");
        let decoded = decode(&out).unwrap().to_rgba8();
        assert_eq!(decoded.get_pixel(0, 0).0[3], 0, "corner must still be transparent, not black");
    }

    #[test]
    fn opaque_photo_becomes_jpeg() {
        let opaque = DynamicImage::ImageRgba8(RgbaImage::from_pixel(400, 400, image::Rgba([200, 180, 160, 255])));
        assert!(photo_for_box(&png_data_url(&opaque), 972.0, 982.0).starts_with("data:image/jpeg;base64,"));
    }

    // A "signature": a dark bar on paper of the given shade, in the middle of a wide picture
    fn signature_on(paper: u8, ink: u8) -> DynamicImage {
        let mut rgba = RgbaImage::from_pixel(800, 400, image::Rgba([paper, paper, paper, 255]));
        for (x, y, pixel) in rgba.enumerate_pixels_mut() {
            if (300..500).contains(&x) && (180..220).contains(&y) {
                *pixel = image::Rgba([ink, ink, ink, 255]);
            }
        }
        DynamicImage::ImageRgba8(rgba)
    }

    #[test]
    fn white_background_becomes_see_through_and_is_trimmed() {
        let out = clean_signature(&signature_on(255, 0)).unwrap().to_rgba8();
        assert_eq!(out.get_pixel(0, 0).0[3], 0, "paper must be see-through");
        let (w, h) = out.dimensions();
        assert_eq!(out.get_pixel(w / 2, h / 2).0, [17, 24, 39, 255], "ink must be solid, in the one ink colour");
        assert!(w < 260 && h < 60, "empty space trimmed to the ink plus a margin, got {w} x {h}");
    }

    #[test]
    fn grey_paper_from_a_photo_also_disappears() {
        let out = clean_signature(&signature_on(190, 60)).unwrap().to_rgba8();
        assert_eq!(out.get_pixel(0, 0).0[3], 0, "grey paper must be see-through too");
        let (w, h) = out.dimensions();
        assert_eq!(out.get_pixel(w / 2, h / 2).0[3], 255);
    }

    #[test]
    fn lone_specks_are_not_kept_as_ink() {
        let mut rgba = signature_on(255, 0).to_rgba8();
        rgba.put_pixel(5, 5, image::Rgba([0, 0, 0, 255])); // a speck of dust in the corner
        let out = clean_signature(&DynamicImage::ImageRgba8(rgba)).unwrap();
        assert!(out.width() < 260, "the speck must not stretch the trimmed area");
    }

    #[test]
    fn a_cleaned_signature_comes_out_the_same_when_cleaned_again() {
        // The website's signature is already see-through, and Edit regenerates a saved card
        let once = clean_signature(&signature_on(255, 0)).unwrap();
        let twice = clean_signature(&once).unwrap().to_rgba8();
        assert_eq!(twice.dimensions(), once.dimensions());
        assert_eq!(twice.get_pixel(0, 0).0[3], 0);
    }

    #[test]
    fn blank_picture_is_left_as_it_was() {
        assert!(clean_signature(&DynamicImage::ImageRgba8(RgbaImage::from_pixel(300, 100, image::Rgba([255, 255, 255, 255])))).is_none());
        assert!(clean_signature(&DynamicImage::new_rgba8(300, 100)).is_none());
    }

    #[test]
    fn signature_on_the_card_has_no_white_box() {
        let out = signature_for_box(&png_data_url(&signature_on(255, 0)), 1125.0, 250.0);
        let decoded = decode(&out).unwrap().to_rgba8();
        assert_eq!(decoded.get_pixel(0, 0).0[3], 0);
        assert!((decoded.width() as f64 / decoded.height() as f64 - 1125.0 / 250.0).abs() < 0.02);
        // Trimmed first, so the ink now fills the box's height instead of a tenth of it
        let inked_rows = (0..decoded.height()).filter(|&y| (0..decoded.width()).any(|x| decoded.get_pixel(x, y).0[3] > 128)).count();
        assert!(inked_rows as u32 > decoded.height() / 2, "ink should fill most of the height, got {inked_rows} rows");
    }

    #[test]
    fn unreadable_image_passes_through() {
        assert_eq!(photo_for_box("{{not an image}}", 972.0, 982.0), "{{not an image}}");
        assert_eq!(signature_for_box("", 1125.0, 250.0), "");
    }
}
