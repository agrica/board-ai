# Board AI

Tableau d'affichage local que Claude (ou tout client MCP) remplit en direct : indicateurs, jauges, statuts, tableaux, graphiques, journaux, kanban, formules et figures. Les données restent sur la machine.

[![CI](https://github.com/jmorille/board-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/jmorille/board-ai/actions/workflows/ci.yml)

## Démarrer

Prérequis : pnpm et Node.js dans la version minimale indiquée par `engines` dans `package.json` (la CI teste Node 22.13, 24 et 26).

```bash
pnpm install
pnpm dev          # http://127.0.0.1:3333
```

Le dépôt déclare déjà le serveur dans `.mcp.json`. Ailleurs :

```bash
claude mcp add --transport http board http://127.0.0.1:3333/api/mcp
```

Puis demandez par exemple à Claude : « Affiche sur le board l'état de ce dépôt » ou « Explique-moi le théorème de Pythagore sur le board ».

Une [release](https://github.com/jmorille/board-ai/releases) contient une version prête à lancer (`node start.mjs`), sans installation. Chaque archive porte une attestation de provenance : vérifiez qu'elle a bien été construite par la CI de ce dépôt avec

```bash
gh attestation verify board-ai-vX.Y.Z.zip -R jmorille/board-ai
```

## Fonctionnalités

### Mises à jour en direct

Chaque écriture apparaît aussitôt dans le navigateur, sans recharger. Le serveur n'envoie que les cartes modifiées quand c'est plus léger que le board entier ; une carte modifiée s'illumine quelques secondes. Si la connexion tombe, la page se reconnecte seule, avec un délai croissant.

Une carte qui porte `staleAfter` affiche « Périmé depuis … » quand elle n'a pas été rafraîchie à temps : vous voyez qu'une valeur n'est plus fiable au lieu de la croire à jour.

### Mode mur

Pour un écran dédié, ajoutez `?wall=1` à l'adresse d'un board : la navigation et les filtres disparaissent, l'écran ne se met pas en veille et le curseur se cache. La touche F bascule en plein écran.

Pour faire défiler plusieurs boards : `/b/infra?wall=1&cycle=infra,ci,repo&every=60` (en secondes, de 10 s à un jour).

### Filtres

« Problèmes » ne garde que les cartes en avertissement ou en erreur, et la recherche (touche `/`) filtre par texte, sans tenir compte des accents. Le filtre reste dans l'adresse (`?only=issues&q=api`) : vous pouvez la partager ou la mettre en favori. L'onglet du navigateur affiche le nombre de problèmes.

### Historique

Chaque écriture conserve la version qu'elle remplace (les 100 dernières par board), y compris avant une suppression. Demandez à Claude de lister les versions (`board_history`, 20 par défaut, `limit` jusqu'à 100) et d'en restaurer une (`board_restore`, qui fonctionne aussi sur un fichier devenu illisible) ; une restauration s'annule de la même façon. Une écriture qui ne change rien garde la même version et n'ajoute rien à l'historique, et les rafraîchissements des sources automatiques n'y sont pas conservés. `board_delete` avec `purge` efface aussi tout l'historique du board.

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

**Hooks git** : `node scripts/board.mjs hook install --dir <dépôt> --board repo` installe `post-commit`, `post-merge` et `post-checkout`, qui tiennent à jour la branche, l'état et les derniers commits du dépôt sur le board `repo`. Un hook ne fait jamais échouer git, même serveur arrêté, et un hook shell existant est conservé. `hook uninstall` retire uniquement ce qui a été ajouté. Si `core.hooksPath` désigne un dossier du dépôt (souvent versionné), l'installation et la désinstallation sont refusées sans `--allow-worktree-hooks` ; un hook qui est un lien symbolique n'est jamais modifié. Le hook retient le chemin absolu du script : réinstallez-le si vous déplacez board-ai.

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

## Configuration

| Variable | Rôle | Par défaut |
|---|---|---|
| `BOARD_DATA_DIR` | Dossier des boards (un fichier JSON par board) | `data/boards` |
| `BOARD_HISTORY_DB` | Fichier SQLite de l'historique des versions | `data/history.sqlite` dans le dossier de travail, quel que soit `BOARD_DATA_DIR` |
| `BOARD_SOURCES` | Fichier de configuration des sources automatiques | `data/sources.json` dans le dossier de travail, quel que soit `BOARD_DATA_DIR` |
| `BOARD_PUBLIC_URL` | Adresse du board renvoyée par les outils MCP et utilisée par la ligne de commande, si vous y accédez autrement (tunnel, proxy) | `http://127.0.0.1:<PORT>` |
| `PORT` | Port d'écoute, **release uniquement** (`pnpm dev` reste sur 3333) ; la ligne de commande le suit aussi | `3333` |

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
| `pnpm check` | types (TypeScript), lint (oxlint), tests |
| `pnpm test:coverage` | tests avec seuils de couverture |
| `pnpm build` | build de production (`standalone`) |
| `pnpm test:e2e` | tests de bout en bout Playwright (Chromium) : build, serveur sur 127.0.0.1:3399 avec des données temporaires, puis chaque type de carte, les mises à jour en direct, l'historique, le mode mur et les filtres. `E2E_SKIP_BUILD=1` réutilise le dernier build. La première fois : `pnpm exec playwright install chromium` |
| `pnpm build`, `node scripts/package-release.mjs ci` puis `SMOKE_PORT=3400 bash scripts/smoke.sh release/board-ai-ci` | test de la release construite : démarrage, endpoint MCP, garde loopback, en-têtes de sécurité (la CI installe avec `--config.node-linker=hoisted` pour ce build) |

Le test de la release écoute par défaut sur 3333 : choisissez un autre `SMOKE_PORT` si `pnpm dev` tourne. `pnpm build` peut tourner pendant `pnpm dev` : Next.js 16 range le serveur de développement à part, dans `.next/dev`.

Les composants d'interface viennent d'Astryx : `pnpm astryx component <Nom>` donne l'API d'un composant.

### Ajouter un type de carte

1. Le schéma : ajoutez-le à l'union `CardContent` dans [`src/lib/board/schema.ts`](src/lib/board/schema.ts). Ses tableaux deviennent automatiquement modifiables par les `ops` de patch.
2. Le rendu : ajoutez son cas dans `CardBody` ([`src/components/board/card-view.tsx`](src/components/board/card-view.tsx)) et, s'il a des statuts propres, dans le filtre « Problèmes » ([`src/components/board/filter.ts`](src/components/board/filter.ts)).
3. Le mode d'emploi : un exemple JSON dans [`skills/board-display/references/card-types.md`](skills/board-display/references/card-types.md) (les tests le valident contre le schéma) et une ligne dans le tableau de [`skills/board-display/SKILL.md`](skills/board-display/SKILL.md).

## Publier

Un tag `vX.Y.Z` poussé sur GitHub relance la CI complète puis publie une release avec l'archive `.zip`/`.tar.gz` et ses sommes SHA-256. Dependabot ouvre chaque semaine les mises à jour ; toutes, versions majeures comprises, sont fusionnées automatiquement dès que les vérifications requises sont vertes. Cela suppose, dans les réglages du dépôt, « Allow auto-merge » activé et une protection de `main` qui exige le check « CI OK » (branche à jour avant fusion).
