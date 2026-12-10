# Board AI – application de bureau (Windows, Tauri v2)

Une icône dans la zone de notification de Windows et de petites fenêtres sans cadre posées sur le bureau, une par carte. **Le board reste l'application web** : cette application n'embarque aucune interface du board ; elle affiche, dans des fenêtres WebView2, le board qui tourne sur cet ordinateur (`http://127.0.0.1:3333` par défaut) et ne fait que le lire. Si aucun board ne répond, elle peut le démarrer elle-même.

Seul Windows est pris en charge (Windows 10 et 11, WebView2).

## Installation

Chaque release GitHub joint `Board-AI-Setup-<version>.exe` (installeur NSIS construit par `.github/workflows/release.yml`, job `desktop-installer`). Il s'installe **pour votre seul compte**, sans droits administrateur, dans `%LOCALAPPDATA%\Board AI`, avec un raccourci dans le menu Démarrer et une entrée dans « Applications installées » pour le désinstaller. La désinstallation retire aussi l'entrée « Démarrer avec Windows » ; vos réglages (`%APPDATA%\com.agrica.board-ai.desktop`) restent, sauf si vous cochez la suppression des données.

Installation silencieuse (déploiement, tests) : `Board-AI-Setup-<version>.exe /S`, ou `/S /D=C:\chemin\complet` pour choisir le dossier (`/D=` en dernier, sans guillemets). Désinstallation silencieuse : `"%LOCALAPPDATA%\Board AI\uninstall.exe" /S`.

**L'installeur n'est pas signé.** Au premier lancement, Windows SmartScreen affiche « Windows a protégé votre ordinateur » : **Informations complémentaires** › **Exécuter quand même**. Un navigateur peut aussi signaler le téléchargement comme peu courant. Pour vérifier que le fichier vient bien de ce dépôt : `gh attestation verify Board-AI-Setup-<version>.exe -R agrica/board-ai` (attestation de provenance publiée par le workflow), ou comparer avec `Board-AI-Setup-<version>.exe.sha256`.

Prévu : signer l'installeur et l'exécutable avec [SignPath Foundation](https://signpath.org/) (certificat de signature de code gratuit pour les projets open source, signature faite dans le workflow par l'action SignPath après approbation de chaque release). Il faudra demander l'adhésion du projet, ajouter le secret `SIGNPATH_API_TOKEN` et une étape de signature entre `desktop-installer` et `desktop-release`. SmartScreen continue d'avertir tant que le certificat n'a pas acquis de réputation.

## Ce qu'elle fait

- **Icône de notification.** Clic gauche : ouvre la fenêtre principale (la page d'accueil du board). Clic droit : le menu
  - **Ouvrir le board** ;
  - **Tableaux** › un tableau : l'ouvre dans la fenêtre principale ;
  - **Widgets** › un tableau › une carte (✓ devant une carte dont le widget est ouvert) :
    - **Afficher le widget** : ouvre ou ferme le widget de cette carte ;
    - **Fond** › **Opaque**, **Translucide** ou **Transparent** ;
    - **Opacité** › 0 % à 100 % par pas de 10 (hors fond opaque) ;
    - **Rester sous les fenêtres** : ce widget reste derrière les fenêtres ordinaires, comme un gadget de bureau, au lieu de passer devant quand on clique dessus ;
    - **Clics traversants** (fond transparent seulement) : le widget ignore la souris, les clics vont à ce qui est dessous (le bureau, une fenêtre) ;
  - **Afficher tous les widgets** / **Masquer tous les widgets** : les fenêtres sont masquées, pas fermées (partage d'écran, présentation) ; elles reviennent au prochain démarrage ;
  - **Verrouiller les widgets** : plus de déplacement ni de redimensionnement, la barre du haut disparaît et la carte occupe toute la fenêtre ; le menu de l'icône reste le seul moyen de les régler et de les fermer ;
  - **Widgets sous les fenêtres** : « Rester sous les fenêtres » pour tous (ce choix remplace ceux faits widget par widget) ;
  - **Rétablir les clics sur les widgets** (affiché quand un widget est en clics traversants) : le moyen de reprendre la main sur un widget que la souris ne peut plus atteindre ; décocher « Clics traversants » dans son menu fait de même ;
  - **Démarrer le board automatiquement** (coché par défaut) ;
  - **Démarrer avec Windows** : lance l'application à l'ouverture de session ;
  - **Installer la mise à jour x.y.z**, quand une nouvelle version est publiée (voir « Mises à jour ») ;
  - la version, et **Quitter**.
- **Board absent.** Tant que rien ne répond, le menu affiche « Board AI ne répond pas » avec **Démarrer le board (board-ai)** ou **(npx)**, **Réessayer** et **Ouvrir la fenêtre** (page d'explication, puis le board dès qu'il répond). L'application réessaie toutes les 5 s (toutes les secondes pendant un démarrage). Quand le board revient après une coupure, les pages restées sur la page d'erreur de WebView2 sont rechargées. Si le port répond mais que ce n'est pas Board AI, le menu le dit et rien n'est démarré.
- **Démarrage automatique du board.** Avec « Démarrer le board automatiquement », si le port est libre au lancement de l'application, elle démarre le board : la commande `board-ai` si elle est installée (`npm i -g`, trouvée dans le `PATH`, `.cmd`/`.exe`, jamais un `.ps1`), sinon `npx --yes https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz` (Node.js requis ; le premier démarrage télécharge le paquet, une demi-minute environ). Arguments fixes : `start --no-open --port <port>`, sans console visible, sortie dans `board-ai-server.log` (dossier de configuration, menu **Journal du board…**). Le menu affiche alors « Board démarré par l'application ». Un board qui s'arrête avant d'avoir répondu n'est pas relancé en boucle : le menu l'indique, avec le journal et **Démarrer le board** ; un board démarré par l'application qui s'arrête ensuite est relancé une fois. Un board que l'application n'a pas démarré (`pnpm dev`, un service) n'est jamais relancé ni arrêté par elle.
- **Quitter** arrête le board **seulement si l'application l'a démarré** : Ctrl+Break à son groupe de processus (le lanceur de board-ai s'arrête proprement, comme sur Ctrl+C : verrou libéré, historique fermé), puis, s'il est encore là après 7 s, arrêt forcé de l'arborescence (`taskkill /T /F`). Les releases antérieures à 0.1.4 ne gèrent pas ce signal et s'arrêtent sans nettoyage ; le verrou laissé (`launcher-<port>.lock`) est repris au démarrage suivant.
- **Reconnaissance du board** : comme le lanceur npx (`probeBoard` dans `scripts/lib/launcher.mjs`), `GET /manifest.webmanifest` doit répondre 2xx avec `"name": "Board AI"`.
- **Liste des tableaux et des cartes** : lue sur les flux SSE que les pages utilisent déjà (`/api/boards/stream`, premier évènement `boards` ; `/api/boards/<id>/stream`, premier évènement `board`), puis la connexion est fermée. Aucune route serveur n'a été ajoutée. Relecture toutes les 15 s ; le menu n'est reconstruit que si quelque chose a changé.
- **Widgets** : fenêtres sans cadre, sans entrée dans la barre des tâches, redimensionnables, jamais toujours au premier plan. Chacune affiche `/b/<board>?desktop=1&cards=<carte>` : le mode bureau du board (lecture seule, sans menus, liens inactifs, connexion coupée quand la page est masquée). Avec une seule carte, la page n'affiche que cette carte et **remplit la fenêtre** (un graphique, une jauge ou une figure prend toute la hauteur ; un tableau ou une liste trop longs défilent dans la carte). Un nouveau widget prend une taille selon le type de carte (KPI ou progression petits, jauge un peu plus haute, graphique, figure ou frise plus larges, tableau ou liste plus hauts), jamais selon le contenu mesuré, donc la page ne peut pas faire redimensionner la fenêtre en boucle. Les widgets rouverts au démarrage apparaissent dès que le board répond, avant la lecture des cartes ; un widget qui n'a pas encore de taille enregistrée prend alors la taille générique, puis celle de son type dès que celui-ci est connu, sauf si vous l'avez redimensionné entre-temps.
- **Placement** : position et taille sont enregistrées par carte dans `widgets.json` (en pixels physiques, avec le facteur d'échelle de l'écran). Au démarrage, un widget dont la barre n'est plus visible sur aucun écran (écran débranché, disposition changée) revient sur l'écran principal, centré dans la zone de travail (décalé s'il y en a plusieurs). Sa taille est rendue à l'identique en pixels logiques : un widget enregistré sur un écran à 150 % revient à la même taille apparente sur un écran à 100 %, et un changement d'échelle pendant que l'application tourne garde aussi la taille logique.
- **Barre du widget** (en haut, 20 px ; absente quand les widgets sont verrouillés) : glisser pour **déplacer** la fenêtre ; × la **ferme** ; on la redimensionne par ses bords. Au survol apparaissent :
  - le bouton de **fond**, qui passe d'**Opaque** (◼, la carte telle quelle) à **Translucide** (◩ : surface de la carte semi-transparente, 60 % par défaut, au-dessus du bureau) puis à **Transparent** (◻ : fenêtre entièrement transparente, sans surface ni bordure ; le texte garde un halo de la couleur de surface, clair ou sombre selon le thème, pour rester lisible sur n'importe quel fond d'écran) ;
  - hors mode opaque, **−** et **+** avec le pourcentage : l'**opacité de la surface** de la carte, de 0 à 100 % par pas de 10 (la molette sur la barre fait de même). Par défaut 60 % en translucide et 0 % en transparent ; changer de fond repart de la valeur par défaut du nouveau fond.

  En mode transparent, la barre elle-même s'efface presque entièrement et revient au survol. Les mêmes réglages sont dans le menu de l'icône ; un changement fait d'un côté apparaît de l'autre. Ils s'appliquent **sans recharger la page** : l'application change l'effet de la fenêtre et exécute dans la page un court script (`Webview::eval`, envoyé depuis Rust : la page n'obtient aucun accès IPC) qui pose les mêmes attributs que `?bg=` et `?alpha=` et met l'adresse à jour, pour qu'un rechargement ultérieur garde le réglage.
- **Une seule instance** : relancer l'application ramène la fenêtre principale de celle qui tourne.
- **Fenêtre principale** : la fermer la masque seulement ; **Quitter** arrête l'application.

## Démarrer avec Windows

L'option écrit la valeur `Board AI` sous `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (votre seul compte), avec le chemin de l'exécutable **installé**. Elle est refusée, grisée avec l'explication dans le menu, depuis un build de développement (`cargo run`, tout ce qui est sous `target\debug`) : ce chemin change ou disparaît à chaque reconstruction. Si l'application installée trouve une entrée qui désigne un autre exécutable (ancienne installation, build de développement), elle la fait pointer sur elle-même au démarrage.

## Mises à jour

L'application installée peut se mettre à jour depuis les releases GitHub (`tauri-plugin-updater`) : elle lit `https://github.com/agrica/board-ai/releases/latest/download/latest.json` 30 s après son démarrage puis toutes les 12 h, et, si une version plus récente existe, le menu affiche **Installer la mise à jour x.y.z**. L'installeur téléchargé est vérifié par sa signature (clé publique intégrée à l'exécutable), puis lancé en mode passif ; l'application enregistre ses widgets, arrête le board qu'elle a démarré et se ferme, et la nouvelle version démarre.

Cette fonction n'existe que dans les builds qui intègrent la clé publique : le workflow de release la compile seulement si le secret `TAURI_SIGNING_PRIVATE_KEY` **et** la variable `TAURI_UPDATER_PUBKEY` existent. Sans eux, l'installeur est construit sans mise à jour automatique, et aucun `latest.json` n'est publié. Pour l'activer (une fois) :

1. Créez la paire de clés, protégée par un mot de passe, **hors du dépôt** :
   ```bash
   npx --yes @tauri-apps/cli@2.13.0 signer generate -w ~/.tauri/board-ai-updater.key
   ```
   Cela écrit `board-ai-updater.key` (clé privée) et `board-ai-updater.key.pub` (clé publique). Gardez la clé privée et son mot de passe dans un gestionnaire de mots de passe : perdue, aucune mise à jour ne peut plus être signée pour les installations existantes (il faudrait réinstaller à la main).
2. Enregistrez-les dans le dépôt GitHub (Settings › Secrets and variables › Actions) :
   ```bash
   gh secret set TAURI_SIGNING_PRIVATE_KEY -R agrica/board-ai < ~/.tauri/board-ai-updater.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD -R agrica/board-ai   # saisi au clavier
   gh variable set TAURI_UPDATER_PUBKEY -R agrica/board-ai < ~/.tauri/board-ai-updater.key.pub
   ```
3. Publiez une release : le job `desktop-release` signe l'installeur (`Board-AI-Setup-<version>.exe.sig`) et joint `latest.json`. Les installations faites **à partir de cette release** se mettront à jour ensuite ; celles d'avant (sans clé) doivent être mises à jour une fois à la main.

Le job qui compile l'application ne voit jamais la clé privée (seulement si le secret existe) ; seul le job de publication, qui n'exécute pas le code du projet, signe le fichier. La signature produite par `tauri signer sign` ne contient pas le numéro de version (seulement l'horodatage et le nom du fichier) : l'option `requireSignedVersion` du plugin reste donc désactivée, et la protection contre un retour à une version plus ancienne repose sur la comparaison de versions et sur HTTPS vers github.com.

## Construire depuis les sources

Prérequis : Rust stable (1.92 ou plus récent, cible `x86_64-pc-windows-msvc`), les **Build Tools Visual Studio** avec la charge « Développement Desktop en C++ » (`link.exe` et le SDK Windows), WebView2 (fourni avec Windows 11). Aucune dépendance Node.js pour le code de l'application.

```bash
cd desktop/src-tauri
cargo run                    # debug, avec une console qui affiche les journaux
cargo build --release        # target/release/board-ai-desktop.exe, sans console
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

L'installeur se construit avec la CLI Tauri (téléchargée par npx ; elle télécharge NSIS au premier usage) :

```bash
cd desktop/src-tauri
npx --yes @tauri-apps/cli@2.13.0 build --bundles nsis -- --locked
# target/release/bundle/nsis/Board AI_<version>_x64-setup.exe
```

La version est celle du `package.json` de la racine (`"version": "../../package.json"` dans `tauri.conf.json`). Les icônes viennent de celles du site : `npx @tauri-apps/cli@2.13.0 icon ../public/icons/icon-512.png -o src-tauri/icons` (depuis `desktop/`, puis garder `icon.ico`, `icon.png`, `32x32`, `128x128`, `128x128@2x`). La CI (`ci.yml`, job « Desktop app (Windows) », compris dans « CI OK ») vérifie formatage, Clippy et tests quand `desktop/` change.

## Configuration

| Réglage | Effet |
| --- | --- |
| `BOARD_PORT` | Port du board (prioritaire). |
| `settings.json` → `"port"` | Port du board si `BOARD_PORT` n'est pas défini ; sinon 3333. |
| `settings.json` → `"autoStartBoard"`, `"locked"`, `"belowWindows"` | Écrits par le menu de l'icône (« Démarrer le board automatiquement », « Verrouiller les widgets », « Widgets sous les fenêtres »). Les autres clés du fichier sont conservées. |
| `BOARD_DESKTOP_CONFIG_DIR` | Autre dossier de configuration (tests, installation portable). |
| `BOARD_HOME` | Transmis au board que l'application démarre (dossier de ses données). |

Le dossier de configuration est `%APPDATA%\com.agrica.board-ai.desktop` : `settings.json`, `widgets.json` (écrit par l'application, une écriture par seconde au plus pendant un déplacement), `board-ai-server.log` (sortie du board démarré par l'application). Par widget, `widgets.json` garde `x`, `y`, `width`, `height` (pixels physiques), `scale` (échelle de l'écran en %, 150 pour 1,5), `style` (`"translucent"` ou `"transparent"` ; absent = opaque), `alpha` (0…100), `below` (absent = réglage global) et `clickThrough`. WebView2 garde ses données dans `%LOCALAPPDATA%\com.agrica.board-ai.desktop\EBWebView`.

## Sécurité : les choix

- **Aucune permission IPC pour le board.** Les pages du board (origine distante `http://127.0.0.1:<port>`) n'ont accès à aucune commande Tauri : aucune capacité ne déclare de `remote` (vérifié : un `invoke` depuis une carte répond « not allowed by ACL »). La seule capacité, `capabilities/widget-strip.json`, vise les webviews `strip-*` (la barre de déplacement, une page locale de `ui/`) et ne leur donne que `start-dragging` et `close` de leur propre fenêtre, plus les trois commandes de l'application (`widget_look`, `cycle_widget_style`, `step_widget_alpha`, déclarées dans `build.rs` pour avoir chacune sa permission) ; ces commandes ne touchent que le widget de la barre qui les appelle (déduit du libellé du webview, pas d'un argument). C'est pour cela qu'un widget est une fenêtre à **deux** webviews (`Window::add_child`, fonction `unstable` de Tauri 2) : la barre locale, qui a le droit de déplacer la fenêtre, et la carte distante, qui n'a aucun droit. Les réglages du menu de l'icône (couche, clics traversants, verrou) sont appliqués depuis Rust et ne sont exposés à aucune page.
- **Navigation limitée à l'origine du board.** Toute navigation vers une autre origine est refusée (`on_navigation`) ; s'il s'agit d'un lien `http`/`https`, il s'ouvre dans le navigateur par défaut. Les autres schémas (`file:`, protocoles personnalisés, `javascript:`) ne sont jamais transmis au système. `target=_blank` et `window.open` ne créent jamais de webview.
- **Pas de plugin shell ni opener dans les webviews.** L'ouverture dans le navigateur (et du journal du board) se fait côté Rust (crate `open`). Les plugins `single-instance` et `updater` sont pilotés uniquement depuis Rust : aucune capacité n'expose leurs commandes JavaScript. « Démarrer avec Windows » n'utilise pas `tauri-plugin-autostart`, dont le réglage par défaut écrit dans `HKLM` quand l'application tourne en administrateur : `src/autostart.rs` appelle la crate `auto-launch` en mode « utilisateur courant » et, à la désactivation, retire aussi l'entrée que Windows garde pour le Gestionnaire des tâches (`Explorer\StartupApproved\Run`).
- **Lecture seule.** L'application ne fait que des `GET` sur 127.0.0.1 (manifeste et flux SSE). Elle n'ouvre aucun port. Le mode `?desktop=1` rend lui-même la page inerte (liens et formulaires bloqués). Seul le vérificateur de mises à jour sort de la machine (HTTPS vers github.com), et seulement dans un build qui intègre la clé.
- **Démarrage du board** : seulement la commande `board-ai` du `PATH` (`.cmd`/`.exe` de `PATHEXT`, jamais un `.ps1`) ou `npx` du `PATH` avec l'adresse fixe du paquet de la dernière release, toujours avec des arguments fixes, et `BOARD_NO_OPEN=1`.

## Limites connues

- **Taille par défaut** : elle dépend du type de carte, pas de son contenu ; une carte très longue défile dans sa fenêtre, à agrandir à la main.
- **Translucide**, sans flou : Windows rend l'effet acrylique ou mica opaque dès que la fenêtre perd le focus (le cas normal d'un widget), et l'ancien flou peint la fenêtre en noir sous Windows 11. En **transparent** sans « Clics traversants », les clics sur les zones entièrement transparentes peuvent traverser vers le bureau selon la version de WebView2 ; avec, toute la fenêtre les laisse passer, barre comprise (d'où le passage par le menu de l'icône). Un fond d'écran très chargé reste moins lisible malgré le halo : augmentez alors l'opacité.
- **Rester sous les fenêtres** : le widget est maintenu au bas de l'ordre des fenêtres ; « Afficher le bureau » (Win+D) le masque comme toute fenêtre, et décocher l'option ne le ramène pas au premier plan (cliquez dessus). Ce n'est pas un widget épinglé au fond d'écran : pour cela, Lively Wallpaper avec `?desktop=1` (voir le README principal).
- **Redimensionnement** : avec l'ombre de fenêtre, Windows redimensionne par la bordure invisible juste à l'extérieur de la fenêtre ; le bord haut est occupé par la barre de déplacement.
- **WebView2** : chaque widget est un webview (et un processus de rendu WebView2) de plus ; une dizaine de widgets coûte de la mémoire. Une fenêtre simplement couverte par d'autres reste « visible » pour la page (la pause du mode bureau ne joue que si la fenêtre est réduite ou masquée).
- **Démarrage du board par npx** : il faut Node.js ; le premier démarrage télécharge le paquet (une demi-minute environ) ; ensuite npm le reprend de son cache.
- **Placement** : la vérification « écran débranché » se fait à l'ouverture d'un widget ; un écran débranché pendant que l'application tourne laisse Windows déplacer les fenêtres à sa façon.
- Installeur non signé (SmartScreen) ; pas d'essai sur macOS ou Linux.
