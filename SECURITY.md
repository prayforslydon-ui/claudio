# Sécurité

## Signaler une faille
N'ouvre pas d'issue publique pour une faille de sécurité. Utilise l'onglet **Security → Report a vulnerability** du dépôt GitHub (signalement privé). Décris le problème, comment le reproduire et son impact.

## Ce que Claudio protège
- **Clés API :** stockées dans le coffre-fort du système (Gestionnaire d'identification Windows), jamais dans un fichier ni dans l'interface.
- **Données** (cours, fiches, conversations, révisions) : uniquement sur ton PC, dans `%APPDATA%\com.claudio.desktop`. Claudio n'a aucun serveur et ne collecte rien.
- **Serveur téléphone :** désactivé par défaut. Une fois activé, il écoute sur le réseau local et chaque requête exige un jeton d'appairage aléatoire de 192 bits (QR code). Depuis le téléphone, les opérations sensibles restent impossibles : clés API, chemins de fichiers du PC, installation de logiciels.

## Limites connues
- La liaison PC ↔ téléphone se fait en **HTTP non chiffré** sur le Wi-Fi local. Ne l'expose pas sur Internet (pas de redirection de port sur ta box). Pour un accès à distance, utilise un réseau privé chiffré comme Tailscale.
- Les pages HTML générées par l'IA s'affichent dans un cadre isolé (`sandbox` sans `allow-same-origin`), sans accès à Claudio.
- Les CLI Claude Code et Antigravity sont lancées sans outils (Claude Code) ou avec consigne de n'en utiliser aucun (Antigravity), dans un dossier vide.
