// Avisos no celular do dono do AgroSafraPro (notificação do próprio app, pelo Firebase Cloud Messaging).
//
// O que avisa (só para os aparelhos da conta da empresa, COBRANCA_ISENTOS):
//   - conta nova (primeiro teste grátis criado; vem de cobranca.js > garantir)
//   - fazenda nova cadastrada (cobranca-fazendaNova)
//   - pedido de teste pelo site (marketing-contato)
//   - app instalado e aberto pela primeira vez num aparelho (avisos-instalou, chamado pelo app)
//
// Avisos da fazenda (para qualquer conta que ligar os avisos no aparelho, em Fazenda > Avisos no celular):
//   - aplicação marcada como Realizada (avisos-aplicacao): vai para o dono, administradores e funcionários com a aba
//     Aplicações ou Manejo da fazenda, menos quem marcou e menos o suporte
//
// Funções (codebase "cobranca", região southamerica-east1):
//   avisos-ligar      onCall, qualquer conta confirmada: guarda o token deste aparelho (e manda um aviso de teste)
//   avisos-desligar   onCall, qualquer conta confirmada: esquece o token deste aparelho
//   avisos-testar     onCall, qualquer conta confirmada: manda um aviso de teste para os aparelhos ligados desta conta
//                     (a conta da empresa: para todos os aparelhos da empresa)
//   avisos-aplicacao  gatilho em fazendas/{fid}/manejos/{mid}: aplicação que virou Realizada
//   avisos-instalou   onCall, qualquer conta confirmada: o app foi aberto instalado pela primeira vez neste aparelho
//
// Dados (sem regra no firestore.rules = só as funções leem e gravam):
//   avisosAparelhos/{hash do token}   token, uid, email, aparelho, criado, usado
//                                     (os avisos da empresa só vão para os aparelhos cujo email é da empresa)
//   avisosInstalou/{uid}              ultimo (ms), plataformas[]
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onDocumentWrittenWithAuthContext } from "firebase-functions/v2/firestore";
import { getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { createHash } from "node:crypto";
import { isento, quem } from "./cobranca.js";

const REGIAO = "southamerica-east1";
const db = () => getFirestore();
const APP_URL = "https://app.agrosafrapro.com.br/";
const txt = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
const idToken = (t) => createHash("sha256").update(String(t)).digest("hex").slice(0, 40);

// Monta a mensagem. Só "data": quem mostra a notificação é o public/sw.js (funciona igual no Android, iPhone e PC).
export function mensagem(tokens, { titulo, corpo, url, tag }) {
  return {
    tokens,
    data: { titulo: txt(titulo, 80), corpo: txt(corpo, 240), url: url || APP_URL + "#marketing", tag: tag || "agrosafra" },
    webpush: { headers: { Urgency: "high", TTL: "86400" } },
  };
}

// Avisos da empresa: manda para os aparelhos ligados da conta da empresa. Nunca deixa um erro aqui derrubar quem chamou.
export async function avisar(msg) {
  try {
    const s = await db().collection("avisosAparelhos").get();
    return await enviar(s.docs.filter((d) => isento(d.get("email"))), msg);
  } catch (e) {
    console.error("avisar", e);
    return { enviados: 0, erro: e.message };
  }
}

// Avisos para contas escolhidas (por uid): manda para todos os aparelhos ligados dessas contas.
export async function avisarContas(uids, msg) {
  try {
    const lista = [...new Set(uids.filter(Boolean))];
    const docs = [];
    for (let i = 0; i < lista.length; i += 30) {
      const s = await db().collection("avisosAparelhos").where("uid", "in", lista.slice(i, i + 30)).get();
      docs.push(...s.docs);
    }
    return await enviar(docs, msg);
  } catch (e) {
    console.error("avisarContas", e);
    return { enviados: 0, erro: e.message };
  }
}

async function enviar(todos, msg) {
  const docs = todos.filter((d) => d.get("token"));
  if (!docs.length) return { enviados: 0 };
  // No emulador não há FCM: guarda o que seria enviado (usado pelos testes)
  if (process.env.FUNCTIONS_EMULATOR === "true") {
    await db().collection("avisosEmulador").add({ tokens: docs.map((d) => d.get("token")), uids: docs.map((d) => d.get("uid") || ""), ...mensagem([], msg).data, em: Date.now() });
    return { enviados: docs.length };
  }
  let enviados = 0;
  for (let i = 0; i < docs.length; i += 500) {
    const lote = docs.slice(i, i + 500);
    const r = await getMessaging().sendEachForMulticast(mensagem(lote.map((d) => d.get("token")), msg));
    enviados += r.successCount;
    await Promise.all(r.responses.map((x, j) => {
      if (x.success) return null;
      const c = x.error && x.error.code;
      console.warn("aviso", c, x.error && x.error.message);
      // Aparelho que desinstalou ou bloqueou: esquece
      if (c === "messaging/registration-token-not-registered" || c === "messaging/invalid-registration-token" || c === "messaging/invalid-argument") return lote[j].ref.delete();
      return null;
    }));
  }
  return { enviados };
}

// Textos de cada aviso (separados para testar)
const nomeOu = (nome, email) => txt(nome, 60) || txt(email, 80) || "Alguém";
export const textos = {
  contaNova: (u) => ({ titulo: "Nova conta no AgroSafraPro", corpo: `${nomeOu(u.displayName, u.email)}${u.displayName && u.email ? " (" + u.email + ")" : ""} criou uma conta e começou o teste grátis.`, tag: "conta-" + u.uid }),
  fazendaNova: (f, u, contaNova) => ({
    titulo: contaNova ? "Nova conta no AgroSafraPro" : "Fazenda nova cadastrada",
    corpo: `${nomeOu(u && u.displayName, u && u.email)} ${contaNova ? "criou a conta e cadastrou uma fazenda" : "cadastrou uma fazenda"}: ${[txt(f.nome, 60) || "sem nome", txt(f.municipio, 50), Number(f.area) > 0 ? Math.round(Number(f.area)).toLocaleString("pt-BR") + " ha" : ""].filter(Boolean).join(", ")}.`,
    tag: "fazenda-" + (u ? u.uid : "x") + "-" + Date.now(),
  }),
  pedidoSite: (c) => ({
    titulo: "Pedido de teste pelo site",
    corpo: [txt(c.nome, 60), [txt(c.cidade, 50), c.area ? txt(c.area, 20) + " ha" : ""].filter(Boolean).join(", "), c.origem && c.origem !== "direto" ? "veio de " + txt(c.origem, 30) : ""].filter(Boolean).join(" · "),
    tag: "contato-" + Date.now(),
  }),
  // Aplicação realizada. m = manejo, nomesTalhoes = nomes na ordem de m.talhoes, quemMarcou = nome de quem marcou
  aplicacao: (fid, mid, m, fazenda, nomesTalhoes, quemMarcou) => {
    const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(m.data || ""));
    const tal = nomesTalhoes.map((n) => txt(n, 30)).filter(Boolean);
    const talTxt = tal.length > 3 ? tal.slice(0, 3).join(", ") + ` e mais ${tal.length - 3}` : tal.join(", ");
    const tipo = [txt(m.tipo, 40) || "Aplicação", m.classe && m.classe !== m.tipo ? txt(m.classe, 30) : ""].filter(Boolean).join(" · ");
    const prods = (Array.isArray(m.produtos) ? m.produtos : []).filter((p) => p && p.nome)
      .map((p) => txt(p.nome, 40) + (p.dose ? " " + txt(p.dose, 10) + (p.unid ? " " + txt(p.unid, 10) : "") : ""));
    return {
      titulo: `Aplicação realizada · ${txt(fazenda, 50) || "Fazenda"}`,
      corpo: [talTxt ? (tal.length > 1 ? "Talhões " : "Talhão ") + talTxt : "", tipo, prods.join("; "), d ? `${d[3]}/${d[2]}` : "", quemMarcou ? "por " + txt(quemMarcou, 50) : ""].filter(Boolean).join(" · "),
      url: `${APP_URL}?fazenda=${encodeURIComponent(fid)}#aplicacoes`,
      tag: "aplic-" + mid,
    };
  },
  instalou: (q, plataforma) => ({ titulo: "App instalado", corpo: `${txt(q.nome, 60) || txt(q.email, 80)} instalou o AgroSafraPro${plataforma ? " no " + plataforma : ""}.`, tag: "instalou-" + q.uid }),
};

const opts = { region: REGIAO, maxInstances: 3 };

export const ligar = onCall(opts, async (req) => {
  const q = quem(req);
  const token = txt(req.data && req.data.token, 4096);
  if (token.length < 20) throw new HttpsError("invalid-argument", "Aparelho sem token.");
  const agora = Date.now();
  const ref = db().doc(`avisosAparelhos/${idToken(token)}`);
  const ant = await ref.get();
  await ref.set({ token, uid: q.uid, email: q.email, aparelho: txt(req.data.aparelho, 80), criado: ant.exists ? ant.get("criado") : agora, usado: agora });
  // Troca de token do mesmo aparelho: apaga o antigo
  const velho = txt(req.data.antigo, 4096);
  if (velho && velho !== token) await db().doc(`avisosAparelhos/${idToken(velho)}`).delete();
  if (req.data.testar) {
    const corpo = isento(q.email) ? "Pronto! Você vai receber aqui as contas novas, fazendas novas e pedidos de teste." : "Pronto! Você vai receber aqui quando uma aplicação for marcada como realizada nas suas fazendas.";
    const { tokens, ...m } = mensagem([token], { titulo: "Avisos ligados", corpo, url: isento(q.email) ? undefined : APP_URL, tag: "teste" });
    try { await getMessaging().send({ ...m, token }); } catch (e) { console.warn("aviso teste", e.code, e.message); return { ok: true, testeFalhou: e.code || e.message }; }
  }
  return { ok: true };
});

export const desligar = onCall(opts, async (req) => {
  quem(req);
  // Quem tem o token é o próprio aparelho: pode esquecê-lo
  const token = txt(req.data && req.data.token, 4096);
  if (token) await db().doc(`avisosAparelhos/${idToken(token)}`).delete();
  return { ok: true };
});

export const testar = onCall(opts, async (req) => {
  const q = quem(req);
  const msg = { titulo: "Teste do AgroSafraPro", corpo: "Se você está lendo isto, os avisos estão funcionando neste aparelho.", tag: "teste" };
  if (isento(q.email)) return await avisar(msg);
  return await avisarContas([q.uid], { ...msg, url: APP_URL });
});

const PLAT = { android: "Android", iphone: "iPhone", ipad: "iPad", pc: "computador", mac: "Mac" };
export const instalou = onCall(opts, async (req) => {
  const q = quem(req);
  if (isento(q.email)) return { ok: true };
  const plataforma = PLAT[req.data && req.data.plataforma] || "";
  const ref = db().doc(`avisosInstalou/${q.uid}`);
  const agora = Date.now();
  // Um aviso por conta e plataforma (reinstalar no mesmo tipo de aparelho não avisa de novo)
  const novo = await db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const p = s.exists ? s.get("plataformas") || [] : [];
    const chave = plataforma || "outro";
    if (p.includes(chave)) return false;
    tx.set(ref, { ultimo: agora, plataformas: [...p, chave].slice(-10) });
    return true;
  });
  if (novo) await avisar(textos.instalou({ uid: q.uid, email: q.email, nome: req.auth.token.name }, plataforma));
  return { ok: true };
});

// ---------- Aplicação marcada como Realizada ----------
// Avisa quando a aplicação passa de Planejada para Realizada, ou já é lançada como Realizada.
// Editar uma aplicação que já estava Realizada não avisa de novo.
// Só aplicações (os tipos da aba Aplicações, ou com Finalidade); plantio, colheita etc. do Manejo não avisam.
const APL_TIPOS = ["Pulverização", "Dessecação", "Tratamento de sementes"];
export const ehAplicacao = (m) => !!m && (APL_TIPOS.includes(m.tipo) || !!m.classe);
export const virouRealizada = (antes, depois) => ehAplicacao(depois) && depois.status !== "planejado" && (!antes || antes.status === "planejado");

// Quem recebe: dono, administradores e funcionários com a aba Aplicações ou Manejo. Suporte não; quem marcou não.
export function destinatarios(membros, dono, autor) {
  const r = membros.filter((m) => m.papel === "admin" || (m.papel === "func" && Array.isArray(m.abas) && m.abas.some((a) => a === "aplicacoes" || a === "manejo")))
    .map((m) => m.uid);
  if (dono) r.push(dono);
  return [...new Set(r)].filter((u) => u && u !== autor);
}

export const aplicacao = onDocumentWrittenWithAuthContext({ document: "fazendas/{fid}/manejos/{mid}", region: REGIAO }, async (ev) => {
  const antes = ev.data.before.exists ? ev.data.before.data() : null;
  const depois = ev.data.after.exists ? ev.data.after.data() : null;
  if (!virouRealizada(antes, depois)) return;
  const { fid, mid } = ev.params;
  // Quem gravou: a conta que fez a alteração; o campo "por" (gravado pelo app) serve de reserva
  const autor = (ev.authType === "app_user" && ev.authId) || (typeof depois.por === "string" ? depois.por : null);
  const [fz, mem] = await Promise.all([db().doc(`fazendas/${fid}`).get(), db().collection(`fazendas/${fid}/membros`).get()]);
  if (!fz.exists) return;
  const membros = mem.docs.map((d) => ({ ...d.data(), uid: d.id }));
  const para = destinatarios(membros, fz.get("dono"), autor);
  if (!para.length) return;
  const ids = (Array.isArray(depois.talhoes) ? depois.talhoes : []).filter((x) => typeof x === "string" && x && !x.includes("/")).slice(0, 50);
  const tal = ids.length ? await db().getAll(...ids.map((t) => db().doc(`fazendas/${fid}/talhoes/${t}`))) : [];
  const a = membros.find((m) => m.uid === autor);
  const quemMarcou = a ? a.nome || a.email : "";
  const r = await avisarContas(para, textos.aplicacao(fid, mid, depois, fz.get("nome"), tal.map((t) => (t.exists ? t.get("nome") : "")), quemMarcou));
  console.log("aviso aplicação", fid, mid, r);
});
