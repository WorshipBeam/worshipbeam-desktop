//! The `.wbtheme` and `.wbslide` files: one theme (or one designed slide, which has the same shape) together with the
//! pictures it uses, so it can be shared with another church. The two differ only in their first 8 bytes and the name
//! of the format.
//!
//! Layout: the 8 bytes `WBTHEME1` (`WBSLIDE1` for a slide), the header length (4 bytes, little-endian), the header (JSON: the file
//! format, the theme name, the theme itself and the size of each picture), then the bytes of each picture in order.
//! A picture layer points at its picture by its position in the file, not by a library number.

use crate::themes::Theme;
use serde::{Deserialize, Serialize};

const VERSION: u32 = 1;

/// Which of the two kinds of file.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Theme,
    Slide,
}

impl Kind {
    fn magic(self) -> &'static [u8; 8] {
        match self {
            Kind::Theme => b"WBTHEME1",
            Kind::Slide => b"WBSLIDE1",
        }
    }

    /// The file extension and the name of the format inside the header.
    pub fn extension(self) -> &'static str {
        match self {
            Kind::Theme => "wbtheme",
            Kind::Slide => "wbslide",
        }
    }

    pub fn noun(self) -> &'static str {
        match self {
            Kind::Theme => "theme",
            Kind::Slide => "slide",
        }
    }
}
const MAX_HEADER: usize = 1024 * 1024;
pub const MAX_PICTURES: usize = 20;
/// The largest file that will be read or written (a theme is a few kilobytes plus its pictures).
pub const MAX_FILE: u64 = 200 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct Header {
    format: String,
    version: u32,
    name: String,
    theme: Theme,
    pictures: Vec<Picture>,
}

#[derive(Serialize, Deserialize)]
struct Picture {
    name: String,
    bytes: u64,
}

pub struct Unpacked {
    pub name: String,
    /// Picture layers refer to `pictures` by position.
    pub theme: Theme,
    pub pictures: Vec<(String, Vec<u8>)>,
}

/// `theme` must already have its picture numbers replaced by positions in `pictures`.
pub fn pack(kind: Kind, name: &str, theme: &Theme, pictures: &[(String, Vec<u8>)]) -> Result<Vec<u8>, String> {
    if pictures.len() > MAX_PICTURES {
        return Err(format!("A {} file can hold at most {MAX_PICTURES} pictures.", kind.noun()));
    }
    let header = Header {
        format: kind.extension().into(),
        version: VERSION,
        name: name.into(),
        theme: theme.clone(),
        pictures: pictures.iter().map(|(n, b)| Picture { name: n.clone(), bytes: b.len() as u64 }).collect(),
    };
    let json = serde_json::to_vec(&header).map_err(|e| e.to_string())?;
    let total = kind.magic().len() + 4 + json.len() + pictures.iter().map(|(_, b)| b.len()).sum::<usize>();
    if total as u64 > MAX_FILE {
        return Err(format!("This {}'s pictures are too large to export.", kind.noun()));
    }
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(kind.magic());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&json);
    for (_, b) in pictures {
        out.extend_from_slice(b);
    }
    Ok(out)
}

pub fn unpack(kind: Kind, data: &[u8]) -> Result<Unpacked, String> {
    let bad = || format!("This is not a valid {} file.", kind.noun());
    if data.len() < 12 || &data[..8] != kind.magic() {
        return Err(bad());
    }
    let len = u32::from_le_bytes(data[8..12].try_into().unwrap()) as usize;
    if len > MAX_HEADER || data.len() < 12 + len {
        return Err(bad());
    }
    let header: Header = serde_json::from_slice(&data[12..12 + len]).map_err(|_| bad())?;
    if header.format != kind.extension() {
        return Err(bad());
    }
    if header.version > VERSION {
        return Err(format!("This {} file was made by a newer version of the app.", kind.noun()));
    }
    if header.pictures.len() > MAX_PICTURES {
        return Err(bad());
    }
    let mut at = 12 + len;
    let mut pictures = Vec::with_capacity(header.pictures.len());
    for p in &header.pictures {
        let end = usize::try_from(p.bytes).ok().and_then(|n| at.checked_add(n)).filter(|&e| e <= data.len()).ok_or_else(bad)?;
        pictures.push((p.name.clone(), data[at..end].to_vec()));
        at = end;
    }
    if at != data.len() {
        return Err(bad());
    }
    let theme = header.theme.validate()?;
    Ok(Unpacked { name: header.name, theme, pictures })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::themes::Layer;

    fn theme() -> Theme {
        let image = Layer { id: "a".into(), kind: "image".into(), media_id: Some(0), ..Layer::default() };
        Theme { layers: vec![image, Layer { id: "b".into(), kind: "text".into(), text: "ഗ്രേസ്".into(), ..Layer::default() }], ..Theme::default() }
    }

    #[test]
    fn a_theme_and_its_pictures_make_the_round_trip() {
        let pictures = vec![("Logo".to_string(), vec![1u8, 2, 3, 4]), ("Cross".to_string(), vec![9u8; 100])];
        let bytes = pack(Kind::Theme, "Easter", &theme(), &pictures).unwrap();
        assert_eq!(&bytes[..8], b"WBTHEME1");
        let back = unpack(Kind::Theme, &bytes).unwrap();
        assert_eq!(back.name, "Easter");
        assert_eq!(back.theme, theme());
        assert_eq!(back.pictures, pictures);
        // No pictures is fine.
        assert!(unpack(Kind::Theme, &pack(Kind::Theme, "Plain", &Theme::default(), &[]).unwrap()).unwrap().pictures.is_empty());
    }

    #[test]
    fn damaged_or_foreign_files_are_refused() {
        let good = pack(Kind::Theme, "T", &theme(), &[("P".to_string(), vec![1, 2, 3])]).unwrap();
        let refused = |d: &[u8]| unpack(Kind::Theme, d).err().unwrap_or_default();
        assert_eq!(refused(b""), "This is not a valid theme file.");
        assert_eq!(refused(b"PK\x03\x04 not ours at all"), "This is not a valid theme file.");
        assert_eq!(refused(&good[..good.len() - 1]), "This is not a valid theme file."); // a picture is cut short
        let mut extra = good.clone();
        extra.push(0);
        assert_eq!(refused(&extra), "This is not a valid theme file."); // trailing bytes
        let mut huge = good.clone();
        huge[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(refused(&huge), "This is not a valid theme file.");
        let mut garbled = good.clone();
        garbled[14] = b'~';
        assert_eq!(refused(&garbled), "This is not a valid theme file.");
    }

    #[test]
    fn an_invalid_theme_inside_a_file_is_refused() {
        let bad = Theme { color: "nope".into(), ..Theme::default() };
        assert_eq!(unpack(Kind::Theme, &pack(Kind::Theme, "T", &bad, &[]).unwrap()).err().unwrap(), "Choose a valid text color.");
    }

    #[test]
    fn newer_files_and_too_many_pictures_are_refused() {
        let json = br#"{"format":"wbtheme","version":99,"name":"T","theme":{},"pictures":[]}"#;
        let mut data = Kind::Theme.magic().to_vec();
        data.extend_from_slice(&(json.len() as u32).to_le_bytes());
        data.extend_from_slice(json);
        assert_eq!(unpack(Kind::Theme, &data).err().unwrap(), "This theme file was made by a newer version of the app.");
        let many: Vec<(String, Vec<u8>)> = (0..21).map(|i| (format!("p{i}"), vec![0u8])).collect();
        assert!(pack(Kind::Theme, "T", &Theme::default(), &many).is_err());
    }

    #[test]
    fn a_slide_file_is_its_own_kind() {
        let pictures = vec![("Logo".to_string(), vec![1u8, 2, 3])];
        let bytes = pack(Kind::Slide, "Welcome", &theme(), &pictures).unwrap();
        assert_eq!(&bytes[..8], b"WBSLIDE1");
        let back = unpack(Kind::Slide, &bytes).unwrap();
        assert_eq!((back.name.as_str(), back.pictures.len()), ("Welcome", 1));
        // A theme is not a slide, and a slide is not a theme.
        assert_eq!(unpack(Kind::Theme, &bytes).err().unwrap(), "This is not a valid theme file.");
        let theme_bytes = pack(Kind::Theme, "T", &theme(), &[]).unwrap();
        assert_eq!(unpack(Kind::Slide, &theme_bytes).err().unwrap(), "This is not a valid slide file.");
    }
}
