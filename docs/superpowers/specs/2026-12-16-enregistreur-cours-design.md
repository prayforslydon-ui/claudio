# Enregistreur de cours : dictée locale puis cours rédigé par l'IA

## Intention

L'étudiant enregistre le cours oral du professeur dans Claudio, sur PC ou téléphone, sans prendre de notes.
Le texte s'affiche pendant le cours. Il est produit par un moteur de dictée local, pas par une IA de chat.
À la fin, ce texte brut est envoyé à l'IA d'abonnement. Elle corrige les erreurs de transcription (termes médicaux mal compris)
et construit un cours complet et structuré. Ce cours est ensuite rangé dans la Bibliothèque comme un cours en photos.

## Objectifs

- Enregistrer un cours entier, jusqu'à 2 h, depuis le PC ou le téléphone appairé.
- Afficher la transcription au fil du cours, par blocs d'environ 20 à 30 s.
- À la fin, après relecture du texte brut, « Créer le cours » lance l'IA.
  - Elle corrige et structure le texte, puis propose un chapitre.
  - L'utilisateur confirme le chapitre et le titre.
  - Le PDF est créé et rangé dans le chapitre, qui est créé au besoin.
- Fonctionner avec les abonnements seuls, sans clé API, et hors ligne pour la dictée.

## Non-objectifs

- Identifier les intervenants, ou synchroniser l'audio avec le texte.
- Conserver l'audio.
- Transcrire un fichier audio importé. C'est envisageable plus tard, mais hors périmètre.
- Utiliser la dictée du système (Web Speech API) : elle est absente des WebView Android et Windows.

## Anti-objectifs : échec, même si ça « marche »

- Perdre un enregistrement parce que le Wi-Fi a coupé ou que l'IA a planté.
- Envoyer l'audio à un service en ligne.
- Bloquer l'interface du PC pendant la transcription.

## Contraintes

- **Stack existante :**
  - Tauri v2 + React + Rust. Le téléphone est un client distant du PC : RPC HTTP `/api/rpc/{cmd}` avec liste blanche dans `src-tauri/src/lan.rs`.
  - Les événements passent en WebSocket (`claudio:*`).
- **Moteur de dictée :** Whisper (whisper.cpp) via la crate `whisper-rs`, exécuté sur le PC uniquement.
  - Modèle `ggml-small.bin`, multilingue, ~470 Mo.
  - Il est téléchargé au premier usage dans `app_data_dir/models/`, depuis le dépôt Hugging Face `ggerganov/whisper.cpp`, avec `reqwest` (déjà présent).
  - Le téléchargement affiche une progression et reprend proprement s'il échoue.
  - La langue est forcée sur `fr`.
- **Compilation Windows :** la CI de release tourne sur `windows-latest`, qui doit pouvoir compiler whisper.cpp (cmake, et clang pour bindgen).
  - Le builder vérifie et ajuste `release.yml` si nécessaire.
  - L'app mobile ne compile pas Whisper : elle n'envoie que le son.
- **Capture du son :** côté front, Web Audio API (`getUserMedia` + `AudioContext`).
  - Le son est rééchantillonné en mono 16 kHz, en PCM 16 bits.
  - On n'utilise PAS MediaRecorder, pour ne pas avoir à décoder webm/opus/mp4 en Rust.
  - Le son est découpé en blocs d'environ 20 s, chacun envoyé avec un numéro de séquence.
- **Permissions micro :**
  - Android : `RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS`, ajoutés au manifeste dans `mobile.yml` (même méthode que le cleartext). Il faut aussi vérifier que la WebView accorde la capture audio.
  - iOS : `NSMicrophoneUsageDescription` dans `mobile/src-tauri/Info.ios.plist`.
  - Windows (WebView2) : la demande de permission standard.
- **IA de fin :** même mécanique que `photos_to_course` (`src-tauri/src/study.rs`).
  - Claude d'abord, Gemini en secours, consigne JSON `{chapter, title, markdown}` et `collect`.
  - Seule l'entrée change : du texte au lieu d'images.
  - Une transcription longue (2 h, environ 20 000 mots) tient dans le contexte de Claude. Le builder vérifie `max_tokens` côté sortie.

## Approches envisagées

1. **Whisper local sur le PC.** Choisie par l'utilisateur.
   - Pour : gratuit, privé, hors ligne, compatible avec les abonnements.
   - Contre : un modèle de 470 Mo, une charge processeur, une compilation C++.
2. **Gemini par clé API (audio).** Rapide et précis, mais il faut une clé et l'audio part chez Google. Écartée.
3. **Dictée du système (Web Speech).** Indisponible dans les WebView Android et Windows. Écartée.

## Fonctionnement

### Côté PC (Rust)

- **Nouveau module `transcribe.rs`.**
  - Le modèle Whisper est chargé une fois et partagé.
  - L'inférence tourne dans `spawn_blocking`, avec un bloc à la fois par session : une file par session, et les blocs sont traités dans l'ordre de leur séquence.
- **Table `recordings` :** `id`, `created_at`, `title` facultatif, `transcript` (texte brut accumulé), `status` (`recording` | `done`), `last_seq`.
  - Les blocs déjà reçus, identifiés par leur `seq`, sont ignorés. Ça rend les renvois idempotents.
- **Commandes Tauri**, toutes ajoutées à la liste blanche LAN :
  - `transcribe_model_status` / `transcribe_model_download`, avec une progression émise en événement ;
  - `recording_start` → `id` ;
  - `recording_chunk(id, seq, pcm_base64)` → texte du bloc. Le texte est aussi émis en événement `claudio:transcript` pour l'affichage en direct ;
  - `recording_finish(id)` ;
  - `recording_get(id)` / `recording_list` / `recording_delete`, pour reprendre un enregistrement inachevé ;
  - `lecture_to_course(transcript, chapters)` → `{chapter, title, markdown}`.
- **Continuité entre blocs :** le texte du bloc précédent sert d'invite initiale à Whisper.
  - Le découpage à environ 20 s peut couper un mot. C'est accepté : la correction de l'IA rattrape.
  - Le builder peut ajouter un léger recouvrement s'il le juge utile.

### Côté front

- **Bibliothèque :** un bouton « 🎙 Enregistrer le cours » à côté de « Photos de cours ».
- **Au premier usage**, si le modèle est absent, « Télécharger le moteur de dictée (470 Mo) » propose une progression et la possibilité d'annuler.
- **Écran d'enregistrement** (panneau dans la Bibliothèque, ou plein écran sur téléphone) :
  - un chrono, un indicateur de niveau du micro, Pause / Reprendre et Terminer ;
  - le texte qui s'ajoute au fil des blocs, avec défilement automatique ;
  - un état « blocs en attente d'envoi » si le PC est injoignable.
- **Fiabilité de l'envoi :**
  - Côté téléphone, les blocs non acquittés sont gardés en mémoire et renvoyés dans l'ordre jusqu'à succès.
  - Ils sont aussi mis en `localStorage`, ou dans IndexedDB si c'est trop gros, pour survivre à un rechargement.
  - `seq` garantit l'idempotence.
- **Terminer :**
  - La transcription brute s'affiche et reste modifiable.
  - « Créer le cours » réutilise le flux de confirmation des photos de cours dans `LibraryView.tsx` : chapitre proposé, modifiable, puis titre, puis `buildNotePdf` + `importPdfBytes`.
  - Si l'IA échoue, on revient au texte brut, qui est conservé, avec « Réessayer ».
- **Écran en veille :** garder l'écran allumé pendant l'enregistrement avec `navigator.wakeLock` si disponible. Sinon, afficher un avertissement : sur téléphone, la capture peut s'arrêter si l'écran se verrouille.
- **États à couvrir :**
  - modèle absent, téléchargement, erreur de téléchargement ;
  - micro refusé ;
  - enregistrement, pause ;
  - PC injoignable (blocs en attente) ;
  - transcription en retard ;
  - fin, IA en cours, erreur IA, succès (le PDF s'ouvre).

## Décisions de l'utilisateur

- La dictée n'est pas faite par une IA de chat. Seuls la correction et la construction du cours passent par l'IA.
- Le chapitre proposé par l'IA est toujours confirmé par l'utilisateur. Un nouveau chapitre va dans le dossier ouvert, sinon à la racine.
- Seul le PDF final est gardé dans la Bibliothèque.

## Choix de l'assistant (après relecture)

- **Reprise :** « reprendre » veut dire récupérer le texte déjà transcrit pour « Créer le cours ». Un enregistrement
  interrompu (appli fermée, PC redémarré) ne relance pas la capture : on en démarre un nouveau.
- **Démarrage hors connexion :** l'identifiant d'enregistrement est généré par le client (UUID). `recording_start(id)`
  est idempotent. On peut donc démarrer même si le PC est injoignable, et les blocs partent dès qu'il revient.
  Si le PC est injoignable au démarrage, un avertissement s'affiche mais n'empêche pas d'enregistrer.
- **Blocs côté téléphone :** le PC n'acquitte un bloc qu'APRÈS l'avoir transcrit et ajouté à `recordings`.
  Le téléphone supprime le bloc dès qu'il est acquitté.
  - Les blocs en attente vont dans IndexedDB, pas dans `localStorage`, à cause de leur taille.
  - Si le quota est atteint, l'utilisateur est averti.
  - Cet audio temporaire est le seul conservé, et seulement le temps de l'envoi.
- **Texte modifié :** les corrections de l'utilisateur sont enregistrées dans `recordings.transcript`
  (`recording_update`) avant l'appel à l'IA. « Réessayer » repart donc du texte corrigé.
- **Cours long :**
  - `lecture_to_course` découpe la transcription en parties d'environ 6 000 mots.
  - Un premier appel donne le chapitre et le titre. Chaque partie est ensuite réécrite en Markdown, l'une après l'autre.
  - Les parties sont concaténées en un seul PDF, et la progression « partie 2/4 » est affichée.
  - Ça évite un JSON tronqué par la limite de sortie.
- **Terminer pendant que la file tourne :** « Terminer » arrête le micro, puis attend la fin de la file avec une progression.
  Le texte brut n'est affiché pour relecture qu'une fois la file vide.

- **Matériel cible :** un PC sans carte graphique. Compilation pour le processeur seul (pas de CUDA ni de Vulkan).
- **Direct garanti :** Claudio mesure le temps de transcription des premiers blocs.
  - Si ce temps dépasse environ 80 % de la durée audio, il bascule automatiquement sur `ggml-base.bin` (~150 Mo, téléchargé à la demande) pour la suite de la session.
  - Le choix est mémorisé pour les sessions suivantes, et une option dans les Réglages permet de le forcer.
  - Un indicateur « en retard de N blocs » s'affiche si la file grossit malgré tout.

## Laissé au builder

- La taille exacte des blocs, le recouvrement éventuel, le seuil de silence.
- La structure interne du module Rust et du composant React. Pour le composant : un nouveau fichier `RecorderPanel.tsx` ou une intégration à `LibraryView`.
- La politique de nettoyage des enregistrements terminés : je propose de supprimer la transcription une fois le PDF créé.
- Les détails de reprise du téléchargement du modèle.
