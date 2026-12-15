//! Parseur Server-Sent Events minimal et robuste :
//! - accepte des fragments réseau arbitraires (y compris coupés au milieu d'un caractère UTF-8),
//! - gère les séparateurs `\n\n` et `\r\n\r\n`,
//! - concatène les lignes `data:` multiples d'un même événement.

#[derive(Debug, Clone)]
pub struct SseEvent {
    pub event: Option<String>,
    pub data: String,
}

#[derive(Default)]
pub struct SseParser {
    buf: Vec<u8>,
}

impl SseParser {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        while let Some((end, sep)) = find_boundary(&self.buf) {
            let block: Vec<u8> = self.buf.drain(..end + sep).collect();
            if let Some(ev) = parse_block(&String::from_utf8_lossy(&block[..end])) {
                out.push(ev);
            }
        }
        out
    }

    /// À appeler en fin de flux pour récupérer un éventuel dernier événement sans séparateur final.
    pub fn finish(&mut self) -> Option<SseEvent> {
        if self.buf.is_empty() {
            return None;
        }
        let block = std::mem::take(&mut self.buf);
        parse_block(&String::from_utf8_lossy(&block))
    }
}

fn find_boundary(buf: &[u8]) -> Option<(usize, usize)> {
    (0..buf.len()).find_map(|i| {
        if buf[i..].starts_with(b"\r\n\r\n") {
            Some((i, 4))
        } else if buf[i..].starts_with(b"\n\n") {
            Some((i, 2))
        } else {
            None
        }
    })
}

fn parse_block(text: &str) -> Option<SseEvent> {
    let mut event = None;
    let mut data: Vec<&str> = Vec::new();
    for line in text.lines() {
        if line.is_empty() || line.starts_with(':') {
            continue;
        }
        let (field, value) = match line.split_once(':') {
            Some((f, v)) => (f, v.strip_prefix(' ').unwrap_or(v)),
            None => (line, ""),
        };
        match field {
            "event" => event = Some(value.to_string()),
            "data" => data.push(value),
            _ => {}
        }
    }
    if event.is_none() && data.is_empty() {
        None
    } else {
        Some(SseEvent { event, data: data.join("\n") })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fragments_and_crlf() {
        let mut p = SseParser::default();
        assert!(p.push(b"event: a\r\nda").is_empty());
        let evs = p.push(b"ta: {\"x\":1}\r\n\r\ndata: deux\n\n");
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0].event.as_deref(), Some("a"));
        assert_eq!(evs[0].data, "{\"x\":1}");
        assert_eq!(evs[1].data, "deux");
    }

    #[test]
    fn utf8_split() {
        let mut p = SseParser::default();
        let s = "data: é\n\n".as_bytes();
        assert!(p.push(&s[..7]).is_empty()); // coupe au milieu de « é »
        let evs = p.push(&s[7..]);
        assert_eq!(evs[0].data, "é");
    }
}
