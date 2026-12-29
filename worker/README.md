# 📜 Le Chroniqueur sur Cloudflare Workers

Version du bot pour Cloudflare Workers (offre gratuite). Elle remplace le bot Python hébergé sur
Railway : mêmes commandes, même saga, même IA (Gemini).

## Comment ça marche

Le bot Python reste connecté en permanence à Discord. Le Worker, lui, ne tourne que quand Discord
l'appelle : chaque commande est envoyée à son adresse (l'« Interactions Endpoint URL »).

- **D1** (base SQLite de Cloudflare) stocke la saga, à la place de `lore.db`.
- **Queues** (file d'attente) exécute les tâches longues : écriture d'un chapitre, résumé,
  synchronisation. Discord exige une réponse en moins de 3 secondes, et Gemini est souvent plus
  lent. Le bot répond donc « en cours… » tout de suite, puis termine la tâche.
- `lore_canon.md` et `prologue.md`, à la racine du dépôt, sont intégrés au Worker à chaque
  déploiement.

## Différences avec la version Railway

| Railway (Python) | Cloudflare (Worker) |
|---|---|
| Supprimer un message dans le salon retire le chapitre tout de suite | Lance `/lore synchroniser` après avoir supprimé des messages à la main, ou supprime avec `/lore gerer` |
| Le prologue est publié au démarrage | `/lore prologue` publie les chapitres du prologue manquants |
| Les commandes d'officier sont cachées aux autres membres | Elles sont visibles par tous, mais refusées sans la permission « Gérer les messages » |
| Fournisseurs : Gemini, Groq, Ollama, Claude | Fournisseurs : Gemini, Groq |

## Commandes

| Commande | Effet |
|---|---|
| `/lore ecrire` | Formulaire : tu racontes, le Chroniqueur publie le chapitre dans le salon de lore |
| `/lore chapitre [numero]` | Relit un chapitre (le dernier par défaut) |
| `/lore sommaire` | Table des matières |
| `/lore resume` | Résumé épique de la saga |
| `/lore annuler` | Supprime le dernier chapitre (officiers) |
| `/lore gerer` | Menu pour choisir les chapitres à supprimer (officiers) |
| `/lore prologue` | Publie les chapitres de `prologue.md` qui ne sont pas encore publiés (officiers) |
| `/lore synchroniser` | Aligne la saga sur le salon : récupère les chapitres (migration), retire ceux dont le message a été supprimé, supprime les doublons du prologue (officiers) |

## Migration depuis Railway

Il faut un compte Cloudflare (gratuit) et Node.js 20 ou plus récent sur ton ordinateur.
Toutes les commandes se lancent dans le dossier `worker/`.

### 1. Installer et se connecter

```bash
cd worker
```

```bash
npm install
```

```bash
npx wrangler login
```

### 2. Créer la base et la file d'attente

```bash
npx wrangler d1 create chroniqueur
```

Copie le `database_id` affiché dans `wrangler.toml`, à la place de
`00000000-0000-0000-0000-000000000000`. Ensuite :

```bash
npm run db:init
```

```bash
npx wrangler queues create chroniqueur-jobs
```

### 3. Enregistrer les secrets

Chaque commande demande la valeur, qu'on colle dans le terminal. Les valeurs Discord se trouvent
sur le [Developer Portal](https://discord.com/developers/applications), dans l'application
existante du bot (garde la même application, pour que le Worker reconnaisse les chapitres déjà
publiés).

```bash
npx wrangler secret put DISCORD_TOKEN
```

```bash
npx wrangler secret put DISCORD_PUBLIC_KEY
```

```bash
npx wrangler secret put DISCORD_APPLICATION_ID
```

```bash
npx wrangler secret put GEMINI_API_KEY
```

- `DISCORD_TOKEN` : onglet *Bot*, le même token que sur Railway.
- `DISCORD_PUBLIC_KEY` : onglet *General Information*, champ **Public Key**.
- `DISCORD_APPLICATION_ID` : onglet *General Information*, champ **Application ID**.
- `GEMINI_API_KEY` : ta clé Gemini.

### 4. Déployer

```bash
npm run deploy
```

Wrangler affiche l'adresse du Worker, du type `https://chroniqueur.<ton-compte>.workers.dev`.

### 5. Enregistrer les commandes

Remplace les deux valeurs par ton token et ton Application ID :

```bash
DISCORD_TOKEN=ton_token DISCORD_APPLICATION_ID=ton_application_id npm run register
```

### 6. Brancher Discord sur le Worker

1. **Arrête d'abord le bot sur Railway** (supprime le service ou mets-le en pause). Sinon, à son
   prochain redémarrage, il republierait ou supprimerait des messages en parallèle du Worker.
2. Sur le Developer Portal, onglet *General Information*, colle l'adresse du Worker dans
   **Interactions Endpoint URL**, puis clique sur *Save Changes*. Discord vérifie l'adresse :
   si l'enregistrement est refusé, revérifie `DISCORD_PUBLIC_KEY`.

### 7. Récupérer la saga

Dans Discord, lance **`/lore synchroniser`**. Le Worker relit le salon de lore et récupère tous les
chapitres déjà publiés dans D1. Les récits originaux tapés par les membres restent sur Railway :
seuls les chapitres publiés sont récupérés, ce qui suffit au Chroniqueur pour garder le fil.

Ensuite, `/lore sommaire` doit afficher toute la saga, et `/lore ecrire` écrira le chapitre suivant.

## Au quotidien

- **Voir les logs** : `npx wrangler tail`.
- **Changer le lore ou le prologue** : modifie `lore_canon.md` ou `prologue.md`, puis
  `npm run deploy`. Pour un nouveau chapitre de prologue, lance ensuite `/lore prologue`.
- **Changer de modèle** : variables `AI_MODEL` et `AI_FALLBACK_MODELS` dans `wrangler.toml`,
  puis `npm run deploy`. Pour Groq : `AI_PROVIDER = "groq"` et le secret `GROQ_API_KEY`.

## Limites de l'offre gratuite

L'offre gratuite de Cloudflare suffit largement pour une guilde : 100 000 requêtes par jour pour les
Workers, et D1 et Queues inclus. Si l'IA ne répond pas, le membre reçoit un message d'erreur et
peut relancer `/lore ecrire`. Le chapitre n'est jamais publié en double.

## Tester en local

`npm run check` vérifie le code TypeScript. `npm run dev` lance le Worker en local (avec D1 et la
file d'attente simulées) ; les secrets vont alors dans un fichier `.dev.vars`, jamais versionné.
