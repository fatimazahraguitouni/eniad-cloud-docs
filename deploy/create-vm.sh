#!/usr/bin/env bash
# Etape 2 - Cree la machine virtuelle EC2 Ubuntu (IaaS) : cle SSH, pare-feu, role IAM, IP fixe (Elastic IP)
# A lancer dans AWS CloudShell, depuis le dossier du projet, APRES create-storage.sh
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/config.sh

BUCKET=$(grep '^S3_BUCKET=' .env 2>/dev/null | cut -d= -f2- || true)
if [ -z "$BUCKET" ]; then
  echo "!! Aucun bucket dans .env : lancez d'abord  bash deploy/create-storage.sh"
  exit 1
fi
TAGS="{Key=Project,Value=$PROJET}"

echo ">> Reseau : VPC par defaut de la region $REGION"
VPC=$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)
if [ "$VPC" = "None" ] || [ -z "$VPC" ]; then
  echo "   Pas de VPC par defaut : creation"
  VPC=$(aws ec2 create-default-vpc --query 'Vpc.VpcId' --output text)
fi
echo "   $VPC"

echo ">> Paire de cles SSH $KEY_NAME"
mkdir -p ~/.ssh && chmod 700 ~/.ssh
if aws ec2 describe-key-pairs --key-names "$KEY_NAME" >/dev/null 2>&1; then
  if [ ! -f "$KEY_FILE" ]; then
    echo "!! La cle $KEY_NAME existe dans AWS mais le fichier $KEY_FILE a ete perdu."
    echo "   Supprimez-la puis relancez :  aws ec2 delete-key-pair --key-name $KEY_NAME && bash deploy/create-vm.sh"
    exit 1
  fi
  echo "   deja creee ($KEY_FILE)"
else
  aws ec2 create-key-pair --key-name "$KEY_NAME" --key-type ed25519 \
    --tag-specifications "ResourceType=key-pair,Tags=[$TAGS]" \
    --query KeyMaterial --output text > "$KEY_FILE"
  chmod 400 "$KEY_FILE"
  echo "   cle privee enregistree dans $KEY_FILE"
fi

echo ">> Groupe de securite (pare-feu) $SG_NAME : ports 22 (SSH), 80 (HTTP), 443 (HTTPS)"
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values="$SG_NAME" Name=vpc-id,Values="$VPC" \
  --query 'SecurityGroups[0].GroupId' --output text)
if [ "$SG" = "None" ] || [ -z "$SG" ]; then
  SG=$(aws ec2 create-security-group --group-name "$SG_NAME" --vpc-id "$VPC" \
    --description "Cartable : SSH, HTTP et HTTPS" \
    --tag-specifications "ResourceType=security-group,Tags=[$TAGS,{Key=Name,Value=$SG_NAME}]" \
    --query GroupId --output text)
fi
for PORT in 22 80 443; do
  aws ec2 authorize-security-group-ingress --group-id "$SG" --protocol tcp --port "$PORT" --cidr 0.0.0.0/0 >/dev/null 2>&1 || true
done
echo "   $SG"

echo ">> Role IAM $ROLE : la VM lit et ecrit dans le bucket $BUCKET, sans cle d'acces"
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$ROLE" --tags Key=Project,Value="$PROJET" \
    --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
fi
cat > /tmp/politique-role.json <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    { "Sid": "ListerLeBucket", "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::$BUCKET" },
    { "Sid": "LireEcrireSupprimerLesFichiers", "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], "Resource": "arn:aws:s3:::$BUCKET/*" }
  ]
}
JSON
aws iam put-role-policy --role-name "$ROLE" --policy-name acces-bucket-cartable --policy-document file:///tmp/politique-role.json
if ! aws iam get-instance-profile --instance-profile-name "$ROLE" >/dev/null 2>&1; then
  aws iam create-instance-profile --instance-profile-name "$ROLE" >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name "$ROLE" --role-name "$ROLE"
  echo "   attente de la propagation du role (15 s)"
  sleep 15
fi

INSTANCE=$(aws ec2 describe-instances \
  --filters Name=tag:Name,Values="$VM" Name=tag:Project,Values="$PROJET" Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)
if [ "$INSTANCE" != "None" ] && [ -n "$INSTANCE" ]; then
  echo ">> La VM existe deja : $INSTANCE"
  aws ec2 start-instances --instance-ids "$INSTANCE" >/dev/null
else
  AMI=$(aws ssm get-parameter --name /aws/service/canonical/ubuntu/server/22.04/stable/current/amd64/hvm/ebs-gp2/ami-id \
    --query Parameter.Value --output text)
  echo ">> Creation de la VM $VM ($INSTANCE_TYPE, Ubuntu 22.04 LTS, image $AMI, disque 20 Go)"
  for ESSAI in 1 2 3 4 5 6; do
    if INSTANCE=$(aws ec2 run-instances \
        --image-id "$AMI" \
        --instance-type "$INSTANCE_TYPE" \
        --key-name "$KEY_NAME" \
        --security-group-ids "$SG" \
        --iam-instance-profile Name="$ROLE" \
        --metadata-options HttpTokens=required,HttpPutResponseHopLimit=2,HttpEndpoint=enabled \
        --block-device-mappings '[{"DeviceName":"/dev/sda1","Ebs":{"VolumeSize":20,"VolumeType":"gp3","DeleteOnTermination":true}}]' \
        --user-data file://deploy/cloud-init.yaml \
        --tag-specifications "ResourceType=instance,Tags=[$TAGS,{Key=Name,Value=$VM}]" "ResourceType=volume,Tags=[$TAGS,{Key=Name,Value=$VM-disque}]" \
        --query 'Instances[0].InstanceId' --output text 2>/tmp/erreur-ec2.txt); then
      break
    fi
    if grep -q -i "instance profile" /tmp/erreur-ec2.txt && [ "$ESSAI" -lt 6 ]; then
      echo "   role IAM pas encore disponible, nouvel essai dans 10 s"; sleep 10
    else
      cat /tmp/erreur-ec2.txt; exit 1
    fi
  done
  echo "   $INSTANCE"
fi

echo ">> Attente du demarrage de la VM"
aws ec2 wait instance-running --instance-ids "$INSTANCE"

echo ">> Adresse IP publique fixe (Elastic IP)"
ALLOC=$(aws ec2 describe-addresses --filters Name=tag:Project,Values="$PROJET" --query 'Addresses[0].AllocationId' --output text)
if [ "$ALLOC" = "None" ] || [ -z "$ALLOC" ]; then
  ALLOC=$(aws ec2 allocate-address --domain vpc \
    --tag-specifications "ResourceType=elastic-ip,Tags=[$TAGS,{Key=Name,Value=ip-$VM}]" \
    --query AllocationId --output text)
fi
aws ec2 associate-address --instance-id "$INSTANCE" --allocation-id "$ALLOC" >/dev/null
IP=$(aws ec2 describe-addresses --allocation-ids "$ALLOC" --query 'Addresses[0].PublicIp' --output text)

# Nom DNS gratuit : sslip.io renvoie l'IP contenue dans le nom (necessaire pour le certificat HTTPS)
DNS="cartable-${IP//./-}.sslip.io"
cat > "$INFOS" <<INF
INSTANCE=$INSTANCE
IP=$IP
DNS=$DNS
REGION=$REGION
INF

echo
echo "VM prete."
echo "  Instance    : $INSTANCE ($INSTANCE_TYPE)"
echo "  IP publique : $IP"
echo "  Nom DNS     : $DNS"
echo
echo "Etapes suivantes (Docker s'installe encore 2 a 3 minutes sur la VM) :"
echo "  bash deploy/vm.sh copier     (envoie le projet sur la VM)"
echo "  bash deploy/vm.sh ssh        (se connecte a la VM)"
echo "  puis sur la VM : bash deploy/deploy-app.sh"
echo "  et enfin       : sudo bash deploy/enable-https.sh $DNS <votre-email>"
