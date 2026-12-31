# Design — Style A (Rust Legacy Ops)

Système de design verrouillé. Toute nouvelle vue réutilise ces jetons, sans valeur en dur.


## Règles

- **Deux modes**, sombre par défaut, clair en option (direction « Cendre »). Bascule Système / Clair / Sombre dans la barre du haut, retenue par navigateur (`localStorage` « mode »). `MODE_SCRIPT` (`src/lib/mode.ts`) pose `data-theme` sur `<html>` avant le premier affichage ; sans JavaScript, la page reste sombre.
- La **barre du haut suit le mode** (clair ou sombre). Deux niveaux : logo, écrans et mode d'affichage ; puis filtre de serveur et état en direct (données d'exemple, agent, flux).
- **Bande d'ambiance** (`Ambiance.tsx`) sous la barre, derrière le titre de page uniquement : courbes de niveau qui défilent lentement (une maîtresse sur cinq) et un repère carré par ligne d'activité reçue en direct (rouille pour un combat, vert pour une connexion, gris sinon ; #1 à gauche, #2 à droite). Image fixe si le système demande moins d'animations, en pause quand l'onglet est caché. Entre deux événements en direct, des **échos** des 40 dernières lignes d'activité réelles apparaissent au hasard toutes les 1,5 à 4,5 s, à demi-intensité (jamais inventés : seulement des événements reçus).
- En-tête de page commun (`PageHead`) : titre visible (`.banner`, 30 px, la bande d'ambiance passe derrière), ligne d'info facultative, contrôles à droite (période, affichage).
- **Sommaire de page** (`PageToc`, monté dans le layout) : un lien par panneau (`Panel` porte `data-toc` = son icône), dès deux panneaux. Panneau en vue marqué d'un trait rouille à gauche. À partir de 1824 px, icônes et titres dans la marge gauche ; de 1440 px, icônes seules, titres au survol ou au focus ; plus étroit, un bouton « Sections » en bas à gauche ouvre la même liste. Défilement doux (sauf mouvement réduit), l'ancre du panneau dans l'adresse.
- **Contrôles segmentés** (`segGroup` / `segClass` dans `tab-class.ts`) pour le serveur, les périodes et le mode d'affichage : groupe creux, option active sur fond de panneau avec un trait d'accent dessous. Les sept écrans gardent les onglets pleins.
- **Filtres d'Activité** : une barre (recherche joueur, période segmentée, bouton « Types n/12 », Réinitialiser) ; les types par famille dans un panneau à droite (en bas sur téléphone, Échap ou clic à côté pour fermer) ; une ligne « Filtres actifs » d'étiquettes retirables quand quelque chose est filtré. Tout s'applique à la volée.
- **Recherches de noms** (Chat, Joueurs, Activité, Bans, /w et @) : casse, accents, espaces, tirets et signes ignorés (`search-key.ts`, fonction SQLite `search_key`). Sans résultat, ou toujours sur Chat, une ligne « Noms proches » (contient le texte, ou une à deux fautes de frappe). La recherche du Chat filtre à la frappe, dans son propre panneau : Entrée n'y envoie jamais de message ; l'écriture en jeu a son panneau « Écrire en jeu » au-dessus.
- **Loot de la fiche joueur** (`LootPanel`, `loot-story.ts`) : un journal, pas un signalement. Une phrase qui dit d'abord si quelque chose est suspect, puis les visites aux coffres des autres (ouvertes), les corps, le sol et les coffres permis (repliés). Par visite : chez qui, comment le coffre était ouvert, ce qui a été pris. Rien de deviné : sans ligne du jeu, « Not explained ». Seules les visites juste après un mur traversé sont « Suspicious » ; le Dossier ne garde que celles-là. Textes en anglais dans toutes les langues.
- **Avis sur les tirs** (`ShotLine`, `shot-opinion.ts`) : une étiquette et ses chiffres, sur la fiche joueur (panneau « Shots ») et sous chaque joueur signalé de Feedback. Cinq niveaux : Suspicious, Unusual, Good player, Nothing unusual, Not enough shots to tell. Un écart ne compte que s'il est sûr à 95 % : un rang élevé pour un seul cas reste « usual ». « Good player » disparaît dès qu'autre chose vise le joueur (ban, premier avis, score). Règles dans `$DATA_DIR/shot-rules.txt`, jamais dans le dépôt ; textes en anglais dans toutes les langues.
- **Tirs de la fiche joueur** (`CombatPanel`, `shot-detail.ts`) : période (30 j, 7 j, 3 j, 24 h, ou des dates et heures au choix, un an en arrière au plus, saisies et affichées à l'heure de celui qui regarde et en 31/12/2026 dans toutes les langues (`DateField` : le champ du navigateur met le mois d'abord en anglais), UTC dans l'adresse ; les heures sont gardées 30 jours, avant ce sont des jours UTC entiers et le panneau le dit) et serveur choisis dans le panneau, gardés dans l'adresse (`?shots=`, `?shotfrom=` et `?shotto=`, `?shotserver=`). Mesures, puis tableaux par serveur, arme, distance et partie du corps ; « others » = médiane des autres joueurs sur la même période et les mêmes serveurs, tue sous 20 joueurs. L'avis des 30 jours sur tous les serveurs reste en haut, et le dit quand un filtre est posé ; sous une autre période, une seconde ligne donne l'avis sur elle seule, avec les mêmes seuils (« Not enough shots to tell » quand elle en contient trop peu).
- **Carte** : relief gris accordé au mode (multiplié en clair, assombri en sombre). Marqueurs = **tuiles d'icônes** (icône du jeu maison sur un carré de la couleur de la couche, `--map-<couche>`) ; quand les événements (morts, kills, constructions) dépassent 150 points, ils passent en petits carrés jusqu'au zoom ×2, joueurs, bots et bases gardent leurs tuiles. Noms des joueurs et des bots (toujours s'ils sont 30 ou moins, sinon à partir du zoom ×2,5), point survolé et coordonnées sous le curseur. La légende est aussi le sélecteur de couches (liens) ; affichage et période dans l'en-tête de page.
- **Chaleur** : comptes par case de 50 m lissés (gaussienne, environ 70 m), normalisés en racine du maximum, passés dans la rampe `--heat-1..4` (braises qui brillent en mode écran sur le sombre, encre rouille multipliée sur le clair), plus trois isolignes (quart, moitié, trois quarts du point le plus chaud) comme les courbes de niveau de la bande d'en-tête. Au survol : nombre d'événements sur 150 m autour du curseur. Lissage et isolignes : `src/lib/contours.ts` (partagé avec la bande d'en-tête).
- **Touches en relief** (classe `.key`) sur les actions principales seulement : Se connecter, Filtrer, Afficher, Envoyer l'annonce.
- Signature de l'écran En direct : une cellule par place de chaque serveur, pleine pour chaque joueur connecté (`ServerStates` avec `places`).
- **Serveurs de l'écran En direct** (`ServerStates`), pensé pour une flotte qui grandit : un serveur seul reste à côté du titre ; à partir de deux, une grille de cartes pleine largeur sous le titre (colonnes de 18rem minimum). Carte : point d'état, `#id` et nom (tronqué, nom complet au survol), joueurs/places, cellules, puis l'état en toutes lettres, le dernier redémarrage, la mémoire et le wipe ; un serveur arrêté a un bord rouille. Chaque carte mène au filtre de ce serveur. Au-dessus, une ligne de décompte par état qui nomme les serveurs arrêtés ou inconnus, et la date de prochain wipe partagée par le plus de serveurs (dite une fois ; une carte ne montre la sienne que si elle diffère). Avec plusieurs régions, un groupe repliable par région (`<details>`), dont l'en-tête garde les serveurs arrêtés ou inconnus visibles une fois replié. Les tuiles chiffrées ne listent plus chaque serveur : totaux, plus les seuls serveurs sans mesure de mémoire.
- **Angles droits** : aucun arrondi (rayon 0), pas d'ombre portée. Les points d'état sont des carrés.
- **Majuscules** (classe `.banner` : Roboto Condensed, graisse forte, espacement léger) réservées au logo et aux titres de page et de panneau, 16 px et plus. Jamais sur un pseudo de joueur.
- Onglets, boutons, étiquettes de formulaire, en-têtes de tableau, tuiles KPI et légendes : **casse normale**, sans espacement des lettres (`font-bold` pour onglets, boutons, étiquettes et en-têtes).
- **Chiffres, heures et identifiants en monospace** (JetBrains Mono, chiffres tabulaires). Les mots restent en Roboto Condensed, puces d'activité comprises.
- Boutons et onglets : survol et état pressé (`active:brightness-85`).

## Textes

- État vide : un titre qui dit ce qui manque, puis une phrase « Cette liste montrera … dès que … ». On ne répète pas que c'est vide.
- Les balises de log (`[Players]`, `[Bots]`, `[Activity]`, `SERVER_START`) et les mots des joueurs (kill, sleeper, bot) restent tels quels.
- Puces d'activité : le mot-clé de l'action vue dans les logs (KILL, JOIN, RESPAWN…), jamais la catégorie d'acteur.
- Une durée affichée seule dit à quoi elle se rapporte (« il y a 9 h »), sauf sous un titre qui le dit déjà.
- Une aide de champ dit la règle exacte appliquée par le code (ex. : « le joueur vu le plus récemment »).
- Tout s'affiche aussi sur téléphone (mise en page fluide, pas de défilement horizontal de page).
- Un écran sans donnée affiche un état vide explicite, jamais une erreur.

## Jetons de couleur (variables CSS dans `:root`, `src/app/globals.css`)

| Variable     | Valeur    | Usage                         |
| ------------ | --------- | ----------------------------- |
| `--bg`       | `#2B2B2F` | fond de page                  |
| `--panel`    | `#38383D` | panneaux, cartes              |
| `--bar`      | `#232326` | barres (en-tête, navigation)  |
| `--line`     | `#4A4A50` | traits, bordures              |
| `--text`     | `#E9E6DF` | texte                         |
| `--muted`    | `#9A978F` | texte atténué                 |
| `--accent`   | `#D6452B` | accent                        |
| `--good`     | `#6FBF73` | état bon                      |
| `--warn`     | `#E0A93B` | attention                     |
| `--critical` | `#D6452B` | état critique                 |

Mode clair (`:root[data-theme='light']`, mêmes noms) : `--bg` `#E3E1DD`, `--panel` `#F5F4F1`, `--panel-2` `#DCD9D4`, `--bar` `#EBE9E5`, `--line` `#D3D0CA`, `--text` `#232326`, `--muted` `#5F5C57`, `--accent` `#C43B22`, `--accent-strong` et `--accent-bright` `#B8361F`, `--good` `#2E7A3B`, `--warn` `#8A5D0C`. Les puces d'activité gardent leurs couleurs. Contrastes vérifiés par les mêmes tests que le sombre (bloc « light mode »).
Ajoutés : `--panel-2` (cellules vides), `--key-edge` (bord des touches), `--topo` / `--topo-index` (courbes de niveau).

Exposés à Tailwind v4 via `@theme` : `bg-bg`, `bg-panel`, `bg-bar`, `border-line`, `text-text`, `text-muted`, `text-accent`, `text-good`, `text-warn`, `text-critical`.

## Typographie

- **Roboto Condensed** (`--font-roboto-condensed`, utilitaire `font-sans`) : titres et texte.
- **JetBrains Mono** (`--font-jetbrains-mono`, utilitaire `font-mono`, classe `.num`) : chiffres, heures.
- Chargées avec `next/font/google` dans `src/app/layout.tsx`.

## Accessibilité : ajustements de contraste (WCAG 2.1 AA)

Mesurés avec la formule WCAG ; testés dans `tests/unit/live-view.test.ts` (lecture de `globals.css`).

| Jeton | Avant | Après | Raison |
| ----- | ----- | ----- | ------ |
| `--muted` | `#9A978F` (4,0:1 sur panneau) | `#A4A19A` (4,52:1) | texte 12 à 13 px sur panneau |
| `--accent-strong` (nouveau) | | `#D4442B` | texte blanc sur fond accent : `#D6452B` donne 4,43:1, `#D4442B` 4,51:1 (onglet actif, puce KILL) |
| `--accent-bright` (nouveau) | | `#E2644A` | anneau de focus et courbe #2 sur panneau (accent `#D6452B` : 2,63:1 ; il faut 3:1) |
| puce KILL | `#D6452B` / blanc | `#D4442B` / blanc | idem accent-strong |

Puces d'activité : **une teinte douce de la famille du type, texte de la même famille** (4,5:1 ou plus, testé dans les deux modes). Combat (KILL, SLEEPER) rouille, mort ocre, connexion vert, chat public bleu, équipe et canaux turquoise, messages privés rose, commandes sombre, admin violet, construction gris chaud, le reste neutre. Plus de blanc pur ni d'aplat saturé. Valeurs dans `globals.css` (`--chip-<type>-bg/-fg`, sombre et clair).
L'accent `#D6452B` n'est pas utilisé comme couleur de texte.

Contrôles du bord des champs et du texte, ajoutés à l'audit de la tâche 14 (mesurés dans le navigateur, tous les textes visibles des huit pages) :

| Élément | Avant | Après | Raison |
| ------- | ----- | ----- | ------ |
| bord des champs (`input`, `select` des filtres, des logs, de la carte, de la connexion) | `--line` (1,34:1 sur panneau) | `--muted` (4,5:1) | un champ doit se distinguer de son fond à 3:1 (WCAG 1.4.11) |
| champ de connexion en focus (bord et anneau) | `--accent` (2,63:1) | `--accent-bright` (3,42:1) | l'anneau de focus doit atteindre 3:1 |
| bouton « Se connecter » | `--accent` / `--text` (3,55:1) | `--accent-strong` / blanc (4,51:1) | texte 16 px |
| liens « Afficher tout » / « Réduire » des logs | `--accent-bright` (3,42:1) | `--text`, souligné | texte 13 px sur panneau |

## Décisions de l'audit Hallmark (tranchées le 2026-11-03)

Audit fait avec `sloplint.mjs` de Hallmark (nutlope/hallmark, MIT) : analyse statique des fichiers de `src/` puis `--render` sur la connexion et les sept écrans (données de démonstration). Hallmark n'a servi qu'à contrôler, jamais à générer. La ligne 12 vient d'une relecture du code. RedFive a validé les 12 recommandations.

| # | Règle | Constat | Décision |
| - | ----- | ------- | -------- |
| 1 | Hallmark 67 : étiquettes en capitales espacées | `.banner` sur onglets, étiquettes, boutons, en-têtes de tableau, tuiles KPI, légendes, puces. | **Adapté.** Majuscules réservées au logo et aux titres (16 px et plus) ; le reste en casse normale, sans espacement. Le pseudo du joueur sur sa fiche n'est plus en majuscules. |
| 2 | Hallmark 64 : étiquettes en monospace | `.chip` en JetBrains Mono. | **Adapté.** Puces en Roboto Condensed gras 12 px, en majuscules (mots-clés des logs serveur), largeur fixe pour l'alignement. |
| 3 | Hallmark 63 : ponctuation de gabarit | Points d'état (`TopBar`, `LiveRefresh`, `ServerStates`…), séparateurs `·`. | **Écart assumé.** Chaque point dit un état en direct et est doublé d'un texte. |
| 4 | Hallmark 7b : blanc pur | Texte des puces KILL, SLEEPER, DEATH, ADMIN ; onglet actif et boutons. | **Adapté en partie.** SLEEPER, DEATH, ADMIN passent à `--text`. Blanc gardé sur `--accent-strong` (écart assumé) : un blanc teinté y descend sous 4,5:1 (`#F7F4EE` : 4,10:1). |
| 5 | Hallmark 20 : tampon Hallmark en tête du CSS | | **Non applicable**, l'interface ne vient pas de Hallmark. |
| 6 | Hallmark 34 : `overflow-x: clip` sur `html` et `body` | Aucun débordement mesuré. | **Écart assumé.** Il masquerait un futur débordement ; le test e2e mesure à 390 px. |
| 7 | Hallmark F16 : surfaces du navigateur | Sélection et barres de défilement aux couleurs du système. | **Adapté.** `::selection` sur `--accent-strong` / blanc, `scrollbar-color` `--muted` sur `--bar`. |
| 8 | Hallmark 26b : aucun style `:active` | Boutons et onglets. | **Adapté.** `active:brightness-85` sur `tabClass`, Filtrer, Réinitialiser, Se connecter, pagination des joueurs et du flux. |
| 9 | Hallmark 49b : « Dernière connexion » sur 2 lignes à 320 px | En-tête de `/players`. | **Écart assumé**, seulement à 320 px ; la casse normale (décision 1) réduit la largeur. |
| 10 | Hallmark F25 : colonnes hors écran à 375 px | Tableaux de `/players`, `/bots`, résumé de `/map`. | **Écart assumé.** Défilement dans le cadre du tableau ; la page ne défile pas. |
| 11 | Hallmark 73 : texte peint sous un autre élément | `/` et `/machine`. | **Faux positif** : textes `sr-only` des graphiques. |
| 12 | Règle « angles droits » | `rounded-full` sur les points de `TopBar`, `LiveRefresh`, `MachineStatus`, `BotsList`, `BotsTable`. | **Adapté.** Points carrés partout. |


## Icônes

Jeu maison (`src/components/Icon.tsx`) : grille 16 px, trait 1,75, bouts carrés et angles vifs (règle « angles droits »), couleur `currentColor`, toujours décoratives (`aria-hidden`) : le texte à côté dit la même chose. Pas de bibliothèque d'icônes (leur trait arrondi jure avec le style A).
Où : onglets des écrans, titre de page (26 px, rouille), titre de panneau (16 px, rouille), libellé des tuiles chiffrées, puces d'activité (12 px, via `KindChip`), mode d'affichage (icône seule sous 1536 px, avec bulle), boutons de zoom de la carte, bandeau « Agent silencieux ». Ajouter une icône : un tracé dans `PATHS`, dans le même style.
