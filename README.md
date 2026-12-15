<p align="center">
  <img src="app-icon.png" width="120" alt="Logo de Claudio" />
</p>

<h1 align="center">Claudio</h1>

<p align="center">
  <b>Studio de révision double IA pour étudiants.</b><br/>
  Claude et Gemini répondent en parallèle, un juge fusionne le meilleur des deux et signale leurs désaccords.<br/>
  Tes cours en PDF, des fiches, des flashcards, des QCM et des exercices corrigés. Sur PC, iPhone et Android.
</p>

<p align="center">
  <a href="../../releases/latest">Télécharger</a> ·
  <a href="#fonctionnalités">Fonctionnalités</a> ·
  <a href="#téléphone">Téléphone</a> ·
  <a href="#compiler-depuis-les-sources">Compiler</a>
</p>

> **Projet indépendant et open source (licence MIT), non affilié à Anthropic ni à Google.**
> « Claude » est une marque d'Anthropic et « Gemini » une marque de Google. Claudio se contente de piloter leurs outils officiels avec **ton propre compte**.
>
> **Outil d'aide à la révision.** Les IA peuvent se tromper : Claudio ne remplace ni ton cours ni un avis médical. Vérifie toujours les informations importantes, en particulier les posologies, les seuils et les conduites à tenir.

---

## Fonctionnalités

**Double IA, zéro clé API obligatoire**
- Utilise tes **abonnements** : Claude (Pro/Max) via Claude Code, Gemini (compte Google) via Antigravity CLI. Les clés API sont aussi possibles.
- **Fusion :** réponse fusionnée, points uniques de chaque IA et divergences, avec un bloc d'alerte si les deux IA se contredisent.
- **Économie de tokens :** compression des logs et du code collés, stockage hors contexte (SQLite FTS5), cache de prompt, `/compact`, compteur de coût en direct.

**Studio de révision**
- **Bibliothèque de PDF** avec recherche plein texte et citations [p. X] cliquables.
- **Surlignage IA :** définitions, formules, pièges d'examen. Chaque passage est vérifié mot pour mot dans le PDF avant d'être enregistré.
- **Fiches** générées depuis le cours (synthèse, cours complet, pièges), exportables en Markdown ou en vrai PDF.
- **Flashcards FSRS** (répétition espacée), export Anki.
- **QCM style partiel :** mode examen sans correction pendant l'épreuve, puis corrigé complet (réponse attendue, chaque erreur expliquée, page du cours, « à retenir »).
- **Exercices interactifs :** difficulté progressive jusqu'au niveau examen, réponses en texte ou en **photo de ta copie**, correction notée sur 20, bilan et plan de révision.
- **Pièces jointes :** PDF, Word (.docx), images, texte et Markdown.
- **Aperçus HTML/SVG** (schémas interactifs générés par l'IA) dans un panneau isolé.

**Organisation**
- **Planning IA :** saisis tes examens. L'IA construit ton emploi du temps de révision à partir de leurs dates, de leur importance et de ta progression réelle (cartes à revoir, scores aux QCM et aux exercices).
- **Pomodoro intégré :** il continue quand tu changes de vue, se lance depuis une séance du planning et garde un historique avec ta série de jours.
- **Notifications :** fin de Pomodoro, séance qui commence, examen à J-7, J-3 et J-1.

**Partout**
- Application Windows avec installateur animé et **mises à jour automatiques**.
- **iPhone et Android** sur le même Wi-Fi : le PC reste le moteur IA, le téléphone affiche tout en direct.

---

## Installation (Windows)

1. Télécharge `ClaudioSetup.exe` depuis la [dernière version](../../releases/latest).
2. Lance-le. Il installe Claudio dans ton profil (sans droits administrateur), puis Claude Code et Antigravity CLI depuis les sites officiels de leurs éditeurs.
   - Windows peut afficher « Windows a protégé votre ordinateur » : l'application n'est pas encore signée. Clique sur **Informations complémentaires → Exécuter quand même**.
3. Au premier lancement, connecte ton compte Claude et ton compte Google : une console s'ouvre, tu te connectes une fois, c'est terminé.

Configuration requise : Windows 10 ou 11 en 64 bits, connexion Internet, et un compte Claude et/ou Google. Chacun s'utilise selon ses propres conditions d'utilisation.

---

## Téléphone

Le téléphone et le PC doivent être sur le **même Wi-Fi**, avec Claudio ouvert sur le PC.

1. Sur le PC : **Paramètres → Téléphone → Accès depuis le téléphone**. Un QR code s'affiche. Si Windows demande l'autorisation du pare-feu, coche **Réseaux privés**.
2. Sur le téléphone, au choix :
   - **Sans installation :** scanne le QR code avec l'appareil photo, puis « Sur l'écran d'accueil » (iPhone) ou « Ajouter à l'écran d'accueil » (Android) ;
   - **App Android :** installe `Claudio.apk` depuis la [dernière version](../../releases/latest), puis « Scanner le QR code » ;
   - **App iPhone :** installe `Claudio-iOS-non-signe.ipa` avec [Sideloadly](https://sideloadly.io) et ton identifiant Apple. Avec un identifiant gratuit, il faut réinstaller l'app tous les 7 jours.

Le QR code contient un **jeton secret** : ne le partage pas. En cas de doute, clique sur **Nouveau jeton**.
Pour un accès hors de chez toi, utilise un réseau privé chiffré comme [Tailscale](https://tailscale.com), **jamais** une redirection de port sur ta box (voir [SECURITY.md](SECURITY.md)).

---

## Confidentialité

- **Aucun serveur Claudio, aucune collecte.** Tes cours, fiches, conversations et statistiques restent sur ton PC, dans `%APPDATA%\com.claudio.desktop`.
- Tes questions partent uniquement chez les IA que tu as connectées (Anthropic, Google), selon leurs conditions.
- Les clés API éventuelles sont stockées dans le Gestionnaire d'identification Windows.

---

## Compiler depuis les sources

Prérequis : [Node.js 20+](https://nodejs.org), [Rust](https://rustup.rs) (stable), Windows 10/11.

```powershell
git clone https://github.com/<ton-compte>/claudio.git
cd claudio
npm install
npm run tauri dev           # développement
.\build-installer.ps1       # ClaudioSetup.exe à la racine du projet
```

**Apps mobiles :** onglet **Actions → Apps mobiles → Run workflow**. L'APK et l'IPA apparaissent dans « Artifacts » (voir `.github/workflows/mobile.yml`).

**Publier une version :** `git tag v0.2.0` puis `git push origin v0.2.0`. Le workflow « Publier une version » compile Windows, Android et iPhone, puis crée un **brouillon** de Release à relire avant publication.

**Signature Android (recommandé pour les mises à jour)**
1. Crée une clé une fois :
   ```powershell
   keytool -genkeypair -v -keystore claudio.jks -alias claudio -keyalg RSA -keysize 2048 -validity 10000
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("claudio.jks")) | Set-Clipboard
   ```
2. Dans le dépôt GitHub, **Settings → Secrets and variables → Actions**, ajoute :
   - `ANDROID_KEYSTORE_BASE64` (contenu du presse-papiers) ;
   - `ANDROID_KEYSTORE_PASSWORD` ;
   - `ANDROID_KEY_ALIAS` (`claudio`).
3. Garde `claudio.jks` hors du dépôt. Il est déjà exclu par `.gitignore`.

**Mises à jour automatiques (signées)**
Claudio vérifie les Releases GitHub et propose la nouvelle version en un clic. Les paquets sont signés : sans la clé du projet, aucune mise à jour n'est acceptée. Pour l'activer sur ton dépôt :
1. Génère une paire de clés **une seule fois**, en choisissant un mot de passe :
   ```powershell
   npx tauri signer generate -w "$env:USERPROFILE\.tauri\claudio.key"
   ```
2. Dans **Settings → Secrets and variables → Actions**, ajoute :
   - `TAURI_SIGNING_PRIVATE_KEY` : le contenu du fichier `claudio.key` ;
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` : ton mot de passe ;
   - `TAURI_UPDATER_PUBKEY` : le contenu du fichier `claudio.key.pub`.
3. Sauvegarde `claudio.key` en lieu sûr. Si tu la perds, les versions déjà installées ne pourront plus se mettre à jour automatiquement.

Sans ces secrets, les versions se publient normalement, sans mise à jour automatique.

### Structure

| Dossier | Contenu |
|---|---|
| `src/` | Interface React + TypeScript + Tailwind (bureau et téléphone) |
| `src-tauri/` | Moteur Rust : orchestration des IA, SQLite/FTS5, FSRS, serveur Wi-Fi (axum) |
| `installer/` | Installateur graphique animé (`ClaudioSetup.exe`) |
| `mobile/` | Coquille Tauri pour iOS et Android (mode distant) |
| `.github/workflows/` | Compilation mobile et publication des versions |

---

## Contribuer

Les issues et pull requests sont bienvenues. Pour une faille de sécurité, utilise le signalement privé décrit dans [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE). Tu peux utiliser, modifier et redistribuer Claudio librement, en conservant la mention de licence.
