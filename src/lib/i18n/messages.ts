/**
 * UI strings of the board pages, French first (the interface language) and English. Code, tool
 * descriptions and skills stay in English; only what a person reads on the page lives here.
 * Every locale has the same keys: the English catalogue is typed against the French one, so a
 * string added in one language and forgotten in the other fails the typecheck.
 */

export const LOCALES = ['fr', 'en'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'fr';

/** BCP 47 tags for Intl and for Astryx's own catalogue. */
export const LOCALE_TAGS: Record<Locale, string> = { fr: 'fr-FR', en: 'en-US' };

const fr = {
  app: {
    name: 'Board AI',
    description: "Tableau d'affichage local piloté par MCP",
    tagline: 'Tableaux locaux pilotés par MCP',
  },
  live: {
    connecting: 'Connexion…',
    live: 'En direct',
    offline: 'Hors ligne, reconnexion…',
    closed: 'Déconnecté, rechargez la page',
  },
  home: {
    heading: 'Boards',
    intro: 'Chaque board est un fichier JSON local dans data/boards, mis à jour en direct par les outils MCP.',
    emptyTitle: "Aucun board pour l'instant",
    emptyDescription: "Demandez à Claude d'afficher quelque chose sur le board : il le crée avec l'outil MCP board_apply.",
    connectHint: 'Serveur MCP (Streamable HTTP), déjà déclaré dans .mcp.json :',
    cardCount: (n: number) => (n > 1 ? `${n} cartes` : `${n} carte`),
    workspaces: 'Espaces de travail',
    workspacesIntro: 'Déclarés dans data/workspaces.json ; chacun a ses boards et son serveur MCP (/api/mcp/<espace>).',
  },
  theme: {
    label: (mode: string) => `Thème : ${mode}`,
    modes: { system: 'Système', light: 'Clair', dark: 'Sombre' },
    systemHint: 'Suit le réglage clair ou sombre de votre ordinateur',
  },
  board: {
    example: `Demandez par exemple à Claude :
  « Affiche sur le board l'état de ce dépôt git »
  « Fais un board de santé du projet (tests, types, lint) »`,
    hidden: (n: number) => (n > 1 ? `${n} cartes masquées` : `${n} carte masquée`),
    offlineSince: (since: string) => `Hors ligne depuis ${since}`,
    offlineDescription: 'Le serveur du board ne répond pas : vous voyez la dernière version reçue. La page se met à jour dès son retour.',
    unreadable: 'Board illisible',
    unreadableHelp:
      'Corrigez le fichier JSON du board, ou demandez à Claude de restaurer une version enregistrée (board_restore) ou de supprimer le board (board_delete).',
    fullscreen: 'Plein écran',
    exitFullscreen: 'Quitter le plein écran',
    fullscreenKey: 'Touche F',
    follow: 'Suivre Claude',
    followTooltip: 'Revenir à la section que Claude présente',
    previous: 'Précédent',
    previousKey: 'Flèche gauche',
    next: 'Suivant',
    nextKey: 'Flèche droite ou Espace',
    exitPresentation: 'Quitter la présentation',
    nothingToPresent: 'Rien à présenter',
    noCardYet: "Ce board n'a pas encore de carte.",
    notify: { on: 'Notifications activées', off: 'Activer les notifications', denied: 'Notifications bloquées' },
    notifyTooltip: {
      on: 'Cliquez pour ne plus être prévenu',
      off: 'Être prévenu sur le bureau quand une carte passe en erreur',
      denied: 'Autorisez les notifications pour ce site dans le navigateur',
    },
    present: 'Présenter',
    parent: 'Board parent',
    shownCards: 'Cartes affichées',
    all: 'Tous',
    problems: 'Problèmes',
    problemsCount: (n: number) => `Problèmes (${n})`,
    search: 'Rechercher dans les cartes',
    searchPlaceholder: 'Rechercher (touche /)',
    empty: 'Ce board est vide',
    missing: (id: string) => `Le board « ${id} » n'existe pas encore`,
    emptyDescription: "Il se remplit en direct quand Claude utilise l'outil MCP board_apply.",
    noMatch: 'Aucune carte ne correspond au filtre.',
    sectionEmpty: "Aucune carte pour l'instant.",
  },
};

export type Messages = typeof fr;

const en: Messages = {
  app: {
    name: 'Board AI',
    description: 'Local information board driven over MCP',
    tagline: 'Local boards driven over MCP',
  },
  live: {
    connecting: 'Connecting…',
    live: 'Live',
    offline: 'Offline, reconnecting…',
    closed: 'Disconnected, reload the page',
  },
  home: {
    heading: 'Boards',
    intro: 'Each board is a local JSON file in data/boards, updated live by the MCP tools.',
    emptyTitle: 'No board yet',
    emptyDescription: 'Ask Claude to show something on the board: it creates it with the board_apply MCP tool.',
    connectHint: 'MCP server (Streamable HTTP), already declared in .mcp.json:',
    cardCount: (n: number) => (n === 1 ? '1 card' : `${n} cards`),
    workspaces: 'Workspaces',
    workspacesIntro: 'Declared in data/workspaces.json; each has its own boards and MCP server (/api/mcp/<workspace>).',
  },
  theme: {
    label: (mode: string) => `Theme: ${mode}`,
    modes: { system: 'System', light: 'Light', dark: 'Dark' },
    systemHint: 'Follows the light or dark setting of your computer',
  },
  board: {
    example: `For example, ask Claude:
  "Show the state of this git repository on the board"
  "Make a project health board (tests, types, lint)"`,
    hidden: (n: number) => (n === 1 ? '1 card hidden' : `${n} cards hidden`),
    offlineSince: (since: string) => `Offline since ${since}`,
    offlineDescription: 'The board server is not answering: you are seeing the last version received. The page updates as soon as it is back.',
    unreadable: 'Unreadable board',
    unreadableHelp: 'Fix the board JSON file, or ask Claude to restore a saved version (board_restore) or to delete the board (board_delete).',
    fullscreen: 'Full screen',
    exitFullscreen: 'Exit full screen',
    fullscreenKey: 'F key',
    follow: 'Follow Claude',
    followTooltip: 'Go back to the section Claude is presenting',
    previous: 'Previous',
    previousKey: 'Left arrow',
    next: 'Next',
    nextKey: 'Right arrow or Space',
    exitPresentation: 'Exit presentation',
    nothingToPresent: 'Nothing to present',
    noCardYet: 'This board has no card yet.',
    notify: { on: 'Notifications on', off: 'Turn on notifications', denied: 'Notifications blocked' },
    notifyTooltip: {
      on: 'Click to stop being notified',
      off: 'Get a desktop notification when a card turns to error',
      denied: 'Allow notifications for this site in the browser',
    },
    present: 'Present',
    parent: 'Parent board',
    shownCards: 'Cards shown',
    all: 'All',
    problems: 'Problems',
    problemsCount: (n: number) => `Problems (${n})`,
    search: 'Search the cards',
    searchPlaceholder: 'Search (/ key)',
    empty: 'This board is empty',
    missing: (id: string) => `The board "${id}" does not exist yet`,
    emptyDescription: 'It fills in live when Claude uses the board_apply MCP tool.',
    noMatch: 'No card matches the filter.',
    sectionEmpty: 'No card yet.',
  },
};

export const MESSAGES: Record<Locale, Messages> = { fr, en };

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

export function messagesFor(locale: Locale): Messages {
  return MESSAGES[locale];
}
