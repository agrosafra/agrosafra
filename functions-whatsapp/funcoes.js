// Funções do assistente do AgroSafraPro no WhatsApp (codebase "whatsapp", publicado com --only functions:whatsapp).
// Funções:
//   whatsapp-webhook       onRequest: a Meta chama aqui (GET = verificação do webhook; POST = mensagens recebidas)
//   whatsapp-processar     gatilho em whatsappEntrada/{id}: responde a mensagem (agente.js)
//   whatsapp-enviar        gatilho em whatsappSaida/{id}: manda texto/PDF (a função fiscal usa para avisar da nota)
//   whatsapp-status        onCall: o app mostra se o WhatsApp está ligado para a conta
//   whatsapp-vincular      onCall: gera o código "AGRO 123456" para ligar o número da pessoa
//   whatsapp-desvincular   onCall: desliga o número da conta
//
// Segredos (Google Cloud > Secret Manager, ou `firebase functions:secrets:set NOME`), nunca no app nem no chat:
//   WA_TOKEN            token permanente do usuário do sistema (Meta Business > Usuários do sistema), permissão whatsapp_business_messaging
//   WA_APP_SECRET       Chave secreta do app da Meta (Configurações do app > Básico)
//   WA_VERIFY_TOKEN     uma senha qualquer, a mesma digitada na configuração do webhook na Meta
//   ANTHROPIC_API_KEY   chave da API da Anthropic (a mesma da leitura de romaneio)
// Parâmetros (arquivo functions-whatsapp/.env, não são segredos):
//   WA_PHONE_ID   identificação do número de telefone (WhatsApp > Configuração da API)
//   WA_NUMERO     o número do robô com DDI, só dígitos (ex.: 5566999990000), para o link wa.me no app
//   WA_EMAILS     contas liberadas, separadas por vírgula; "*" libera todas
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { onRequest, onCall, HttpsError } from "firebase-functions/v2/https";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { defineSecret, defineString } from "firebase-functions/params";
import Anthropic from "@anthropic-ai/sdk";
import { assinaturaOk, lerMensagens, cliente } from "./wa.js";
import { tratar, gerarCodigo, liberado } from "./agente.js";

initializeApp();
const db = () => getFirestore();
const REGIAO = "southamerica-east1";
const WA_TOKEN = defineSecret("WA_TOKEN");
const WA_APP_SECRET = defineSecret("WA_APP_SECRET");
const WA_VERIFY_TOKEN = defineSecret("WA_VERIFY_TOKEN");
const ANTHROPIC_API_KEY = defineSecret("ANTHROPIC_API_KEY");
const WA_PHONE_ID = defineString("WA_PHONE_ID", { default: "" });
const WA_NUMERO = defineString("WA_NUMERO", { default: "" });
const WA_EMAILS = defineString("WA_EMAILS", { default: "agrosafrax@gmail.com" });
const WA_API = defineString("WA_API", { default: "https://graph.facebook.com/v24.0" });

const emails = () => WA_EMAILS.value().split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
const wa = () => cliente({ api: WA_API.value(), telefoneId: WA_PHONE_ID.value(), token: WA_TOKEN.value() });

export const webhook = onRequest({ region: REGIAO, secrets: [WA_APP_SECRET, WA_VERIFY_TOKEN], maxInstances: 5, memory: "256MiB" }, async (req, res) => {
  if (req.method === "GET") {
    const q = req.query || {};
    if (q["hub.mode"] === "subscribe" && WA_VERIFY_TOKEN.value() && q["hub.verify_token"] === WA_VERIFY_TOKEN.value()) { res.status(200).send(String(q["hub.challenge"] || "")); return; }
    res.sendStatus(403); return;
  }
  if (req.method !== "POST") { res.sendStatus(405); return; }
  if (!assinaturaOk(req.rawBody, req.get("x-hub-signature-256"), WA_APP_SECRET.value())) { console.warn("webhook com assinatura inválida"); res.sendStatus(401); return; }
  const msgs = lerMensagens(req.body).filter((m) => !WA_PHONE_ID.value() || !m.telefoneId || m.telefoneId === WA_PHONE_ID.value());
  // Grava e responde 200 logo; quem responde é o gatilho (a Meta reenvia se demorar, e o id da mensagem evita repetir)
  await Promise.all(msgs.map((m) => db().doc(`whatsappEntrada/${m.id}`).create({ ...m, recebido: Date.now() }).catch((e) => { if (e.code !== 6) throw e; })));
  res.sendStatus(200);
});

export const processar = onDocumentCreated({ document: "whatsappEntrada/{id}", region: REGIAO, secrets: [WA_TOKEN, ANTHROPIC_API_KEY], timeoutSeconds: 300, memory: "512MiB", maxInstances: 10 }, async (ev) => {
  const m = ev.data && ev.data.data();
  if (!m) return;
  if (Date.now() - (m.em || m.recebido || 0) > 15 * 60000) { console.warn("mensagem antiga ignorada", m.id); return; }
  const w = wa();
  try {
    await tratar(m, { db: db(), wa: w, emails: emails(), anthropic: () => new Anthropic({ apiKey: ANTHROPIC_API_KEY.value() }) });
  } catch (e) {
    console.error("processar", e);
    try { await w.texto(m.fone, "Tive um problema para responder. Tente de novo em instantes."); } catch {}
  }
});

export const enviar = onDocumentCreated({ document: "whatsappSaida/{id}", region: REGIAO, secrets: [WA_TOKEN], timeoutSeconds: 120, memory: "256MiB", maxInstances: 5 }, async (ev) => {
  const s = ev.data && ev.data.data();
  if (!s || !s.para) return;
  const w = wa();
  try {
    if (s.texto) await w.texto(s.para, s.texto);
    if (s.arquivo) {
      const f = getStorage().bucket().file(s.arquivo);
      const [buf] = await f.download();
      await w.documento(s.para, buf, s.nomeArquivo || "danfe.pdf", s.legenda || "");
      await f.delete().catch(() => {});
    }
    await ev.data.ref.set({ enviado: Date.now() }, { merge: true });
  } catch (e) {
    console.error("enviar", e);
    await ev.data.ref.set({ erro: String(e.message).slice(0, 500) }, { merge: true });
  }
});

// ---------- chamadas do app ----------
function conta(req) {
  if (!req.auth || !req.auth.token.email_verified) throw new HttpsError("unauthenticated", "Entre com a sua conta.");
  return { uid: req.auth.uid, email: String(req.auth.token.email || "").toLowerCase(), nome: req.auth.token.name || "" };
}
const mascara = (f) => (f ? "+" + f.slice(0, 2) + " " + f.slice(2, 4) + " •••••-" + f.slice(-4) : "");

export const status = onCall({ region: REGIAO, maxInstances: 3 }, async (req) => {
  const c = conta(req);
  const n = await db().collection("whatsappNumeros").where("uid", "==", c.uid).limit(1).get();
  return { liberado: liberado(c.email, emails()), pronto: !!(WA_PHONE_ID.value() && WA_NUMERO.value()), numero: WA_NUMERO.value(), ligado: n.empty ? "" : mascara(n.docs[0].id), fid: n.empty ? "" : n.docs[0].data().fid };
});

export const vincular = onCall({ region: REGIAO, maxInstances: 3 }, async (req) => {
  const c = conta(req);
  if (!liberado(c.email, emails())) throw new HttpsError("permission-denied", "O assistente do WhatsApp ainda não está liberado para a sua conta.");
  if (!WA_NUMERO.value()) throw new HttpsError("failed-precondition", "O WhatsApp do AgroSafraPro ainda não foi configurado.");
  const fid = (req.data || {}).fid;
  if (typeof fid !== "string" || !fid) throw new HttpsError("invalid-argument", "Fazenda não informada.");
  const m = await db().doc(`fazendas/${fid}/membros/${c.uid}`).get();
  if (!m.exists) throw new HttpsError("permission-denied", "Você não participa desta fazenda.");
  const codigo = await gerarCodigo(db(), { ...c, nome: m.data().nome || c.nome, fid }, Date.now());
  return { codigo, numero: WA_NUMERO.value(), link: `https://wa.me/${WA_NUMERO.value()}?text=${encodeURIComponent("AGRO " + codigo)}` };
});

export const desvincular = onCall({ region: REGIAO, maxInstances: 3 }, async (req) => {
  const c = conta(req);
  const n = await db().collection("whatsappNumeros").where("uid", "==", c.uid).get();
  const b = db().batch();
  n.docs.forEach((d) => { b.delete(d.ref); b.delete(db().doc(`whatsappConversas/${d.id}`)); });
  await b.commit();
  return { ok: true };
});
