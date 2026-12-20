// Bot WhatsApp Code241 : relie la logique (logique.js) à WhatsApp via Baileys.
// Lancement : node bot.js   (voir INSTALLATION.md)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, isPnUser, jidNormalizedUser,
} from "baileys";
import { creerBot, Store } from "./logique.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
fs.mkdirSync(path.join(dir, "data"), { recursive: true });
const store = new Store(path.join(dir, "data", "commandes.json"));
const handle = creerBot({ config, store });
const log = pino({ level: "error" });
const chiffres = s => String(s || "").replace(/\D/g, "");
const heure = () => new Date().toLocaleString("fr-FR");

async function demarrer() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(dir, "data", "session"));
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
  const sock = makeWASocket({ auth: state, version, logger: log, markOnlineOnConnect: false });
  sock.ev.on("creds.update", saveCreds);

  // Première connexion : code d'appairage à 8 caractères (pas besoin de scanner un QR).
  // On le demande dès que WhatsApp est prêt (événement « qr »).
  const num = chiffres(config.numeroBot);
  // « account » n'existe qu'une fois l'appairage réussi (Baileys 7 ne remplit pas « registered »).
  const appaire = () => Boolean(sock.authState.creds.account);
  if (!appaire() && num.length < 8) {
    console.error("❗ Mets le numéro du bot dans config.json (numeroBot)."); process.exit(1);
  }
  let codeDemande = false;

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr && !codeDemande && !appaire()) {
      codeDemande = true;
      try {
        const code = await sock.requestPairingCode(num);
        console.log(`\n==============================\n[${heure()}] 🔑 NOUVEAU code d'appairage : ${code}\n` +
          `Sur le WhatsApp du numéro ${num} : ⋮ > Appareils connectés > Connecter un appareil >\n` +
          `« Connecter avec un numéro de téléphone à la place », et tape CE code tout de suite (il expire en 1 à 2 min).\n` +
          `Les anciens codes ne marchent plus.\n==============================\n`);
      } catch (e) { console.error("Impossible d'obtenir le code d'appairage :", e.message); }
    }
    if (connection === "open") { codeDemande = true; console.log(`[${heure()}] ✅ Bot ${config.nomBoutique} connecté à WhatsApp.`); }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.error("❗ Session déconnectée depuis le téléphone. Supprime data/session puis relance pour un nouveau code.");
        process.exit(1);
      }
      if (code === DisconnectReason.restartRequired) console.log(`[${heure()}] Appairage accepté, redémarrage de la connexion...`);
      else console.log(`[${heure()}] Connexion perdue (${code ?? "?"}), reconnexion dans 5 s...`);
      setTimeout(demarrer, 5000);
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) {
      try {
        const chat = msg.key.remoteJid;
        if (!chat || chat.endsWith("@g.us") || chat === "status@broadcast" || chat.endsWith("@newsletter")) continue;
        const m = msg.message;
        if (!m) continue;
        const text = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || "";
        const image = Boolean(m.imageMessage || m.documentMessage?.mimetype?.startsWith("image/"));
        // Numéro de téléphone du client (WhatsApp peut masquer le numéro derrière un identifiant « lid »).
        const pnJid = [chat, msg.key.remoteJidAlt, msg.key.senderPn].find(j => j && isPnUser(j));
        const phone = pnJid ? chiffres(jidNormalizedUser(pnJid)) : "";
        // Gérante : un des numéros « admins », ou un message tapé depuis le compte du bot lui-même.
        const isAdmin = msg.key.fromMe || config.admins.map(chiffres).includes(phone);
        if (msg.key.fromMe && !text.trim().startsWith("!")) continue;

        for (const r of handle({ chat, phone, text, image, isAdmin })) {
          if (r.forwardImage) await sock.sendMessage(r.to, { forward: msg });
          else await sock.sendMessage(r.to, { text: r.text });
        }
      } catch (e) {
        console.error(`[${heure()}] Erreur sur un message :`, e.message);
      }
    }
  });
}

demarrer();
