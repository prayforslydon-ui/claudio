//! Logique pure de l'enregistreur (sans dépendance, testable seule avec `rustc --test`).

/// Décode du base64 standard (avec ou sans `=`).
pub fn b64_decode(s: &str) -> Result<Vec<u8>, String> {
    let val = |c: u8| -> Result<u32, String> {
        Ok(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("audio mal encodé (base64)".into()),
        } as u32)
    };
    let bytes: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace() && *b != b'=').collect();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    for chunk in bytes.chunks(4) {
        let mut n = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            n |= val(c)? << (18 - 6 * i);
        }
        out.extend_from_slice(&n.to_be_bytes()[1..chunk.len()]);
    }
    Ok(out)
}

/// PCM 16 bits little-endian → échantillons f32 dans [-1, 1].
pub fn pcm_from_bytes(b: &[u8]) -> Result<Vec<f32>, String> {
    if b.len() % 2 != 0 {
        return Err("bloc audio incomplet".into());
    }
    Ok(b.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect())
}

/// Transcription trop lente pour suivre le direct : plus de 80 % de la durée audio.
pub fn too_slow(audio_ms: u64, took_ms: u64) -> bool {
    took_ms * 10 > audio_ms * 8
}

/// Découpe un long texte en parties d'au plus `max_words` mots, en coupant de préférence
/// après une fin de phrase située dans les 15 % derniers mots de la partie.
pub fn split_words(text: &str, max_words: usize) -> Vec<String> {
    let words: Vec<&str> = text.split_whitespace().collect();
    let max = max_words.max(1);
    let mut parts = Vec::new();
    let mut i = 0;
    while i < words.len() {
        let mut end = (i + max).min(words.len());
        if end < words.len() {
            let floor = end - max * 15 / 100;
            if let Some(j) = (floor..end).rev().find(|&j| words[j].ends_with(['.', '!', '?'])) {
                end = j + 1;
            }
        }
        parts.push(words[i..end].join(" "));
        i = end;
    }
    parts
}

/// Modèle à utiliser : l'actif s'il est téléchargé, sinon l'autre s'il l'est (la dictée ne s'arrête jamais
/// pendant qu'un modèle se télécharge), sinon aucun.
pub fn pick_model(active: &str, small: bool, base: bool) -> Option<&'static str> {
    match (active == "base", small, base) {
        (true, _, true) | (false, false, true) => Some("base"),
        (_, true, _) => Some("small"),
        _ => None,
    }
}

/// Fichier du modèle Whisper ; refuse tout autre nom (il sert à construire un chemin).
pub fn model_file(name: &str) -> Result<&'static str, String> {
    match name {
        "small" => Ok("ggml-small.bin"),
        "base" => Ok("ggml-base.bin"),
        _ => Err(format!("modèle inconnu : {name}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_decodes() {
        assert_eq!(b64_decode("AAD/fw==").unwrap(), vec![0x00, 0x00, 0xFF, 0x7F]);
        assert_eq!(b64_decode("TWFu").unwrap(), b"Man".to_vec());
        assert!(b64_decode("@@@@").is_err());
    }

    #[test]
    fn pcm_roundtrip() {
        let s = pcm_from_bytes(&[0x00, 0x80, 0xFF, 0x7F, 0, 0]).unwrap();
        assert_eq!(s.len(), 3);
        assert_eq!(s[0], -1.0);
        assert!((s[1] - 0.99997).abs() < 1e-4);
        assert_eq!(s[2], 0.0);
        assert!(pcm_from_bytes(&[1, 2, 3]).is_err());
    }

    #[test]
    fn too_slow_threshold() {
        assert!(!too_slow(20_000, 15_999));
        assert!(too_slow(20_000, 16_001));
    }

    #[test]
    fn split_words_parts() {
        let text = (0..13_000).map(|i| format!("m{i}")).collect::<Vec<_>>().join(" ");
        let parts = split_words(&text, 6000);
        assert_eq!(parts.len(), 3);
        assert!(parts.iter().all(|p| p.split_whitespace().count() <= 6000));
        assert_eq!(parts.join(" "), text);
    }

    #[test]
    fn split_words_prefers_sentence_end() {
        // Une fin de phrase dans les 15 % derniers mots de la partie : on coupe juste après.
        let mut words: Vec<String> = (0..20).map(|i| format!("m{i}")).collect();
        words[17] = "fin.".into();
        let parts = split_words(&words.join(" "), 20 - 1);
        assert!(parts[0].ends_with("fin."), "{:?}", parts[0]);
    }

    #[test]
    fn pick_model_falls_back_to_present() {
        assert_eq!(pick_model("base", true, false), Some("small"));
        assert_eq!(pick_model("base", true, true), Some("base"));
        assert_eq!(pick_model("small", false, true), Some("base"));
        assert_eq!(pick_model("small", false, false), None);
    }

    #[test]
    fn model_file_validated() {
        assert_eq!(model_file("small").unwrap(), "ggml-small.bin");
        assert_eq!(model_file("base").unwrap(), "ggml-base.bin");
        assert!(model_file("../x").is_err());
    }
}
