// Funções do assistente do AgroSafraPro no Telegram (codebase "assistente").
//   assistente-telegram       onRequest: o Telegram chama aqui a cada mensagem (webhook)
//   assistente-processar      gatilho em chatEntrada/{id}: responde a mensagem (agente.js)
//   assistente-enviar         gatilho em chatSaida/{id}: manda texto/PDF (a função fiscal usa para avisar da nota)
//   assistente-status         onCall: o app mostra se o assistente está ligado para a conta
//   assistente-vincular       onCall: gera o link t.me/<robô>?start=<código> para ligar a conversa à conta
//   assistente-desvincular    onCall: desliga a conversa da conta
//   assistente-ativar         onCall, só a conta da empresa: liga o webhook do robô no Telegram (uma vez)
//
// Segredos (Google Cloud > Secret Manager), nunca no app nem no chat:
//   TG_TOKEN            token do robô, dado pelo @BotFather no Telegram
//   ANTHROPIC_API_KEY   chave da API da Anthropic (a mesma da leitura de romaneio)
// Parâmetro (functions-assistente/.env, opcional): ASSIST_EMAILS = contas liberadas, separadas por vírgula; "*" libera todas.
// O WhatsApp (wa.js) está pronto mas não publicado: ver o topo de wa.js.
import crypto from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { onRequest, onCall, HttpsError } from "firebase-functions/v2/https";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { defineSecret, defineString } from "firebase-functions/params";
import Anthropic from "@anthropic-ai/sdk";
import * as tg from "./telegram.js";
import { tratar, gerarCodigo, liberado } from "./agente.js";

initializeApp();
const db = () => getFirestore();
const REGIAO = "southamerica-east1";
const TG_TOKEN = defineSecret("TG_TOKEN");
const ANTHROPIC_API_KEY = defineSecret("ANTHROPIC_API_KEY");
const ASSIST_EMAILS = defineString("ASSIST_EMAILS", { default: "agrosafrax@gmail.com" });

const emails = () => ASSIST_EMAILS.value().split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
const bot = () => tg.cliente({ token: TG_TOKEN.value() });
// Segredo do webhook tirado do próprio token (assim não precisa de um segredo a mais)
const segredoWebhook = () => crypto.createHmac("sha256", TG_TOKEN.value()).update("webhook-agrosafrapro").digest("hex");
const urlWebhook = () => `https://${REGIAO}-${process.env.GCLOUD_PROJECT || "agrosafra-9125a"}.cloudfunctions.net/assistente-telegram`;
// Canal de cada conversa pelo prefixo da chave ("tg:<chat id>"; "wa:<fone>" quando o WhatsApp for ligado)
const canal = (de) => { if (String(de).startsWith("tg:")) return bot(); throw new Error("canal sem cliente: " + de); };

let nomeRobo = "";
async function robo() { if (!nomeRobo) nomeRobo = (await bot().eu()).username || ""; return nomeRobo; }

export const telegram = onRequest({ region: REGIAO, secrets: [TG_TOKEN], maxInstances: 5, memory: "256MiB" }, async (req, res) => {
  if (req.method !== "POST") { res.sendStatus(405); return; }
  if (!tg.segredoOk(req.get("x-telegram-bot-api-secret-token"), segredoWebhook())) { console.warn("webhook sem o segredo"); res.sendStatus(401); return; }
  const m = tg.lerAtualizacao(req.body);
  // Grava e responde 200 logo; quem responde é o gatilho (o Telegram reenvia se demorar, e o id evita repetir)
  if (m) await db().doc(`chatEntrada/${m.id}`).create({ ...m, recebido: Date.now() }).catch((e) => { if (e.code !== 6) throw e; });
  res.sendStatus(200);
});

export const processar = onDocumentCreated({ document: "chatEntrada/{id}", region: REGIAO, secrets: [TG_TOKEN, ANTHROPIC_API_KEY], timeoutSeconds: 300, memory: "512MiB", maxInstances: 10 }, async (ev) => {
  const m = ev.data && ev.data.data();
  if (!m) return;
  if (Date.now() - (m.em || m.recebido || 0) > 15 * 60000) { console.warn("mensagem antiga ignorada", m.id); return; }
  const c = canal(m.de);
  try {
    await tratar(m, { db: db(), wa: c, emails: emails(), anthropic: () => new Anthropic({ apiKey: ANTHROPIC_API_KEY.value() }) });
  } catch (e) {
    console.error("processar", e);
    try { await c.texto(m.de, "Tive um problema para responder. Tente de novo em instantes."); } catch {}
  }
});

export const enviar = onDocumentCreated({ document: "chatSaida/{id}", region: REGIAO, secrets: [TG_TOKEN], timeoutSeconds: 120, memory: "256MiB", maxInstances: 5 }, async (ev) => {
  const s = ev.data && ev.data.data();
  if (!s || !s.para) return;
  try {
    const c = canal(s.para);
    if (s.texto) await c.texto(s.para, s.texto);
    if (s.arquivo) {
      const f = getStorage().bucket().file(s.arquivo);
      const [buf] = await f.download();
      await c.documento(s.para, buf, s.nomeArquivo || "danfe.pdf", s.legenda || "");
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
const ehEmpresa = (email) => emails().filter((e) => e !== "*")[0] === email;

export const status = onCall({ region: REGIAO, secrets: [TG_TOKEN], maxInstances: 3 }, async (req) => {
  const c = conta(req);
  const lib = liberado(c.email, emails());
  if (!lib) return { liberado: false };
  let nome = "", webhook = false;
  try {
    nome = await robo();
    if (ehEmpresa(c.email)) { const w = await fetch(`https://api.telegram.org/bot${TG_TOKEN.value()}/getWebhookInfo`).then((r) => r.json()); webhook = !!(w.ok && w.result && w.result.url === urlWebhook()); }
  } catch (e) { console.warn("status", e.message); }
  const n = await db().collection("chatContas").where("uid", "==", c.uid).limit(1).get();
  return { liberado: true, pronto: !!nome, robo: nome, empresa: ehEmpresa(c.email), webhook, ligado: !n.empty, fid: n.empty ? "" : n.docs[0].data().fid };
});

export const vincular = onCall({ region: REGIAO, secrets: [TG_TOKEN], maxInstances: 3 }, async (req) => {
  const c = conta(req);
  if (!liberado(c.email, emails())) throw new HttpsError("permission-denied", "O assistente ainda não está liberado para a sua conta.");
  const fid = (req.data || {}).fid;
  if (typeof fid !== "string" || !fid) throw new HttpsError("invalid-argument", "Fazenda não informada.");
  const m = await db().doc(`fazendas/${fid}/membros/${c.uid}`).get();
  if (!m.exists) throw new HttpsError("permission-denied", "Você não participa desta fazenda.");
  let nome;
  try { nome = await robo(); } catch (e) { throw new HttpsError("failed-precondition", "O robô do Telegram ainda não foi configurado."); }
  const codigo = await gerarCodigo(db(), { ...c, nome: m.data().nome || c.nome, fid }, Date.now());
  return { codigo, robo: nome, link: `https://t.me/${nome}?start=${codigo}` };
});

export const desvincular = onCall({ region: REGIAO, maxInstances: 3 }, async (req) => {
  const c = conta(req);
  const n = await db().collection("chatContas").where("uid", "==", c.uid).get();
  const b = db().batch();
  n.docs.forEach((d) => { b.delete(d.ref); b.delete(db().doc(`chatConversas/${d.id}`)); });
  await b.commit();
  return { ok: true };
});

export const ativar = onCall({ region: REGIAO, secrets: [TG_TOKEN], maxInstances: 1 }, async (req) => {
  const c = conta(req);
  if (!ehEmpresa(c.email)) throw new HttpsError("permission-denied", "Só a conta da empresa ativa o robô.");
  await bot().ligarWebhook(urlWebhook(), segredoWebhook());
  return { ok: true, robo: await robo(), url: urlWebhook() };
});
