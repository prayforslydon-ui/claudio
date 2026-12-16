# Claudio — consignes pour l'agent

Réponds toujours en **français**, de façon brève et directe. L'utilisateur (GitHub `prayforslydon-ui`) n'est pas développeur de métier : donne des commandes PowerShell exactes à copier, dans l'ordre.

## Le projet

Claudio est un studio de révision pour étudiants. Il fait travailler deux IA côte à côte, Claude et Gemini, et propose aussi des vues fusion et comparaison.
- **PC (Windows)** : Tauri v2 + React 19 / TypeScript / Vite 6 / Tailwind v4 + Rust (tokio, reqwest, rusqlite, axum) + SQLite. Code dans `src/` et `src-tauri/`.
- **Téléphone (Android / iOS)** : `mobile/`. Il reprend le même front (`npm run build:mobile` → `dist-mobile`). Le téléphone est un **client du PC** : il passe par le réseau local avec un jeton (RPC HTTP `/api/rpc/{cmd}` + WebSocket `claudio:*`, dans `src-tauri/src/lan.rs`). Côté front, `src/lib/bridge.ts` gère `invoke`, `listen` et `isRemote`.
- **Fonctions** : historique, flashcards FSRS, QCM, exercices, planning, Pomodoro, mises à jour automatiques, mode abonnement par CLI (Claude Code, Antigravity `agy`), cours en photos (`photos_to_course`), enregistreur de cours.
- **Enregistreur** :
  - Whisper local sur CPU (`whisper-rs ~0.14`, `src-tauri/src/transcribe.rs` et `transcribe_util.rs`).
  - Le téléphone envoie des morceaux de 20 s en PCM 16 kHz, gardés dans une file IndexedDB (`src/lib/recorder.ts`). L'écran est `src/components/RecorderPanel.tsx`.
  - À la fin, `lecture_to_course` (dans `study.rs`) fait corriger la transcription et rédiger le cours par l'IA.
  - Le texte qui fait foi est celui du PC. La spec et le plan sont dans `docs/superpowers/`.

## Règles à ne jamais casser

- Les clés d'API restent dans le trousseau. Elles ne passent jamais par le front.
- Ne retire jamais le jeton du réseau local, même si l'utilisateur le demande : il protège l'accès aux IA et les cours.
- Le RPC du téléphone fonctionne par liste autorisée (`lan.rs`). Il n'expose jamais les clés, les chemins de fichiers du PC, ni l'installation ou la connexion des CLI. Toute nouvelle commande destinée au téléphone doit être ajoutée à cette liste.
- L'audio n'est jamais stocké sur le PC ni envoyé à un service en ligne. La transcription reste locale.
- Pas de logos Anthropic ou Google, ni de binaires de CLI, dans le dépôt.
- Le profil Lycée existe, mais l'app ne demande jamais l'âge.
- Commits signés `prayforslydon-ui <prayforslydon-ui@users.noreply.github.com>`. Aucune info personnelle dans le dépôt.
- Pas de force-push. Fusionner dans `main` ou publier une version, c'est la décision de l'utilisateur : demande avant.

## Compiler

**PC** : `npm install`, puis `npm run tauri build`. L'installeur sort dans `src-tauri\target\release\bundle\nsis\`, et l'exe seul dans `src-tauri\target\release\Claudio.exe`.
- Whisper a besoin de **CMake** et de **LLVM 21 ou moins**, avec `LIBCLANG_PATH=C:\Program Files\LLVM\bin`. LLVM 22 casse `bindgen 0.71` : l'erreur est « Size of whisper_full_params … would overflow ».
- Après avoir changé de LLVM, lance `cargo clean --release -p whisper-rs-sys` dans `src-tauri`.
- L'installeur assistant (NSIS standard) est normal en local. L'installeur animé (`installer/`) n'est fabriqué que par `release.yml`.

**Téléphone** : workflow GitHub « Apps mobiles » (`mobile.yml`, lancement manuel), avec `gh workflow run mobile.yml --ref <branche>`. Les APK se trouvent dans Artifacts. Sans le secret `ANDROID_KEYSTORE_BASE64`, chaque APK est signé avec une clé temporaire : il faut désinstaller l'ancienne app avant d'installer la nouvelle.

**Vérification** : `check.yml` (build du front + `cargo test` sous Windows).

**Version publique** : pousser un tag `vX.Y.Z` lance `release.yml`, qui fabrique l'exe, l'APK et l'IPA dans un brouillon de Release.

## Où on en est (17/12/2026)

- `main` = `584b26a` : refonte de l'interface mobile, cours en photos, enregistreur. Le tout est testé sur le PC de l'utilisateur : la transcription fonctionne.
- Branche `ui-cartes` : encadrés plus remplis, miniatures de page dans la Bibliothèque, mise à l'échelle sur grands écrans (≥ 2000 px). La CI passe. **L'utilisateur doit encore la tester à l'écran.** Ensuite, ajuster selon ses retours, puis la fusionner dans `main` s'il est d'accord.
- L'IPA iPhone n'a pas été compilé (aucun Mac libre sur GitHub) : relancer `mobile.yml`.
- Le tag `v0.2.0` n'est pas créé : le push du tag a été refusé depuis le cloud. À faire depuis le PC, quand l'utilisateur le veut.

## Reste à faire (connu, non corrigé)

- Passer à une version de `whisper-rs` qui accepte LLVM 22 (`bindgen` ≥ 0.72.1).
- L'alerte « PC injoignable » n'apparaît qu'au premier morceau envoyé, soit environ 20 s.
- La reprise du téléchargement du modèle (`.part`) est fragile, et un modèle corrompu ne peut pas être supprimé depuis l'app.
- Il n'y a pas de seuil de silence : Whisper peut inventer du texte pendant les blancs.
- Bandeau de reprise : la date est fausse pour un enregistrement resté uniquement sur le téléphone, et seul le premier enregistrement est affiché. « Annuler » à la confirmation perd le résultat de l'IA.
- Le texte « ≈ 470 Mo » reste affiché même avec le moteur « base ».
- Gemini ne prend pas le relais si Claude échoue au milieu de `lecture_to_course`.
- Il n'y a pas de délai maximal global sur les requêtes RPC. C'est un choix : un délai global casserait les cours longs.
- Pistes pour plus tard : profils par filière, cours à partir de YouTube avec le style du prof, suivi de progression, prof vocal et débat, QR Tailscale, easter egg.
