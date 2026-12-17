// Marketing do AgroSafraPro: captação de contatos pelo site e painel de acompanhamento (só a conta da empresa).
//
// Funções (codebase "cobranca", região southamerica-east1):
//   marketing-contato   POST do formulário do site (www.agrosafrapro.com.br). Grava em contatos/{id}.
//   marketing-vagas     GET público: quantas vagas de preço de fundador ainda restam (o site mostra).
//   marketing-painel    onCall, só contas de COBRANCA_ISENTOS: contatos + contas em teste/assinantes com uso.
//   marketing-salvar    onCall, só contas de COBRANCA_ISENTOS: muda etapa/anotação de um contato, cria ou exclui.
//   marketing-visita    POST do site (sendBeacon): conta 1 visita por pessoa por dia, por origem e aparelho.
//
// Dados (sem regra no firestore.rules = ninguém lê nem grava pelo app; só estas funções):
//   contatos/{id}         nome, fone, email, cidade, area, msg, origem, campanha, pagina, etapa, nota, criado, atualizado
//   contatosLimite/{hash} janela, n   (limite de envios por IP, contra robô)
//   visitasDia/{AAAA-MM-DD} total, novos, origens{google,instagram,...}, aparelhos{celular,computador}
//                         Só contadores: nada de IP, nome, cookie ou identificador da pessoa (LGPD).
import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { createHash } from "node:crypto";
import { isento, quem, precos } from "./cobranca.js";
import { avisar, textos } from "./avisos.js";

const REGIAO = "southamerica-east1";
const DIA = 86400000;
const db = () => getFirestore();

export const ETAPAS = ["novo", "conversando", "teste", "assinante", "perdido"];
const SITES = [/^https:\/\/(www\.)?agrosafrapro\.com\.br$/, /^https:\/\/agrosafrapro\.(web\.app|firebaseapp\.com)$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];

const txt = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
export const soDigitos = (v) => String(v ?? "").replace(/\D/g, "").slice(0, 13);
const emailOk = (v) => { const e = txt(v, 120).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : ""; };

// Limpa o que chegou do formulário. Devolve null se não der para falar com a pessoa.
export function limparContato(b = {}) {
  const c = {
    nome: txt(b.nome, 80),
    fone: soDigitos(b.fone),
    email: emailOk(b.email),
    cidade: txt(b.cidade, 80),
    area: txt(b.area, 20),
    msg: txt(b.msg, 1000),
    origem: txt(b.origem, 60).toLowerCase(),
    campanha: txt(b.campanha, 60),
    pagina: txt(b.pagina, 200),
  };
  if (!c.nome || (!c.fone && !c.email)) return null;
  if (c.fone && c.fone.length < 10) c.fone = "";
  if (!c.fone && !c.email) return null;
  return c;
}

const contatoOpts = { region: REGIAO, maxInstances: 3, cors: SITES };

export const contato = onRequest(contatoOpts, async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ ok: false }); return; }
  const b = typeof req.body === "string" ? (() => { try { return JSON.parse(req.body); } catch { return {}; } })() : (req.body || {});
  // Campo escondido: gente não preenche, robô preenche
  if (b.site) { res.status(200).json({ ok: true }); return; }
  const c = limparContato(b);
  if (!c) { res.status(400).json({ ok: false, erro: "Informe o nome e um WhatsApp ou e-mail." }); return; }

  // No máximo 5 envios por hora do mesmo endereço
  const ip = String(req.get("x-forwarded-for") || req.ip || "").split(",")[0].trim();
  const h = createHash("sha256").update("agrosafrapro:" + ip).digest("hex").slice(0, 32);
  const lim = db().doc(`contatosLimite/${h}`);
  const passou = await db().runTransaction(async (tx) => {
    const s = await tx.get(lim);
    const d = s.exists ? s.data() : { janela: 0, n: 0 };
    const agora = Date.now();
    const n = agora - d.janela > 3600e3 ? { janela: agora, n: 1 } : { janela: d.janela, n: d.n + 1 };
    tx.set(lim, n);
    return n.n <= 5;
  });
  if (!passou) { res.status(429).json({ ok: false, erro: "Muitos envios. Tente de novo mais tarde." }); return; }

  // Mesmo WhatsApp ou e-mail de antes: junta no mesmo contato
  const agora = Date.now();
  let ant = null;
  if (c.fone) ant = (await db().collection("contatos").where("fone", "==", c.fone).limit(1).get()).docs[0];
  if (!ant && c.email) ant = (await db().collection("contatos").where("email", "==", c.email).limit(1).get()).docs[0];
  if (ant) {
    const a = ant.data();
    const novo = { atualizado: agora, voltou: agora };
    for (const k of ["nome", "fone", "email", "cidade", "area"]) if (c[k] && !a[k]) novo[k] = c[k];
    if (c.msg) novo.msg = [a.msg, c.msg].filter(Boolean).join("\n---\n").slice(-3000);
    if (a.etapa === "perdido") novo.etapa = "novo";
    await ant.ref.set(novo, { merge: true });
    const t = textos.pedidoSite({ ...a, ...c });
    await avisar({ ...t, titulo: t.titulo + " (de novo)" });
  } else {
    await db().collection("contatos").add({ ...c, etapa: "novo", nota: "", criado: agora, atualizado: agora });
    await avisar(textos.pedidoSite(c));
  }
  res.status(200).json({ ok: true });
});

// ---------- Visitas do site ----------
// Origens conhecidas; qualquer outra vira "outros" (assim ninguém enche o documento com nomes inventados).
export const ORIGENS = ["google", "instagram", "facebook", "whatsapp", "youtube", "tiktok", "bing", "linkedin", "app", "direto", "outros"];
export function origemVisita(v) {
  const o = String(v ?? "").toLowerCase();
  if (!o || o === "direto") return "direto";
  if (/google/.test(o)) return "google";
  if (/instagram|^ig$/.test(o)) return "instagram";
  if (/facebook|^fb$|^m\.me$/.test(o)) return "facebook";
  if (/whats|^wa\.me$|^wa$/.test(o)) return "whatsapp";
  if (/youtu/.test(o)) return "youtube";
  if (/tiktok/.test(o)) return "tiktok";
  if (/bing/.test(o)) return "bing";
  if (/linkedin|lnkd/.test(o)) return "linkedin";
  if (/agrosafra/.test(o)) return "app";
  return "outros";
}
// Dia no horário de Mato Grosso (AAAA-MM-DD)
export const diaMT = (t = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Cuiaba", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
const ROBO = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|whatsapp\//i;

export const visita = onRequest({ region: REGIAO, maxInstances: 2, cors: SITES }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).end(); return; }
  if (ROBO.test(String(req.get("user-agent") || ""))) { res.status(204).end(); return; }
  const raw = Buffer.isBuffer(req.body) ? req.body.toString() : req.body;
  const b = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
  const o = origemVisita(b.origem);
  const ap = b.celular ? "celular" : "computador";
  const um = FieldValue.increment(1);
  await db().doc(`visitasDia/${diaMT()}`).set({
    total: um, ...(b.novo ? { novos: um } : {}),
    origens: { [o]: um }, aparelhos: { [ap]: um },
  }, { merge: true });
  res.status(204).end();
});

// Visitas por dia desde o começo (1 documento por dia)
async function visitasSite() {
  const s = await db().collection("visitasDia").get();
  return s.docs.map((d) => ({ dia: d.id, ...d.data() })).sort((a, b) => a.dia.localeCompare(b.dia));
}

async function vagasFundador() {
  const P = await precos();
  const usadas = (await db().collection("assinaturas").where("fundador", "==", true).count().get()).data().count;
  if (!P.fundadorAberto) return { vagas: P.fundadorVagas, restantes: 0, aberto: false, usadas };
  return { vagas: P.fundadorVagas, restantes: Math.max(0, P.fundadorVagas - usadas - (Number(P.fundadorReservadas) || 0)), aberto: true, usadas };
}

export const vagas = onRequest({ region: REGIAO, maxInstances: 3, cors: true }, async (req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.status(200).json(await vagasFundador());
});

function soEmpresa(req) {
  const q = quem(req);
  if (!isento(q.email)) throw new HttpsError("permission-denied", "Só a conta do AgroSafraPro.");
  return q;
}

// Junta as contas (Auth) com a assinatura e o uso: fazendas e talhões cadastrados.
export function resumoConta(u, a, fz) {
  const agora = Date.now();
  const tal = fz.reduce((s, f) => s + f.talhoes, 0);
  const st = a ? a.status : "sem";
  const criada = Date.parse(u.metadata?.creationTime || "") || a?.criado || 0;
  return {
    uid: u.uid, email: u.email || "", nome: u.displayName || "",
    criada, ultimoAcesso: Date.parse(u.metadata?.lastSignInTime || "") || 0,
    status: st, ate: a?.ate || 0, testeAte: a?.testeAte || 0, fundador: !!a?.fundador, valor: a?.valor || 0, ciclo: a?.ciclo || "",
    fazendas: fz.length, talhoes: tal,
    // Em teste há mais de 2 dias e ainda sem talhão: precisa de um empurrão
    parado: st === "teste" && tal === 0 && agora - criada > 2 * DIA,
  };
}

export const painel = onCall({ region: REGIAO, maxInstances: 2, timeoutSeconds: 120 }, async (req) => {
  soEmpresa(req);
  const [cs, as, fs] = await Promise.all([
    db().collection("contatos").orderBy("criado", "desc").limit(500).get(),
    db().collection("assinaturas").get(),
    db().collection("fazendas").get(),
  ]);
  const ass = new Map(as.docs.map((d) => [d.id, d.data()]));
  const porDono = new Map();
  await Promise.all(fs.docs.slice(0, 400).map(async (f) => {
    const dono = f.data().dono;
    if (!dono) return;
    const n = (await f.ref.collection("talhoes").count().get()).data().count;
    if (!porDono.has(dono)) porDono.set(dono, []);
    porDono.get(dono).push({ nome: f.data().nome || "", talhoes: n });
  }));
  // Contas: quem tem assinatura ou fazenda
  const uids = [...new Set([...ass.keys(), ...porDono.keys()])];
  const users = [];
  for (let i = 0; i < uids.length; i += 100) {
    const r = await getAuth().getUsers(uids.slice(i, i + 100).map((uid) => ({ uid })));
    users.push(...r.users);
  }
  const contas = users
    .filter((u) => !isento(u.email))
    .map((u) => resumoConta(u, ass.get(u.uid), porDono.get(u.uid) || []))
    .sort((a, b) => b.criada - a.criada);
  const contatos = cs.docs.map((d) => ({ id: d.id, ...d.data() }));
  const [fundador, visitas] = await Promise.all([vagasFundador(), visitasSite().catch(() => [])]);
  return { contatos, contas, fundador, visitas, hoje: diaMT(), agora: Date.now() };
});

export const salvar = onCall({ region: REGIAO, maxInstances: 2 }, async (req) => {
  soEmpresa(req);
  const d = req.data || {};
  const id = txt(d.id, 60);
  if (id && d.excluir) { await db().doc(`contatos/${id}`).delete(); return { ok: true }; }
  const agora = Date.now();
  const novo = { atualizado: agora };
  if (d.etapa !== undefined) {
    if (!ETAPAS.includes(d.etapa)) throw new HttpsError("invalid-argument", "Etapa inválida.");
    novo.etapa = d.etapa;
  }
  if (d.nota !== undefined) novo.nota = txt(d.nota, 2000);
  if (d.dados) {
    const c = limparContato(d.dados);
    if (!c) throw new HttpsError("invalid-argument", "Informe o nome e um WhatsApp ou e-mail.");
    for (const k of ["nome", "fone", "email", "cidade", "area", "origem"]) novo[k] = c[k];
  }
  if (id) {
    const ref = db().doc(`contatos/${id}`);
    if (!(await ref.get()).exists) throw new HttpsError("not-found", "Contato não encontrado.");
    await ref.set(novo, { merge: true });
    return { ok: true, id };
  }
  if (!novo.nome) throw new HttpsError("invalid-argument", "Informe o nome e um WhatsApp ou e-mail.");
  const r = await db().collection("contatos").add({ msg: "", campanha: "", pagina: "", etapa: "novo", nota: "", ...novo, criado: agora });
  return { ok: true, id: r.id };
});
