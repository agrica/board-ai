# Board AI – application de bureau (prototype Tauri v2)

Une icône dans la zone de notification de Windows et de petites fenêtres sans cadre posées sur le bureau, une par carte. **Le produit reste l'application web** : cette application n'embarque aucune interface du board ; elle affiche, dans des fenêtres WebView2, le board qui tourne déjà sur cet ordinateur (`http://127.0.0.1:3333` par défaut) et ne fait que le lire.

Statut : prototype. Pas d'installeur, pas de binaire publié, pas de signature ; seul Windows a été essayé.

## Ce qu'elle fait

- **Icône de notification.** Clic gauche : ouvre la fenêtre principale (la page d'accueil du board). Clic droit : le menu
  - **Ouvrir le board** ;
  - **Tableaux** › un tableau : l'ouvre dans la fenêtre principale ;
  - **Widgets** › un tableau › une carte : ouvre ou ferme le widget de cette carte (coché = ouvert) ;
  - **Démarrer avec Windows** : lance l'application à l'ouverture de session (clé `Run` de votre seul compte, sans droits administrateur) ;
  - **Quitter**.
- **Board absent.** Tant que rien ne répond, le menu affiche « Board AI ne répond pas », avec **Démarrer le board (board-ai)** si la commande `board-ai` est dans le `PATH` (elle est lancée en arrière-plan avec `start --no-open --port <port>`, sa sortie dans `board-ai-server.log`), sinon **Comment démarrer le board (npx)…** qui ouvre la section du README sur npx. L'application réessaie toutes les 5 s (toutes les secondes juste après un démarrage) ; la fenêtre principale ouverte entre-temps affiche une page d'explication puis le board dès qu'il répond. Quand le board revient après une coupure, les pages restées sur la page d'erreur de WebView2 (fenêtre principale, widgets) sont rechargées. Si le port répond mais que ce n'est pas Board AI, le menu le dit.
- **Reconnaissance du board** : comme le lanceur npx (`probeBoard` dans `scripts/lib/launcher.mjs`), `GET /manifest.webmanifest` doit répondre 2xx avec `"name": "Board AI"`.
- **Liste des tableaux et des cartes** : lue sur les flux SSE que les pages utilisent déjà (`/api/boards/stream`, premier évènement `boards` ; `/api/boards/<id>/stream`, premier évènement `board`), puis la connexion est fermée. Aucune route serveur n'a été ajoutée. Relecture toutes les 15 s ; le menu n'est reconstruit que si quelque chose a changé.
- **Widgets** : fenêtres sans cadre, sans entrée dans la barre des tâches, redimensionnables, **pas** toujours au premier plan. Chacune affiche `/b/<board>?desktop=1&cards=<carte>` : le mode bureau du board (lecture seule, sans menus, liens inactifs, connexion coupée quand la page est masquée). Avec une seule carte, la page n'affiche que cette carte, sans titre de tableau ni de section, et elle **remplit la fenêtre** : pas de barre de défilement de page, un graphique, une jauge ou une figure prend toute la hauteur restante et suit le redimensionnement (un tableau ou une liste trop longs défilent dans la carte). Un nouveau widget prend une taille selon le type de carte (KPI ou progression petits, jauge un peu plus haute, graphique, figure ou frise plus larges, tableau ou liste plus hauts) ; la taille vient du seul type, jamais du contenu mesuré, donc la page ne peut pas faire redimensionner la fenêtre en boucle. Position et taille sont ensuite enregistrées par carte dans `widgets.json` et les widgets ouverts reviennent au démarrage suivant (un widget placé sur un écran débranché revient au centre).
- **Barre du widget** (en haut, 20 px) : glisser pour **déplacer** la fenêtre ; × la **ferme** ; on la redimensionne par ses bords. Au survol apparaissent :
  - le bouton de **fond**, qui passe d'**Opaque** (◼, la carte telle quelle) à **Translucide** (◩ : surface de la carte semi-transparente, 60 % par défaut, au-dessus du bureau) puis à **Transparent** (◻ : fenêtre entièrement transparente, sans surface ni bordure ; le texte garde un halo de la couleur de surface, clair ou sombre selon le thème, pour rester lisible sur n'importe quel fond d'écran) ;
  - hors mode opaque, **−** et **+** avec le pourcentage : l'**opacité de la surface** de la carte, de 0 à 100 % par pas de 10 (la molette sur la barre fait de même). Par défaut 60 % en translucide et 0 % en transparent ; changer de fond repart de la valeur par défaut du nouveau fond.

  En mode transparent, la barre elle-même s'efface presque entièrement et revient au survol. Fond et opacité sont enregistrés par widget dans `widgets.json` (`"style": "translucent" | "transparent"`, `"alpha": 0…100` ; absents = opaque, comme dans les fichiers écrits avant cette version) et s'appliquent **sans recharger la page** : l'application change l'effet de la fenêtre et exécute dans la page un court script (`Webview::eval`, envoyé depuis Rust : la page n'obtient aucun accès IPC) qui pose les mêmes attributs que `?bg=` et `?alpha=` et met l'adresse à jour, pour qu'un rechargement ultérieur garde le réglage. Pas d'entrée dans le menu de l'icône pour ces réglages : ils se font sur le widget même.
- **Une seule instance** : relancer l'application ramène la fenêtre principale de celle qui tourne.
- **Fenêtre principale** : la fermer la masque seulement ; **Quitter** arrête l'application.

## Construire et lancer

Prérequis : Rust stable (1.92 ou plus récent, cible `x86_64-pc-windows-msvc`), les **Build Tools Visual Studio** avec la charge « Développement Desktop en C++ » (`link.exe` et le SDK Windows), WebView2 (fourni avec Windows 11). Aucune dépendance Node.js : le `package.json` de la racine n'est pas concerné.

```bash
cd desktop/src-tauri
cargo run                    # debug, avec une console qui affiche les journaux
cargo build --release        # target/release/board-ai-desktop.exe, sans console
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

La CLI Tauri n'est **pas** nécessaire : sans interface à construire, `cargo` suffit (`tauri-build` s'exécute dans `build.rs`). Elle a seulement servi à produire les icônes à partir de celles du site, sans rien installer :

```bash
cd desktop
pnpm dlx @tauri-apps/cli@2 icon ../public/icons/icon-512.png -o src-tauri/icons   # puis garder icon.ico, icon.png, 32x32, 128x128, 128x128@2x
```

Un installeur viendra plus tard avec `pnpm dlx @tauri-apps/cli@2 build` (`bundle.active` est à `false` dans `tauri.conf.json`).

## Configuration

| Réglage | Effet |
| --- | --- |
| `BOARD_PORT` | Port du board (prioritaire). |
| `settings.json` → `{ "port": 3334 }` | Port du board si `BOARD_PORT` n'est pas défini ; sinon 3333. |
| `BOARD_DESKTOP_CONFIG_DIR` | Autre dossier de configuration (tests, installation portable). |

Le dossier de configuration est `%APPDATA%\com.agrica.board-ai.desktop` : `settings.json` (écrit à la main), `widgets.json` (écrit par l'application, une écriture par seconde au plus pendant un déplacement), `board-ai-server.log` (sortie du board démarré depuis le menu). WebView2 garde ses données dans `%LOCALAPPDATA%\com.agrica.board-ai.desktop\EBWebView`.

## Sécurité : les choix

- **Aucune permission IPC pour le board.** Les pages du board (origine distante `http://127.0.0.1:<port>`) n'ont accès à aucune commande Tauri : aucune capacité ne déclare de `remote` (vérifié : un `invoke` depuis une carte répond « not allowed by ACL »). La seule capacité, `capabilities/widget-strip.json`, vise les webviews `strip-*` (la barre de déplacement, une page locale de `ui/`) et ne leur donne que `start-dragging` et `close` de leur propre fenêtre, plus les trois commandes de l'application (`widget_look`, `cycle_widget_style`, `step_widget_alpha`, déclarées dans `build.rs` pour avoir chacune sa permission) ; ces commandes ne touchent que le widget de la barre qui les appelle (déduit du libellé du webview, pas d'un argument). C'est pour cela qu'un widget est une fenêtre à **deux** webviews (`Window::add_child`, fonction `unstable` de Tauri 2) : la barre locale, qui a le droit de déplacer la fenêtre, et la carte distante, qui n'a aucun droit.
- **Navigation limitée à l'origine du board.** Toute navigation vers une autre origine est refusée (`on_navigation`) ; s'il s'agit d'un lien `http`/`https`, il s'ouvre dans le navigateur par défaut. Les autres schémas (`file:`, protocoles personnalisés, `javascript:`) ne sont jamais transmis au système. `target=_blank` et `window.open` ne créent jamais de webview : un lien du board va dans la fenêtre principale, un lien externe dans le navigateur.
- **Pas de plugin shell ni opener dans les webviews.** L'ouverture dans le navigateur se fait côté Rust (crate `open`), après les vérifications ci-dessus. Le plugin `single-instance` est piloté uniquement depuis Rust : aucune capacité n'expose ses commandes JavaScript. « Démarrer avec Windows » n'utilise pas `tauri-plugin-autostart`, dont le réglage par défaut écrit dans `HKLM` (tous les utilisateurs) quand l'application tourne en administrateur : `src/autostart.rs` appelle la crate `auto-launch` en mode « utilisateur courant » (`HKCU\...\Run`, valeur `Board AI`) et, à la désactivation, retire aussi l'entrée que Windows garde pour la page « Applications de démarrage » du Gestionnaire des tâches (`Explorer\StartupApproved\Run`).
- **Lecture seule.** L'application ne fait que des `GET` sur 127.0.0.1 (manifeste et flux SSE), sans TLS ni autre hôte. Elle n'ouvre aucun port : elle ne fait que se connecter à celui du board. Le mode `?desktop=1` rend lui-même la page inerte (liens et formulaires bloqués).
- **Démarrage du board** : seulement la commande `board-ai` trouvée dans le `PATH` (`.cmd`/`.exe` de `PATHEXT`, jamais un `.ps1`), avec des arguments fixes.

## Limites connues

- **Taille par défaut** : elle dépend du type de carte, pas de son contenu ; une carte très longue (tableau de cent lignes) défile dans sa fenêtre, à agrandir à la main. Le type n'est connu qu'après la première lecture des cartes (quelques secondes après le démarrage) ; un widget ouvert avant prend la taille générique.
- **Translucide**, sans flou : Windows rend l'effet acrylique ou mica opaque dès que la fenêtre perd le focus (le cas normal d'un widget), et l'ancien flou peint la fenêtre en noir sous Windows 11. En **transparent**, les clics sur les zones entièrement transparentes peuvent traverser vers le bureau selon la version de WebView2, et un fond d'écran très chargé reste moins lisible malgré le halo : augmentez alors l'opacité. Avant le premier affichage de la page, un widget transparent est vide (pas de flash blanc), un widget opaque aussi pendant un instant.
- **Redimensionnement** : avec l'ombre de fenêtre, Windows redimensionne par la bordure invisible juste à l'extérieur de la fenêtre ; le bord haut est occupé par la barre de déplacement.
- **WebView2** : chaque widget est un webview (et un processus de rendu WebView2) de plus ; une dizaine de widgets coûte de la mémoire. Non vérifié : une fenêtre simplement couverte par d'autres reste « visible » pour la page (la pause du mode bureau ne joue que si la fenêtre est réduite ou masquée).
- **Lively Wallpaper** : Lively affiche déjà un board en fond d'écran avec le même `?desktop=1`. Les widgets sont des fenêtres posées au-dessus du bureau (elles passent devant le fond d'écran et derrière les autres fenêtres), pas un fond d'écran : les deux peuvent coexister, mais afficher la même carte aux deux endroits n'a pas d'intérêt.
- **Démarrer avec Windows** enregistre le chemin de l'exécutable qui l'a activé : depuis un build de debug, c'est `target\debug\board-ai-desktop.exe`.
- Pas d'installeur, de mise à jour automatique ni de signature ; pas d'essai sur macOS ou Linux.
