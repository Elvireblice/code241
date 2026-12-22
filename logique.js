// Logique du bot Code241 : aucune dépendance à WhatsApp, pour pouvoir la tester.
// handle(evt) reçoit un message et renvoie la liste des réponses à envoyer.
import fs from "node:fs";

// Arrondi vers le haut : au millier, ou aux 500 F sous 5 000 F (mêmes règles que le site)
export const prix = (eur, c) => {
  const v = eur * c.taux * (1 + c.marge) / (1 - c.fraisRetrait) / (1 - (c.fraisEnvoi ?? 0.02));
  const pas = v < 5000 ? 500 : 1000;
  return Math.ceil(v / pas) * pas;
};

export const fcfa = n => n.toLocaleString("fr-FR").replace(/\s/g, " ") + " FCFA";

const norm = s => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/\s+/g, " ").trim();

// Petit stockage JSON (fichier data/commandes.json), écrit de façon atomique.
export class Store {
  constructor(fichier) {
    this.fichier = fichier;
    this.d = { compteur: 0, commandes: [], clients: {} };
    if (fichier && fs.existsSync(fichier)) this.d = JSON.parse(fs.readFileSync(fichier, "utf8"));
  }
  save() {
    if (!this.fichier) return;
    const tmp = this.fichier + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.d, null, 2));
    fs.renameSync(tmp, this.fichier);
  }
  client(chat) { return (this.d.clients[chat] ??= { etape: "libre" }); }
  commande(num) { return this.d.commandes.find(c => c.num === norm(num).toUpperCase()); }
}

const STATUTS = {
  attente_paiement: "en attente de ton paiement",
  a_verifier: "paiement reçu, vérification en cours",
  payee: "paiement confirmé, code en préparation",
  livree: "livrée",
  annulee: "annulée",
};

export function creerBot({ config: c, store, now = () => Date.now() }) {
  const items = c.catalogue.map((it, i) => ({ ...it, n: i + 1, prix: prix(it.eur, c) }));
  let pause = false;
  const demarre = now();

  const catalogue = () => {
    let out = `🎮 *${c.nomBoutique}* : cartes et recharges gaming\n`, marque = "";
    for (const it of items) {
      if (it.marque !== marque) { marque = it.marque; out += `\n*${marque}*\n`; }
      out += `${it.n}. ${it.valeur} : ${fcfa(it.prix)}\n`;
    }
    return out + `\nRéponds avec le *numéro* de ton choix (ex. : 5).\n` +
      `Autres mots utiles : *STATUT* (suivre ta commande), *ANNULER*.`;
  };

  // Retrouve l'article dans le message pré-rempli du site :
  // « je voudrais précommander : Google Play 10 € (12 100 FCFA). »
  const depuisSite = t => {
    const m = norm(t).match(/precommander\s*:\s*(.+?)\s*\(/);
    if (!m) return null;
    return items.find(it => norm(`${it.marque} ${it.valeur}`) === m[1]) || null;
  };

  const creerCommande = (chat, phone, it, idJeu) => {
    const num = `C241-${String(++store.d.compteur).padStart(4, "0")}`;
    const cmd = { num, chat, phone, article: `${it.marque} ${it.valeur}`, prix: it.prix,
      idJeu: idJeu || null, statut: "attente_paiement", creee: now() };
    store.d.commandes.push(cmd);
    Object.assign(store.client(chat), { etape: "paiement", cmd: num, article: undefined, vu: true });
    store.save();
    return [{ to: chat, text:
      `✅ Commande *${num}* : ${cmd.article}${idJeu ? ` (ID ${idJeu})` : ""}\n` +
      `Montant : *${fcfa(cmd.prix)}*, frais d'envoi compris.\n\n` +
      `Envoie ce montant sur l'un de ces numéros (titulaire : ${c.nomTitulaire}) :\n` +
      `• Airtel Money : ${c.numeroAirtel}\n• Moov Money : ${c.numeroMoov}\n` +
      `Les frais d'envoi sont déjà dans le prix : si Airtel ou Moov t'affiche des frais, ` +
      `envoie le montant moins ces frais, pour que tu paies ${fcfa(cmd.prix)} au total.\n\n` +
      `📸 Puis envoie ici la *capture du reçu*. Livraison du code : ${c.delai}.` }];
  };

  // Cartes « région » : le client confirme d'abord que son compte est dans le bon pays.
  const verif = it => c.verifs?.[it.marque];
  const choisir = (chat, phone, it, regionOk = false) => {
    const v = verif(it);
    if (v && !regionOk) {
      Object.assign(store.client(chat), { etape: "region", article: it.n });
      store.save();
      return [{ to: chat, text: `${it.marque} ${it.valeur} : ${fcfa(it.prix)}.\n\n` +
        `⚠️ Avant de payer : c'est une carte *région ${v.pays}*. Elle marche seulement si ton compte ${it.marque} ` +
        `est en ${v.pays} (${v.devise}).\n👉 Pour vérifier : ${v.aide}\n\n` +
        `Réponds *OUI* si ton compte est bien en ${v.pays}, ou *NON* sinon.` }];
    }
    if (it.demandeId) {
      Object.assign(store.client(chat), { etape: "id", article: it.n });
      store.save();
      return [{ to: chat, text: `${it.marque} ${it.valeur} : ${fcfa(it.prix)}.\n` +
        `Envoie ton *ID ${it.marque}* (le numéro de ton profil dans le jeu).` }];
    }
    return creerCommande(chat, phone, it);
  };

  const alerteAdmins = (text, extra = {}) =>
    c.admins.map(a => ({ to: `${a}@s.whatsapp.net`, text, ...extra }));

  // ---------- Commandes de la gérante (messages qui commencent par « ! ») ----------
  const admin = (chat, t) => {
    const [cmdNom, num, ...reste] = t.trim().split(/\s+/);
    const arg = reste.join(" ");
    const r = text => [{ to: chat, text }];
    const cmd = num ? store.commande(num) : null;
    const besoinCmd = ["!paye", "!code", "!refus", "!msg"].includes(cmdNom);
    if (besoinCmd && !cmd) return r(`Commande introuvable. Exemple : ${cmdNom} C241-0001${cmdNom === "!paye" ? "" : " ..."}`);

    switch (cmdNom) {
      case "!liste": {
        const ouvertes = store.d.commandes.filter(x => !["livree", "annulee"].includes(x.statut));
        if (!ouvertes.length) return r("Aucune commande en cours 👌");
        return r(ouvertes.map(x => `${x.num} · ${x.article}${x.idJeu ? ` · ID ${x.idJeu}` : ""} · ` +
          `${fcfa(x.prix)} · +${x.phone || "?"} · ${STATUTS[x.statut]}`).join("\n"));
      }
      case "!paye":
        cmd.statut = "payee"; store.save();
        return [...r(`${cmd.num} marquée payée.`),
          { to: cmd.chat, text: `💰 Paiement de la commande ${cmd.num} confirmé. Ton code arrive très vite.` }];
      case "!code":
        if (!arg) return r("Il manque le code. Exemple : !code C241-0001 ABCD-EFGH-IJKL");
        Object.assign(cmd, { statut: "livree", code: arg, livree: now() });
        store.client(cmd.chat).etape = "libre"; store.save();
        return [...r(`${cmd.num} livrée ✅`), { to: cmd.chat, text:
          `🎁 Voici ton code pour *${cmd.article}* (commande ${cmd.num}) :\n\n*${arg}*\n\n` +
          `Merci pour ta confiance ! Tape *MENU* pour une nouvelle commande.` }];
      case "!refus":
        cmd.statut = "annulee"; store.client(cmd.chat).etape = "libre"; store.save();
        return [...r(`${cmd.num} annulée.`), { to: cmd.chat, text:
          `❌ La commande ${cmd.num} est annulée${arg ? ` : ${arg}` : "."}\n` +
          `Si tu as déjà payé, tu es remboursé. Tape *MENU* pour recommencer.` }];
      case "!msg":
        if (!arg) return r("Il manque le texte. Exemple : !msg C241-0001 Ton ID est incorrect");
        return [...r("Message envoyé."), { to: cmd.chat, text: arg }];
      case "!ping": {
        const min = Math.round((now() - demarre) / 60000);
        return r(`🏓 Pong ! Bot en ligne depuis ${min < 120 ? `${min} min` : `${Math.round(min / 60)} h`}${pause ? " (en pause)" : ""}.`);
      }
      case "!pause": pause = true; return r("⏸️ Bot en pause : il ne répond plus aux clients. Tape !reprise pour le relancer.");
      case "!reprise": pause = false; return r("▶️ Bot relancé.");
      case "!stats": {
        const liv = store.d.commandes.filter(x => x.statut === "livree");
        const ca = liv.reduce((s, x) => s + x.prix, 0);
        const marge = liv.reduce((s, x) => s + x.prix * (1 - c.fraisRetrait) * (1 - (c.fraisEnvoi ?? 0.02)) * c.marge / (1 + c.marge), 0);
        return r(`📊 ${liv.length} commandes livrées, ${fcfa(ca)} encaissés, marge ≈ ${fcfa(Math.round(marge / 100) * 100)}.\n` +
          `${store.d.commandes.length - liv.length} commandes non livrées (en cours ou annulées).`);
      }
      default:
        return r("Commandes : !liste, !paye NUM, !code NUM CODE, !refus NUM [motif], !msg NUM texte, !stats, !ping, !pause, !reprise");
    }
  };

  // ---------- Messages des clients ----------
  return function handle({ chat, phone, text = "", image = false, isAdmin = false }) {
    const t = norm(text);
    if (isAdmin && text.trim().startsWith("!")) return admin(chat, text);
    if (pause || isAdmin) return [];

    const cl = store.client(chat);
    const enCours = cl.cmd && store.commande(cl.cmd);

    if (image) {
      if (enCours && enCours.statut === "attente_paiement") {
        enCours.statut = "a_verifier"; cl.etape = "libre"; store.save();
        return [
          { to: chat, text: `🙏 Reçu ! On vérifie le paiement de la commande ${enCours.num}. ` +
            `Tu reçois ton code ici en ${c.delai}.` },
          ...alerteAdmins(`🔔 Paiement à vérifier : ${enCours.num}\n${enCours.article}` +
            `${enCours.idJeu ? ` · ID ${enCours.idJeu}` : ""}\n${fcfa(enCours.prix)} · client +${phone || "?"}\n` +
            `Réponds : !paye ${enCours.num}  puis  !code ${enCours.num} LE-CODE`),
          ...c.admins.map(a => ({ to: `${a}@s.whatsapp.net`, forwardImage: true })),
        ];
      }
      return [];  // photo hors commande : on laisse la gérante répondre
    }

    const siteItem = depuisSite(text);
    if (siteItem) return choisir(chat, phone, siteItem);

    if (/^(annuler|annule)$/.test(t)) {
      if (enCours && enCours.statut === "attente_paiement") {
        enCours.statut = "annulee"; cl.etape = "libre"; store.save();
        return [{ to: chat, text: `Commande ${enCours.num} annulée. Tape *MENU* pour recommencer.` }];
      }
      cl.etape = "libre"; store.save();
      return [{ to: chat, text: "Rien à annuler. Tape *MENU* pour voir le catalogue." }];
    }

    if (/^(statut|suivi|ma commande|commande)$/.test(t)) {
      const miennes = store.d.commandes.filter(x => x.chat === chat).slice(-3);
      if (!miennes.length) return [{ to: chat, text: "Tu n'as pas encore de commande. Tape *MENU* pour voir le catalogue." }];
      return [{ to: chat, text: miennes.map(x => `${x.num} · ${x.article} · ${STATUTS[x.statut]}`).join("\n") }];
    }

    if (cl.etape === "region" && !/^(menu|0)$/.test(t)) {
      const it = items[cl.article - 1];
      if (/^(oui|o|ok|yes|ouais|wi)\b/.test(t)) return choisir(chat, phone, it, true);
      if (/^(non|no|nn)\b/.test(t)) {
        cl.etape = "libre"; store.save();
        return [{ to: chat, text: `D'accord, alors cette carte ne marchera pas sur ton compte 😕\n` +
          `Dis-nous dans quel pays ou quelle monnaie est ton compte : on regarde si on peut trouver la bonne carte. ` +
          `Tape *MENU* pour revoir le catalogue.` }];
      }
      return [{ to: chat, text: `Réponds juste *OUI* si ton compte ${it.marque} est en ${verif(it).pays}, ou *NON* sinon.` }];
    }

    if (cl.etape === "id" && !/^(menu|0)$/.test(t)) {
      const id = text.trim().replace(/\s/g, "");
      if (!/^\d{5,15}$/.test(id)) return [{ to: chat, text: "Cet ID ne ressemble pas à un ID de jeu (que des chiffres). Renvoie-le, ou tape *MENU*." }];
      return creerCommande(chat, phone, items[cl.article - 1], id);
    }

    if (/^\d{1,2}$/.test(t)) {
      const it = items[Number(t) - 1];
      if (it) return choisir(chat, phone, it);
    }

    if (/^(menu|0|bonjour|bonsoir|salut|slt|hello|bjr|catalogue|prix|tarifs?)\b/.test(t) || !cl.vu) {
      cl.vu = true; cl.etape = "libre"; store.save();
      return [{ to: chat, text: catalogue() }];
    }

    // Message libre (question...) : petit rappel au plus une fois toutes les 30 min,
    // la gérante répond elle-même au reste.
    if (now() - (cl.rappel || 0) > 30 * 60 * 1000) {
      cl.rappel = now(); store.save();
      const suite = enCours && enCours.statut === "attente_paiement"
        ? `Ta commande ${enCours.num} attend la capture du paiement 📸.\n` : "";
      return [{ to: chat, text: `${suite}On a bien ton message, on te répond vite. ` +
        `Tape *MENU* pour le catalogue ou *STATUT* pour ta commande.` }];
    }
    return [];
  };
}
