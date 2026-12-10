# Board AI

Tableau d'affichage local que Claude (ou tout client MCP) remplit en direct : indicateurs, statuts, tableaux, graphiques, notes. Les données restent sur la machine.

[![CI](https://github.com/jmorille/board-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/jmorille/board-ai/actions/workflows/ci.yml)

## Démarrer

Prérequis : Node.js 22.13 ou plus récent, pnpm.

```bash
pnpm install
pnpm dev          # http://127.0.0.1:3333
```

Le dépôt déclare déjà le serveur dans `.mcp.json`. Ailleurs :

```bash
claude mcp add --transport http board http://127.0.0.1:3333/api/mcp
```

Puis demandez par exemple à Claude : « Affiche sur le board l'état de ce dépôt ».

Une [release](https://github.com/jmorille/board-ai/releases) contient une version prête à lancer (`node start.mjs`), sans installation.

## Choix de conception

- **Local d'abord.** Un board est un fichier JSON dans `data/boards/` (ou `BOARD_DATA_DIR`). On peut le lire, le versionner ou l'éditer à la main : la page se met à jour aussi.
- **Loopback uniquement.** Le serveur écoute sur 127.0.0.1 et refuse tout `Host` ou `Origin` non local, pour qu'une page web ne puisse pas piloter le board par DNS rebinding.
- **Un seul processus.** Next.js sert la page, le flux temps réel (SSE) et l'endpoint MCP Streamable HTTP (spec 2026-07-28, avec repli pour les clients 2025).
- **Le mode d'emploi voyage avec le serveur.** Le skill `board-display` est publié par l'extension MCP officielle *Skills* : le client découvre comment bien composer un board sans configuration de son côté.
- **Des cartes typées plutôt que du HTML libre.** Le modèle choisit parmi onze types validés (zod) ; le rendu reste cohérent avec le design system Astryx et une erreur de format revient au modèle sous forme lisible.

## Développer

| Commande | Rôle |
|---|---|
| `pnpm check` | lint (oxlint), types (TypeScript 7), tests |
| `pnpm test:coverage` | tests avec seuils de couverture |
| `pnpm build` | build de production (`standalone`) |

Les composants d'interface viennent d'Astryx : `pnpm astryx component <Nom>` donne l'API d'un composant.

## Publier

Un tag `vX.Y.Z` poussé sur GitHub relance la CI complète puis publie une release avec l'archive `.zip`/`.tar.gz` et ses sommes SHA-256. Dependabot ouvre chaque semaine les mises à jour, fusionnées automatiquement quand la CI est verte.
