# Console Deploy Internals

La Console se lance via le setup racine :

```bash
./setup.sh
```

Ce dossier contient seulement la stack Compose utilisee par `setup.sh`.

En VPS, configure le wildcard DNS demande par le setup :

```dns
Type:  A
Name:  *
Value: <IP_DU_VPS>
```

Il couvre `console.example.com` et tous les futurs projets comme
`demo.example.com` ou `demo-storage.example.com`.

Checklist manuelle minimale apres setup :

- login Console OK
- creation d'un projet `demo`
- `demo` apparait dans la liste
- ouverture du projet depuis la Console OK
- Stop / Start / Destroy OK

## Update checks

La Console lit la derniere version publiee sur les releases GitHub de Motherbase. `UPDATE_CHECK_URL` dans `deploy/console/.env` designe un autre canal, ou `off` pour ne rien verifier. Ce panneau est informatif : la mise a jour du serveur s'applique avec `./deploy/update.sh`, puis chaque projet se met a jour depuis ses propres reglages.

## Frontière Docker

La Console n'embarque ni CLI Docker, ni socket, ni API Docker générique.
Le service interne `orchestrator` est le seul composant de cette stack qui
monte le socket. Son port n'est pas publié, son réseau est `internal`, son
bearer est généré par `setup.sh` et ses routes sont limitées aux opérations
métier sur des slugs/manifests validés.
