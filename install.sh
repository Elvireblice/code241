#!/usr/bin/env bash
# Installe le bot WhatsApp Code241 sur un serveur Ubuntu (24.04 conseillé).
# Lancement, connecté en root :
#   curl -fsSL https://elvireblice.github.io/code241/install.sh | bash
set -euo pipefail
SITE="https://elvireblice.github.io/code241"
DIR="/opt/code241-bot"
FICHIERS="bot.js logique.js package.json config.example.json catalogue.json"

[ "$(id -u)" = 0 ] || { echo "❗ Lance ce script en root (ou avec sudo)."; exit 1; }
demander() { local q="$1" v; read -r -p "$q " v < /dev/tty; echo "$v"; }
chiffres() { echo "$1" | tr -cd '0-9'; }

echo "== 1/5 Mise à jour du serveur et installation de Node.js =="
export DEBIAN_FRONTEND=noninteractive
apt-get update -y >/dev/null
apt-get install -y curl ca-certificates >/dev/null
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y nodejs >/dev/null
fi
echo "Node $(node -v) prêt."

echo "== 2/5 Téléchargement du bot =="
id code241 >/dev/null 2>&1 || useradd --system --home "$DIR" --shell /usr/sbin/nologin code241
mkdir -p "$DIR/data"
for f in $FICHIERS; do curl -fsSL "$SITE/$f" -o "$DIR/$f"; done

echo "== 3/5 Réglages (réponds aux questions) =="
if [ -f "$DIR/config.json" ]; then
  echo "config.json existe déjà : je le garde."
else
  BOT=$(chiffres "$(demander 'Numéro WhatsApp Business du bot (ex. 24166000000) :')")
  ADMIN=$(chiffres "$(demander 'Ton numéro perso, qui donne les ordres au bot (ex. 24177000000) :')")
  AIRTEL=$(demander 'Numéro Airtel Money où les clients paient (ex. 074 00 00 00) :')
  MOOV=$(demander 'Numéro Moov Money où les clients paient (ex. 066 00 00 00) :')
  TITU=$(demander 'Nom affiché du titulaire (ex. Elvire B.) :')
  DERNIERE=$(chiffres "$(demander 'Numéro de ta dernière commande sur le S21 (ex. 12 pour C241-0012, 0 si aucune) :')")
  BOT="$BOT" ADMIN="$ADMIN" AIRTEL="$AIRTEL" MOOV="$MOOV" TITU="$TITU" DERNIERE="${DERNIERE:-0}" DIR="$DIR" node -e '
    const fs = require("fs"), e = process.env;
    const c = JSON.parse(fs.readFileSync(e.DIR + "/config.example.json", "utf8"));
    Object.assign(c, { numeroBot: e.BOT, admins: [e.ADMIN], numeroAirtel: e.AIRTEL, numeroMoov: e.MOOV,
      nomTitulaire: e.TITU, appairage: "qr" });
    fs.writeFileSync(e.DIR + "/config.json", JSON.stringify(c, null, 2) + "\n");
    const f = e.DIR + "/data/commandes.json";
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ compteur: Number(e.DERNIERE), commandes: [], clients: {} }, null, 2));
  '
  echo "Réglages enregistrés."
fi

echo "== 4/5 Installation des modules =="
cd "$DIR" && npm install --omit=dev --no-audit --no-fund >/dev/null
chown -R code241:code241 "$DIR"
chmod 700 "$DIR/data"; chmod 600 "$DIR/config.json"

echo "== 5/5 Démarrage automatique =="
cat > /etc/systemd/system/code241-bot.service <<UNIT
[Unit]
Description=Bot WhatsApp Code241
After=network-online.target
Wants=network-online.target

[Service]
User=code241
WorkingDirectory=$DIR
ExecStart=/usr/bin/node $DIR/bot.js
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable code241-bot >/dev/null 2>&1

echo
echo "✅ Installation terminée."
if [ -d "$DIR/data/session" ]; then
  systemctl restart code241-bot
  echo "Le bot était déjà relié : il redémarre. Journal : journalctl -u code241-bot -f"
else
  echo "Dernière étape, relier WhatsApp. Tape :"
  echo "   cd $DIR && sudo -u code241 node bot.js qr"
  echo "Scanne le QR avec WhatsApp Business. Quand tu vois « ✅ Bot Code241 connecté », fais Ctrl+C puis :"
  echo "   systemctl start code241-bot"
fi
