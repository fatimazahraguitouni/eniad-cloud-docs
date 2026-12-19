# Cartable — ENIAD Cloud Docs

**Plateforme de partage de documents de cours déployée sur Amazon Web Services (VM EC2 Linux + Amazon S3)**

*Cartable* est le nom de l'application vue par les étudiants ; *ENIAD Cloud Docs* est le nom du projet.

Mini-Projet 2 — Module *Cloud Computing & Virtualisation* — ENIAD Berkane, 5ᵉ année Génie Informatique (2026-2027)

**Réalisé par :** Fatima Zahra Marghich & Fatima Zahra Guitouni (GI2F)

---

## 1. Contexte

À l'école, les supports de cours, énoncés de TP et comptes rendus circulent surtout par des groupes WhatsApp, des clés USB ou des emails. Les fichiers se perdent dans les conversations, ne sont pas classés par module et ne sont plus disponibles quand un téléphone change ou qu'un lien expire.

Le cloud public permet aujourd'hui de déployer une application accessible partout, sans acheter de serveur, en payant uniquement les ressources utilisées.

## 2. Problématique

> Comment mettre à disposition des étudiants une plateforme centralisée, accessible depuis Internet et fiable, pour partager les documents de cours, en s'appuyant sur les services d'un cloud public plutôt que sur une infrastructure physique ?

Cela soulève plusieurs questions techniques :
- Où **héberger l'application** (calcul) et comment la rendre accessible depuis Internet ?
- Où **stocker les fichiers** de façon durable et extensible, sans saturer le disque d'un serveur ?
- Comment **sécuriser** l'accès (ports exposés, fichiers non publics, secrets) ?
- Comment rendre le déploiement **reproductible** ?

## 3. Objectifs

1. Apprendre à utiliser un **cloud public** (Amazon Web Services, offre gratuite *Free Tier*) pour déployer une application web.
2. Créer et configurer une **machine virtuelle Linux** (IaaS) avec **Amazon EC2** : type d'instance, image, VPC, IP publique fixe (Elastic IP), groupe de sécurité.
3. Utiliser un **service de stockage cloud** managé : **Amazon S3**.
4. **Conteneuriser** l'application avec **Docker** et **Docker Compose**.
5. Mettre un **serveur web Nginx** en reverse proxy et une **base de données MySQL**.
6. Automatiser la création de l'infrastructure avec **AWS CLI** (dans AWS CloudShell).

## 4. Solution proposée

Une application web qui permet de **déposer, rechercher, télécharger et supprimer** des documents classés par module.

- Les **fichiers** sont envoyés dans un **bucket Amazon S3 privé** (dossier `documents/`), chiffré (SSE-S3) et accessible en HTTPS uniquement.
- Les **métadonnées** (titre, module, auteur, taille, nombre de téléchargements…) sont enregistrées dans **MySQL**.
- Le **téléchargement** se fait par une **URL pré-signée S3** temporaire : lecture seule, valable 10 minutes. Le bucket n'est jamais public.
- La VM accède au bucket grâce à un **rôle IAM** (profil d'instance) limité à ce seul bucket : **aucune clé d'accès AWS** n'est stockée sur la VM.
- L'application tourne dans des **conteneurs Docker** sur une **VM EC2 Ubuntu**. **Nginx** est le seul service exposé sur Internet, en **HTTPS** (certificat Let's Encrypt sur un nom `sslip.io` qui pointe vers l'IP fixe de la VM).
- La base MySQL est **sauvegardée chaque nuit** dans le dossier `sauvegardes/` du bucket.
- Des **règles de cycle de vie** S3 placent les documents en **Intelligent-Tiering** (passage automatique en accès peu fréquent, moins cher, après 30 jours sans consultation) et suppriment les sauvegardes de plus de 30 jours.

### Architecture

```
                       Utilisateur (navigateur, PC ou téléphone)
                                       │  HTTPS :443  (HTTP :80 redirigé)
                                       ▼
┌──────────────────────── Amazon Web Services – région eu-west-3 (Paris) – étiquette Project=cartable ───────────────┐
│                                                                                                                     │
│   Groupe de sécurité sg-cartable : ports 22 (SSH), 80 (HTTP) et 443 (HTTPS) uniquement                              │
│   ┌──────────── Instance EC2 Ubuntu 22.04 – t3.small – Elastic IP – rôle IAM cartable-ec2-role ────────┐            │
│   │  Docker Compose — réseau interne "backend"                                                         │            │
│   │   ┌─────────┐      ┌────────────────────┐      ┌───────────┐                                       │            │
│   │   │  Nginx  │ ───▶ │  App Node.js 22    │ ───▶ │ MySQL 8.0 │  (métadonnées, volume db_data)        │            │
│   │   │ :80/443 │      │  Express  :3000    │      │  :3306    │                                       │            │
│   │   └─────────┘      └─────────┬──────────┘      └───────────┘                                       │            │
│   └──────────────────────────────┼─────────────────────────────────────────────────────────────────────┘            │
│                                  │ SDK AWS v3 @aws-sdk/client-s3 (HTTPS, identifiants temporaires du rôle IAM)      │
│                                  ▼                                                                                  │
│     Bucket S3 privé cartable-docs-xxxxxxxx ── documents/    (fichiers, Intelligent-Tiering)                         │
│       (accès public bloqué, chiffré, HTTPS)  └─ sauvegardes/ (base MySQL chaque nuit, supprimées après 30 jours)     │
└─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
        Téléchargement : l'app génère une URL pré-signée (lecture, 10 min) → le navigateur lit directement dans S3
```

### Technologies

| Couche | Technologie | Rôle |
|---|---|---|
| Cloud public | Amazon Web Services (offre gratuite *Free Tier*) | Hébergement |
| Calcul (IaaS) | Instance EC2 Ubuntu Server 22.04 LTS, t3.small, disque EBS gp3 20 Go | Exécute les conteneurs |
| Réseau | VPC par défaut, Elastic IP, groupe de sécurité, nom DNS gratuit `sslip.io` | Accès Internet filtré |
| Identité | Rôle IAM + profil d'instance (droits limités au bucket) | Accès à S3 sans clé stockée |
| Stockage cloud | Amazon S3 (accès public bloqué, chiffrement SSE-S3, HTTPS obligatoire, cycle de vie) | Fichiers et sauvegardes de la base |
| Conteneurs | Docker, Docker Compose | Isolation et déploiement reproductible |
| Serveur web | Nginx, certificat Let's Encrypt (Certbot) | Reverse proxy HTTPS, limite de taille d'envoi, en-têtes de sécurité |
| Application | Node.js 22, Express, Multer, bcryptjs, SDK AWS v3 (`@aws-sdk/client-s3`) | API REST, comptes et interface web |
| Base de données | MySQL 8.0 | Comptes, sessions et métadonnées des documents |
| Automatisation | AWS CLI (CloudShell), cloud-init, cron | Création de l'infrastructure, installation de Docker, sauvegardes et renouvellement du certificat |

### Fonctionnalités

- **Comptes** : inscription, connexion et déconnexion. Il faut être connecté pour consulter, déposer ou télécharger.
- **Droits** : seul l'auteur d'un document peut le supprimer ; un administrateur (emails listés dans `ADMIN_EMAILS`) peut tout supprimer.
- **Mes documents** : filtre qui affiche uniquement ses propres dépôts.
- Dépôt d'un document depuis un panneau latéral (glisser-déposer, titre proposé à partir du nom du fichier) : PDF, Word, PowerPoint, Excel, TXT, ZIP, images — 20 Mo maximum.
- Liste des documents avec recherche (titre, auteur, nom de fichier), filtre par module et tri (récents, plus téléchargés, titre).
- Téléchargement par URL pré-signée temporaire, avec compteur de téléchargements.
- Suppression (objet dans S3 + ligne dans la base).
- Nombre de documents et volume affichés pour chaque module.
- Indicateur d'état en bas de page : nom de la VM, état de MySQL et d'Amazon S3 (détail complet sur `/api/health`).
- Interface adaptée au téléphone, polices hébergées par l'application (aucune dépendance à un site externe).
- **Exploitation** : HTTPS automatique, sauvegarde nocturne de la base dans S3 avec script de restauration, optimisation des coûts du stockage.

---

## 5. Structure du dépôt

```
├── app/
│   ├── server.js             # API REST Express (upload, liste, URL pré-signée, suppression)
│   ├── public/index.html     # interface web
│   ├── public/fonts/         # polices Bricolage Grotesque et Figtree (licence OFL)
│   ├── scripts/sauvegarde.js # envoi / liste / récupération des sauvegardes dans S3
│   ├── package.json
│   └── Dockerfile
├── db/init.sql               # tables utilisateurs, sessions et documents
├── nginx/
│   ├── conf.d/http.conf      # serveur HTTP (remplacé par une redirection une fois le HTTPS activé)
│   ├── snippets/app.conf     # réglages communs : proxy vers l'application, en-têtes de sécurité
│   └── modeles/              # modèles HTTPS utilisés par deploy/enable-https.sh
├── docker-compose.yml        # déploiement sur AWS (Nginx + App + MySQL)
├── docker-compose.local.yml  # exécution locale avec l’émulateur S3 Moto
├── .env.example              # modèle des variables (copier en .env)
└── deploy/
    ├── config.sh             # paramètres (région, noms, type d'instance)
    ├── create-storage.sh     # 1. bucket S3 privé, chiffré, avec règles de cycle de vie
    ├── lifecycle-policy.json #    règles de cycle de vie du bucket
    ├── create-vm.sh          # 2. clé SSH, groupe de sécurité, rôle IAM, VM EC2, Elastic IP
    ├── cloud-init.yaml       #    installe Docker au premier démarrage de la VM
    ├── vm.sh                 #    raccourcis : infos, copier, ssh, arreter, demarrer
    ├── deploy-app.sh         # 3. lance l'application et programme la sauvegarde nocturne
    ├── enable-https.sh       # 4. certificat Let's Encrypt et passage en HTTPS
    ├── backup.sh             #    sauvegarde de la base vers S3 (lancée par cron)
    ├── restore.sh            #    restauration de la base depuis une sauvegarde
    └── cleanup.sh            # supprime toutes les ressources AWS du projet
```

---

## 6. Installation et exécution

### 6.1 Déploiement sur AWS

**Prérequis :** un compte AWS (offre gratuite). Rien à installer sur le PC : tout se fait dans **AWS CloudShell**, depuis le navigateur.

**1. Ouvrir CloudShell et récupérer le projet**

Console AWS → choisir la région **Europe (Paris) eu-west-3** en haut à droite → icône **CloudShell** `>_`, puis :
```bash
git clone https://github.com/fatimazahra-marghich/eniad-cloud-docs.git
cd eniad-cloud-docs
```

**2. Créer le stockage cloud (S3)**
```bash
bash deploy/create-storage.sh
```
Crée un bucket au nom unique, bloque tout accès public, active le chiffrement, impose HTTPS, crée les dossiers `documents/` et `sauvegardes/` et applique les règles de cycle de vie. Le nom du bucket est écrit dans `.env`.

**3. Créer la machine virtuelle**
```bash
bash deploy/create-vm.sh
```
Crée la clé SSH (`~/.ssh/cartable-key.pem`), le groupe de sécurité, le rôle IAM, l'instance EC2 et son IP fixe. Notez l'**IP publique** et le **nom DNS** (`cartable-<IP>.sslip.io`) affichés à la fin.

**4. Copier le projet sur la VM et s'y connecter**
```bash
bash deploy/vm.sh copier
bash deploy/vm.sh ssh
```

**5. Lancer l'application (sur la VM)**
```bash
cd eniad-cloud-docs
nano .env                        # changer DB_PASSWORD et MYSQL_ROOT_PASSWORD, renseigner ADMIN_EMAILS
bash deploy/deploy-app.sh
```

**6. Activer le HTTPS (sur la VM)**
```bash
sudo bash deploy/enable-https.sh <nom-DNS> <votre-email>
```

**7. Ouvrir l'application :** `https://<nom-DNS>`, puis **Créer un compte**.

**Commandes utiles (sur la VM)**
```bash
sudo docker compose ps                 # état des conteneurs
sudo docker compose logs -f app        # logs de l'application
curl -k https://localhost/api/health   # état VM / MySQL / S3
sudo bash deploy/backup.sh             # sauvegarde immédiate de la base
sudo docker compose exec app node scripts/sauvegarde.js lister
sudo bash deploy/restore.sh            # restaurer la sauvegarde la plus récente
```

**Économiser les crédits / tout supprimer (depuis CloudShell)**
```bash
bash deploy/vm.sh arreter     # arrêter la VM (l'IP fixe est conservée)
bash deploy/vm.sh demarrer    # la redémarrer
bash deploy/cleanup.sh        # supprimer toutes les ressources
```

### 6.2 Exécution locale (sans compte AWS)

**Prérequis :** Docker et Docker Compose. L’émulateur **Moto** (compatible S3) remplace Amazon S3.
```bash
cp .env.example .env
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```
Ouvrir http://localhost

---

## 7. API REST

| Méthode | Route | Description |
|---|---|---|
| GET | `/api/health` | État de la VM, de MySQL et d'Amazon S3 |
| POST | `/api/auth/inscription` | Création de compte `{nom, email, mot_de_passe}` |
| POST | `/api/auth/connexion` | Connexion `{email, mot_de_passe}`, pose le cookie de session |
| POST | `/api/auth/deconnexion` | Fin de la session |
| GET | `/api/me` | Utilisateur connecté (ou `null`) |
| GET | `/api/modules` | Modules, nombre de documents par module et nombre de « mes documents » |
| GET | `/api/documents?q=&module=&mine=1` | Liste, recherche et filtres (connexion obligatoire) |
| POST | `/api/documents` | Envoi (`multipart/form-data` : `fichier`, `titre`, `module`, `description`) |
| GET | `/api/documents/:id/download` | Redirection vers une URL pré-signée temporaire |
| DELETE | `/api/documents/:id` | Suppression (S3 + base), réservée à l'auteur ou à un administrateur |

## 8. Sécurité

- **Mots de passe** hachés avec **bcrypt** (jamais stockés en clair), 8 caractères minimum.
- **Sessions** : jeton aléatoire de 256 bits dans un cookie `HttpOnly` et `SameSite=Lax` ; seule son empreinte SHA-256 est stockée en base ; expiration après 7 jours.
- **Anti force brute** : après 10 échecs de connexion, l'adresse IP est bloquée 15 minutes.
- **Contrôle d'accès** : toutes les routes de documents exigent une session ; la suppression est vérifiée côté serveur (auteur ou administrateur).
- **Inscription limitée** possible au domaine email de l'école (`ALLOWED_EMAIL_DOMAIN`).
- **HTTPS** avec un certificat Let's Encrypt (TLS 1.2 et 1.3), redirection automatique de HTTP vers HTTPS, en-tête **HSTS** ; le cookie de session reçoit alors l'attribut `Secure`.
- Seul **Nginx (ports 80 et 443)** est exposé. Node.js (3000) et MySQL (3306) restent sur le réseau interne Docker, et le groupe de sécurité n'ouvre que les ports 22, 80 et 443.
- **Aucune clé AWS sur la VM** : un rôle IAM fournit des identifiants temporaires, limités à la lecture, l'écriture et la suppression dans ce seul bucket (principe du moindre privilège). Métadonnées de l'instance en **IMDSv2** uniquement.
- Le bucket S3 est **privé** (*Block Public Access*), **chiffré** (SSE-S3) et refuse toute connexion non HTTPS. Les fichiers ne sont accessibles que par des **URL pré-signées en lecture seule qui expirent après 10 minutes**.
- Les secrets (mots de passe MySQL) sont dans **`.env`**, exclu de Git (`.gitignore`).
- L'application filtre les **types de fichiers** et limite la **taille** (20 Mo). Nginx bloque aussi au-delà de 25 Mo.
- Les conteneurs Node.js tournent avec un **utilisateur non root**.
- **Sauvegarde** quotidienne de la base dans S3, conservée 30 jours ; une sauvegarde vide est refusée et supprimée.

## 9. Améliorations possibles

- Base de données managée (Amazon RDS for MySQL) à la place du conteneur MySQL.
- Distribution des fichiers par Amazon CloudFront et nom de domaine personnel avec Route 53.
- Pipeline CI/CD avec GitHub Actions pour redéployer automatiquement à chaque `git push`.
- Supervision avec Amazon CloudWatch (alertes sur le CPU et la disponibilité de la VM) et alerte de budget AWS.
