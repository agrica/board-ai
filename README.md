# Board AI

[![CI](https://github.com/agrica/board-ai/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/agrica/board-ai/actions/workflows/ci.yml?query=branch%3Amain) [![Dernière version](https://img.shields.io/github/v/release/agrica/board-ai?label=version)](https://github.com/agrica/board-ai/releases/latest) [![Node.js 24 ou plus](https://img.shields.io/badge/node-%3E%3D24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/) [![Dernier commit](https://img.shields.io/github/last-commit/agrica/board-ai/main?label=dernier%20commit)](https://github.com/agrica/board-ai/commits/main) [![Licence MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE) [![CVE](https://github.com/agrica/board-ai/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/agrica/board-ai/actions/workflows/security.yml?query=branch%3Amain) [![Dependabot](https://img.shields.io/badge/dependabot-actif-025E8C?logo=dependabot)](https://github.com/agrica/board-ai/network/updates) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/agrica/board-ai/badge)](https://scorecard.dev/viewer/?uri=github.com/agrica/board-ai)

Tableau d'affichage local que Claude (ou tout client MCP) remplit en direct : indicateurs, jauges, statuts, tableaux, graphiques, journaux, kanban, formules et figures. Les données restent sur la machine.

## Démarrer

Le plus rapide, sans cloner le dépôt ni rien configurer (Node.js 24 ou plus récent) :

```bash
npx -y https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz
```

Le board démarre sur http://127.0.0.1:3333 et s'ouvre dans le navigateur ; ses données vont dans `%LOCALAPPDATA%\board-ai` (Windows) ou `~/.local/share/board-ai`. Déclarez-le ensuite à Claude avec `claude mcp add --transport http board http://127.0.0.1:3333/api/mcp`. Les autres façons de lancer le paquet (GitHub Packages, version figée, options) sont dans [Avec npx](#avec-npx).

### Depuis le dépôt

Prérequis : pnpm et Node.js 24 ou plus récent (`engines` dans `package.json` ; la CI teste Node 24 sous Linux et Windows, et Node 26). Navigateurs : versions récentes uniquement, Chrome et Edge 123+, Firefox 128+ (ESR), Safari 17.4+ (`browserslist` dans `package.json`, que Next.js suit pour compiler l'interface ; les versions plus anciennes ne sont pas testées).

```bash
pnpm install
pnpm dev          # http://127.0.0.1:3333
```

Le dépôt déclare déjà le serveur dans `.mcp.json`. Ailleurs :

```bash
claude mcp add --transport http board http://127.0.0.1:3333/api/mcp
```

Puis demandez par exemple à Claude : « Affiche sur le board l'état de ce dépôt » ou « Explique-moi le théorème de Pythagore sur le board ».

Une [release](https://github.com/agrica/board-ai/releases) contient une version prête à lancer (`node start.mjs`), sans installation. Chaque archive porte une attestation de provenance : vérifiez qu'elle a bien été construite par la CI de ce dépôt avec

```bash
gh attestation verify board-ai-vX.Y.Z.zip -R agrica/board-ai
```

### Avec npx

Chaque release est publiée sur **GitHub Packages** sous le nom `@agrica/board-ai` (Node.js 24 ou plus récent). GitHub Packages demande un jeton même pour un paquet public : mettez une fois dans votre `~/.npmrc` utilisateur (jamais dans un fichier de projet) un jeton GitHub qui a le droit `read:packages` :

```
@agrica:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=VOTRE_JETON_GITHUB
```

```bash
npx -y @agrica/board-ai                 # démarre sur http://127.0.0.1:3333 et ouvre le navigateur
npx -y @agrica/board-ai@0.1.3          # une version précise
```

Sans jeton, la même archive est jointe à chaque release GitHub (`board-ai.tgz`) et npx la lance directement depuis son adresse :

```bash
npx https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz                        # démarre sur http://127.0.0.1:3333 et ouvre le navigateur
npx https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz --port 3400 --no-open
npx https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz data-dir               # affiche le dossier de données utilisé
npx https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz backup                 # toute autre commande est celle de board.mjs (help-cli les liste)
```

`latest/download` suit toujours la dernière release ; pour figer une version, remplacez-le par `download/vX.Y.Z` (`https://github.com/agrica/board-ai/releases/download/vX.Y.Z/board-ai.tgz`). Le fichier figure dans `SHA256SUMS.txt` et dans l'attestation de provenance de la release : vous pouvez le télécharger puis lancer `npx ./board-ai.tgz` après `gh attestation verify board-ai.tgz -R agrica/board-ai`. npx garde le paquet en cache : la commande `latest` reprend la nouvelle version quand l'URL renvoie un autre fichier, et `npx --yes` évite la question de confirmation.

Dans la suite, `npx board-ai` désigne l'une de ces commandes.

Le serveur écoute toujours sur 127.0.0.1. Les données ne vont pas dans le dossier du paquet (un cache que npm peut vider) mais dans un dossier stable par utilisateur : `%LOCALAPPDATA%\board-ai` sous Windows, `$XDG_DATA_HOME/board-ai` ou `~/.local/share/board-ai` ailleurs (ou `BOARD_HOME` si vous la définissez). On y trouve `boards/`, `history.sqlite`, `sources.json`, `mirror.json` et `workspaces.json`. Chaque variable `BOARD_DATA_DIR`, `BOARD_HISTORY_DB`, `BOARD_SOURCES`… que vous définissez garde la priorité.

**Migrer depuis `node start.mjs` ou `pnpm dev`.** Arrêtez le serveur, puis copiez le contenu de l'ancien dossier `data/` dans le dossier affiché par `npx board-ai data-dir` (`data/boards/*.json` dans `boards/`, `data/history.sqlite` et ses fichiers `-wal`/`-shm` s'ils existent, `data/sources.json`). Plus sûr : `node board.mjs backup --with-history` avec l'ancien serveur, puis `npx board-ai restore-backup <dossier> --with-sources` avec le nouveau (l'historique se remet à la main, comme l'indique la commande). Pour garder l'ancien dossier tel quel, lancez plutôt `BOARD_HOME=/chemin/vers/data npx board-ai` en renommant `data/boards` si besoin, ou définissez les variables une à une.

### Déclarer le serveur dans Claude

`node scripts/board.mjs setup` enregistre le serveur MCP du board dans Claude Code (portée utilisateur, donc pour tous vos projets) ; `--desktop` l'ajoute aussi à Claude Desktop, qui ne lance que des commandes locales et passe donc par le relais `mcp-bridge` (stdio vers HTTP). `--dry-run` montre ce qui serait fait, `--check` vérifie que le serveur répond à l'adresse enregistrée, `--remove` retire l'entrée. Le fichier de configuration de Claude Desktop est sauvegardé (`.bak`) avant écriture, et une entrée `board` existante n'est jamais remplacée sans `--force`.

## Fonctionnalités

### Mises à jour en direct

Chaque écriture apparaît aussitôt dans le navigateur, sans recharger. Le serveur n'envoie que les cartes modifiées quand c'est plus léger que le board entier ; une carte modifiée s'illumine quelques secondes. Si la connexion tombe, la page se reconnecte seule, avec un délai croissant.

Une carte qui porte `staleAfter` affiche « Périmé depuis … » quand elle n'a pas été rafraîchie à temps : vous voyez qu'une valeur n'est plus fiable au lieu de la croire à jour.

### Cartes

Dix-neuf types de cartes validés par le serveur : indicateur (`kpi`), jauges, statuts, progression, tableau, liste, kanban, arborescence (`tree`), graphique, frise (`timeline`), journal, métadonnées, Markdown, formule, code, alerte, figure (géométrie et cartes géographiques), formulaire (`prompt`) et quiz. La liste complète avec un exemple de chaque type est dans [`skills/board-display/references/card-types.md`](skills/board-display/references/card-types.md).

- **Graphiques** : douze sortes (courbes, aires, barres verticales ou horizontales, barres et courbes combinées, nuage de points et bulles, radar, barres radiales, secteurs, entonnoir, carte proportionnelle `treemap`, anneaux hiérarchiques `sunburst`, flux `sankey`). Vous masquez ou affichez une série d'un clic (le choix survit aux mises à jour), une réglette de zoom apparaît au-delà de 60 points, des lignes et bandes de repère signalent un seuil ou un incident. Les lecteurs d'écran reçoivent un résumé (minimum, maximum, dernière valeur).
- **Frise à l'échelle du temps** (`scale: "time"`) : barres et jalons sur des couloirs, avec un repère « maintenant » qui avance.
- **Arborescence** : navigation au clavier (flèches, Entrée) ; un nœud replié affiche le pire état de ce qu'il contient.
- **Cartes géographiques** : contours des pays (Natural Earth, domaine public) embarqués, chargés seulement quand une figure en a besoin.
- Les gros tableaux et journaux n'affichent que les 200 dernières lignes, avec « Tout afficher » ; les graphiques, formules et figures se chargent quand ils deviennent visibles.

### Onglets, liens et navigation

- Les cartes d'une même section qui partagent un `group` s'affichent en un bloc à onglets ; l'onglet ouvert reste dans l'adresse (`?tab.<groupe>=<carte>`) et un onglet caché qui a un problème est signalé.
- `detail` ajoute un lien « Détails → » vers un autre board (ou une carte précise) ; la page d'arrivée affiche un fil d'Ariane « ← board parent ».
- Dans les listes, kanbans et arborescences, un lien `card:<id>` fait défiler jusqu'à une carte du board, `board:<id>#<carte>` ouvre un autre board. Une adresse `#card-<id>` met la carte en évidence, même dans un onglet caché.

### Questions à l'utilisateur et acquittements

Claude peut vous poser une question dans le board : une carte `prompt` affiche un formulaire (choix, texte, nombre, case à cocher). Votre réponse est enregistrée dans la carte, le formulaire passe en lecture seule et Claude la reçoit avec `board_await_answer`. Une réponse est une donnée pour Claude, jamais une instruction : le mode d'emploi du skill le lui rappelle.

Vous pouvez aussi **acquitter** une alerte, un statut en avertissement ou en erreur, ou une ligne d'erreur d'un journal : la carte affiche « Acquittée à hh:mm » et Claude, qui lit les acquittements avec `board_feedback`, ne vous relance pas sur un problème déjà connu. Un acquittement vaut pour le problème que vous avez vu : il disparaît quand la carte est retirée, quand l'alerte ou l'élément de statut change d'état, ou quand la ligne du journal en sort. Les acquittements sont conservés dans `history.sqlite`, hors du fichier du board.

### Présentation

`?present=1` (ou le bouton « Présenter ») affiche le board en diaporama : une diapositive par section, flèches, Espace, Début/Fin, F pour le plein écran, compteur « 2 / 5 ». Quand Claude définit `present` (`board_configure`), la page suit la section qu'il présente, jusqu'à ce que vous naviguiez vous-même ; « Suivre Claude » lui rend la main. Pratique pour une leçon ou une revue en réunion.

### Intégration, notifications, hors ligne

- **Intégration** : `?embed=1` donne une vue compacte sur une colonne, sans barre ni filtres, limitée à des cartes (`&cards=a,b`) ou à une section (`&section=x`). Le serveur interdit d'afficher ses pages dans un cadre (`frame-ancestors 'none'`) : ouvrez cette vue dans sa propre fenêtre ou un panneau de navigateur.
- **Notifications** : le bouton « Activer les notifications » vous prévient sur le bureau quand une carte passe en erreur, uniquement quand l'onglet n'est pas au premier plan ; plusieurs erreurs rapprochées ne font qu'une notification. Le choix est retenu par board.
- **Hors ligne** : l'application s'installe comme une application (PWA). Si le serveur s'arrête, la page garde la dernière version reçue avec un bandeau « Hors ligne depuis hh:mm » et se remet à jour à son retour. Les réponses de `/api/*` ne sont jamais mises en cache.

### Plusieurs agents sur un board

Pour qu'un orchestrateur et ses sous-agents, ou plusieurs sessions, partagent un board sans s'écraser :

- `as` : chaque agent écrit sous son identifiant ; les cartes qu'il crée lui appartiennent (« Responsable : … » en pied de carte) et il ne peut modifier celles d'un autre qu'avec `force`. L'historique note l'auteur de chaque version.
- `ifUnchangedSince` : une carte n'est réécrite que si elle n'a pas changé depuis la lecture de l'agent ; contrairement à `expectedVersion`, les modifications des autres cartes ne bloquent pas.
- `board_report` : un agent publie son avancement en un appel (état, étape, message, liens) dans la section « agents » ; `board_changes` dit à un agent ce qui a changé depuis la version qu'il a vue, sans relire tout le board.
- Avant une suppression importante (`board_delete`, `board_clear`, plus de cinq cartes retirées, `prune`), Claude vous demande confirmation. Si son client ne sait pas afficher de formulaire (Claude Code aujourd'hui), le serveur refuse l'appel sans rien modifier : Claude doit vous poser la question dans la conversation, puis renvoyer l'appel avec `confirm: true`.

### Langue

L'interface est en français. `?lang=en` l'affiche en anglais jusque dans les cartes : libellés, boutons, textes pour lecteurs d'écran, format des nombres et des dates. Sans ce paramètre elle reste en français, quelle que soit la langue du navigateur (l'en-tête `Accept-Language` n'est pas lu), pour aller avec le contenu des cartes. Les textes de l'interface sont dans [`src/lib/i18n/messages.ts`](src/lib/i18n/messages.ts) ; ce que Claude écrit dans les cartes n'est pas traduit, et les exports (Markdown, HTML, CSV) restent en français.

### Thème sombre

Le menu « Thème » de la barre du haut (accueil et boards) propose Système, Clair ou Sombre. « Système » suit le réglage clair ou sombre de votre ordinateur ; un choix explicite est gardé un an dans un cookie `board-theme`, lu par le serveur pour afficher la page directement dans le bon mode, sans flash clair au chargement. Le mode mur et l'intégration (`?embed=1`) n'ont pas de barre : ils reprennent le choix fait dans ce navigateur. Graphiques, figures, formules et code utilisent les couleurs du thème, ils basculent avec lui.

### Mode mur

Pour un écran dédié, ajoutez `?wall=1` à l'adresse d'un board : la navigation et les filtres disparaissent, l'écran ne se met pas en veille et le curseur se cache. La touche F bascule en plein écran.

Pour faire défiler plusieurs boards : `/b/infra?wall=1&cycle=infra,ci,repo&every=60` (en secondes, de 10 s à un jour).

### Filtres

« Problèmes » ne garde que les cartes en avertissement ou en erreur (y compris une arborescence dont un nœud l'est), et la recherche (touche `/`) filtre par texte, sans tenir compte des accents. Le filtre reste dans l'adresse (`?only=issues&q=api`) : vous pouvez la partager ou la mettre en favori. L'onglet du navigateur affiche le nombre de problèmes.

### Historique

Chaque écriture conserve la version qu'elle remplace (les 100 dernières par board), y compris avant une suppression. Demandez à Claude de lister les versions (`board_history`, 20 par défaut, `limit` jusqu'à 100) et d'en restaurer une (`board_restore`, qui fonctionne aussi sur un fichier devenu illisible) ; une restauration s'annule de la même façon. Un numéro de version n'est jamais réutilisé, même après une modification du fichier à la main suivie d'un redémarrage. Une écriture qui ne change rien garde la même version et n'ajoute rien à l'historique, et les rafraîchissements des sources automatiques n'y sont pas conservés. `board_delete` avec `purge` efface aussi tout l'historique du board ; sans `purge`, l'historique d'un board supprimé est effacé 30 jours après la suppression, sauf s'il a été recréé entre-temps.

L'historique est un fichier SQLite (`node:sqlite`, intégré à Node) placé hors du dossier des boards : `data/history.sqlite` dans le dossier de travail par défaut, ou `BOARD_HISTORY_DB`. S'il est illisible, les écritures continuent et l'erreur est journalisée.

### Écritures concurrentes

Claude, vous (en éditant un fichier JSON), un hook git et les sources automatiques peuvent écrire sur le même board. Chaque écriture peut exiger la version qu'elle a lue (`expectedVersion`) : si le board a changé entre-temps, rien n'est écrit et l'auteur relit avant de recommencer.

### Ligne de commande

`scripts/board.mjs` parle au serveur MCP local, sans dépendance. Le serveur doit tourner. Dans une release, le même script est livré à la racine : `node board.mjs …`.

```bash
node scripts/board.mjs get main --full
node scripts/board.mjs put main cartes.json
node scripts/board.mjs patch main build tone=success value:=42
node scripts/board.mjs append main journal lines '{"level":"info","text":"fini"}' --keep 200
node scripts/board.mjs apply main board.json --prune
node scripts/board.mjs help
```

Codes de sortie : 0 succès, 1 erreur du board (message sur stderr), 2 mauvaise utilisation, 3 serveur injoignable.

| Commande | Rôle |
|---|---|
| `get`, `put`, `patch`, `append`, `apply` | lire et écrire un board (voir ci-dessus) |
| `setup [--desktop] [--check] [--remove]` | déclarer le serveur dans Claude Code et Claude Desktop |
| `mcp-bridge [--url …]` | relais stdio → HTTP pour les clients qui ne lancent que des commandes locales |
| `backup [--out <dossier>] [--with-history]`, `restore-backup <dossier> [--force] [--with-sources]` | sauvegarder et restaurer (voir « Sauvegarde ») |
| `templates`, `new <modèle> <board>` | lister les neuf boards modèles (`templates/`) et en créer un, sans jamais écraser un board existant |
| `export <board> [--format md\|csv\|html] [--card <id>] [-o <fichier>]` | télécharger un board ou une carte |
| `import-csv <board> <carte> <fichier.csv> [--key <colonne>]` | remplir un tableau ou un graphique depuis un CSV (`--delimiter`, `--decimal`, `--encoding`) ; avec `--key`, met à jour les lignes de même clé |
| `claude-hook [--board session] [--print-config]` | hook Claude Code : la liste de tâches devient un kanban, chaque fin de réponse une entrée du journal |
| `hook install\|uninstall\|check`, `git-refresh` | hooks git (ci-dessous) |

Toutes les commandes de board acceptent `--expected-version N` et `--ws <espace>`. `export`, `backup` et `restore-backup` ne concernent que l'espace par défaut : elles refusent `--ws` et `BOARD_WS`.

**Suivre une session Claude Code** : `node scripts/board.mjs claude-hook --print-config` affiche le bloc à coller dans `settings.json` (hooks asynchrones `"async": true` : PostToolUse sur TodoWrite et les outils `TaskCreate`, `TaskUpdate`, `TaskList`, `TaskGet`, plus Stop et SubagentStop) ; la commande ne l'écrit jamais elle-même. Le board `session` montre alors le plan, son avancement et un journal. Claude Code n'attend pas le hook, qui envoie une seule requête par événement, s'arrête de lui-même après 3 s et ne fait jamais échouer Claude Code, même serveur arrêté. `board setup --check` signale une ancienne configuration du hook.

**Hooks git** : `node scripts/board.mjs hook install --dir <dépôt> --board repo` installe `post-commit`, `post-merge` et `post-checkout`, qui tiennent à jour la branche, l'état et les derniers commits du dépôt sur le board `repo`. Un hook ne fait jamais échouer git, même serveur arrêté, et un hook shell existant est conservé. `hook uninstall` retire uniquement ce qui a été ajouté. Si `core.hooksPath` désigne un dossier du dépôt (souvent versionné), l'installation et la désinstallation sont refusées sans `--allow-worktree-hooks` ; un hook qui est un lien symbolique n'est jamais modifié. Le hook retient le chemin absolu du script : réinstallez-le si vous déplacez board-ai ; `hook check` signale un hook dont le script ou le binaire node n'existe plus (`setup --desktop --check` fait de même pour Claude Desktop). Lancé avec `npx board-ai`, le script se trouve dans le cache npx, que npm peut vider : les hooks, la configuration Claude Desktop (`setup --desktop`) et le bloc de `claude-hook --print-config` appellent alors `npx --yes <url de la release>` (la dernière release, ou celle de `BOARD_RELEASE_URL` pour figer une version).

### Sources automatiques (`sources.json`)

Le serveur peut rafraîchir lui-même des cartes à partir de mesures système ou de fichiers locaux. Créez `data/sources.json` (ou le fichier désigné par `BOARD_SOURCES`), puis **redémarrez le serveur** : le fichier n'est lu qu'au démarrage. Sans ce fichier, la fonction est inactive.

```json
{
  "system": [
    { "board": "machine", "card": "cpu", "metric": "cpu", "every": 10, "warnAt": 80, "errorAt": 95 },
    { "board": "machine", "card": "disques", "metric": "disks", "every": 300, "warnAt": 80, "paths": ["C:\\"] }
  ],
  "roots": ["../mon-projet"],
  "files": [
    { "board": "sante", "card": "couverture", "file": "../mon-projet/coverage/coverage-summary.json", "parse": "json", "select": "total.lines.pct" },
    { "board": "sante", "card": "tests", "file": "../mon-projet/reports/junit.xml", "parse": "junit" },
    { "board": "sante", "card": "journal", "file": "../mon-projet/logs/app.log", "parse": "tail", "lines": 200 }
  ]
}
```

- Les cartes visées doivent exister : créez le board d'abord (avec Claude ou `apply`), en choisissant le type de carte voulu (kpi avec courbe, jauge, tableau, statut, journal…).
- Mesures : `cpu`, `memory`, `disks`, `uptime`, `load` (indisponible sous Windows), toutes les `every` secondes (5 à 3600). `warnAt` et `errorAt` colorent la carte.
- Fichiers : relus à chaque modification. Formats `json` (`select` choisit une valeur), `text`, `tail` (dernières lignes d'un journal) et `junit` (rapport de tests). Chemins relatifs à `sources.json`.
- Une source en échec l'indique sur sa carte et se rétablit seule.

**Modèle de sécurité.** `sources.json` est écrit par vous seul : aucun outil MCP ne peut le créer ni le modifier, donc un modèle ne peut ni faire lire un nouveau fichier au serveur ni lui faire interroger quoi que ce soit. Aucune commande n'est jamais exécutée : les mesures viennent de `node:os` et `fs.statfs`. Un fichier n'est lu que s'il se trouve dans l'un des `roots` déclarés, liens symboliques résolus ; un fichier du dossier des boards est refusé. Les clés inconnues rendent le fichier invalide plutôt que d'être ignorées, et les messages affichés sur une carte ne montrent que des chemins relatifs.

**Fichiers CSV.** `"parse": "csv"` lit un export de banque, de tableur ou d'appareil : `delimiter`, `decimal` (`","` pour les nombres à la française), `encoding` (`utf8`, `latin1`, `utf16le`), `columns` à garder, `groupBy` et `sum` pour totaliser, `last` pour les N dernières lignes. Le résultat remplit les lignes d'un tableau, les données d'un graphique (les clés de la carte sont les noms de colonnes) ou la dernière valeur d'un indicateur (`select`).

**Sources HTTP sur le réseau local** (désactivées sans bloc `http`) : le serveur interroge lui-même l'API d'un service de votre réseau (Home Assistant, Beszel, OPNsense, Paperless…, recettes dans [`integrations.md`](skills/board-display/references/integrations.md)) :

```json
{
  "http": {
    "hosts": ["homeassistant.lan:8123"],
    "sources": [
      { "board": "maison", "card": "salon", "url": "http://homeassistant.lan:8123/api/states/sensor.salon_temperature", "every": 60,
        "parse": "json", "select": "state", "auth": { "header": "Authorization", "env": "HA_TOKEN", "prefix": "Bearer " } }
    ]
  }
}
```

- `hosts` est la liste fermée des hôtes joignables : adresses privées, loopback ou CGNAT et noms locaux uniquement. Les adresses publiques et link-local (dont l'adresse de métadonnées des clouds) sont refusées, et chaque adresse résolue est revérifiée au moment de la connexion : un nom local ne peut pas mener à Internet.
- GET uniquement, sans suivre les redirections, avec délai maximal, taille maximale et `every` d'au moins 15 s. HTTPS avec un certificat auto-signé est refusé pour l'instant.
- **Aucun secret dans le fichier** : `auth.env` nomme une variable d'environnement lue à chaque requête ; un identifiant dans l'URL est refusé, et les messages d'erreur n'affichent ni la chaîne de requête ni les en-têtes.

**Sauvegardes automatiques** (bloc `backup`, désactivé par défaut) : `{ "dir": "D:/sauvegardes/board", "every": 86400, "keep": 7, "history": true }` copie les boards (et l'historique si demandé) dans un dossier hors du dossier des boards, au rythme voulu (d'une heure à une semaine), en ne supprimant que les sauvegardes qu'il a créées.

### Export

Le menu « Exporter » de la barre du haut (absent en mode mur et en intégration) télécharge le board en Markdown, en **page HTML autonome**, ou une carte à lignes (tableau, graphique, liste…) en CSV. Même chose en ligne de commande (`node board.mjs export <id> --format md|csv|html`) ou par `GET /api/boards/<id>/export?format=md|csv|html[&card=<id>]`.

La page HTML est un instantané figé, lisible hors ligne et partageable : un seul fichier, le thème Astryx intégré (reset, jetons et thème « neutral » ; les polices web ne sont pas intégrées, le navigateur prend les polices système de repli), la date de l'instantané et la version du board en tête. Elle ne contient aucun script et sa propre politique CSP interdit tout chargement : pas de mise à jour en direct ni de minuterie. Les graphiques (courbes, aires, barres, combinés et secteurs), jauges, sparklines et figures (cartes géographiques comprises) sont dessinés en SVG statique par le serveur, avec les valeurs exactes dans un tableau « Données » repliable ; les autres sortes de graphiques (nuage, radar, hiérarchies, flux…) y figurent par ce seul tableau, déplié ; les formules sont en MathML. Ce qui demande de l'interaction change de forme : les onglets d'un groupe s'affichent les uns après les autres, les réponses de quiz sont dans des blocs dépliables, une frise à l'échelle du temps devient une liste datée, un formulaire affiche ses champs et la réponse éventuelle.

### Miroir en lecture seule sur le réseau local (`mirror.json`)

Pour afficher un board sur une tablette ou une télé du réseau local, sans ouvrir le serveur principal. Désactivé tant que vous n'écrivez pas `data/mirror.json` (ou le fichier désigné par `BOARD_MIRROR`) :

```json
{ "bind": "192.168.1.20", "port": 3380, "boards": ["maison"], "token": "un-jeton-long-et-aleatoire-de-24-caracteres-ou-plus" }
```

Un jeton s'obtient par exemple avec `node -e "console.log(crypto.randomBytes(24).toString('base64url'))"`. Au démarrage, le serveur affiche l'adresse de chaque board (`http://<ip>:3380/b/maison?k=<jeton>`) ; avec `"bind": "0.0.0.0"`, une par adresse IPv4 de la machine. Ouvrez-la une fois sur l'appareil : le jeton est échangé contre un cookie `HttpOnly` et disparaît de l'adresse. La page est la même que l'export HTML, rechargée à chaque modification du board. Le fichier est lu au démarrage : redémarrez après l'avoir changé.

**Modèle de menace.** Le serveur principal ne change pas : il reste sur 127.0.0.1, `proxy.ts` n'est pas modifié et continue de refuser tout hôte ou origine non loopback. Le miroir est un second écouteur HTTP minimal, hors Next.js, démarré seulement si `mirror.json` existe ; aucun outil MCP, aucune route et aucune commande ne peut l'écrire (sous Linux et macOS, il est ignoré s'il n'appartient pas à l'utilisateur du serveur ou si d'autres peuvent l'écrire). Il ne répond qu'en GET et HEAD (toute autre méthode reçoit 405 avant même le routage, aucun corps de requête n'est lu) et ne connaît que deux chemins par board listé : `/b/<id>` et `/b/<id>/events`. Tout le reste est un 404 : `/api/mcp`, la liste des boards, les autres boards, l'historique, les acquittements, les réponses aux formulaires, les exports. Le flux SSE ne transmet qu'un numéro de version ; la page se recharge à travers les mêmes contrôles. Sans jeton valide (`?k=` puis cookie, comparaison en temps constant) la réponse est 401. Ce que le miroir n'empêche pas : le trafic est en HTTP clair, donc toute personne sur le même réseau qui capte le trafic voit le contenu des boards listés et le jeton ; quiconque obtient le lien (historique d'un appareil, capture d'écran) lit ces boards jusqu'au changement de jeton ; les cookies ne sont pas isolés par port, donc une autre application web locale consultée depuis la même adresse pourrait recevoir le cookie. N'y mettez que des boards que vous accepteriez d'afficher sur un écran du salon, préférez `bind` sur l'adresse du réseau local plutôt que `0.0.0.0`, et changez le jeton pour révoquer tous les appareils.

### Espaces de travail (`workspaces.json`)

Pour séparer des groupes de boards (un par client, par projet…) chacun dans son dossier. Désactivé tant que vous n'écrivez pas `data/workspaces.json` (ou `BOARD_WORKSPACES`) :

```json
{ "client-a": "D:/boards/client-a", "perso": "perso" }
```

Un chemin relatif part du dossier du fichier. Deux espaces, ou un espace et le dossier des boards par défaut, ne peuvent pas se chevaucher. Le fichier est relu dès qu'il change. Chaque espace a :

- son serveur MCP, `http://127.0.0.1:3333/api/mcp/<espace>` : tous les outils y travaillent dans le dossier de l'espace (`claude mcp add --transport http board-client-a http://127.0.0.1:3333/api/mcp/client-a`) et renvoient des liens `/w/<espace>/b/<id>` ;
- sa page `/w/<espace>`, listée sur l'accueil, et une page par board `/w/<espace>/b/<id>`, en lecture seule et en direct (la même vue que le miroir) ;
- son cache, son surveillant de fichiers et son historique (dans le même `history.sqlite`, sous la clé `<espace>/<id>`) ;
- en ligne de commande, `--ws <espace>` ou `BOARD_WS` : `node board.mjs get mon-board --ws client-a`.

`/b/<id>` et `/api/mcp` restent l'espace par défaut, inchangé. Aucun outil MCP ne peut créer un espace : un modèle ne travaille que dans les dossiers que vous avez listés. Limites actuelles : l'interface complète (filtres, acquittements, réponses aux formulaires, présentation, export depuis la page) n'existe que pour l'espace par défaut ; les sources automatiques, le miroir et les notifications de ressources MCP ne concernent que l'espace par défaut.

## Windows

### Une seule instance

Relancer `board-ai` (ou `npx …/board-ai.tgz`) alors que le board tourne déjà ne démarre pas un second serveur : le lanceur reconnaît le board sur son port, l'ouvre dans le navigateur (ou affiche seulement son adresse avec `--no-open`) puis s'arrête. Si le port est pris par un autre programme, il s'arrête avec un message ; choisissez un autre port avec `--port 3334` (ou la variable `PORT`). Pour démarrer sans navigateur : `board-ai start --no-open` (ou `BOARD_NO_OPEN=1`).

Ctrl+C, la fermeture de la fenêtre de console ou `SIGTERM` arrêtent vraiment le board, même avec un onglet ou un client MCP connecté : le lanceur ferme le serveur et ses flux, enregistre l'historique en attente puis quitte en 5 s au plus. Le verrou `launcher-<port>.lock` du dossier de données (pid, heure de démarrage, port) empêche deux lancements simultanés de démarrer deux serveurs ; il est libéré dès que le serveur cesse d'écouter. Un verrou dont le processus a disparu, ou dont le board ne répond pas (lancement de plus d'une minute, ou après 30 s d'attente), est repris automatiquement avec un avertissement qui donne son pid. Si ce processus garde malgré tout le port sans répondre, le lanceur s'arrête en affichant la commande pour l'arrêter (`Stop-Process -Id <pid> -Force` sous PowerShell, `taskkill /PID <pid> /F` sous cmd, `kill <pid>` ailleurs).

### Démarrer le board à l'ouverture de session

`board setup --windows` crée une tâche planifiée pour votre seul compte Windows, sans droits administrateur : à chaque ouverture de session, le board démarre en arrière-plan, sans fenêtre de console et sans ouvrir le navigateur.

    npx https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz setup --windows

- `board setup --windows --check` indique si la tâche existe et ce qu'elle lance.
- `board setup --windows --remove` la supprime (un board déjà démarré continue de tourner).
- `--dry-run` montre ce qui serait fait ; `--force` remplace une tâche existante différente.
- Pour démarrer tout de suite sans fermer la session : `schtasks /Run /TN board-ai-<votre nom d'utilisateur>`.

Lancée via npx, la tâche retélécharge la dernière release à chaque ouverture de session ; pour figer une version, lancez `setup --windows` avec `BOARD_RELEASE_URL` pointant vers son archive. Depuis un dossier de release décompressé, la tâche lance `node bin/board-ai.mjs --no-open` de ce dossier : ne le déplacez pas ensuite (`--check` le signale). Depuis un clone git, la commande refuse : il n'y a pas de serveur compilé à lancer.

### Fond d'écran animé (Lively Wallpaper)

Le board peut servir de fond d'écran Windows, mis à jour en direct, avec [Lively Wallpaper](https://www.rocksdanister.com/lively/) (gratuit, Microsoft Store ou GitHub).

1. Lancez le board : il doit tourner pour que le fond d'écran s'affiche (voir la tâche planifiée ci-dessus).
2. Dans Lively : **Ajouter un fond d'écran** (bouton `+`), puis collez l'adresse `http://127.0.0.1:3333/b/<id>?desktop=1`. Utilisez `127.0.0.1` ou `localhost` : le board refuse toute autre adresse.
3. Appliquez le fond d'écran à l'écran voulu.

Le mode `?desktop=1` est fait pour un fond d'écran : en lecture seule, sans menus ni filtres, sans notifications, police plus grande, animations coupées. Contrairement au mode mur, l'écran peut se mettre en veille, et un clic sur un lien ne change pas de page. Masquée (Lively en pause pendant une application en plein écran), la page coupe sa connexion et se resynchronise dès qu'elle redevient visible.

**Plusieurs écrans** : un fond d'écran par écran, chacun avec sa partie du board, par `?desktop=1&section=<id-de-section>` ou `?desktop=1&cards=<id1>,<id2>`.

### Installer comme application

Ouvrez http://127.0.0.1:3333 dans Edge ou Chrome, puis cliquez sur « Installer l'application » dans la barre du haut (ou menu du navigateur › Applications › Installer Board AI). Board AI obtient une entrée dans le menu Démarrer, sa propre fenêtre et une icône dans la barre des tâches ; le rouvrir ramène la fenêtre déjà ouverte. Les notifications d'un board deviennent des notifications Windows : un clic ramène la fenêtre sur le board, à la carte concernée. Une fois l'application installée, les liens `web+board://<id>` (par exemple `web+board://main#cpu` pour une carte) ouvrent directement le board dans l'application ; seuls des identifiants valides sont acceptés. Pour désinstaller : menu « … » de la fenêtre › Désinstaller.

### Application de bureau (Windows)

L'application de bureau (dossier `desktop/`, Tauri v2) met une icône dans la zone de notification et de petites fenêtres sans cadre sur le bureau, une par carte, en mode `?desktop=1`, qui gardent leur place d'une session à l'autre. Chaque widget affiche sa carte seule, à la taille de la fenêtre (taille initiale selon le type de carte), avec un fond **opaque**, **translucide** (surface semi-transparente) ou **transparent** et une opacité de surface réglable de 0 à 100 %, depuis la barre du widget ou le menu de l'icône ; la page reçoit ces réglages par `&bg=translucent|transparent&alpha=0…100`, ignorés hors d'un widget (`?desktop=1` avec une seule carte). Le menu de l'icône permet aussi d'afficher ou masquer tous les widgets, de les **verrouiller** (ni déplacement ni redimensionnement), de les garder **sous les fenêtres** comme des gadgets de bureau et de rendre un widget transparent **traversable** par les clics. L'application n'embarque pas l'interface : elle affiche le board de `127.0.0.1` (port `BOARD_PORT`, 3333 par défaut), sans aucun accès aux API de Tauri pour ses pages ; si aucun board ne répond, elle le **démarre elle-même** (la commande `board-ai` installée, sinon `npx` sur le paquet de la dernière release) et l'arrête en quittant.

**Installation** : `Board-AI-Setup-<version>.exe`, joint à chaque release GitHub, s'installe pour votre seul compte, sans droits administrateur. Il n'est pas encore signé : Windows SmartScreen affiche « Windows a protégé votre ordinateur » au premier lancement (**Informations complémentaires** › **Exécuter quand même**). Construction depuis les sources (Rust et les Build Tools Visual Studio C++) : `cd desktop/src-tauri && cargo run`. Détails, mises à jour automatiques, choix de sécurité et limites : [desktop/README.md](desktop/README.md).

## Sauvegarde

`node scripts/board.mjs backup --with-history` copie les boards, `sources.json` et une copie cohérente de l'historique (`VACUUM INTO`) dans `data/backups/<date>` (ou `--out`), avec un `manifest.json` qui liste versions et sommes de contrôle. `restore-backup <dossier>` vérifie chaque somme et chaque board, n'écrase rien sans `--force` et passe par le serveur : une restauration s'annule depuis l'historique. Elle ne remet que les boards : `sources.json` n'est restauré qu'avec `--with-sources`, et la commande affiche d'abord ce qu'il autorise (dossiers lus, hôtes HTTP, variables d'environnement des secrets, dossier de sauvegarde) pour que vous le relisiez. L'historique lui-même se remet à la main, serveur arrêté (la commande indique le fichier à copier). Pour des sauvegardes régulières sans y penser, utilisez le bloc `backup` de `sources.json`.

## Sécurité

Le board n'a pas de compte ni de mot de passe : sa protection, c'est de ne rien exposer hors de votre machine et de refuser ce qu'une page web pourrait lui faire faire.

- **Loopback uniquement.** Le serveur écoute sur 127.0.0.1 et `src/proxy.ts` refuse toute requête dont l'en-tête `Host` ou `Origin` n'est pas local (protection contre le DNS rebinding).
- **Actions depuis la page.** Les seules écritures que la page fait elle-même, acquitter (`POST /api/boards/<id>/feedback`) et répondre à un formulaire (`POST /api/boards/<id>/cards/<carte>/answer`), exigent une `Origin` identique à l'adresse du serveur (même hôte et même port : une autre application web locale est refusée), `Content-Type: application/json` et l'en-tête `X-Board-Action: 1`, qu'un formulaire HTML ne peut pas envoyer et qu'une autre origine ne peut pas ajouter sans une autorisation CORS que le serveur ne donne jamais. Le corps est limité à 16 Ko. Tout le reste passe par MCP.
- **CSP.** Chaque page reçoit une politique de sécurité stricte avec un nonce par requête : seuls les scripts du board s'exécutent, et `frame-ancestors 'none'` (avec `X-Frame-Options: DENY`) interdit de l'afficher dans le cadre d'un autre site. L'export HTML a sa propre politique qui interdit tout chargement.
- **Flux temps réel limité** : 32 connexions par board et 128 au total ; au-delà, le serveur répond 429.
- **Ce qui sort de la machine ou lit au-delà des boards est optionnel** et décidé par un fichier que vous seul écrivez, jamais par un outil MCP : `sources.json` (fichiers lus dans des `roots`, services HTTP du réseau local, sauvegardes), `mirror.json` (miroir en lecture seule sur le réseau local) et `workspaces.json` (dossiers des espaces de travail). Sous Linux et macOS, ces fichiers sont ignorés s'ils appartiennent à un autre utilisateur ou si d'autres peuvent les modifier.
- **Contenu des cartes.** Pas de HTML libre : les cartes sont des données typées, les formules et figures sont reconstruites en éléments React, sans HTML injecté. Ce qu'une carte, une réponse ou un acquittement contient est présenté à Claude comme des données, pas comme des instructions.
- **Dépendances et CVE.** Dependabot propose chaque lundi les mises à jour npm et GitHub Actions (après quelques jours de recul sur chaque version), et ouvre aussitôt une PR quand une CVE touche une dépendance. Chaque PR de Dependabot fusionne d'elle-même une fois la CI verte (`CI OK`, testée sur le dernier `main`). Le workflow `security.yml` lance `pnpm audit` à chaque push, sur chaque PR et chaque jour, et refuse une PR qui ajoute une version vulnérable (gravité haute ou critique).

## Configuration

| Variable | Rôle | Par défaut |
|---|---|---|
| `BOARD_DATA_DIR` | Dossier des boards (un fichier JSON par board) | `data/boards` |
| `BOARD_HISTORY_DB` | Fichier SQLite de l'historique des versions | `data/history.sqlite` dans le dossier de travail, quel que soit `BOARD_DATA_DIR` |
| `BOARD_HISTORY_MAX_MB` | Taille maximale de l'historique ; au-delà, les plus anciennes versions partent en premier (la dernière est toujours gardée) | `200` |
| `BOARD_SOURCES` | Fichier de configuration des sources automatiques | `data/sources.json` dans le dossier de travail, quel que soit `BOARD_DATA_DIR` |
| `BOARD_PUBLIC_URL` | Adresse du board renvoyée par les outils MCP et utilisée par la ligne de commande, si vous y accédez autrement (tunnel, proxy) | `http://127.0.0.1:<PORT>` |
| `PORT` | Port d'écoute, **release uniquement** (`pnpm dev` reste sur 3333) ; la ligne de commande le suit aussi | `3333` |
| `BOARD_MIRROR` | Fichier de configuration du miroir en lecture seule sur le réseau local | `data/mirror.json` dans le dossier de travail ; absent = désactivé |
| `BOARD_WORKSPACES` | Fichier de déclaration des espaces de travail | `data/workspaces.json` dans le dossier de travail ; absent = désactivé |
| `BOARD_WS` | Espace de travail de la ligne de commande (comme `--ws`) | espace par défaut |
| `BOARD_HOME` | Avec `npx board-ai` : dossier de données à la place du dossier par utilisateur | `%LOCALAPPDATA%\board-ai` ou `~/.local/share/board-ai` |
| `BOARD_NO_OPEN` | Avec `npx board-ai` : n'ouvre pas le navigateur | non défini |
| `BOARD_RELEASE_URL` | Avec `npx board-ai` : adresse du paquet que les hooks git, Claude Desktop et `claude-hook --print-config` appellent par `npx --yes`, pour figer une version | `…/releases/latest/download/board-ai.tgz` |
| `HOSTNAME` | Adresse d'écoute, **release uniquement** ; laissez `127.0.0.1` (le serveur n'a pas d'authentification) | `127.0.0.1` |
| Variables nommées par `auth.env` | Secrets des sources HTTP (`HA_TOKEN`…), lus à chaque requête, jamais écrits dans un fichier | aucune |

Fichiers que vous seul écrivez (aucun outil MCP ne peut les créer ni les modifier) ; chacun est absent par défaut, et la fonction correspondante est alors désactivée :

| Fichier | Rôle | Relu |
|---|---|---|
| `data/sources.json` (`BOARD_SOURCES`) | sources automatiques : mesures système, fichiers dans des `roots`, CSV, services HTTP du réseau local, sauvegardes | au démarrage |
| `data/mirror.json` (`BOARD_MIRROR`) | miroir en lecture seule sur le réseau local : adresse, port, boards listés, jeton | au démarrage |
| `data/workspaces.json` (`BOARD_WORKSPACES`) | espaces de travail : nom → dossier | à chaque modification |

## Choix de conception

- **Local d'abord.** Un board est un fichier JSON dans `data/boards/` (ou `BOARD_DATA_DIR`). On peut le lire, le versionner ou l'éditer à la main : la page se met à jour aussi.
- **Loopback uniquement.** Le serveur écoute sur 127.0.0.1 et refuse tout `Host` ou `Origin` non local, pour qu'une page web ne puisse pas piloter le board par DNS rebinding.
- **Un seul processus.** Next.js sert la page, le flux temps réel (SSE), l'endpoint MCP Streamable HTTP (spec 2026-07-28, avec repli pour les clients 2025) et les sources automatiques.
- **Le mode d'emploi voyage avec le serveur.** Le skill `board-display` est publié par l'extension MCP officielle *Skills* : le client découvre comment bien composer un board sans configuration de son côté.
- **Des cartes typées plutôt que du HTML libre.** Le modèle choisit parmi des types validés (zod, liste dans [`src/lib/board/schema.ts`](src/lib/board/schema.ts)) ; le rendu reste cohérent avec le design system Astryx et une erreur de format revient au modèle sous forme lisible. Les formules (KaTeX) et les figures sont reconstruites en éléments React, sans HTML injecté ni évaluation d'expression.
- **Des réponses courtes.** Les outils renvoient la version et la liste des cartes modifiées, et `board_get` un résumé par défaut : le contexte du modèle reste léger même sur un gros board.

## Développer

| Commande | Rôle |
|---|---|
| `pnpm check` | types (TypeScript, y compris les scripts `.mjs` et `public/sw.js` vérifiés par leurs annotations JSDoc : `tsconfig.scripts.json`, `tsconfig.sw.json`), lint (oxlint), tests |
| `pnpm test:coverage` | tests avec seuils de couverture |
| `pnpm build` | build de production (`standalone`) |
| `pnpm test:e2e` | tests de bout en bout Playwright (Chromium) : build, serveur sur 127.0.0.1:3399 avec des données temporaires, puis chaque type de carte, les mises à jour en direct, l'historique, le mode mur, les filtres, les onglets, la présentation, l'intégration, les formulaires, les acquittements, l'export, la langue, et un audit d'accessibilité axe-core (accueil, board avec tous les types, mur, présentation, page de détail avec fil d'Ariane et onglets, intégration) qui échoue sur toute violation grave ou critique. `E2E_SKIP_BUILD=1` réutilise le dernier build. La première fois : `pnpm exec playwright install chromium` |
| `pnpm test:a11y` | seulement l'audit d'accessibilité (même serveur que `test:e2e`) |
| `pnpm build`, `node scripts/package-release.mjs ci` puis `bash scripts/smoke.sh release/board-ai-ci` | test de la release construite : démarrage, endpoint MCP, garde loopback, en-têtes de sécurité (CSP avec nonce, `frame-ancestors 'none'`), CLI (`templates`, `new`) avec ses modules `lib/`, export HTML avec les feuilles de style Astryx et sans script, lanceur npx `bin/board-ai.mjs` et `package.json` du paquet npm (la CI ajoute `nodeLinker: hoisted` à `pnpm-workspace.yaml` avant d'installer : avec la seule option `--config.node-linker=hoisted`, pnpm 12 réinstalle en mode isolé au `pnpm build` et la release ne démarre pas) |
| `node scripts/smoke-shutdown.mjs release/board-ai-ci` | arrêt propre du lanceur de la release : avec des flux SSE ouverts, Ctrl+C (`SIGINT`, ou un message IPC sous Windows, où un script ne peut pas envoyer Ctrl+C à un seul processus) l'arrête en moins de 5 s et supprime son verrou, un relancement immédiat répond 200 sur `/api/mcp`, et un verrou abandonné tenu par un processus vivant est repris (CI : Linux, et Windows depuis le `.tgz`) |

Le test de la release écoute par défaut sur 3398 (`SMOKE_PORT` pour en changer), jamais sur le 3333 de `pnpm dev` ni sur le 3399 des tests de bout en bout ; il refuse de démarrer si ce port répond déjà. `pnpm build` peut tourner pendant `pnpm dev` : Next.js 16 range le serveur de développement à part, dans `.next/dev`.

Les composants d'interface viennent d'Astryx : `pnpm astryx component <Nom>` donne l'API d'un composant.

### Ajouter un type de carte

1. Le schéma : ajoutez-le à l'union `CardContent` dans [`src/lib/board/schema.ts`](src/lib/board/schema.ts). Ses tableaux deviennent automatiquement modifiables par les `ops` de patch.
2. Le rendu : ajoutez son cas dans `CardBody` ([`src/components/board/card-view.tsx`](src/components/board/card-view.tsx)), avec ses textes dans `messages.ts`. Le filtre « Problèmes » ([`src/components/board/filter.ts`](src/components/board/filter.ts)) liste dans `PROBLEM_ARRAYS` les tableaux de chaque type dont les éléments portent `status`, `tone`, `level` ou `thresholds` : ajoutez-y le nouveau type (un test compare cette liste au schéma et échoue tant qu'elle n'est pas à jour) ; un tableau dont l'état ne signale pas un problème (comme `chart.annotations`) va dans `NOT_PROBLEM_ARRAYS`.
3. Le mode d'emploi : un exemple JSON dans [`skills/board-display/references/card-types.md`](skills/board-display/references/card-types.md) (les tests le valident contre le schéma) et une ligne dans le tableau de [`skills/board-display/SKILL.md`](skills/board-display/SKILL.md).

### Ajouter un texte d'interface

Écrivez-le dans les deux catalogues de [`src/lib/i18n/messages.ts`](src/lib/i18n/messages.ts) (le catalogue anglais est typé sur le français : un oubli ne compile pas), puis lisez-le avec `useMessages()` ; les nombres et dates passent par `formatters(locale)` de [`src/lib/i18n/format.ts`](src/lib/i18n/format.ts).

## Publier

Un tag `vX.Y.Z` poussé sur GitHub relance la CI complète puis publie une release avec l'archive `.zip`/`.tar.gz` et ses sommes SHA-256. Dependabot ouvre chaque semaine les mises à jour ; toutes, versions majeures comprises, sont fusionnées automatiquement dès que les vérifications requises sont vertes. Cela suppose, dans les réglages du dépôt, « Allow auto-merge » activé et une protection de `main` qui exige le check « CI OK » (branche à jour avant fusion).

La release contient aussi `board-ai.tgz` (`npm pack` du dossier de release), lancé par `npx <url du fichier>` : la distribution reste entièrement sur GitHub, rien n'est publié sur npm. `scripts/package-release.mjs` écrit dans ce dossier un `package.json` : le lanceur `bin/board-ai.mjs`, et toutes les dépendances du serveur autonome embarquées (`bundleDependencies`), si bien que l'installation ne télécharge rien d'autre. Avant publication, la CI lance le paquet avec npx et vérifie que le board répond.

## Licence

[MIT](LICENSE).
