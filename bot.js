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
// Le catalogue (cartes et coûts) vient de catalogue.json s'il existe, pour le mettre à jour sans toucher aux réglages.
const fCat = path.join(dir, "catalogue.json");
if (fs.existsSync(fCat)) {
  const cat = JSON.parse(fs.readFileSync(fCat, "utf8"));
  config.catalogue = cat.catalogue;
  if (cat.verifs) config.verifs = cat.verifs;
}
fs.mkdirSync(path.join(dir, "data"), { recursive: true });
const store = new Store(path.join(dir, "data", "commandes.json"));
const handle = creerBot({ config, store });
const log = pino({ level: "error" });
const chiffres = s => String(s || "").replace(/\D/g, "");
const heure = () => new Date().toLocaleString("fr-FR");
// Mode d'appairage : « node bot.js qr » pour un QR code (image), sinon code à 8 caractères.
const MODE_QR = process.argv.includes("qr") || config.appairage === "qr";
const QR_PNG = process.env.QR_PNG || "/sdcard/Download/qr.png";
// Sur Android (Termux), le QR est aussi enregistré en image ; sur un serveur, il s'affiche dans le terminal.
const ecrireQR = async qr => {
  const QRCode = (await import("qrcode")).default;
  console.log(await QRCode.toString(qr, { type: "terminal", small: true }));
  if (fs.existsSync(path.dirname(QR_PNG))) {
    await QRCode.toFile(QR_PNG, qr, { width: 700, margin: 4 });
    console.log(`[${heure()}] 📷 QR aussi enregistré dans ${QR_PNG}.`);
  }
  console.log(`[${heure()}] 📷 Nouveau QR code ci-dessus (il change toutes les 20 s environ). ` +
    `WhatsApp Business > Appareils connectés > Connecter un appareil, puis scanne-le.`);
};
let dejaAnnonce = false;

// Pause imposée par WhatsApp (trop de codes demandés) : on la garde dans un fichier
// pour que même une relance de start.sh ne redemande pas de code trop tôt.
const fPause = path.join(dir, "data", "pause-appairage.json");
const lirePause = () => { try { return JSON.parse(fs.readFileSync(fPause, "utf8")); } catch { return { jusqua: 0, fois: 0 }; } };
const poserPause = minutes => {
  const p = lirePause(), jusqua = Date.now() + minutes * 60000;
  fs.writeFileSync(fPause, JSON.stringify({ jusqua, fois: p.fois + 1 }));
  return new Date(jusqua).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
};
let codesCeLancement = 0;

async function demarrer() {
  const p = lirePause();
  if (!MODE_QR && Date.now() < p.jusqua) {
    const h = new Date(p.jusqua).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    console.log(`[${heure()}] ⏳ WhatsApp bloque les codes pour l'instant. Le bot attend tout seul jusqu'à ${h}, puis demandera UN nouveau code. Laisse tourner.`);
    setTimeout(demarrer, p.jusqua - Date.now() + 1000);
    return;
  }
  const { state, saveCreds } = await useMultiFileAuthState(path.join(dir, "data", "session"));
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
  const sock = makeWASocket({ auth: state, version, logger: log, markOnlineOnConnect: false });
  sock.ev.on("creds.update", saveCreds);

  // Première connexion : code d'appairage à 8 caractères (pas besoin de scanner un QR).
  // On le demande dès que WhatsApp est prêt (événement « qr »).
  const num = chiffres(config.numeroBot);
  // « account » n'existe qu'une fois l'appairage réussi (Baileys 7 ne remplit pas « registered »).
  const appaire = () => Boolean(sock.authState.creds.account);
  if (!MODE_QR && !appaire() && num.length < 8) {
    console.error("❗ Mets le numéro du bot dans config.json (numeroBot)."); process.exit(1);
  }
  let codeDemande = false;

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr && MODE_QR && !appaire()) {
      try { await ecrireQR(qr); } catch (e) { console.error("Impossible d'écrire le QR :", e.message, "(as-tu tapé termux-setup-storage et npm install qrcode ?)"); }
    }
    if (qr && !MODE_QR && !codeDemande && !appaire()) {
      codeDemande = true;
      if (++codesCeLancement > 3) {
        // 3 codes non utilisés d'affilée : on souffle 15 min pour ne pas se faire bloquer.
        codesCeLancement = 0;
        const h = poserPause(15);
        console.log(`[${heure()}] ⏸️ 3 codes non utilisés. Pause jusqu'à ${h} pour éviter un blocage WhatsApp.`);
        sock.end(undefined);
        return;
      }
      try {
        const code = await sock.requestPairingCode(num);
        console.log(`\n==============================\n[${heure()}] 🔑 NOUVEAU code d'appairage : ${code}\n` +
          `Sur le WhatsApp du numéro ${num} : ⋮ > Appareils connectés > Connecter un appareil >\n` +
          `« Connecter avec un numéro de téléphone à la place », et tape CE code tout de suite (il expire en 1 à 2 min).\n` +
          `Les anciens codes ne marchent plus.\n==============================\n`);
      } catch (e) {
        console.error(`[${heure()}] Impossible d'obtenir le code d'appairage : ${e.message}`);
        if (/rate-overlimit|429/i.test(String(e.message) + (e?.output?.statusCode || ""))) {
          // Blocage WhatsApp : 1 h la première fois, puis 3 h, puis 6 h.
          const h = poserPause([60, 180, 360][Math.min(lirePause().fois, 2)]);
          console.log(`[${heure()}] ⛔ WhatsApp a reçu trop de demandes de code. Ne touche à rien :\n` +
            `le bot attend jusqu'à ${h} puis redemande UN seul code. Garde WhatsApp Business ouvert à ce moment-là.`);
          sock.end(undefined);
        }
      }
    }
    if (connection === "open") { codeDemande = true; codesCeLancement = 0; fs.rmSync(fPause, { force: true }); if (MODE_QR) fs.rmSync(QR_PNG, { force: true }); console.log(`[${heure()}] ✅ Bot ${config.nomBoutique} connecté à WhatsApp.`);
      // Un message à la gérante au premier branchement après un démarrage : elle sait que le bot vit.
      if (!dejaAnnonce) {
        dejaAnnonce = true;
        for (const a of config.admins) sock.sendMessage(`${chiffres(a)}@s.whatsapp.net`,
          { text: `✅ Bot ${config.nomBoutique} démarré (${heure()}). Tape !ping à tout moment pour vérifier qu'il répond.` }).catch(() => {});
      }
    }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        // On efface la session : au prochain démarrage, le bot propose un nouvel appairage.
        fs.rmSync(path.join(dir, "data", "session"), { recursive: true, force: true });
        console.error("❗ Le bot a été déconnecté depuis le téléphone. Session effacée : il faut le relier à nouveau (voir le guide).");
        process.exit(1);
      }
      if (code === DisconnectReason.restartRequired) console.log(`[${heure()}] Appairage accepté, redémarrage de la connexion...`);
      else console.log(`[${heure()}] Connexion perdue (${code ?? "?"}), reconnexion dans 5 s...`);
      if (!MODE_QR && !appaire() && Date.now() < lirePause().jusqua) { demarrer(); return; }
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
