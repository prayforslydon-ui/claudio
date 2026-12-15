//! Compresseur d'entrées façon RTK : nettoie les logs, stack traces, sorties de tests/build
//! et `git diff` volumineux AVANT l'envoi aux API.
//!
//! Principe : on retire le bruit (succès répétitifs, codes ANSI, barres de progression,
//! frames de bibliothèques, contexte de diff) et on déduplique, mais on conserve
//! TOUJOURS les erreurs, avertissements, fichiers modifiés et lignes de résumé.
//!
//! Module 100 % bibliothèque standard : testable avec `rustc --test compressor.rs`.

use std::collections::HashMap;

/// Taille minimale (en caractères) à partir de laquelle on tente de compresser.
pub const MIN_CHARS: usize = 1500;
/// Gain minimal pour que la version compressée soit retenue (10 %).
const MIN_GAIN: f64 = 0.10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Log,
    StackTrace,
    TestOutput,
    BuildOutput,
    GitDiff,
    Text,
}

impl Kind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Kind::Log => "log",
            Kind::StackTrace => "stacktrace",
            Kind::TestOutput => "tests",
            Kind::BuildOutput => "build",
            Kind::GitDiff => "diff",
            Kind::Text => "text",
        }
    }
    /// Libellé affiché dans la pastille de l'UI.
    pub fn label(&self) -> &'static str {
        match self {
            Kind::Log => "Log compressé",
            Kind::StackTrace => "Stack trace compressée",
            Kind::TestOutput => "Sortie de tests compressée",
            Kind::BuildOutput => "Sortie de build compressée",
            Kind::GitDiff => "Diff compressé",
            Kind::Text => "Texte nettoyé",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Compressed {
    pub text: String,
    pub kind: Kind,
    pub original_chars: usize,
    pub compressed_chars: usize,
}

impl Compressed {
    pub fn saved_ratio(&self) -> f64 {
        if self.original_chars == 0 {
            return 0.0;
        }
        1.0 - self.compressed_chars as f64 / self.original_chars as f64
    }
}

/// Estimation grossière : ~4 caractères par token (suffisant pour afficher un ordre de grandeur).
pub fn estimate_tokens(chars: usize) -> u64 {
    (chars as u64).div_ceil(4)
}

/// Point d'entrée. Renvoie `None` si le texte est court, si c'est de la prose,
/// ou si le gain serait inférieur à 10 %.
pub fn compress(input: &str) -> Option<Compressed> {
    let original_chars = input.chars().count();
    if original_chars < MIN_CHARS {
        return None;
    }
    let cleaned = strip_ansi(input);
    let lines: Vec<String> = cleaned.lines().map(resolve_carriage_returns).collect();
    let kind = detect(&lines);
    let out_lines = match kind {
        Kind::GitDiff => compress_diff(&lines),
        Kind::TestOutput => compress_tests(&lines),
        Kind::BuildOutput => compress_build(&lines),
        Kind::StackTrace => compress_stack(&lines),
        Kind::Log => compress_log(&lines),
        Kind::Text => return None, // on ne touche jamais à la prose
    };
    let text = finalize(out_lines);
    let compressed_chars = text.chars().count();
    let result = Compressed { text, kind, original_chars, compressed_chars };
    (result.saved_ratio() >= MIN_GAIN).then_some(result)
}

// ---------------------------------------------------------------------------
// Nettoyage de base
// ---------------------------------------------------------------------------

/// Supprime les séquences d'échappement ANSI (CSI `ESC[...m`, OSC `ESC]...BEL`, etc.).
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.peek() {
            Some('[') => {
                chars.next();
                // paramètres puis un octet final dans 0x40..=0x7E
                for n in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&n) {
                        break;
                    }
                }
            }
            Some(']') => {
                chars.next();
                // OSC terminé par BEL ou ESC \
                while let Some(n) = chars.next() {
                    if n == '\u{07}' {
                        break;
                    }
                    if n == '\u{1b}' {
                        if chars.peek() == Some(&'\\') {
                            chars.next();
                        }
                        break;
                    }
                }
            }
            Some(_) => {
                chars.next(); // séquence à deux caractères
            }
            None => {}
        }
    }
    out
}

/// Pour les barres de progression réécrites avec `\r`, on ne garde que l'état final.
fn resolve_carriage_returns(line: &str) -> String {
    let line = line.trim_end_matches('\r');
    match line.rfind('\r') {
        Some(i) => line[i + 1..].trim_end().to_string(),
        None => line.trim_end().to_string(),
    }
}

/// Clé de déduplication : chiffres, identifiants hexadécimaux et espaces normalisés,
/// pour que « 12:03:01 timeout id=8f3a… » et « 12:04:59 timeout id=91bc… » soient regroupés.
fn normalize(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut token = String::new();
    let flush = |token: &mut String, out: &mut String| {
        if token.is_empty() {
            return;
        }
        let has_digit = token.chars().any(|c| c.is_ascii_digit());
        let all_hex = token.chars().all(|c| c.is_ascii_hexdigit());
        if has_digit && (all_hex || token.chars().all(|c| c.is_ascii_digit())) {
            out.push('#');
        } else if has_digit {
            // ex. « id=42 » ou « 10ms » : on remplace seulement les chiffres
            let mut prev_digit = false;
            for c in token.chars() {
                if c.is_ascii_digit() {
                    if !prev_digit {
                        out.push('#');
                    }
                    prev_digit = true;
                } else {
                    out.push(c);
                    prev_digit = false;
                }
            }
        } else {
            out.push_str(token);
        }
        token.clear();
    };
    for c in line.chars() {
        if c.is_alphanumeric() || c == '_' {
            token.push(c);
        } else {
            flush(&mut token, &mut out);
            if c.is_whitespace() {
                if !out.ends_with(' ') {
                    out.push(' ');
                }
            } else {
                out.push(c);
            }
        }
    }
    flush(&mut token, &mut out);
    out.trim().to_string()
}

/// Lignes vides multiples → une seule ; suppression des vides en tête et en fin.
fn finalize(lines: Vec<String>) -> String {
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    for l in lines {
        if l.trim().is_empty() {
            if out.last().is_some_and(|p: &String| p.trim().is_empty()) || out.is_empty() {
                continue;
            }
            out.push(String::new());
        } else {
            out.push(l);
        }
    }
    while out.last().is_some_and(|l| l.trim().is_empty()) {
        out.pop();
    }
    out.join("\n")
}

/// Regroupe les lignes consécutives identiques : « ligne  [×12] ».
fn dedupe_consecutive(lines: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut last_key = String::new();
    let mut count = 0usize;
    for l in lines {
        let key = normalize(&l);
        if !key.is_empty() && key == last_key {
            count += 1;
            continue;
        }
        if count > 1 {
            if let Some(prev) = out.last_mut() {
                prev.push_str(&format!("  [×{count}]"));
            }
        }
        last_key = key;
        count = 1;
        out.push(l);
    }
    if count > 1 {
        if let Some(prev) = out.last_mut() {
            prev.push_str(&format!("  [×{count}]"));
        }
    }
    out
}

/// Déduplication globale : la première occurrence reste à sa place, annotée
/// « [×42 occurrences] » ; les suivantes disparaissent.
fn dedupe_global<F: Fn(&str) -> bool>(lines: Vec<String>, eligible: F) -> Vec<String> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for l in &lines {
        if eligible(l) {
            *counts.entry(normalize(l)).or_default() += 1;
        }
    }
    let mut seen: HashMap<String, bool> = HashMap::new();
    let mut out = Vec::with_capacity(lines.len());
    for l in lines {
        if !eligible(&l) {
            out.push(l);
            continue;
        }
        let key = normalize(&l);
        if seen.contains_key(&key) {
            continue;
        }
        seen.insert(key.clone(), true);
        match counts.get(&key) {
            Some(&n) if n > 1 => out.push(format!("{l}  [×{n} occurrences]")),
            _ => out.push(l),
        }
    }
    out
}

fn omitted(n: usize, what: &str) -> Option<String> {
    (n > 0).then(|| format!("[… {n} {what} omise{}]", if n > 1 { "s" } else { "" }))
}

// ---------------------------------------------------------------------------
// Détection
// ---------------------------------------------------------------------------

fn level_of(line: &str) -> Option<&'static str> {
    let up = line.to_ascii_uppercase();
    for lvl in ["FATAL", "CRITICAL", "ERROR", "ERR", "WARNING", "WARN", "INFO", "DEBUG", "TRACE"] {
        // le niveau doit être un mot entier (évite « INFORMATION », « ERRORS_TOTAL »…)
        let mut start = 0;
        while let Some(pos) = up[start..].find(lvl) {
            let i = start + pos;
            let before = up[..i].chars().last();
            let after = up[i + lvl.len()..].chars().next();
            let ok_b = before.is_none_or(|c| !c.is_ascii_alphanumeric());
            let ok_a = after.is_none_or(|c| !c.is_ascii_alphanumeric());
            if ok_b && ok_a {
                return Some(match lvl {
                    "FATAL" | "CRITICAL" => "FATAL",
                    "ERROR" | "ERR" => "ERROR",
                    "WARNING" | "WARN" => "WARN",
                    other => other,
                });
            }
            start = i + lvl.len();
        }
    }
    None
}

fn starts_with_timestamp(line: &str) -> bool {
    let t = line.trim_start_matches(['[', ' ']);
    let b = t.as_bytes();
    // 2024-05-01 / 2024/05/01 / 12:03:01
    (b.len() >= 10 && b[..4].iter().all(u8::is_ascii_digit) && (b[4] == b'-' || b[4] == b'/'))
        || (b.len() >= 8 && b[..2].iter().all(u8::is_ascii_digit) && b[2] == b':')
}

fn detect(lines: &[String]) -> Kind {
    let n = lines.iter().filter(|l| !l.trim().is_empty()).count().max(1) as f64;
    let mut diff = 0.0;
    let mut tests = 0.0;
    let mut stack = 0.0;
    let mut build = 0.0;
    let mut log = 0.0;
    for l in lines {
        let t = l.trim_start();
        if l.starts_with("diff --git") || l.starts_with("+++ ") || l.starts_with("--- a/") || l.starts_with("@@ ") {
            diff += 3.0;
        }
        if is_test_success(l)
            || t.starts_with("test result:")
            || t.starts_with("running ") && t.contains(" test")
            || t.contains("collected ") && t.contains(" item")
            || t.starts_with("FAILED ") || t.starts_with("PASSED ")
            || t.starts_with("Tests:") || t.starts_with("Test Suites:")
            || t.contains("=== FAILURES ===") || t.contains("short test summary")
        {
            tests += 1.0;
        }
        if t.starts_with("Traceback (most recent call last)")
            || t.starts_with("at ") && (t.contains('(') || t.contains(':'))
            || t.starts_with("File \"")
            || t.contains("panicked at")
            || t.starts_with("stack backtrace:")
            || t.starts_with("Exception in thread")
            || t.starts_with("Caused by:")
        {
            stack += 1.0;
        }
        if is_build_noise(t) || t.starts_with("error[E") || t.starts_with("warning: ") || t.starts_with("npm ERR!") || t.starts_with("npm warn") {
            build += 1.0;
        }
        if starts_with_timestamp(l) || level_of(t).is_some() {
            log += 1.0;
        }
    }
    let scores = [
        (Kind::GitDiff, diff / n),
        (Kind::TestOutput, tests / n * 1.5),
        (Kind::StackTrace, stack / n * 1.5),
        (Kind::BuildOutput, build / n * 1.2),
        (Kind::Log, log / n),
    ];
    let (kind, score) = scores
        .iter()
        .copied()
        .fold((Kind::Text, 0.0), |best, cur| if cur.1 > best.1 { cur } else { best });
    if score >= 0.15 {
        kind
    } else {
        Kind::Text
    }
}

// ---------------------------------------------------------------------------
// Sorties de tests (cargo test, pytest, jest/vitest, go test…)
// ---------------------------------------------------------------------------

fn is_test_success(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() {
        return false;
    }
    // cargo test : « test foo::bar ... ok »
    if t.starts_with("test ") && t.ends_with(" ... ok") {
        return true;
    }
    // pytest -v : « tests/test_x.py::test_a PASSED [ 10%] »
    if t.contains(" PASSED") && !t.contains("FAIL") && !t.contains("ERROR") {
        return true;
    }
    // jest / vitest / mocha : « ✓ fait quelque chose (3 ms) »
    if t.starts_with('✓') || t.starts_with('√') || t.starts_with("✔") {
        return true;
    }
    if t.starts_with("PASS ") {
        return true;
    }
    // go test : « --- PASS: TestX (0.00s) » / « ok   pkg  0.01s »
    if t.starts_with("--- PASS:") || t.starts_with("=== RUN") || t.starts_with("=== PAUSE") || t.starts_with("=== CONT") {
        return true;
    }
    // pytest compact : « tests/test_x.py ......   [ 40%] » sans F ni E
    if let Some((path, rest)) = t.split_once(' ') {
        let progress = rest.trim();
        let dots: String = progress.chars().take_while(|c| !c.is_whitespace()).collect();
        if path.ends_with(".py") && !dots.is_empty() && dots.chars().all(|c| c == '.' || c == 's') {
            return true;
        }
    }
    false
}

fn compress_tests(lines: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut skipped = 0usize;
    for l in lines {
        if is_test_success(l) {
            skipped += 1;
            continue;
        }
        if let Some(note) = omitted(std::mem::take(&mut skipped), "ligne(s) de test réussi(s)") {
            out.push(note);
        }
        out.push(l.clone());
    }
    if let Some(note) = omitted(skipped, "ligne(s) de test réussi(s)") {
        out.push(note);
    }
    dedupe_consecutive(out)
}

// ---------------------------------------------------------------------------
// Sorties de build (cargo, npm, pip…)
// ---------------------------------------------------------------------------

fn is_build_noise(t: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "Compiling ", "Checking ", "Downloaded ", "Downloading ", "Fresh ", "Updating ", "Locking ",
        "Adding ", "Blocking waiting", "Building [", "Documenting ", "Installing ", "Collecting ",
        "Using cached ", "Requirement already satisfied", "added ", "up to date", "audited ",
        "Unpacking ", "Fetching ", "Resolving ", "Progress:",
    ];
    PREFIXES.iter().any(|p| t.starts_with(p))
}

fn compress_build(lines: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut skipped = 0usize;
    for l in lines {
        if is_build_noise(l.trim_start()) {
            skipped += 1;
            continue;
        }
        if let Some(note) = omitted(std::mem::take(&mut skipped), "ligne(s) de progression") {
            out.push(note);
        }
        out.push(l.clone());
    }
    if let Some(note) = omitted(skipped, "ligne(s) de progression") {
        out.push(note);
    }
    // Les en-têtes d'avertissement identiques (ex. même lint 40 fois) sont regroupés.
    let out = dedupe_global(out, |l| l.starts_with("warning: ") && !l.contains("generated"));
    dedupe_consecutive(out)
}

// ---------------------------------------------------------------------------
// Stack traces
// ---------------------------------------------------------------------------

fn is_library_frame(t: &str) -> bool {
    const MARKERS: &[&str] = &[
        "node_modules", "site-packages", "dist-packages", "/rustc/", "<frozen ", "internal/",
        "java.base/", "at java.", "at javax.", "at sun.", "at jdk.", "at org.junit", "at kotlin.",
        "at Microsoft.", "at System.", "/usr/lib/", "core::", "std::", "tokio::runtime", "<anonymous>",
    ];
    MARKERS.iter().any(|m| t.contains(m))
}

fn compress_stack(lines: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut lib_run = 0usize;
    let mut i = 0;
    while i < lines.len() {
        let l = &lines[i];
        let t = l.trim_start();
        let is_frame_line = t.starts_with("at ")
            || t.starts_with("File \"")
            || t.chars().next().is_some_and(|c| c.is_ascii_digit()) && t.contains(": ");
        if is_frame_line && is_library_frame(t) {
            lib_run += 1;
            // en Python, la ligne de code suivant « File "..." » appartient au même frame
            if t.starts_with("File \"") && lines.get(i + 1).is_some_and(|n| n.starts_with("    ") && !n.trim_start().starts_with("File \"")) {
                i += 1;
            }
            i += 1;
            continue;
        }
        if let Some(note) = omitted(std::mem::take(&mut lib_run), "frame(s) de bibliothèque") {
            out.push(format!("    {note}"));
        }
        out.push(l.clone());
        i += 1;
    }
    if let Some(note) = omitted(lib_run, "frame(s) de bibliothèque") {
        out.push(format!("    {note}"));
    }
    dedupe_consecutive(out)
}

// ---------------------------------------------------------------------------
// Logs applicatifs
// ---------------------------------------------------------------------------

fn compress_log(lines: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut verbose = 0usize;
    for l in lines {
        match level_of(l) {
            Some("DEBUG") | Some("TRACE") => {
                verbose += 1;
                continue;
            }
            _ => out.push(l.clone()),
        }
    }
    // Déduplication globale de toutes les lignes porteuses d'un niveau ou d'un horodatage.
    let mut out = dedupe_global(out, |l| level_of(l).is_some() || starts_with_timestamp(l));
    if let Some(note) = omitted(verbose, "ligne(s) DEBUG/TRACE") {
        out.push(note);
    }
    dedupe_consecutive(out)
}

// ---------------------------------------------------------------------------
// git diff
// ---------------------------------------------------------------------------

const LOCKFILES: &[&str] = &[
    "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "Cargo.lock", "poetry.lock", "Pipfile.lock",
    "composer.lock", "Gemfile.lock", "go.sum", "bun.lockb", "uv.lock",
];

/// Nombre de lignes de contexte conservées autour de chaque modification.
const DIFF_CONTEXT: usize = 1;

fn compress_diff(lines: &[String]) -> Vec<String> {
    // Découpage par fichier (« diff --git ») ; un diff sans en-tête est traité comme un seul fichier.
    let mut files: Vec<Vec<&String>> = Vec::new();
    for l in lines {
        if l.starts_with("diff --git") || files.is_empty() {
            files.push(Vec::new());
        }
        files.last_mut().unwrap().push(l);
    }

    let mut out = Vec::new();
    for file in files {
        let header = file.first().map(|s| s.as_str()).unwrap_or_default();
        if LOCKFILES.iter().any(|lf| header.ends_with(lf) || header.contains(&format!("/{lf} "))) {
            let added = file.iter().filter(|l| l.starts_with('+') && !l.starts_with("+++")).count();
            let removed = file.iter().filter(|l| l.starts_with('-') && !l.starts_with("---")).count();
            out.push(header.to_string());
            out.push(format!("[diff de lockfile omis : +{added} / -{removed} lignes]"));
            continue;
        }
        let mut i = 0;
        while i < file.len() {
            let l = file[i];
            if l.starts_with("index ") {
                i += 1; // hashes inutiles
                continue;
            }
            let is_change = (l.starts_with('+') && !l.starts_with("+++")) || (l.starts_with('-') && !l.starts_with("---"));
            let is_meta = l.starts_with("diff --git") || l.starts_with("+++") || l.starts_with("---")
                || l.starts_with("@@") || l.starts_with("new file") || l.starts_with("deleted file")
                || l.starts_with("rename ") || l.starts_with("similarity") || l.starts_with("Binary files")
                || l.starts_with("old mode") || l.starts_with("new mode");
            if is_change || is_meta {
                out.push(l.clone());
                i += 1;
                continue;
            }
            // Ligne de contexte : gardée seulement si une modification est à ≤ DIFF_CONTEXT lignes.
            let near = |j: usize| {
                file.get(j).is_some_and(|n| (n.starts_with('+') && !n.starts_with("+++")) || (n.starts_with('-') && !n.starts_with("---")))
            };
            let keep = (1..=DIFF_CONTEXT).any(|d| near(i + d) || (i >= d && near(i - d)));
            if keep {
                out.push(l.clone());
            } else {
                // une seule marque « ⋯ » par bloc de contexte retiré
                if out.last().map(|s: &String| s.as_str()) != Some(" ⋯") {
                    out.push(" ⋯".to_string());
                }
            }
            i += 1;
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn repeat(line: &str, n: usize) -> String {
        (0..n).map(|i| line.replace("{i}", &i.to_string())).collect::<Vec<_>>().join("\n")
    }

    #[test]
    fn ansi_is_removed() {
        assert_eq!(strip_ansi("\u{1b}[31merror\u{1b}[0m: x"), "error: x");
        assert_eq!(strip_ansi("\u{1b}]0;titre\u{7}ok"), "ok");
    }

    #[test]
    fn short_text_untouched() {
        assert!(compress("bonjour").is_none());
    }

    #[test]
    fn prose_untouched() {
        let prose = "Ceci est un long paragraphe de prose sans aucun motif de log. ".repeat(60);
        assert!(compress(&prose).is_none());
    }

    #[test]
    fn cargo_test_keeps_failures() {
        let mut s = String::from("running 120 tests\n");
        s += &repeat("test module::cas_{i} ... ok", 110);
        s += "\ntest module::casse ... FAILED\n\nfailures:\n\n---- module::casse stdout ----\nthread 'module::casse' panicked at src/lib.rs:10:5:\nassertion failed: x == 2\n\ntest result: FAILED. 110 passed; 1 failed; 0 ignored\n";
        let c = compress(&s).expect("doit compresser");
        assert_eq!(c.kind, Kind::TestOutput);
        assert!(c.text.contains("module::casse ... FAILED"));
        assert!(c.text.contains("assertion failed"));
        assert!(c.text.contains("test result: FAILED"));
        assert!(!c.text.contains("cas_5 ... ok"));
        assert!(c.saved_ratio() > 0.7, "gain {}", c.saved_ratio());
    }

    #[test]
    fn log_dedup_with_counts() {
        let mut s = repeat("2026-12-14 10:00:{i} INFO  heartbeat ok id=a1b2c3d4{i}", 60);
        s += "\n";
        s += &repeat("2026-12-14 10:01:{i} ERROR connexion refusée vers 10.0.0.{i}:5432", 42);
        s += "\n";
        s += &repeat("2026-12-14 10:02:{i} DEBUG poll", 30);
        let c = compress(&s).expect("doit compresser");
        assert_eq!(c.kind, Kind::Log);
        assert!(c.text.contains("[×42 occurrences]"), "{}", c.text);
        assert!(c.text.contains("DEBUG/TRACE"));
        assert!(c.saved_ratio() > 0.8);
    }

    #[test]
    fn diff_drops_context_and_lockfiles() {
        let mut s = String::from("diff --git a/src/main.rs b/src/main.rs\nindex 123..456 100644\n--- a/src/main.rs\n+++ b/src/main.rs\n@@ -1,40 +1,40 @@\n");
        s += &repeat(" let contexte_{i} = {i};", 20);
        s += "\n-    ancien();\n+    nouveau();\n";
        s += &repeat(" let suite_{i} = {i};", 20);
        s += "\ndiff --git a/Cargo.lock b/Cargo.lock\n--- a/Cargo.lock\n+++ b/Cargo.lock\n@@ -1 +1 @@\n";
        s += &repeat("+name = \"crate{i}\"", 40);
        let c = compress(&s).expect("doit compresser");
        assert_eq!(c.kind, Kind::GitDiff);
        assert!(c.text.contains("+    nouveau();"));
        assert!(c.text.contains("-    ancien();"));
        assert!(c.text.contains("lockfile omis : +40"));
        assert!(!c.text.contains("contexte_3"));
        assert!(!c.text.contains("index 123"));
    }

    #[test]
    fn python_traceback_hides_library_frames() {
        let mut s = String::from("Traceback (most recent call last):\n  File \"/app/main.py\", line 10, in <module>\n    run()\n");
        for i in 0..40 {
            s += &format!("  File \"/usr/lib/python3/site-packages/lib/mod{i}.py\", line {i}, in f{i}\n    return g{i}()\n");
        }
        s += "ValueError: valeur invalide\n";
        let c = compress(&s).expect("doit compresser");
        assert_eq!(c.kind, Kind::StackTrace);
        assert!(c.text.contains("/app/main.py"));
        assert!(c.text.contains("ValueError: valeur invalide"));
        assert!(c.text.contains("40 frame(s) de bibliothèque"), "{}", c.text);
    }
}
