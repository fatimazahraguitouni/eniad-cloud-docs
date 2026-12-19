#!/usr/bin/env bash
# Raccourcis pour la VM, a lancer dans AWS CloudShell depuis le dossier du projet :
#   bash deploy/vm.sh infos      affiche l'ID, l'etat, l'IP et le nom DNS de la VM
#   bash deploy/vm.sh copier     copie le projet (avec le fichier .env) sur la VM
#   bash deploy/vm.sh ssh        ouvre une session SSH sur la VM (exit pour revenir)
#   bash deploy/vm.sh arreter    arrete la VM entre deux seances (plus de frais de calcul)
#   bash deploy/vm.sh demarrer   redemarre la VM (les conteneurs repartent tout seuls, l'IP ne change pas)
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/config.sh
if [ ! -f "$INFOS" ]; then echo "!! $INFOS introuvable : lancez d'abord bash deploy/create-vm.sh"; exit 1; fi
source "$INFOS"
SSH_OPTS=(-i "$KEY_FILE" -o StrictHostKeyChecking=accept-new)

case "${1:-infos}" in
  infos)
    ETAT=$(aws ec2 describe-instances --instance-ids "$INSTANCE" --query 'Reservations[0].Instances[0].State.Name' --output text)
    echo "Instance : $INSTANCE ($ETAT)"; echo "IP       : $IP"; echo "Nom DNS  : $DNS"; echo "Site     : http://$IP  puis  https://$DNS" ;;
  copier)
    scp "${SSH_OPTS[@]}" -r "$PWD" "ubuntu@$IP:~"
    echo "Projet copie sur la VM dans ~/$(basename "$PWD")" ;;
  ssh)
    exec ssh "${SSH_OPTS[@]}" "ubuntu@$IP" ;;
  arreter)
    aws ec2 stop-instances --instance-ids "$INSTANCE" >/dev/null
    aws ec2 wait instance-stopped --instance-ids "$INSTANCE"; echo "VM arretee." ;;
  demarrer)
    aws ec2 start-instances --instance-ids "$INSTANCE" >/dev/null
    aws ec2 wait instance-running --instance-ids "$INSTANCE"; echo "VM demarree : https://$DNS (attendre 1 minute)" ;;
  *) echo "Usage : bash deploy/vm.sh infos | copier | ssh | arreter | demarrer"; exit 2 ;;
esac
