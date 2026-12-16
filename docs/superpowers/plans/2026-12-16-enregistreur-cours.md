# Enregistreur de cours : plan d'implémentation

> **Pour les agents :** SOUS-SKILL REQUIS : superpowers:subagent-driven-development ou superpowers:executing-plans, tâche par tâche. Les étapes utilisent des cases à cocher (`- [ ]`).

**But :** enregistrer un cours oral sur PC ou téléphone, le transcrire en direct avec Whisper sur le PC, puis faire rédiger par l'IA un cours structuré, rangé en PDF dans son chapitre.

**Architecture :**
- Le PC fait tourner Whisper (`whisper-rs`, processeur seul) dans un nouveau module `transcribe.rs`.
- Le front, PC ou téléphone, capture le micro en PCM 16 kHz et l'envoie par blocs de 20 s (`recording_chunk`). Le téléphone passe par le RPC LAN existant.
- La fin réutilise la mécanique de `photos_to_course` et le panneau de confirmation des photos de cours dans `LibraryView.tsx`.

**Stack :**
- Rust : Tauri v2, rusqlite, reqwest (feature `stream`), `whisper-rs` (nouvelle dépendance).
- Front : React 19, Web Audio API, IndexedDB.

**Spec :** `docs/superpowers/specs/2026-12-16-enregistreur-cours-design.md`

## Contraintes globales

- Langue Whisper forcée sur `fr`. Modèles `ggml-small.bin` (~470 Mo) puis `ggml-base.bin` (~150 Mo) en repli.
  - Ils viennent de `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/<fichier>`.
  - Ils sont rangés dans `app_data_dir/models/`.
- Processeur seul : aucune feature CUDA ni Vulkan.
- Blocs d'environ 20 s, en mono 16 kHz et PCM 16 bits little-endian, encodés en base64. Chaque bloc a un `seq` qui commence à 0.
- Repli de modèle : si le temps de transcription dépasse 80 % de la durée audio sur les 2 premiers blocs, on passe à `base`.
  - Ce choix est mémorisé dans les réglages (`transcribe_model`).
- L'audio n'est jamais stocké sur le PC. Côté client, il reste dans IndexedDB seulement jusqu'à l'acquittement.
- Le PC n'acquitte un bloc qu'après l'avoir transcrit et enregistré.
- `recording_start(id)` est idempotent, avec un id UUID généré par le client.
- Toute nouvelle commande est ajoutée à `lib.rs` ET à la liste blanche de `lan.rs`.
- Tout nouvel événement `claudio:*` est diffusé aux téléphones.
- L'interface est en français et utilise les composants et le style déjà présents (`glass`, `LogoPulse`, `BottomSheet`, couleurs `claude` / `fusion`).

## Points d'attention en relecture

1. **Le Wi-Fi coupe en plein cours.** Les blocs s'accumulent dans IndexedDB, puis repartent dans l'ordre quand la connexion revient, sans trou ni doublon dans le texte. Couvert par le test `chunk_idempotent` (tâche 1) et par la file de la tâche 5.
2. **L'écran du téléphone se verrouille.** `wakeLock` le maintient allumé. Sinon, un avertissement visible avant de démarrer (tâche 6).
3. **Micro refusé.** Un message clair qui dit où réactiver l'accès ; aucune session créée (tâche 5).
4. **Claudio fermé sur le PC pendant l'enregistrement.** L'enregistrement continue, avec un état « N blocs en attente » (tâche 6).
5. **Cours de 2 h.** La transcription est découpée en parties (`split_words`, tâche 1), donc pas de JSON tronqué (tâche 4).

---

### Tâche 1 : utilitaires purs et table `recordings`

**Fichiers :**
- Créer : `src-tauri/src/transcribe.rs`
- Modifier : `src-tauri/src/lib.rs` (`mod transcribe;`), `src-tauri/src/db.rs` (exécuter `transcribe::SCHEMA`)

**Interfaces produites :**
- `pub const SCHEMA: &str` : la table `recordings(id TEXT PK, created_at INTEGER, title TEXT, transcript TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'recording', last_seq INTEGER NOT NULL DEFAULT -1)`.
- `pub fn pcm_from_base64(b64: &str) -> AppResult<Vec<f32>>` : convertit le PCM i16 LE en f32 dans [-1, 1]. Erreur si la longueur en octets est impaire.
- `pub fn too_slow(audio_ms: u64, took_ms: u64) -> bool` : vrai si `took_ms * 10 > audio_ms * 8`.
- `pub fn split_words(text: &str, max_words: usize) -> Vec<String>` : découpe aux limites de mots, en préférant une fin de phrase dans les 15 % derniers mots de chaque partie.
- `pub fn ensure_recording(conn: &Connection, id: &str) -> AppResult<()>` : idempotent.
- `pub fn append_chunk(conn: &Connection, id: &str, seq: i64, text: &str) -> AppResult<bool>` : renvoie `false` sans rien modifier si `seq <= last_seq`. Sinon, ajoute le texte (séparé par une espace) et met à jour `last_seq`.

- [ ] **Étape 1 : écrire les tests** dans `#[cfg(test)] mod tests` de `transcribe.rs` :
  - `pcm_roundtrip` : les octets `[0x00,0x80, 0xFF,0x7F, 0,0]` donnent `[-1.0, ~0.99997, 0.0]` ; une longueur impaire donne une erreur.
  - `too_slow_threshold` : `too_slow(20_000, 15_999) == false` et `too_slow(20_000, 16_001) == true`.
  - `split_words_parts` : 13 000 mots avec `max_words = 6000` donnent 3 parties ; aucune partie ne dépasse 6000 mots ; la concaténation redonne tous les mots dans l'ordre.
  - `chunk_idempotent` : sur une base en mémoire, `ensure_recording` appelé 2 fois, puis `append_chunk(seq 0, "a")`, `append_chunk(seq 0, "a")` qui renvoie false, puis `append_chunk(seq 1, "b")`. Résultat : transcript `"a b"`, `last_seq == 1`.
- [ ] **Étape 2 :** `cargo test transcribe::` échoue (fonctions absentes).
- [ ] **Étape 3 :** implémenter les fonctions et brancher le schéma dans `db.rs`.
- [ ] **Étape 4 :** `cargo test transcribe::` donne PASS.
- [ ] **Étape 5 :** commit « Enregistreur : utilitaires PCM, découpage et table recordings ».

### Tâche 2 : téléchargement des modèles Whisper

**Fichiers :** modifier `src-tauri/src/transcribe.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/lan.rs`.

**Interfaces produites :**
- `#[derive(Serialize)] pub struct ModelStatus { small: bool, base: bool, active: String }`. `active` vaut `"small"` ou `"base"`, et vient du réglage `transcribe_model`, par défaut `"small"`.
- Commande `transcribe_model_status(state) -> ModelStatus`.
- Commande `transcribe_model_download(app, name: String) -> ()`.
  - `name` doit valoir `"small"` ou `"base"`, sinon erreur.
  - Le fichier est écrit dans `<fichier>.part` puis renommé. Si un `.part` existe, on reprend avec un en-tête `Range`.
  - Événement `claudio:model-progress { name, done: u64, total: u64 }`, au plus 1 fois par seconde.
- Réglage `transcribe_model: String` dans `settings.rs`, sanitize sur `small` / `base`.

- [ ] **Étape 1 : test** `model_name_validated` : `model_file("small") == "ggml-small.bin"`, `model_file("base") == "ggml-base.bin"`, `model_file("../x")` donne une erreur.
- [ ] **Étape 2 :** le test échoue. **Étape 3 :** implémenter `fn model_file(name: &str) -> AppResult<&'static str>`, puis les commandes. Les ajouter à `lib.rs` et à la liste blanche LAN, et ajouter `claudio:model-progress` aux événements diffusés.
- [ ] **Étape 4 :** `cargo test transcribe::` donne PASS. **Étape 5 :** commit.

### Tâche 3 : moteur Whisper et commandes d'enregistrement

**Fichiers :**
- Modifier : `src-tauri/Cargo.toml`, `transcribe.rs`, `lib.rs`, `lan.rs`, `state.rs`
- Modifier si nécessaire : `.github/workflows/release.yml`

**Interfaces consommées :** tâches 1 et 2.

**Interfaces produites :**
- `Cargo.toml` : `whisper-rs = "0.14"`, sans feature GPU. Vérifier l'API de la version résolue : `WhisperContext::new_with_params`, `create_state`, `FullParams` + `SamplingStrategy::Greedy`, `set_language(Some("fr"))`, `set_initial_prompt`, `full`, lecture des segments.
- Dans `AppState`, un moteur partagé : `whisper: tokio::sync::Mutex<Option<(String /*modèle*/, WhisperContext)>>`. Il est chargé paresseusement au premier bloc, et rechargé si le modèle actif change.
- Commandes :
  - `recording_start(id: String) -> ()` ;
  - `recording_chunk(app, id: String, seq: i64, pcm: String) -> ChunkResult { text: String, behind: u32 }` ;
  - `recording_finish(id) -> ()` ;
  - `recording_get(id) -> Option<Recording>` ;
  - `recording_list() -> Vec<Recording>` ;
  - `recording_update(id, transcript: String) -> ()` ;
  - `recording_delete(id) -> ()` ;
  - avec `Recording { id, created_at, title: Option<String>, transcript, status, last_seq }`.
- Comportement de `recording_chunk` :
  1. Erreur claire si le modèle actif est absent (« Moteur de dictée non téléchargé »).
  2. Les blocs sont traités un par un, sous le verrou du moteur. L'inférence tourne dans `spawn_blocking`.
  3. L'invite initiale est faite des ~200 derniers caractères du transcript.
  4. On mesure la durée. Si `seq < 2`, que `too_slow` est vrai et que le modèle est `small`, on écrit `transcribe_model = "base"` et on émet `claudio:transcribe-downgrade`. Si `base` est absent, il est téléchargé avant le bloc suivant.
  5. `append_chunk`, puis émission de `claudio:transcript { id, seq, text }`, puis retour.
  6. Un `seq` déjà vu renvoie `{ text: "", behind }` sans transcrire.
- `behind` est le nombre de blocs en attente du verrou (un compteur atomique).
- CI : `windows-latest` doit compiler whisper.cpp (cmake et LLVM sont préinstallés sur ces runners). Si la compilation échoue, ajouter une étape `choco install llvm` ou définir `LIBCLANG_PATH`.

- [ ] **Étape 1 : test** `chunk_skips_seen_seq` : en simulant un moteur absent, un `seq` déjà enregistré doit renvoyer `text == ""` sans appeler le moteur. Pour ça, extraire `fn should_transcribe(conn, id, seq) -> AppResult<bool>` et tester cette fonction.
- [ ] **Étape 2 :** le test échoue. **Étape 3 :** implémenter les commandes, les enregistrer dans `lib.rs` et la liste blanche LAN, et ajouter `claudio:transcript` et `claudio:transcribe-downgrade` aux événements diffusés.
- [ ] **Étape 4 :** `cargo test` donne PASS. Contrôle manuel sur le PC : télécharger `small`, envoyer un WAV de 20 s converti en PCM base64 avec un petit test `#[ignore]` (`whisper_smoke`, qui ne tourne que si le modèle est présent), et vérifier qu'un texte français non vide revient.
- [ ] **Étape 5 :** commit.

### Tâche 4 : `lecture_to_course` (IA de fin, par parties)

**Fichiers :** modifier `src-tauri/src/prompts.rs`, `src-tauri/src/study.rs`, `lib.rs`, `lan.rs`.

**Interfaces produites :**
- `prompts::lecture_outline_prompt(chapters: &[String]) -> String` : demande la réponse JSON `{"chapter","title"}` à partir du début de la transcription (les 3 000 premiers mots). Elle reprend la règle du nom EXACT pour un chapitre existant, comme `photo_course_prompt`.
- `prompts::lecture_part_prompt(part: usize, total: usize, title: &str) -> String` : réécrit cette partie de transcription orale en cours Markdown, corrige les mots mal transcrits (surtout les termes médicaux), sans rien ajouter qui n'ait été dit, sans répéter le titre principal dans les parties suivantes, et marque `[inaudible]` quand c'est nécessaire.
- Commande `lecture_to_course(app, state, id: String, transcript: String, chapters: Vec<String>) -> Value` qui renvoie `{chapter, title, markdown}`.
  - Elle enregistre d'abord `transcript` dans `recordings`.
  - Elle découpe avec `split_words(…, 6000)`.
  - Elle émet `claudio:course-progress { id, part, total }`.
  - Elle choisit le fournisseur comme `photos_to_course` : Claude d'abord, Gemini en secours, avec `collect`.
  - Elle concatène les parties avec `\n\n`.
- Après le succès côté front (PDF créé), le front appelle `recording_delete(id)`.

- [ ] **Étape 1 : test** `outline_prompt_lists_chapters` : la consigne contient chaque nom de chapitre et `"chapter"`.
- [ ] **Étapes 2 à 4 :** échec, implémentation, PASS. **Étape 5 :** commit.

### Tâche 5 : capture audio et file d'envoi (front)

**Fichiers :** créer `src/lib/recorder.ts`. Modifier `src/lib/api.ts` pour y mettre les commandes des tâches 2 à 4, typées.

**Interfaces produites :**
- `startRecorder(opts: { onChunk: (pcmB64: string, ms: number) => void; onLevel: (rms: number) => void }): Promise<Recorder>`.
  - `Recorder` expose `pause()`, `resume()`, `stop(): Promise<void>` (envoie le dernier bloc partiel) et `paused: boolean`.
  - La capture passe par `getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true } })`, un `AudioContext`, puis un `AudioWorklet`. Si le worklet n'existe pas, `ScriptProcessorNode` sert de repli.
  - Le son est rééchantillonné en 16 kHz par moyenne linéaire, converti en Int16, puis découpé en blocs de 20 s.
  - Si le micro est refusé, l'erreur levée porte le message : « Accès au micro refusé : autorise-le dans les réglages de l'appareil pour Claudio. »
- `createUploadQueue(id: string): UploadQueue`, avec :
  - `push(seq, pcm)` : écrit le bloc dans IndexedDB (base `claudio-rec`, magasin `chunks`, clé `[id, seq]`), puis tente l'envoi ;
  - `pending: number` ;
  - `onText(cb)` ;
  - `flush(): Promise<void>`.
  - Les envois sont séquentiels et dans l'ordre. En cas d'erreur, nouvel essai toutes les 3 s.
  - Un bloc est supprimé d'IndexedDB après le succès de `recording_chunk`.
  - Au démarrage, la file reprend les blocs restants pour cet `id`.

- [ ] **Étape 1 :** pas de framework de test front dans le projet. Ajouter à la place une auto-vérification `if (import.meta.env.DEV)` dans `recorder.ts` : `downsample(new Float32Array(48000).fill(0.5), 48000, 16000).length === 16000`, et `floatToInt16([1, -1, 0])` donne `[32767, -32768, 0]`.
- [ ] **Étape 2 :** implémenter `downsample` et `floatToInt16` (exportées), puis `startRecorder` et `createUploadQueue`.
- [ ] **Étape 3 :** `npm run build` passe (tsc). **Étape 4 :** commit.

### Tâche 6 : interface de l'enregistreur dans la Bibliothèque

**Fichiers :**
- Créer : `src/components/RecorderPanel.tsx`
- Modifier : `src/components/LibraryView.tsx`, `src/components/SettingsModal.tsx`

**Interfaces consommées :** les tâches 4 et 5, et le flux `PhotoFlow` existant.

**Comportement :**
- Un bouton « Enregistrer le cours » (icône `Mic`) à côté de « Photos de cours », avec le même style.
- `RecorderPanel` affiche les états suivants :
  - modèle absent : bouton « Télécharger le moteur de dictée (≈ 470 Mo) » et progression ;
  - erreur de téléchargement : « Réessayer » ;
  - micro refusé : le message de la tâche 5 ;
  - enregistrement : chrono, barre de niveau, Pause / Reprendre, Terminer, texte qui s'ajoute avec défilement automatique, `aria-live="polite"` ;
  - « N blocs en attente d'envoi » quand `pending > 0` ;
  - « transcription en retard » quand `behind > 1` ;
  - avertissement si `wakeLock` est indisponible ;
  - fin : attente de la file avec une progression, puis le texte brut dans un `textarea` modifiable, et les boutons « Créer le cours » et « Annuler ».
- « Créer le cours » appelle `lecture_to_course` avec la progression « partie x/y ». Le résultat ouvre le panneau de confirmation existant (`PhotoFlow` à l'étape `confirm`) avec `{chapter, title, markdown}`.
  - En cas d'erreur, on revient au texte, qui est conservé (déjà enregistré dans la base).
- Après un enregistrement PDF réussi, appeler `recording_delete(id)`. Pour ça, ajouter `recordingId?: string` à l'étape `confirm` de `PhotoFlow`.
- Si `recording_list` renvoie des enregistrements inachevés, afficher en tête de la Bibliothèque la ligne « Reprendre la transcription du … », qui ouvre le texte avec « Créer le cours ».
- Réglages, onglet Modèles : un sélecteur « Moteur de dictée : Précis (small) / Rapide (base) » qui écrit `transcribe_model`.

- [ ] **Étape 1 :** implémenter.
- [ ] **Étape 2 :** `npm run build` passe.
- [ ] **Étape 3 :** relecture avec web-design-guidelines (focus visible, libellés, contraste, zones tactiles ≥ 40 px sur téléphone), et corrections.
- [ ] **Étape 4 :** commit.

### Tâche 7 : micro sur Android et iPhone

**Fichiers :** modifier `.github/workflows/mobile.yml` et `mobile/src-tauri/Info.ios.plist`.

- [ ] **Étape 1 :** iOS. Ajouter `NSMicrophoneUsageDescription` = « Claudio enregistre le cours de ton professeur pour le transcrire. »
- [ ] **Étape 2 :** Android, dans `mobile.yml`, après le patch cleartext du manifeste. Ajouter `<uses-permission android:name="android.permission.RECORD_AUDIO"/>` et `MODIFY_AUDIO_SETTINGS`, puis vérifier leur présence avec `grep -q`.
- [ ] **Étape 3 :** vérifier dans le projet généré (`gen/android`, journal de la CI) que la WebView accorde `RESOURCE_AUDIO_CAPTURE`, c'est-à-dire que wry gère `onPermissionRequest` et demande la permission à l'exécution.
  - Sinon, faire patcher `MainActivity.kt` par `mobile.yml` : demander `RECORD_AUDIO` avec `ActivityCompat.requestPermissions` au `onCreate`.
- [ ] **Étape 4 :** lancer `mobile.yml` sur la branche. APK et IPA doivent être en succès.
- [ ] **Étape 5 :** commit.

### Tâche 8 : vérification de bout en bout

- [ ] **Étape 1 :** `cargo test` (sur le PC de l'utilisateur ou en CI) et `npm run build` passent.
- [ ] **Étape 2 :** sur le PC, enregistrer 2 minutes. Le texte apparaît par blocs, puis « Créer le cours » produit un PDF rangé dans le chapitre confirmé.
- [ ] **Étape 3 :** sur le téléphone, la même chose. Couper le Wi-Fi 1 minute en plein enregistrement : les blocs en attente repartent et le texte est complet, sans doublon.
- [ ] **Étape 4 :** noter le temps de transcription par bloc sur le PC sans carte graphique, et vérifier que le repli vers `base` se déclenche si nécessaire.
