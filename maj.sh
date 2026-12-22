#!/usr/bin/env bash
# Met à jour le code du bot sans toucher aux réglages ni à la session WhatsApp.
#   curl -fsSL https://elvireblice.github.io/code241/maj.sh | bash
set -euo pipefail
SITE="https://elvireblice.github.io/code241"; DIR="/opt/code241-bot"
[ "$(id -u)" = 0 ] || { echo "❗ Lance ce script en root."; exit 1; }
for f in bot.js logique.js package.json catalogue.json; do curl -fsSL "$SITE/$f" -o "$DIR/$f"; done
cd "$DIR" && npm install --omit=dev --no-audit --no-fund >/dev/null
chown -R code241:code241 "$DIR"
systemctl restart code241-bot
echo "✅ Bot mis à jour et relancé."
