// Lit le catalogue de cartes cadeaux Reloadly pour la France : montants, coût réel, remise, frais.
// LECTURE SEULE : aucun achat. Les clés se tapent sans s'afficher et ne sont enregistrées nulle part.
// Lancement sur le serveur :  node reloadly-prix.js
import fs from "node:fs";
import readline from "node:readline";

const PAYS = "FR";
const MARQUES = [
  ["Xbox", /xbox/i], ["PlayStation", /playstation|psn/i], ["Google Play", /google ?play/i],
  ["Free Fire", /free ?fire|garena/i], ["Netflix", /netflix/i], ["Spotify", /spotify/i],
  ["Steam", /steam/i], ["Roblox", /roblox/i], ["Apple", /apple|itunes|app ?store/i],
];
// Mêmes règles de prix que le site et le bot (config.json)
const TAUX = 656, MARGE = 0.12, RETRAIT = 0.03, ENVOI = 0.02;
const prixFcfa = eur => {
  const v = eur * TAUX * (1 + MARGE) / (1 - RETRAIT) / (1 - ENVOI);
  const pas = v < 5000 ? 500 : 1000;
  return Math.ceil(v / pas) * pas;
};

function demander(question, cache = false) {
  return new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (cache) rl._writeToOutput = s => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, r => { rl.close(); if (cache) process.stdout.write("\n"); res(r.trim()); });
  });
}

async function json(url, opts) {
  const r = await fetch(url, opts);
  const t = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 200)}`);
  return JSON.parse(t);
}

// Le collage peut ajouter des caractères invisibles (^V, ESC[200~ ...) : on les retire.
const nettoyer = v => String(v || "").replace(/\x1b\[20[01]~/g, "").replace(/\^V/g, "")
  .replace(/[\x00-\x1f\x7f]/g, "").replace(/\s+/g, "").replace(/^["']|["']$/g, "");
const apercu = v => v.length > 8 ? `${v.slice(0, 4)}…${v.slice(-3)} (${v.length} caractères)` : `(${v.length} caractères)`;

const id = nettoyer(process.env.RELOADLY_ID || await demander("Client ID Reloadly (Developers) : ", true));
console.log(`   reçu : ${apercu(id)}`);
const secret = nettoyer(process.env.RELOADLY_SECRET || await demander("Client Secret Reloadly : ", true));
console.log(`   reçu : ${apercu(secret)}`);
console.log("   Compare le début et la fin avec la page Reloadly.");

const LIVE = "https://giftcards.reloadly.com", TEST = "https://giftcards-sandbox.reloadly.com";
const jeton = async audience => (await json("https://auth.reloadly.com/oauth/token", {
  method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
  body: JSON.stringify({ client_id: id, client_secret: secret, grant_type: "client_credentials", audience }),
})).access_token;

console.log("\nConnexion à Reloadly…");
let token, api = LIVE;
try {
  token = await jeton(LIVE);
  console.log("✅ Clés Live acceptées.");
} catch (eLive) {
  try {
    token = await jeton(TEST); api = TEST;
    console.log("⚠️ Ce sont des clés de TEST (Sandbox) : les prix affichés ne sont pas les vrais.\n" +
      "   Sur Reloadly, désactive le bouton Sandbox en haut à droite, puis reprends les clés dans Developers.");
  } catch {
    console.error("❗ Clés refusées, en Live comme en test.\n" +
      "   1. Sur Reloadly, bouton Sandbox désactivé, puis Developers > API Keys.\n" +
      "   2. Copie avec l'icône de copie à côté de chaque clé, et colle ici avec un CLIC DROIT (pas Ctrl+V).\n" +
      "   3. Vérifie que le début et la fin affichés ci-dessus correspondent.\n   Détail :", eLive.message.slice(0, 120));
    process.exit(1);
  }
}

const H = { headers: { Authorization: `Bearer ${token}`, Accept: "application/com.reloadly.giftcards-v1+json" } };

// « node reloadly-prix.js monde » : cherche PlayStation, Google Play, Free Fire et Apple dans TOUS les pays.
if (process.argv.includes("monde")) {
  const tous = [];
  for (let page = 1; page <= 30; page++) {
    const r = await json(`${api}/products?size=200&page=${page}`, H);
    const c = Array.isArray(r) ? r : r.content || [];
    tous.push(...c);
    if (c.length < 200 || r.last) break;
  }
  console.log(`\n${tous.length} cartes au total chez Reloadly.`);
  for (const [marque, re] of [["PlayStation", /playstation|psn/i], ["Google Play", /google ?play/i], ["Free Fire", /free ?fire|garena/i], ["Apple", /apple|itunes|app ?store/i]]) {
    const ps = tous.filter(p => re.test(`${p.brand?.brandName || ""} ${p.productName || ""}`));
    console.log(`\n=== ${marque} : ${ps.length ? ps.length + " cartes" : "aucune"}`);
    for (const p of ps) {
      const vals = p.denominationType === "FIXED" ? (p.fixedRecipientDenominations || []).slice(0, 8).join(", ")
        : `${p.minRecipientDenomination} à ${p.maxRecipientDenomination}`;
      console.log(`  ${p.productName} (n° ${p.productId}, pays ${p.country?.isoName || "?"}) · ${vals} ${p.recipientCurrencyCode} · remise ${p.discountPercentage || 0} %`);
    }
  }
  console.log("\n✅ Lecture terminée. Aucun achat n'a été fait.");
  process.exit(0);
}

const produits = await json(`${api}/countries/${PAYS}/products`, H);
const liste = Array.isArray(produits) ? produits : produits.content || [];

let tauxVersEur = 1;
const devise = liste.find(p => p.senderCurrencyCode)?.senderCurrencyCode || "EUR";
if (devise !== "EUR") {
  const t = await demander(`Ton compte Reloadly paie en ${devise}. Combien vaut 1 ${devise} en euros aujourd'hui ? (ex. 0.86) : `);
  tauxVersEur = Number(t.replace(",", ".")) || 1;
}

const resultat = [];
for (const [marque, re] of MARQUES) {
  const ps = liste.filter(p => re.test(`${p.brand?.brandName || ""} ${p.productName || ""}`));
  console.log(`\n=== ${marque} ${ps.length ? "" : ": aucune carte trouvée pour la France"}`);
  for (const p of ps) {
    const remise = Number(p.discountPercentage || 0);
    const fraisFixe = Number(p.senderFee || 0), fraisPct = Number(p.senderFeePercentage || 0);
    console.log(`${p.productName} (n° ${p.productId}) · remise ${remise} % · frais ${fraisFixe} ${devise}${fraisPct ? ` + ${fraisPct} %` : ""}`);
    if (p.denominationType !== "FIXED") {
      console.log(`  Montant libre de ${p.minRecipientDenomination} à ${p.maxRecipientDenomination} ${p.recipientCurrencyCode}`);
      resultat.push({ marque, produit: p.productName, productId: p.productId, libre: true,
        min: p.minRecipientDenomination, max: p.maxRecipientDenomination, devise: p.recipientCurrencyCode, remise, fraisFixe, fraisPct });
      continue;
    }
    const map = p.fixedRecipientToSenderDenominationsMap || {};
    for (const valeur of p.fixedRecipientDenominations || []) {
      const brut = Number(map[valeur] ?? map[String(valeur)] ?? map[Number(valeur).toFixed(1)] ?? valeur);
      const cout = brut * (1 - remise / 100) * (1 + fraisPct / 100) + fraisFixe;
      const coutEur = cout * tauxVersEur;
      const vente = prixFcfa(coutEur);
      console.log(`  ${valeur} ${p.recipientCurrencyCode} → coût ${cout.toFixed(2)} ${devise} (${coutEur.toFixed(2)} €) → prix conseillé ${vente.toLocaleString("fr-FR")} FCFA`);
      resultat.push({ marque, produit: p.productName, productId: p.productId, valeur, devise: p.recipientCurrencyCode,
        coutCompte: Number(cout.toFixed(2)), deviseCompte: devise, coutEur: Number(coutEur.toFixed(2)), prixFcfa: vente, remise, fraisFixe, fraisPct });
    }
  }
}

const fichier = new URL("./data/reloadly-fr.json", import.meta.url);
try {
  fs.writeFileSync(fichier, JSON.stringify({ date: new Date().toISOString(), devise, tauxVersEur, cartes: resultat }, null, 2));
  console.log(`\n✅ Résultat enregistré dans ${fichier.pathname} (${resultat.length} lignes). Aucun achat n'a été fait.`);
} catch {
  console.log(`\n✅ ${resultat.length} lignes lues. Aucun achat n'a été fait.`);
}
