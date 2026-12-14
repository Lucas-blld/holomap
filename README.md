# HOLOMAP

HOLOMAP affiche l'actualité mondiale sur un globe holographique en 3D. Les informations sont collectées toutes les heures et placées sur la carte. Les événements graves déclenchent une alerte et un zoom automatique. Un clic sur un point ouvre une fiche, avec une vidéo quand il en existe une.

## Démarrage rapide

Il faut Node.js 22 ou plus récent.

```powershell
npm install
copy .env.example .env
npm run dev
```

Ouvrez ensuite http://localhost:5173. Le globe ne montre que de vraies actualités. Il se remplit pendant la première collecte, qui prend quelques minutes.

- `npm run dev` lance le serveur (port 8787) et l'interface Vite (port 5173), qui renvoie `/api` vers le serveur. Une première collecte part au démarrage.

## Commandes

| Commande | Rôle |
|---|---|
| `npm run dev` | Serveur et interface en mode développement |
| `npm run collect` | Lance une collecte tout de suite, sans attendre l'heure suivante |
| `npm run regeocode` | Replace les événements des dernières 72 h d'après le lieu cité dans leur titre (après avoir enrichi la liste des lieux). Les événements analysés par l'IA ne sont pas touchés |
| `npm run repair -- 48` | Serveur arrêté : redate, replace et réenrichit par l'IA les événements des 48 dernières heures, puis fusionne les doublons |

**Date des événements** : la date affichée est celle de l'événement, pas celle de l'article. L'IA la déduit du titre et du chapeau (« lundi », « le 8 décembre ») par rapport à la date de parution. Elle n'est gardée que si elle tombe dans les 14 jours précédant la parution. Sans indication, c'est la première parution qui compte. Pour GDELT, qui donne l'heure d'indexation, la date lue dans l'URL de l'article (`/2026/12/09/`) l'emporte quand elle est plus ancienne. Un même fait repris un ou deux jours plus tard au même endroit, avec un titre très proche, est rattaché au premier événement.
| `npm test` | Tests Vitest : dédoublonnage, gravité par défaut, lecteur RSS, filtre des notifications |
| `npm run typecheck` | Vérification TypeScript stricte |
| `npm run build` | Vérifie les types et compile l'interface dans `dist/` |
| `npm start` | Mode production : avec `NODE_ENV=production`, le serveur sert aussi `dist/` |

## Clés et variables d'environnement

Toutes les clés vont dans `.env`, jamais dans le code. Ce fichier est ignoré par git. L'application fonctionne sans aucune clé : elle utilise alors GDELT et les flux RSS, avec une gravité et une catégorie estimées par mots-clés.

| Variable | Défaut | Rôle |
|---|---|---|
| `API_PORT` | `8787` | Port du serveur. Ce n'est pas `PORT`, que certains outils imposent déjà à l'interface |
| `HOST` | `127.0.0.1` | Adresse d'écoute. Mettez `0.0.0.0` pour l'ouvrir au réseau (c'est le cas dans Docker) |
| `DB_PATH` | `./data/holomap.db` | Base SQLite |
| `COLLECT_ON_START` | `true` | Collecte au démarrage du serveur |
| `COLLECT_CRON` | `0 * * * *` | Fréquence de collecte (toutes les heures, à l'heure pile) |
| `MAX_ARTICLES_PER_RUN` | `120` | Plafond d'événements traités par collecte |
| `ANTHROPIC_API_KEY` | vide | Active l'analyse par Claude : titre et résumé en français, catégorie, gravité, lieu |
| `GEMINI_API_KEY` | vide | Alternative gratuite à Claude (utilisée si `ANTHROPIC_API_KEY` est vide), même analyse. Clé sur https://aistudio.google.com/apikey, sans activer la facturation |
| `GEMINI_MODELS` | `gemini-flash-latest,gemini-3.8-flash,gemini-3.7-flash,gemini-3-flash-preview,gemini-flash-lite-latest,gemini-3.1-flash-lite` | Modèles Gemini essayés dans l'ordre. Le niveau gratuit n'accorde que **20 requêtes par jour et par modèle** : plusieurs modèles multiplient ce budget. Un modèle dont le quota du jour est épuisé est écarté jusqu'à sa remise à zéro. Quand Google est saturé (erreur 503), le suivant prend le relais, avec un second tour après 15 s |
| `GEMINI_MAX_REQUESTS_PER_RUN` | `3` | Requêtes Gemini au plus par collecte (40 événements chacune), soit environ 72 par jour en collecte horaire. Les événements les plus importants passent en premier (gravité estimée, région suivie, nombre de médias) ; les autres gardent les règles simples |
| `CLAUDE_MODEL` | `claude-haiku-5-5` | Modèle utilisé, rapide et peu coûteux. Vous pouvez le changer |
| `YOUTUBE_API_KEY` | vide | Active la recherche de vidéos sur YouTube |
| `NEWSAPI_KEY` | vide | Ajoute NewsAPI comme troisième source (facultatif) |
| `NOMINATIM_USER_AGENT` | voir `.env.example` | Identifiant envoyé à Nominatim, comme ses règles l'exigent. Mettez-y un contact à vous |

Où trouver les clés :

- **Claude** : https://platform.claude.com, rubrique *API Keys*.
- **YouTube Data API v3** : Google Cloud Console, activez « YouTube Data API v3 », puis créez une clé API. Le quota gratuit est de 10 000 unités par jour. Une collecte horaire en consomme environ 325 (lecture des chaînes et 3 recherches au plus), soit environ 7 800 par jour.
- **NewsAPI** : https://newsapi.org. L'offre gratuite est réservée au développement.

Redémarrez `npm run dev` après avoir modifié `.env`.

## Comment fonctionne la collecte

À chaque collecte :

1. **Sources** : GDELT, puis les flux RSS, puis NewsAPI si une clé est présente. Chaque source suit l'interface `NewsSource` (`server/collector/types.ts`).
2. **Filtre** : on garde les articles de moins de 48 h dont l'adresse n'est pas déjà connue.
3. **Dédoublonnage** : deux articles décrivent le même événement si leurs titres se ressemblent, s'ils sont à moins de 6 h d'écart et si leurs lieux sont proches. Ils deviennent alors un seul point, avec plusieurs sources.
4. **Analyse** : Claude traite les articles par lots de 20 et renvoie un JSON vérifié par Zod. Sans clé, ou en cas d'erreur, des valeurs par défaut prennent le relais : gravité et catégorie par mots-clés, lieu repéré dans le titre.
5. **Géocodage** : on utilise d'abord les coordonnées fournies par la source ou par Claude. Sinon, on interroge Nominatim, à une requête par seconde au plus. Les réponses sont gardées en cache dans la base.
6. **Vidéo**, pour les événements des dernières 48 h, dans cet ordre :
   - une vidéo fournie par le flux RSS ;
   - les dernières vidéos des chaînes de `config/trusted-channels.json` (Al Jazeera, BBC, Reuters, Middle East Eye, Al Arabiya, TRT World…). Elles sont associées aux événements en comparant les mots des titres, les mots rares pesant plus que les mots courants. Cette étape ne coûte qu'une unité de quota par chaîne ;
   - une recherche YouTube, qui coûte 100 unités : 3 au plus par collecte, pour les événements graves restés sans vidéo. Les pays et catégories de la rubrique `priority` passent en premier et sont cherchés dès la gravité 2. Par défaut, ce sont les conflits au Moyen-Orient.

   Une vidéo n'est retenue que si elle est publique et intégrable. Elle est lue dans un lecteur youtube-nocookie et n'est jamais téléchargée.
7. **Diffusion** : les nouveaux événements arrivent dans le navigateur par `/api/stream` (SSE). Ceux de gravité 3 ou plus, datant de moins de 12 h, déclenchent une alerte.

Chaque requête réseau est tentée 3 fois au plus, avec un délai qui double à chaque essai. L'état de la dernière collecte est visible en haut à droite de l'écran et sur `/api/health`.

## Région suivie de près (Moyen-Orient)

`config/focus.json` définit une région suivie en priorité. Par défaut, c'est le Moyen-Orient. Pour cette région :
- **Sources** : 12 flux spécialisés s'ajoutent aux flux généralistes, avec des points de vue variés (BBC, Guardian, NYT, France 24, Le Monde, Al-Monitor, Middle East Eye, Times of Israel, Jerusalem Post, Asharq Al-Awsat, Iran International). Tehran Times, média d'État iranien, est fourni désactivé.
- **GDELT** lui réserve jusqu'à 40 places en plus des 80 événements les plus cités du monde.
- **Plafond par collecte** : la région a son propre quota de `MAX_ARTICLES_PER_RUN`, en plus de celui du reste du monde.
- **Vidéos** : ses conflits et événements politiques passent en premier, dès la gravité 2.
- **Bouton** : le bouton magenta « ◉ Moyen-Orient » (touche O) n'affiche que la région et y amène le globe. Un second clic revient au monde entier.

**Presse française** : Le Monde, Le Figaro, Libération, franceinfo, RFI Moyen-Orient, Courrier international, La Croix, Les Echos, TV5Monde et 20 Minutes. Les lieux sont reconnus dans les titres français : « Liban », « Beyrouth », « la capitale saoudienne », « détroit d'Ormuz », « frappes israéliennes »… L'Orient-Le Jour refuse l'accès automatique à son flux (erreur 403) ; il est fourni désactivé. Le Point et Le Monde diplomatique n'ont pas de flux exploitable.

**Liste des événements** : le bouton « ☰ Liste » (touche L) affiche les événements visibles sur le globe, avec les mêmes filtres, triés par heure ou par gravité. Elle s'ouvre seule quand on active la région suivie sur ordinateur. Un clic sur une ligne ouvre la fiche. Sur téléphone, la liste s'ouvre en volet du bas.

Pour suivre une autre région, modifiez dans ce fichier le nom, les pays (codes ISO et codes FIPS de GDELT), les mots-clés, le cadre (`bbox`) et le point de vue (`view`).

## Indice de risque géopolitique (GPR)

La jauge « Risque mondial » de l'en-tête et l'encadré du pays choisi dans la liste viennent de l'indice
GPR de Dario Caldara et Matteo Iacoviello (« Measuring Geopolitical Risk », *American Economic Review*, 2022),
publié sur https://www.matteoiacoviello.com/gpr.htm sous licence Creative Commons BY.

- Indice mondial quotidien (normale 1985-2019 = 100), mis à jour par les auteurs chaque lundi ; sous-indices
  menaces et actes.
- Indices mensuels pour 44 pays (dont Israël, l'Arabie saoudite, la Turquie, l'Égypte ; pas l'Iran ni l'Irak).
- `server/gpr.ts` vérifie les fichiers au plus toutes les 6 h, par requêtes conditionnelles : ils ne sont
  retéléchargés que s'ils ont changé. Aucune clé n'est nécessaire.

## Violence réelle sur le terrain (UCDP)

L'indice GPR mesure l'inquiétude des médias, pas les faits. En regard, HOLOMAP affiche la violence armée
réellement constatée : le jeu de données mensuel « UCDP Candidate » de l'université d'Uppsala
(https://ucdp.uu.se/downloads/, licence CC BY), avec affrontements, morts et civils tués par pays.

- Tous les pays, y compris l'Iran, l'Irak, la Syrie, le Liban et le Yémen.
- Publié chaque mois, avec environ 6 semaines de retard. Les tensions sans violence n'y figurent pas.
- `server/ucdp.ts` télécharge chaque version mensuelle une seule fois (6 derniers mois) et ne garde que les
  totaux. Le pays d'un événement est déduit de ses coordonnées, avec la même carte que le globe
  (`shared/countryShapes.ts`) ; à cette échelle, Gaza est comptée avec Israël.

## Ajouter une source

**Un flux RSS ou Atom** : ajoutez une entrée dans `config/feeds.json`, puis redémarrez.

```json
{ "name": "Mon journal", "url": "https://exemple.com/monde/rss.xml", "enabled": true }
```

**Une autre source** : créez une classe qui suit `NewsSource` dans `server/collector/sources/`, avec `id`, `name`, `enabled()` et `fetchArticles()`. Ajoutez-la ensuite à `buildSources()` dans `server/collector/sources/index.ts`.

Les flux AP et Reuters sont désactivés : leurs adresses publiques renvoyaient une erreur 403 ou 404 lors des essais.

## Utilisation

| Touche | Action |
|---|---|
| Glisser / molette | Tourner, zoomer |
| Espace | Arrêter ou relancer la rotation |
| V | Vue satellite |
| M | Carte à plat (et retour au globe) |
| O | Région suivie seule (Moyen-Orient), puis retour au monde entier |
| L | Liste des événements affichés, triée par heure ou par gravité |
| Flèches | Déplacer la vue |
| Échap | Fermer la fiche, revenir à la vue d'ensemble |

- La barre du haut filtre par catégorie et par période (1 h, 24 h, 7 j).
- La couleur d'un point indique sa gravité : cyan pour 1 et 2, jaune pour 3, orange pour 4, magenta pour 5. Les événements de gravité 4 ou plus ont aussi un faisceau.
- Un point s'estompe après 24 h et disparaît après 72 h. Avec la période 7 j, il reste visible plus longtemps, très estompé.
- Le bouton cloche affiche le journal des 50 dernières alertes. Le bouton de notifications demande l'autorisation au navigateur, et seulement quand vous cliquez dessus.
- Le zoom automatique sur une alerte n'a lieu que si vous ne manipulez pas le globe à ce moment-là. Le bouton « Retour vue d'ensemble » ramène à la vue précédente.
- Le bouton « Mouvement réduit » coupe la rotation, les effets de parasites et les vols de caméra. Il est activé d'office si votre système le demande.
- Sur téléphone, la fiche s'ouvre en bas de l'écran.

## Faire tourner HOLOMAP en continu

**Docker** (le plus simple) :

```powershell
docker compose up -d --build
```

L'application est alors sur http://localhost:8787. La base est gardée dans le volume `holomap-data`, et les clés sont lues dans `.env`.

**pm2**, sans Docker :

```powershell
npm run build
$env:NODE_ENV = "production"
npx pm2 start npm --name holomap -- start
npx pm2 save
```

## HOLOMAP sur GitHub (sans PC allumé)

Le workflow `.github/workflows/holomap.yml` fait tourner HOLOMAP gratuitement sur GitHub :

- toutes les heures (à HH:07), GitHub Actions lance une collecte (`scripts/github-run.ts`) puis exporte les données en JSON ;
- le site est publié sur GitHub Pages en version statique (`VITE_STATIC_DATA=1`) : la page lit `data/*.json` et vérifie toutes les 2 minutes si une collecte s'est terminée ;
- la base SQLite est conservée d'une heure à l'autre dans la release `data-store` du dépôt (ne pas la supprimer) ;
- les clés sont des secrets du dépôt (Settings › Secrets and variables › Actions). Pour les copier depuis `.env` sans les afficher : `powershell -ExecutionPolicy Bypass -File scripts/github-secrets.ps1` (après `gh auth login`).

Une collecte à la main : onglet **Actions** › « HOLOMAP — collecte horaire et site » › **Run workflow**.

À savoir :
- Ne laissez pas en plus HOLOMAP collecter sur votre PC avec la même clé Gemini : les deux se partageraient le quota gratuit.
- GitHub suspend les tâches planifiées d'un dépôt public après 60 jours sans activité sur le dépôt. Il prévient par e-mail ; un clic sur « Enable workflow » dans l'onglet Actions les relance.
- Les horaires de GitHub Actions ne sont pas garantis : une collecte peut partir avec quelques minutes de retard.

## Partager HOLOMAP avec un groupe (lien public)

Deux fenêtres PowerShell, dans le dossier du projet :

```powershell
npm run prod
```

```powershell
npm run share
```

La première compile le site et lance le serveur sur le port 8787. La seconde ouvre un tunnel Cloudflare gratuit (sans compte) et affiche un lien `https://….trycloudflare.com` à envoyer au groupe. Le binaire `cloudflared.exe` (officiel, signé par Cloudflare) est dans `tools/cloudflared/`.

- Le lien marche tant que le PC est allumé et que les deux fenêtres restent ouvertes. Il change à chaque relance de `npm run share`.
- Le site partagé ne permet que de consulter. Les clés API restent sur le serveur, et les visites ne consomment pas le quota Gemini.
- Le flux en direct (SSE) ne traverse pas ce type de tunnel : la page le détecte au bout de 8 s, interroge le serveur toutes les 30 s et recharge événements et alertes à la fin de chaque collecte.
- Toute personne qui a le lien peut ouvrir HOLOMAP.
- Après une nouvelle compilation, relancez `npm run prod` : le serveur ne sert que les fichiers présents à son démarrage.

## Règles d'usage respectées

- On ne garde que le titre, un court résumé (280 caractères au plus) et le lien. Le texte complet des articles n'est jamais stocké : le bouton « Lire l'article » renvoie vers le site d'origine.
- Aucune donnée personnelle n'est collectée. Les préférences (son, mouvement réduit) restent dans le navigateur.
- Nominatim est appelé au plus une fois par seconde, avec un identifiant, et ses réponses sont gardées en cache.
- Les vidéos YouTube sont lues dans le lecteur officiel youtube-nocookie et ne sont jamais téléchargées.
- Données d'événements : [GDELT Project](https://www.gdeltproject.org/). Fonds de carte : Natural Earth, via `world-atlas`.

## Choix techniques

- Le globe est écrit directement avec Three.js, sans la bibliothèque three-globe. Il fallait que chaque couche (terres, frontières, grille, points) puisse passer du globe à la carte à plat dans le même shader, ce que three-globe ne permet pas.
- Le serveur et les scripts (`collect`, `regeocode`, `repair`) partagent la base SQLite. Le serveur y relève chaque seconde et demie les nouveaux événements à diffuser. Ainsi, un script lancé à part apparaît aussi en direct dans le navigateur.

## Arborescence

```
client/       interface (Vite, Three.js)
  src/globe/  rendu du globe, shaders, points
  src/ui/     fiche, bannières, journal
server/       API Fastify, base SQLite, SSE
  collector/  sources, dédoublonnage, Claude, géocodage, vidéos
shared/       types communs
scripts/      collect, regeocode, repair
config/       flux RSS, chaînes YouTube de confiance
tests/        tests Vitest
```
