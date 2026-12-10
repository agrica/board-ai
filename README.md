# Board AI

Tableau d'affichage local que Claude (ou tout client MCP) remplit en direct : indicateurs, statuts, tableaux, graphiques, notes. Les données restent sur la machine.

[![CI](https://github.com/jmorille/board-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/jmorille/board-ai/actions/workflows/ci.yml)

## Démarrer

Prérequis : pnpm et Node.js dans la version minimale indiquée par `engines` dans `package.json` (la CI teste Node 24 et 26).

```bash
pnpm install
pnpm dev          # http://127.0.0.1:3333
```

Le dépôt déclare déjà le serveur dans `.mcp.json`. Ailleurs :

```bash
claude mcp add --transport http board http://127.0.0.1:3333/api/mcp
```

Puis demandez par exemple à Claude : « Affiche sur le board l'état de ce dépôt ».

Une [release](https://github.com/jmorille/board-ai/releases) contient une version prête à lancer (`node start.mjs`), sans installation. Chaque archive porte une attestation de provenance : vérifiez qu'elle a bien été construite par la CI de ce dépôt avec

```bash
gh attestation verify board-ai-vX.Y.Z.zip -R jmorille/board-ai
```

## Configuration

| Variable | Rôle | Par défaut |
|---|---|---|
| `BOARD_DATA_DIR` | Dossier des boards (un fichier JSON par board) | `data/boards` |
| `BOARD_PUBLIC_URL` | Adresse du board renvoyée par les outils MCP, si vous y accédez autrement (tunnel, proxy) | `http://127.0.0.1:<PORT>` |
| `PORT` | Port d'écoute, **release uniquement** (`pnpm dev` reste sur 3333) | `3333` |

## Choix de conception

- **Local d'abord.** Un board est un fichier JSON dans `data/boards/` (ou `BOARD_DATA_DIR`). On peut le lire, le versionner ou l'éditer à la main : la page se met à jour aussi.
- **Loopback uniquement.** Le serveur écoute sur 127.0.0.1 et refuse tout `Host` ou `Origin` non local, pour qu'une page web ne puisse pas piloter le board par DNS rebinding.
- **Un seul processus.** Next.js sert la page, le flux temps réel (SSE) et l'endpoint MCP Streamable HTTP (spec 2026-07-28, avec repli pour les clients 2025).
- **Le mode d'emploi voyage avec le serveur.** Le skill `board-display` est publié par l'extension MCP officielle *Skills* : le client découvre comment bien composer un board sans configuration de son côté.
- **Des cartes typées plutôt que du HTML libre.** Le modèle choisit parmi des types validés (zod, liste dans [`src/lib/board/schema.ts`](src/lib/board/schema.ts)) ; le rendu reste cohérent avec le design system Astryx et une erreur de format revient au modèle sous forme lisible.

## Développer

| Commande | Rôle |
|---|---|
| `pnpm check` | types (TypeScript), lint (oxlint), tests |
| `pnpm test:coverage` | tests avec seuils de couverture |
| `pnpm build` | build de production (`standalone`) |

Les composants d'interface viennent d'Astryx : `pnpm astryx component <Nom>` donne l'API d'un composant.

### Ajouter un type de carte

1. Le schéma : ajoutez-le à l'union `CardContent` dans [`src/lib/board/schema.ts`](src/lib/board/schema.ts).
2. Le rendu : ajoutez son cas dans `CardBody` ([`src/components/board/card-view.tsx`](src/components/board/card-view.tsx)).
3. Le mode d'emploi : un exemple JSON dans [`skills/board-display/references/card-types.md`](skills/board-display/references/card-types.md) (les tests le valident contre le schéma) et une ligne dans le tableau de [`skills/board-display/SKILL.md`](skills/board-display/SKILL.md).

## Publier

Un tag `vX.Y.Z` poussé sur GitHub relance la CI complète puis publie une release avec l'archive `.zip`/`.tar.gz` et ses sommes SHA-256. Dependabot ouvre chaque semaine les mises à jour ; toutes, versions majeures comprises, sont fusionnées automatiquement dès que les vérifications requises sont vertes. Cela suppose, dans les réglages du dépôt, « Allow auto-merge » activé et une protection de `main` qui exige le check « CI OK » (branche à jour avant fusion).
