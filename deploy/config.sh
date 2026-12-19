#!/usr/bin/env bash
# Parametres communs aux scripts de deploiement AWS (modifiables)
REGION="${REGION:-eu-west-3}"              # Paris. Autres possibles : eu-west-1 (Irlande), eu-central-1 (Francfort), eu-south-2 (Espagne)
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"
PROJET="${PROJET:-cartable}"               # etiquette Project=cartable posee sur toutes les ressources
VM="${VM:-vm-eniad-docs}"                  # nom (etiquette Name) de l'instance EC2
INSTANCE_TYPE="${INSTANCE_TYPE:-t3.small}" # 2 vCPU / 2 Go RAM, eligible a l'offre gratuite (t3.micro = 1 Go, plus lent)
KEY_NAME="${KEY_NAME:-cartable-key}"       # paire de cles SSH
KEY_FILE="$HOME/.ssh/$KEY_NAME.pem"
SG_NAME="${SG_NAME:-sg-cartable}"          # groupe de securite (pare-feu)
ROLE="${ROLE:-cartable-ec2-role}"          # role IAM de la VM (acces au bucket S3 sans cle)
INFOS=".aws-infos"                         # fichier ou create-vm.sh note l'IP, le nom DNS et l'ID de la VM
