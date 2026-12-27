# BDPM Open API (Hub Médicaments France)

Hub gratuit de données ouvertes synchronisant quotidiennement la **Base de Données Publique des Médicaments (BDPM)** officielle vers des endpoints JSON statiques shardés, accompagnés d'un kit client résilient et de la **Glassy Sidebar V10**.

## Licence & Attribution (obligatoire)
- **Licence** : [Licence Ouverte / Open Licence version 2.0 (Etalab)](https://www.etalab.gouv.fr/licence-ouverte-open-licence/)
- **Source** : Base de Données Publique des Médicaments (BDPM) — ANSM / HAS / UNCAM — [data.gouv.fr](https://www.data.gouv.fr/fr/datasets/base-de-donnees-publique-des-medicaments-base-officielle/)
- **Intégrité** : Données officielles **non altérées** (réutilisation libre avec attribution obligatoire).

## Endpoints publics (GitHub Pages)
Base : `https://guilitkaludevi-creator.github.io/bdpm-open-api`
- `/health.json` — statut de santé, dernière synchro et métriques
- `/meta.json` — métadonnées, licence Etalab, SHA-256 des fichiers sources
- `/search-index.json` — index de recherche rapide (nom, substance, CIS, CIP13)
- `/by-cis/{cis[-2:]}.json` — fiches complètes (présentations CIP, prix, remboursement, composition, génériques, CPD, ruptures/tensions ANSM, RCP & Notice)
- `/by-cip/{cip[-2:]}.json` — lookup rapide CIP7/CIP13 → CIS
- `/client/bdpm-client.js` — client JS résilient + widget UI complet
- `/client/app-resilience.js` — `escapeHtml`, `safeUrl`, `fetchWithRetry`, `createIdempotencyKey`, `structuredLog`
- `/client/glassy-sidebar.css` & `/client/glassy-sidebar.js` — Glassy Sidebar V10 + palette `⌘K`

## Mise à jour manuelle
```bash
node scripts/sync-bdpm.mjs
```
