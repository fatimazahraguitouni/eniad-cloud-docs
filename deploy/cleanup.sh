#!/usr/bin/env bash
# Supprime TOUTES les ressources AWS du projet (VM, disque, IP, pare-feu, cle, role IAM, bucket S3) - apres la soutenance
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
source deploy/config.sh

read -r -p "Tout supprimer definitivement (VM, documents, sauvegardes) ? (oui/non) " rep
[ "$rep" = "oui" ] || { echo "Annule."; exit 0; }

INSTANCES=$(aws ec2 describe-instances --filters Name=tag:Project,Values="$PROJET" \
  Name=instance-state-name,Values=pending,running,stopping,stopped --query 'Reservations[].Instances[].InstanceId' --output text)
if [ -n "$INSTANCES" ]; then
  echo ">> Suppression de la VM (et de son disque) : $INSTANCES"
  aws ec2 terminate-instances --instance-ids $INSTANCES >/dev/null
  aws ec2 wait instance-terminated --instance-ids $INSTANCES
fi

for ALLOC in $(aws ec2 describe-addresses --filters Name=tag:Project,Values="$PROJET" --query 'Addresses[].AllocationId' --output text); do
  echo ">> Liberation de l'IP fixe $ALLOC"; aws ec2 release-address --allocation-id "$ALLOC"
done

for SG in $(aws ec2 describe-security-groups --filters Name=group-name,Values="$SG_NAME" --query 'SecurityGroups[].GroupId' --output text); do
  echo ">> Suppression du groupe de securite $SG"; aws ec2 delete-security-group --group-id "$SG"
done

echo ">> Suppression de la cle SSH $KEY_NAME"
aws ec2 delete-key-pair --key-name "$KEY_NAME" >/dev/null 2>&1; rm -f "$KEY_FILE"

echo ">> Suppression du role IAM $ROLE"
aws iam remove-role-from-instance-profile --instance-profile-name "$ROLE" --role-name "$ROLE" 2>/dev/null
aws iam delete-instance-profile --instance-profile-name "$ROLE" 2>/dev/null
aws iam delete-role-policy --role-name "$ROLE" --policy-name acces-bucket-cartable 2>/dev/null
aws iam delete-role --role-name "$ROLE" 2>/dev/null

BUCKET=$(grep '^S3_BUCKET=' .env 2>/dev/null | cut -d= -f2- || true)
if [ -n "$BUCKET" ]; then
  echo ">> Suppression du bucket $BUCKET et de tout son contenu"
  aws s3 rb "s3://$BUCKET" --force
fi
rm -f "$INFOS"
echo "Toutes les ressources du projet ont ete supprimees."
