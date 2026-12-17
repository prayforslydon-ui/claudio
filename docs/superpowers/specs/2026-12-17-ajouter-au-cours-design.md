# Ajouter au cours : enrichir un cours depuis la discussion à côté du PDF

## Intention

L'élève crée un cours avec « Photos de cours » (ou l'enregistreur). Il ouvre ensuite ce PDF, avec la discussion IA à côté.
Le cours doit pouvoir grandir au fil du temps, à partir de cette discussion :

- l'élève y ajoute d'autres photos, du texte ou d'autres documents, que Claudio range au bon endroit du cours ;
- il demande à l'IA ce qui manque, et garde dans le cours ce qui l'intéresse.

But : un seul cours vivant par chapitre, au lieu de fiches éparpillées.

## Ce que voit l'élève

1. **Bouton « Ajouter au cours » sous chaque réponse de l'IA**, dans la discussion d'un cours créé par Claudio.
   Il prend le texte de l'onglet affiché (Fusion, Claude ou Gemini).
2. **Bouton « Ajouter au cours » dans la zone de saisie**, à côté d'Envoyer, dans la discussion d'un cours.
   - Il prend le texte tapé et les pièces jointes (photos, PDF, Word, texte).
   - Il les envoie au cours, pas à la discussion : aucun message n'est ajouté au fil.
3. **Suggestion « Que manque-t-il à ce cours ? »** au-dessus de la zone de saisie.
   C'est une question ordinaire, posée dans la discussion. La réponse liste les notions, exemples ou exercices absents du cours,
   et porte ensuite le bouton « Ajouter au cours ».
4. **Après un clic, une fenêtre « Changements proposés »** s'ouvre :
   - les sections touchées, avec un peu de contexte ;
   - les ajouts en vert ;
   - un passage remplacé apparaît en « avant / après » ;
   - deux boutons : **Appliquer** et **Annuler**.
5. **Appliquer** remplace le PDF : même document dans la Bibliothèque, même discussion.
   - Le lecteur se recharge à la page du premier changement.
   - Un message « Cours mis à jour (version N) » s'affiche, avec **Annuler**.
6. **Menu « Versions »** dans la barre du lecteur, pour les cours Claudio seulement.
   - La liste montre la date et une étiquette, par exemple « 2 photos ajoutées » ou « Réponse de l'IA : exemple chiffré… ».
   - « Revenir à cette version » est proposé sur chaque ligne.

## Règles

- **Jamais de perte silencieuse.** L'IA ne peut qu'**insérer** des blocs, ou **remplacer** un bloc précis.
  - Un remplacement n'est permis que pour compléter un passage « [illisible] » ou « [inaudible] », ou pour corriger le cours d'après les documents de l'élève.
  - Il est toujours montré en « avant / après ».
- **Ce qui vient de l'IA est marqué.** Le contenu tiré d'une réponse de l'IA va dans un bloc `:::ajout`.
  Il s'affiche en encadré « AJOUT IA », dans le PDF comme dans l'app.
- **Ce qui vient de l'élève fait partie du cours.** Ses photos, ses textes et ses documents sont intégrés comme du texte de cours normal.
  - Ils sont réécrits au propre, avec l'orthographe corrigée.
  - Aucune notion n'est ajoutée.
  - Un passage illisible est marqué « [illisible] ».
  - C'est la même règle que « Photos de cours ».
- **Rangement automatique.** L'IA choisit la section où placer chaque élément.
  Si aucune ne convient, elle crée une section `##` à l'endroit logique, à la fin par défaut.
- **Un clic donne une version.** On peut toujours revenir en arrière.
  Revenir à une version crée une nouvelle version, et l'historique n'est jamais effacé.
- **Surlignages.** Ceux de l'ancienne version restent sur leur numéro de page et peuvent se décaler. C'est accepté.
  Les cartes et les QCM ne sont pas touchés.
- **Téléphone.** Tout marche depuis le téléphone appairé.
  - Les nouvelles commandes entrent dans la liste blanche de `lan.rs`.
  - Les octets du nouveau PDF passent par une route authentifiée dédiée, comme `/import-pdf`.
  - Aucun chemin de fichier n'est exposé.

## Portée

- **Documents concernés : les cours créés par Claudio.**
  - À partir de maintenant, « Photos de cours » et l'enregistreur enregistrent le texte du cours comme version 1.
  - **Anciens cours :** ce sont les PDF dont les métadonnées indiquent `creator: "Claudio"`.
    Au premier « Ajouter au cours », la version 1 est reconstruite depuis le texte indexé des pages.
    La mise en forme est alors approximative, et l'élève en est prévenu une fois.
- **Non-objectifs :**
  - modifier un PDF importé, par exemple celui d'un professeur ;
  - éditer le texte du cours à la main (possible plus tard) ;
  - laisser l'IA modifier le cours sans clic de l'élève (approche B, écartée).
- **Anti-objectifs : échec, même si ça « marche » :**
  - perdre une partie du cours de l'élève ;
  - un contenu inventé non marqué ;
  - un PDF remplacé qui casse la discussion, les citations [p. X] ou la recherche.

## Contraintes

- **Stack :**
  - Tauri v2, React 19, Rust, SQLite.
  - Le PDF est fabriqué côté interface par `buildNotePdf` (pdfmake, `src/lib/notePdf.ts`), qui gère déjà les blocs `:::`.
  - L'index plein texte est rempli par l'interface via `index_pdf`, qui vide puis réécrit `pdf_chunks`.
- **IA :**
  - Claude d'abord, Gemini en secours, comme `photos_to_course`.
  - L'IA est appelée côté Rust, et les clés restent dans le trousseau.
- **Pièces jointes :** les photos jointes au chat ne sont pas stockées en base. Elles ne sont disponibles qu'au moment de l'envoi.
  C'est pourquoi les photos passent par le bouton de la zone de saisie, et pas par un bouton sous un ancien message.

## Approches

- **A. Bouton « Ajouter au cours » (choisie par l'élève).**
  Un clic explicite, puis un aperçu des changements, puis une validation. C'est fiable avec deux IA et la fusion, et l'élève garde la main.
- **B. L'IA modifie le cours d'elle-même** quand on lui écrit « ajoute ça au cours ».
  C'est plus naturel, mais il faut changer le format des réponses de la discussion. Avec deux IA et une fusion, c'est moins fiable :
  mauvaise compréhension de ce qu'il faut ajouter, format cassé. Écartée.

## Comment (choix de conception)

- **Stockage (mon choix) :** une table `course_versions (pdf_id, n, markdown, label, created_at)`. La dernière version est le cours actuel.
- **Modifications par opérations, pas par réécriture (mon choix).**
  - L'IA reçoit le cours découpé en blocs numérotés : titres, paragraphes, listes, tableaux, blocs `:::` et blocs de code entiers.
  - Elle reçoit aussi le nouveau contenu (texte et images) et sa provenance (`eleve` ou `ia`).
  - Elle répond en JSON par une liste d'opérations `insert_after(bloc, markdown)` et `replace(bloc, markdown)`.
  - Les opérations sont appliquées localement.
  - Pourquoi : réécrire un long cours en entier risque une troncature ou une perte silencieuse, et coûte cher en sortie.
    Avec des opérations, le reste du cours est intact par construction, et l'aperçu est exact.
- **Aperçu :** il est calculé côté interface à partir des opérations. Seuls les blocs touchés sont affichés, avec leurs voisins.
- **Appliquer :**
  1. L'interface construit le PDF avec `buildNotePdf`, qui reçoit un style « AJOUT IA ».
  2. Rust `course_apply(pdf_id, base_n, markdown, label, octets)` écrit le fichier au même chemin, met à jour la taille et ajoute la version.
     Si `base_n` n'est plus la dernière version, il refuse.
  3. L'interface réextrait le texte des pages, appelle `index_pdf` et recharge le lecteur.
- **Revenir à une version :** `course_restore(pdf_id, n)` crée une version N+1 qui copie N, puis le PDF est reconstruit de la même façon.
- **« Que manque-t-il ? » :** une question préremplie au texte fixe, envoyée dans la discussion normale.

## Laissé au builder

- La forme exacte de l'aperçu.
- Le libellé et la position des boutons.
- La rédaction des prompts.
- Le format de numérotation des blocs.
- Le texte de l'avertissement pour les anciens cours.
