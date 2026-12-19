#!/usr/bin/env bash
# Etape 1 - Cree le stockage cloud : bucket Amazon S3 prive, chiffre, avec regles de cycle de vie
# A lancer dans AWS CloudShell, depuis le dossier du projet.
# Ecrit automatiquement le nom du bucket et la region dans le fichier .env du projet.
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/config.sh

[ -f .env ] || cp .env.example .env
EXISTANT=$(grep '^S3_BUCKET=' .env | cut -d= -f2- || true)

if [ -n "$EXISTANT" ] && aws s3api head-bucket --bucket "$EXISTANT" >/dev/null 2>&1; then
  BUCKET="$EXISTANT"
  echo ">> Bucket deja cree : $BUCKET (on reapplique seulement la configuration)"
else
  # Le nom d'un bucket doit etre unique dans tout AWS (3-63 minuscules, chiffres, tirets)
  BUCKET="cartable-docs-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
  echo ">> Creation du bucket S3 $BUCKET ($REGION)"
  if [ "$REGION" = "us-east-1" ]; then
    aws s3api create-bucket --bucket "$BUCKET" >/dev/null
  else
    aws s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration LocationConstraint="$REGION" >/dev/null
  fi
fi

# Ecriture immediate dans .env (si le script est relance, il reprend le meme bucket)
grep -v -e '^S3_BUCKET=' -e '^AWS_REGION=' .env > .env.tmp || true
{ echo "AWS_REGION=$REGION"; echo "S3_BUCKET=$BUCKET"; } >> .env.tmp
mv .env.tmp .env
chmod 600 .env

echo ">> Blocage de tout acces public au bucket"
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

echo ">> Chiffrement automatique des fichiers (SSE-S3, AES-256)"
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'

echo ">> Politique du bucket : connexions HTTPS obligatoires"
cat > /tmp/politique-bucket.json <<JSON
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "HttpsObligatoire",
    "Effect": "Deny",
    "Principal": "*",
    "Action": "s3:*",
    "Resource": ["arn:aws:s3:::$BUCKET", "arn:aws:s3:::$BUCKET/*"],
    "Condition": { "Bool": { "aws:SecureTransport": "false" } }
  }]
}
JSON
aws s3api put-bucket-policy --bucket "$BUCKET" --policy file:///tmp/politique-bucket.json

echo ">> Dossiers documents/ (fichiers) et sauvegardes/ (base MySQL)"
aws s3api put-object --bucket "$BUCKET" --key documents/ >/dev/null
aws s3api put-object --bucket "$BUCKET" --key sauvegardes/ >/dev/null

echo ">> Regles de cycle de vie : documents -> Intelligent-Tiering (non consultes 30 j = acces peu frequent) ; sauvegardes supprimees apres 30 jours"
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" \
  --lifecycle-configuration file://deploy/lifecycle-policy.json

# Etiquette du projet (pour retrouver toutes les ressources ensemble)
aws s3api put-bucket-tagging --bucket "$BUCKET" --tagging "TagSet=[{Key=Project,Value=$PROJET}]"

echo
echo "Stockage pret : bucket $BUCKET ($REGION), acces public bloque, chiffrement actif, regles de cycle de vie actives"
echo "Le nom du bucket a ete ecrit dans .env."
