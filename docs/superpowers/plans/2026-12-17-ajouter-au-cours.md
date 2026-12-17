# Ajouter au cours : plan de réalisation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enrichir un cours créé par Claudio depuis la discussion à côté de son PDF. Un bouton « Ajouter au cours » ouvre un aperçu des changements ; l'élève valide, puis le PDF est remplacé et une nouvelle version est enregistrée.

**Architecture :**
- Rust garde le texte Markdown du cours par versions (`course_versions`). Il découpe le cours en blocs numérotés et demande à l'IA des opérations JSON (`insert_after` / `replace`), qu'il applique lui-même. Il renvoie l'aperçu à l'interface.
- L'interface construit le PDF avec `buildNotePdf`, l'envoie à `course_apply` (en base64), puis réindexe les pages.

**Tech Stack :** Rust (rusqlite, serde_json), React 19, pdfmake, pdf.js.

**Spec :** `docs/superpowers/specs/2026-12-17-ajouter-au-cours-design.md`

## Global Constraints

- Les clés d'API restent dans le trousseau : l'appel à l'IA se fait côté Rust, comme `photos_to_course`.
- Toute nouvelle commande utilisée par le téléphone entre dans la liste blanche de `src-tauri/src/lan.rs`. Aucun chemin de fichier n'est renvoyé.
- Le contenu d'une réponse de l'IA est enveloppé dans `:::ajout` … `:::`, affiché « AJOUT IA ».
- Le contenu de l'élève est intégré comme du texte de cours : aucune notion ajoutée, « [illisible] » si illisible.
- Un ancien cours se reconnaît aux octets du PDF qui contiennent `(Claudio)`, c'est-à-dire `creator: "Claudio"` écrit par pdfmake.

## Review Focus

1. **L'IA répond un JSON invalide, ou un numéro de bloc hors limites.** Message d'erreur, et le cours n'est pas touché. Test : `apply_ops` refuse un bloc 99.
2. **Blocs de code, blocs `:::` et `$$` contenant des lignes vides.** Ils restent un seul bloc. Test : `split_blocks`.
3. **Cours modifié entre-temps** (le téléphone et le PC en même temps). `course_apply` refuse si `base_n` n'est pas la dernière version. Test : `save_version` avec un `base_n` périmé.
4. **Contenu de l'IA non marqué.** Rust l'enveloppe lui-même dans `:::ajout` si la provenance est `ia`. Test : `wrap_ai`.
5. **Ancien cours jamais indexé** : pas de texte. Message « Ouvre le PDF une fois pour qu'il soit lu, puis réessaie. » Test : `legacy_text` vide → `None`.

---

### Task 1 : Module Rust `course.rs` (blocs, opérations, versions)

**Files :** Create `src-tauri/src/course.rs`. Modify `src-tauri/src/lib.rs` (module + création du schéma), `src-tauri/src/db.rs` ou le point d'appel des schémas, selon l'existant.

**Interfaces (Produces) :**
- `pub const SCHEMA: &str`, qui crée `course_versions(pdf_id TEXT, n INTEGER, markdown TEXT, label TEXT, created_at INTEGER, PRIMARY KEY(pdf_id, n))`.
- `pub fn split_blocks(md: &str) -> Vec<String>` : les blocs sont séparés par des lignes vides, et un titre `#` est toujours un bloc seul. Une clôture ```` ``` ````, `:::nom … :::` ou `$$ … $$` forme un seul bloc, même avec des lignes vides à l'intérieur.
- `pub fn numbered(blocks: &[String]) -> String`, au format `"[1]\n…\n\n[2]\n…"`.
- `pub struct Op { op: String, block: usize, markdown: String }`, désérialisable.
- `pub fn wrap_ai(md: &str) -> String`, qui enveloppe dans `:::ajout\n…\n:::` sauf si c'est déjà fait.
- `pub fn apply_ops(blocks: &[String], ops: &[Op], ai: bool) -> AppResult<(String, Vec<Change>)>`.
  - `block` vaut de 0 (début du cours) à `blocks.len()`.
  - `replace` est refusé avec 0, et autorisé une seule fois par bloc.
  - Plusieurs insertions au même endroit gardent leur ordre.
  - Une opération de type inconnu est refusée.
- `#[derive(Serialize)] pub struct Change { kind: "insert"|"replace", before: Option<String>, after: String, context: Option<String> }`. `context` est le bloc précédent, pour l'aperçu.
- `pub fn latest(conn, pdf_id) -> AppResult<Option<(i64, String)>>`
- `pub fn versions(conn, pdf_id) -> AppResult<Vec<VersionInfo{n,label,created_at}>>` (la plus récente d'abord).
- `pub fn version(conn, pdf_id, n) -> AppResult<Option<String>>`
- `pub fn save_version(conn, pdf_id, base_n: i64, markdown, label) -> AppResult<i64>`. Elle refuse si la dernière version n'est pas `base_n`. Avec `base_n = 0`, il ne doit exister aucune version.
- `pub fn is_claudio_pdf(bytes: &[u8]) -> bool`
- `pub fn legacy_text(conn, pdf_id, title) -> AppResult<Option<String>>`. Elle joint les pages de `pdf_chunks` dans l'ordre, sans les lignes de pied de page `Claudio · …` ni les numéros seuls. Elle renvoie `None` si le texte est vide.

- [ ] Tests dans `#[cfg(test)] mod tests` :
  - `split_keeps_fences` : un bloc de code avec une ligne vide reste un seul bloc ;
  - `split_heading_alone` : `"# T\ntexte"` donne 2 blocs ;
  - `apply_insert_order` : deux insertions après le bloc 1 restent dans l'ordre ;
  - `apply_rejects_out_of_range` : bloc 99 → `Err` ;
  - `apply_ai_wraps` : avec `ai=true`, l'insertion est enveloppée dans `:::ajout` ;
  - `save_version_conflict` : `base_n` périmé → `Err` ;
  - `claudio_pdf_detection` : `b"...(Claudio)\nendobj..."` → `true`, `b"%PDF autre"` → `false` ;
  - `legacy_text_skips_footer`.
- [ ] Lancer `cargo test course` : les tests échouent, puis passent une fois le module écrit.

### Task 2 : Commandes Tauri, prompt et téléphone

**Files :** Modify `src-tauri/src/study.rs` (commandes IA), `src-tauri/src/commands.rs` (statut, version, init, apply), `src-tauri/src/prompts.rs`, `src-tauri/src/lib.rs` (`invoke_handler`) et `src-tauri/src/lan.rs` (liste blanche).

**Interfaces (Produces) :**
- `course_status(pdf_id) -> { kind: "course"|"legacy"|"none", n: i64, versions: Vec<VersionInfo> }`
- `course_version(pdf_id, n) -> String`
- `course_init(pdf_id, markdown, label) -> i64`. Elle enregistre la version 1 et ne fait rien si une version existe déjà.
- `course_propose(pdf_id, text, images: Vec<ImageData>, source: "eleve"|"ia") -> { base_n, markdown, changes: Vec<Change>, label }`.
  - Un ancien cours obtient d'abord sa version 1 depuis `legacy_text`.
  - L'IA appelée est Claude, puis Gemini en secours, avec `prompts::course_integrate_prompt(source, &numbered)`.
  - La réponse JSON attendue est `{"label": "...", "ops": [...]}`.
- `course_apply(pdf_id, base_n, markdown, label, pdf_base64) -> i64`.
  - Il vérifie `%PDF`, écrit un fichier temporaire puis le renomme au chemin du PDF, et met à jour `pdfs.size`.
  - Il appelle `save_version`. La vérification de `base_n` se fait avant l'écriture.

- [ ] Le prompt `course_integrate_prompt` reprend les règles de la spec : placement par section, `##` si aucune ne convient, pas de redites, `replace` seulement pour « [illisible] » ou « [inaudible] » ou pour une correction prouvée, et le JSON seul en réponse.
- [ ] Liste blanche de `lan.rs` : les 5 commandes. Test : le test de `lan.rs` qui vérifie la liste blanche, s'il existe, inclut `course_propose`.
- [ ] Lancer `cargo test` : tout passe. `cargo check` : sans erreur.

### Task 3 : Interface, bibliothèque et rendu

**Files :** Modify `src/lib/api.ts`, `src/lib/types.ts`, `src/lib/notePdf.ts` (style `ajout` : « AJOUT IA », couleur `#7c5cc4`, fond `#f4effd`), `src/components/Markdown.tsx` et `src/index.css` (bloc `.med-ajout`, couleur fusion). Create `src/lib/course.ts`.

**Interfaces (Produces) :**
- `api.courseStatus`, `api.courseVersion`, `api.courseInit`, `api.coursePropose(pdfId, text, images, source)`, `api.courseApply(pdfId, baseN, markdown, label, pdfBase64)`.
- `applyCourse(pdf: PdfDoc, baseN: number, markdown: string, label: string): Promise<number>`, dans `course.ts`. Elle enchaîne `buildNotePdf(pdf.title, markdown)`, l'encodage base64, `courseApply`, puis `extractPdfPagesFromBytes` et `indexPdf`.

### Task 4 : Boutons et fenêtre d'aperçu

**Files :** Create `src/components/CourseChangesDialog.tsx`. Modify `ExchangeView.tsx`, `ChatView.tsx`, `Composer.tsx`, `PdfViewer.tsx` (menu Versions), `App.tsx` et `LibraryView.tsx` (`courseInit` après l'import du cours photo).

- **Sous chaque réponse** (barre d'actions et en-têtes des panneaux) : « Ajouter au cours », si `actions.onAddToCourse` existe. Il envoie le texte de l'onglet affiché.
- **Composer** :
  - un bouton « Ajouter au cours » à côté d'Envoyer, si `onAddToCourse` est fourni. Il envoie le texte, les pièces jointes et les images en attente, puis vide la zone de saisie ;
  - une suggestion « Que manque-t-il à ce cours ? », qui envoie une question normale.
- **Fenêtre d'aperçu** : chargement, puis liste des changements (contexte en gris, ajouts sur fond vert, remplacements en avant/après), puis **Appliquer** / **Annuler**, et l'erreur s'il y en a une.
- **App** :
  - `course` vaut le statut du PDF ouvert ;
  - après Appliquer : rafraîchir le statut et la bibliothèque, changer la clé du lecteur (`${id}-${n}`), puis un message « Cours mis à jour (version N) » avec Annuler. Annuler appelle `courseVersion(n-1)` puis `applyCourse`, avec le libellé « Retour à la version n-1 ».
- **Lecteur PDF** : un menu Versions (liste, « Revenir à cette version »), seulement si `course.kind === "course"`.

### Task 5 : Vérification

- [ ] `cargo test` et `npm run build` : sans erreur.
- [ ] Aperçu (mock) :
  - les boutons apparaissent sur un cours et pas sur un PDF importé ;
  - la fenêtre s'ouvre et se ferme ;
  - aucune erreur dans la console.
