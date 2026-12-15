//! Extraction du texte d'un document Word (.docx) : archive ZIP contenant `word/document.xml`.
//! On garde la structure utile à l'IA : titres (« # »), listes (« - »), tableaux (« | »).

use std::io::{Cursor, Read};

use crate::error::{AppError, AppResult};

const MAX_XML: u64 = 60 * 1024 * 1024;

pub fn docx_text(bytes: &[u8]) -> AppResult<String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| AppError::other("ce fichier n'est pas un .docx valide (les anciens .doc ne sont pas pris en charge : enregistre-le en .docx)"))?;
    let mut xml = String::new();
    {
        let file = zip.by_name("word/document.xml").map_err(|_| AppError::other("document Word sans contenu lisible"))?;
        file.take(MAX_XML).read_to_string(&mut xml).map_err(|e| AppError::other(format!("lecture du .docx : {e}")))?;
    }
    let text = xml_to_text(&xml);
    if text.trim().is_empty() {
        return Err(AppError::other("aucun texte trouvé dans ce document Word"));
    }
    Ok(text)
}

fn unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';').filter(|&e| e <= 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ if ent.starts_with("#x") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Niveau de titre d'après le style de paragraphe (anglais et français).
fn heading_level(style: &str) -> Option<usize> {
    let s = style.to_ascii_lowercase();
    if s == "title" || s == "titre" {
        return Some(1);
    }
    for prefix in ["heading", "titre", "berschrift"] {
        if let Some(n) = s.strip_prefix(prefix) {
            if let Ok(l) = n.trim().parse::<usize>() {
                return Some(l.clamp(1, 6));
            }
        }
    }
    None
}

fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let i = tag.find(&format!("{name}=\""))? + name.len() + 2;
    let rest = &tag[i..];
    Some(&rest[..rest.find('"')?])
}

/// Convertit `word/document.xml` en texte structuré (std uniquement, testable).
pub fn xml_to_text(xml: &str) -> String {
    let mut out = String::new();
    let mut para = String::new();
    let mut heading: Option<usize> = None;
    let mut list_item = false;
    let mut table_depth = 0usize;
    let mut row = String::new();
    let mut cell = String::new();

    let mut rest = xml;
    while let Some(lt) = rest.find('<') {
        let Some(gt) = rest[lt..].find('>') else { break };
        let tag = &rest[lt + 1..lt + gt];
        let after = &rest[lt + gt + 1..];
        let closing = tag.starts_with('/');
        let name_part = tag.trim_start_matches('/');
        let name = name_part.split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("");

        match (name, closing) {
            ("w:t", false) if !tag.ends_with('/') => {
                if let Some(end) = after.find("</w:t>") {
                    para.push_str(&unescape(&after[..end]));
                    rest = &after[end + "</w:t>".len()..];
                    continue;
                }
            }
            ("w:tab", false) => para.push('\t'),
            ("w:br", false) | ("w:cr", false) => para.push('\n'),
            ("w:pStyle", false) => heading = attr(tag, "w:val").and_then(heading_level),
            ("w:numPr", false) => list_item = true,
            ("w:tbl", false) => table_depth += 1,
            ("w:tbl", true) => {
                table_depth = table_depth.saturating_sub(1);
                out.push('\n');
            }
            ("w:p", true) => {
                let text = para.trim_end().to_string();
                if table_depth > 0 {
                    if !text.is_empty() {
                        if !cell.is_empty() {
                            cell.push(' ');
                        }
                        cell.push_str(text.trim());
                    }
                } else if !text.trim().is_empty() {
                    if let Some(l) = heading {
                        out.push('\n');
                        out.push_str(&"#".repeat(l));
                        out.push(' ');
                    } else if list_item {
                        out.push_str("- ");
                    }
                    out.push_str(&text);
                    out.push('\n');
                    if heading.is_some() {
                        out.push('\n');
                    }
                }
                para.clear();
                heading = None;
                list_item = false;
            }
            ("w:tc", true) => {
                row.push_str("| ");
                row.push_str(&cell);
                row.push(' ');
                cell.clear();
            }
            ("w:tr", true) => {
                if !row.is_empty() {
                    out.push_str(row.trim_end());
                    out.push_str(" |\n");
                }
                row.clear();
            }
            _ => {}
        }
        rest = after;
    }
    // Lignes vides multiples → une seule.
    let mut clean = String::with_capacity(out.len());
    let mut blank = 0;
    for line in out.lines() {
        if line.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        clean.push_str(line);
        clean.push('\n');
    }
    clean.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paragraphs_headings_lists_tables() {
        let xml = r#"<w:document><w:body>
<w:p><w:pPr><w:pStyle w:val="Titre1"/></w:pPr><w:r><w:t>Insuffisance cardiaque</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Dyspnée d'effort </w:t></w:r><w:r><w:t>&amp; orthopnée</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>BNP &gt; 100</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Stade</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>NYHA</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r></w:p>
</w:body></w:document>"#;
        let t = xml_to_text(xml);
        assert!(t.starts_with("# Insuffisance cardiaque"), "{t}");
        assert!(t.contains("Dyspnée d'effort & orthopnée"));
        assert!(t.contains("- BNP > 100"));
        assert!(t.contains("| Stade | NYHA |"));
        assert!(t.contains("a\tb"));
    }

    #[test]
    fn entities() {
        assert_eq!(unescape("&#233;t&#xE9; &lt;3 &bogus"), "été <3 &bogus");
    }
}
