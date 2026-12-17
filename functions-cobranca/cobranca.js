// Cobrança da assinatura do AgroSafraPro pelo Asaas (Pix, boleto ou cartão, recorrente).
//
// Segredos (Google Cloud > Secret Manager, ou `firebase functions:secrets:set NOME`), nunca no app nem no chat:
//   ASAAS_API_KEY        chave de API do Asaas (Asaas > Integrações > Chaves de API)
//   ASAAS_WEBHOOK_TOKEN  senha inventada por você, a mesma colada no webhook do Asaas (campo "Token de autenticação")
//
// Dados:
//   assinaturas/{uid}          público para quem está logado: { status, ate (ms), plano, ciclo, extras, valor, fundador, testeAte }
//                              `ate` é até quando as fazendas desse dono ficam liberadas para alterar. Vencido = somente leitura.
//   assinaturas/{uid}/privado/asaas   { customer, subscription } (só as funções leem e gravam)
//   config/cobranca            (opcional, pelo console) troca preços sem mexer no código: { mensal, anual, extraMensal, extraAnual,
//                              fundador, fundadorVagas, fundadorReservadas, fundadorMeses, acessosInclusos, testeDias, carenciaDias }
import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { defineSecret, defineString } from "firebase-functions/params";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { avisar, textos } from "./avisos.js";

const ASAAS_API_KEY = defineSecret("ASAAS_API_KEY");
const ASAAS_WEBHOOK_TOKEN = defineSecret("ASAAS_WEBHOOK_TOKEN");
// "producao" ou "sandbox" (para testar com a conta de testes do Asaas)
const ASAAS_AMBIENTE = defineString("ASAAS_AMBIENTE", { default: "producao" });
// Contas que não pagam (a conta da própria empresa), separadas por vírgula
const ISENTOS = defineString("COBRANCA_ISENTOS", { default: "agrosafrax@gmail.com" });

const REGIAO = "southamerica-east1";
const DIA = 86400000;
const NUNCA = Date.UTC(2100, 0, 1);

export const PRECOS_PADRAO = {
  mensal: 59.9, anual: 599, extraMensal: 12.9, extraAnual: 129,
  // fundadorReservadas: vagas de fundador já ocupadas fora do app (pedido do Danilo em 11/12/2026: site mostra 74 restantes)
  fundador: 39.9, fundadorVagas: 100, fundadorReservadas: 26, fundadorMeses: 12,
  // fundadorAberto: oferta de fundador para contas novas. Fechada em 16/12/2026 (pedido do Danilo).
  // Quem já é fundador continua com o preço até o fim do prazo.
  fundadorAberto: false,
  acessosInclusos: 2, testeDias: 7, carenciaDias: 5,
};

const db = () => getFirestore();
const r2 = (n) => Math.round(n * 100) / 100;
// Data de hoje no horário de Brasília, AAAA-MM-DD
export const hojeBR = (ms = Date.now()) => new Date(ms - 3 * 3600e3).toISOString().slice(0, 10);
const diaMs = (s) => Date.parse(s + "T23:59:59-03:00");
export function somaCiclo(data, ciclo) {
  const d = new Date(data + "T12:00:00Z");
  if (ciclo === "YEARLY") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

export async function precos() {
  const c = await db().doc("config/cobranca").get();
  return { ...PRECOS_PADRAO, ...(c.exists ? c.data() : {}) };
}

// Valor da assinatura: plano + acessos extras. Fundador só no mensal.
export function valorPlano(P, ciclo, extras, fundador) {
  const n = Math.max(0, Math.min(50, Math.floor(Number(extras) || 0)));
  if (ciclo === "YEARLY") return r2(P.anual + n * P.extraAnual);
  return r2((fundador ? P.fundador : P.mensal) + n * P.extraMensal);
}

export const isento = (email) => ISENTOS.value().toLowerCase().split(",").map((s) => s.trim()).filter(Boolean).includes(String(email || "").toLowerCase());

// Cria a assinatura de teste (ou de cortesia) se a pessoa ainda não tem
// (avisar = true: manda aviso de conta nova para o celular do dono do AgroSafraPro quando cria o teste)
async function garantir(uid, email, { avisar: avisa = true } = {}) {
  const ref = db().doc(`assinaturas/${uid}`);
  let criou = false;
  const r = await db().runTransaction(async (tx) => {
    criou = false;
    const s = await tx.get(ref);
    if (s.exists) {
      const d = s.data();
      if (isento(email) && d.status !== "cortesia") { const n = { ...d, status: "cortesia", ate: NUNCA }; tx.set(ref, n); return n; }
      return d;
    }
    const P = await precos();
    const n = isento(email)
      ? { status: "cortesia", ate: NUNCA, criado: Date.now() }
      : { status: "teste", testeAte: Date.now() + P.testeDias * DIA, ate: Date.now() + P.testeDias * DIA, criado: Date.now() };
    tx.set(ref, n);
    criou = n.status === "teste";
    return n;
  });
  if (criou && avisa) {
    const u = await getAuth().getUser(uid).catch(() => ({ uid, email }));
    await avisar(textos.contaNova(u));
  }
  // Marca escondida (não vai para o app no cobranca-minha)
  if (criou) Object.defineProperty(r, "_criou", { value: true });
  return r;
}

// ---------- API do Asaas ----------
async function asaas(metodo, caminho, corpo) {
  const base = ASAAS_AMBIENTE.value() === "sandbox" ? "https://api-sandbox.asaas.com/v3" : "https://api.asaas.com/v3";
  const r = await fetch(base + caminho, {
    method: metodo,
    headers: { "Content-Type": "application/json", "User-Agent": "AgroSafraPro", access_token: ASAAS_API_KEY.value() },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const txt = await r.text();
  let j = {};
  try { j = txt ? JSON.parse(txt) : {}; } catch { j = { raw: txt.slice(0, 200) }; }
  if (!r.ok) {
    const msg = (j.errors || []).map((e) => e.description).join(" ") || `Asaas ${r.status}`;
    console.error("Asaas", metodo, caminho, r.status, msg);
    if (r.status === 401) throw new HttpsError("failed-precondition", "Cobrança mal configurada (chave do Asaas).");
    if (r.status === 400) throw new HttpsError("invalid-argument", msg);
    throw new HttpsError("unavailable", "O Asaas não respondeu. Tente de novo em instantes.");
  }
  return j;
}

export function quem(req) {
  if (!req.auth || !req.auth.token.email_verified) throw new HttpsError("unauthenticated", "Entre com sua conta.");
  return { uid: req.auth.uid, email: req.auth.token.email };
}

// Quantas pessoas (fora o dono e o suporte) estão nas fazendas desse dono, contando convites esperando
async function acessosUsados(uid) {
  const fz = await db().collection("fazendas").where("dono", "==", uid).get();
  const emails = new Set();
  await Promise.all(fz.docs.map(async (f) => {
    const [m, c] = await Promise.all([f.ref.collection("membros").get(), f.ref.collection("convites").get()]);
    m.forEach((d) => { const x = d.data(); if (d.id !== uid && x.papel !== "suporte") emails.add(String(x.email || d.id).toLowerCase()); });
    c.forEach((d) => { const x = d.data(); if (x.papel !== "suporte") emails.add(String(x.email || d.id).toLowerCase()); });
  }));
  return emails.size;
}

async function linkPagamento(subscription) {
  const p = await asaas("GET", `/subscriptions/${subscription}/payments?status=PENDING&limit=10`);
  const l = (p.data || []).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const o = await asaas("GET", `/subscriptions/${subscription}/payments?status=OVERDUE&limit=10`);
  const t = [...(o.data || []), ...l];
  return t.length ? { url: t[0].invoiceUrl, vencimento: t[0].dueDate, valor: t[0].value } : null;
}

const opts = { region: REGIAO, maxInstances: 5 };
const optsAsaas = { ...opts, secrets: [ASAAS_API_KEY] };

// Situação da assinatura de quem está logado (cria o teste grátis na primeira vez)
export const minha = onCall(opts, async (req) => {
  const { uid, email } = quem(req);
  const a = await garantir(uid, email);
  const P = await precos();
  const fund = (await db().collection("assinaturas").where("fundador", "==", true).count().get()).data().count;
  return {
    ...a,
    agora: Date.now(),
    precos: P,
    fundadorDisponivel: !!P.fundadorAberto && fund + (Number(P.fundadorReservadas) || 0) < P.fundadorVagas,
    acessosUsados: await acessosUsados(uid),
    acessosLimite: (P.acessosInclusos - 1) + (Number(a.extras) || 0),
  };
});

// Assina (ou troca de plano): cria o cliente e a assinatura no Asaas e devolve o link da fatura
export const assinar = onCall(optsAsaas, async (req) => {
  const { uid, email } = quem(req);
  const d = req.data || {};
  const ciclo = d.ciclo === "YEARLY" ? "YEARLY" : "MONTHLY";
  const extras = Math.max(0, Math.min(50, Math.floor(Number(d.extras) || 0)));
  const nome = String(d.nome || "").trim().slice(0, 120);
  const doc = String(d.cpfCnpj || "").replace(/\D/g, "");
  const cel = String(d.celular || "").replace(/\D/g, "").slice(0, 11);
  if (nome.length < 3) throw new HttpsError("invalid-argument", "Informe o nome completo ou a razão social.");
  if (doc.length !== 11 && doc.length !== 14) throw new HttpsError("invalid-argument", "CPF ou CNPJ inválido.");

  const a = await garantir(uid, email);
  if (a.status === "cortesia") throw new HttpsError("failed-precondition", "Esta conta não precisa de assinatura.");
  const P = await precos();
  const privRef = db().doc(`assinaturas/${uid}/privado/asaas`);
  const priv = (await privRef.get()).data() || {};

  // Fundador: vaga garantida para quem já é, senão só se a oferta estiver aberta e houver vagas (só plano mensal)
  let fundador = !!a.fundador;
  if (!fundador && ciclo === "MONTHLY" && P.fundadorAberto) {
    const n = (await db().collection("assinaturas").where("fundador", "==", true).count().get()).data().count;
    fundador = n + (Number(P.fundadorReservadas) || 0) < P.fundadorVagas;
  }
  if (ciclo === "YEARLY") fundador = false;
  const valor = valorPlano(P, ciclo, extras, fundador);

  let customer = priv.customer;
  const dadosCliente = { name: nome, cpfCnpj: doc, email, mobilePhone: cel || undefined, externalReference: uid, notificationDisabled: false };
  if (customer) await asaas("POST", `/customers/${customer}`, dadosCliente);
  else customer = (await asaas("POST", "/customers", dadosCliente)).id;
  await privRef.set({ customer }, { merge: true });

  // Plano antigo sai; o novo começa no fim do período já pago (ou do teste), ou hoje se já venceu
  if (priv.subscription) {
    try { await asaas("DELETE", `/subscriptions/${priv.subscription}`); } catch (e) { console.warn("apagar assinatura antiga", e.message); }
  }
  const inicio = a.ate > Date.now() ? hojeBR(a.ate) : hojeBR();
  const sub = await asaas("POST", "/subscriptions", {
    customer, billingType: "UNDEFINED", value: valor, nextDueDate: inicio < hojeBR() ? hojeBR() : inicio, cycle: ciclo,
    description: `AgroSafraPro ${ciclo === "YEARLY" ? "anual" : "mensal"}${extras ? ` + ${extras} acesso(s) extra` : ""}`,
    externalReference: uid,
  });
  await privRef.set({ customer, subscription: sub.id }, { merge: true });
  const novo = { plano: "pro", ciclo, extras, valor, fundador, assinadoEm: Date.now(), cancelada: FieldValue.delete() };
  if (fundador && !a.fundadorAte) novo.fundadorAte = Date.now() + P.fundadorMeses * 30.5 * DIA;
  if (a.status !== "ativa") novo.status = a.status === "teste" && a.ate > Date.now() ? "teste" : "aguardando";
  await db().doc(`assinaturas/${uid}`).set(novo, { merge: true });
  return { link: await linkPagamento(sub.id), valor, ciclo, fundador };
});

// Muda só a quantidade de acessos extras (o valor novo vale a partir da próxima fatura)
export const alterarExtras = onCall(optsAsaas, async (req) => {
  const { uid } = quem(req);
  const extras = Math.max(0, Math.min(50, Math.floor(Number(req.data && req.data.extras) || 0)));
  const a = (await db().doc(`assinaturas/${uid}`).get()).data() || {};
  const priv = (await db().doc(`assinaturas/${uid}/privado/asaas`).get()).data() || {};
  if (!priv.subscription) throw new HttpsError("failed-precondition", "Assine primeiro.");
  const P = await precos();
  if (extras < a.extras) {
    const usados = await acessosUsados(uid);
    if (usados > P.acessosInclusos - 1 + extras) throw new HttpsError("failed-precondition", `Você tem ${usados} pessoa(s) nas fazendas. Remova alguém antes de diminuir os acessos.`);
  }
  const valor = valorPlano(P, a.ciclo, extras, a.fundador && !(a.fundadorAte < Date.now()));
  await asaas("POST", `/subscriptions/${priv.subscription}`, { value: valor, updatePendingPayments: true });
  await db().doc(`assinaturas/${uid}`).set({ extras, valor }, { merge: true });
  return { extras, valor };
});

// Link da fatura em aberto (para pagar de novo ou trocar a forma de pagamento)
export const fatura = onCall(optsAsaas, async (req) => {
  const { uid } = quem(req);
  const priv = (await db().doc(`assinaturas/${uid}/privado/asaas`).get()).data() || {};
  if (!priv.subscription) return { link: null };
  return { link: await linkPagamento(priv.subscription) };
});

// Cancela: não gera novas cobranças; o acesso continua até o fim do período pago
export const cancelar = onCall(optsAsaas, async (req) => {
  const { uid } = quem(req);
  const priv = (await db().doc(`assinaturas/${uid}/privado/asaas`).get()).data() || {};
  if (priv.subscription) await asaas("DELETE", `/subscriptions/${priv.subscription}`);
  await db().doc(`assinaturas/${uid}/privado/asaas`).set({ subscription: FieldValue.delete() }, { merge: true });
  await db().doc(`assinaturas/${uid}`).set({ cancelada: Date.now(), status: "cancelada" }, { merge: true });
  return { ok: true };
});

// Quem cria a primeira fazenda ganha o teste grátis (sem cartão). Garante o documento mesmo se o app não chamar cobranca-minha.
export const fazendaNova = onDocumentCreated({ document: "fazendas/{fid}", region: REGIAO }, async (ev) => {
  const dono = ev.data && ev.data.get("dono");
  if (!dono) return;
  const u = await getAuth().getUser(dono).catch(() => null);
  if (!u) return;
  const a = await garantir(u.uid, u.email, { avisar: false });
  // Um aviso só: "conta nova + fazenda" quando é a primeira, "fazenda nova" nas outras
  if (!isento(u.email)) await avisar(textos.fazendaNova(ev.data.data() || {}, u, !!a._criou));
});

// ---------- Avisos do Asaas ----------
// Configurar no Asaas (Integrações > Webhooks): URL desta função, token = ASAAS_WEBHOOK_TOKEN, envio sequencial,
// eventos de cobrança (PAYMENT_*) e de assinatura (SUBSCRIPTION_*). Responder 200 sempre que entendeu, para a fila não parar.
export async function tratarEvento(ev, { agora = Date.now(), atualizarValor } = {}) {
  const p = ev.payment;
  const s = ev.subscription;
  const subId = p ? p.subscription : s && s.id;
  let uid = (p && p.externalReference) || (s && s.externalReference) || null;
  if (!uid && subId) {
    const q = await db().collectionGroup("privado").where("subscription", "==", subId).limit(1).get();
    if (!q.empty) uid = q.docs[0].ref.parent.parent.id;
  }
  if (!uid) return "sem dono";
  const ref = db().doc(`assinaturas/${uid}`);
  const a = (await ref.get()).data();
  if (!a) return "assinatura não existe";
  const P = await precos();

  switch (ev.event) {
    case "PAYMENT_CONFIRMED":
    case "PAYMENT_RECEIVED":
    case "PAYMENT_RECEIVED_IN_CASH": {
      if (!p || !p.dueDate) return "sem vencimento";
      const ciclo = a.ciclo || "MONTHLY";
      // Pago: libera até o próximo vencimento + carência (o pagamento antecipado nunca encurta o que já estava liberado)
      const ate = Math.max(Number(a.ate) || 0, diaMs(somaCiclo(p.dueDate, ciclo)) + P.carenciaDias * DIA);
      await ref.set({ status: "ativa", ate, ultimoPagamento: { id: p.id || null, valor: p.value ?? null, vencimento: p.dueDate, forma: p.billingType || null, em: agora } }, { merge: true });
      // Fundador: depois do prazo, a próxima fatura vem com o preço normal
      if (a.fundador && a.fundadorAte && agora > a.fundadorAte && !a.fundadorEncerrado && atualizarValor) {
        const valor = valorPlano(P, ciclo, a.extras, false);
        await atualizarValor(subId, valor);
        await ref.set({ fundadorEncerrado: true, valor }, { merge: true });
      }
      return "liberada";
    }
    case "PAYMENT_OVERDUE":
      if (a.status !== "cortesia") await ref.set({ status: "atrasada" }, { merge: true });
      return "atrasada";
    case "PAYMENT_REFUNDED":
    case "PAYMENT_CHARGEBACK_REQUESTED":
    case "PAYMENT_CHARGEBACK_DISPUTE":
      if (a.status !== "cortesia") await ref.set({ status: "estornada", ate: Math.min(Number(a.ate) || 0, agora) }, { merge: true });
      return "estornada";
    case "SUBSCRIPTION_DELETED":
    case "SUBSCRIPTION_INACTIVATED": {
      // Só marca como cancelada se for a assinatura atual (trocar de plano apaga a antiga)
      const priv = (await db().doc(`assinaturas/${uid}/privado/asaas`).get()).data() || {};
      if (priv.subscription && priv.subscription !== subId) return "assinatura antiga";
      if (a.status !== "cortesia") await ref.set({ status: "cancelada", cancelada: agora }, { merge: true });
      return "cancelada";
    }
    default:
      return "ignorado";
  }
}

export const webhook = onRequest({ ...opts, secrets: [ASAAS_API_KEY, ASAAS_WEBHOOK_TOKEN] }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("POST"); return; }
  const tok = req.get("asaas-access-token") || "";
  if (!tok || tok !== ASAAS_WEBHOOK_TOKEN.value()) { res.status(401).send("token"); return; }
  const ev = req.body || {};
  // Cada evento é tratado uma vez só (o Asaas pode reenviar)
  const evRef = ev.id ? db().doc(`asaasEventos/${String(ev.id).replace(/\//g, "_")}`) : null;
  if (evRef && (await evRef.get()).exists) { res.status(200).json({ ok: true, repetido: true }); return; }
  try {
    const r = await tratarEvento(ev, { atualizarValor: (sub, valor) => asaas("POST", `/subscriptions/${sub}`, { value: valor, updatePendingPayments: true }) });
    if (evRef) await evRef.set({ event: ev.event || null, r, em: Date.now() });
    res.status(200).json({ ok: true, r });
  } catch (e) {
    console.error("webhook Asaas", ev.event, e);
    res.status(500).send("erro");
  }
});

// Conferência manual: o dono do app (conta isenta) pode ver a situação de uma conta pelo e-mail
export const verConta = onCall(opts, async (req) => {
  const { email } = quem(req);
  if (!isento(email)) throw new HttpsError("permission-denied", "Só a conta do AgroSafraPro.");
  const alvo = String((req.data && req.data.email) || "").trim().toLowerCase();
  const u = await getAuth().getUserByEmail(alvo).catch(() => null);
  if (!u) throw new HttpsError("not-found", "Conta não encontrada.");
  return { uid: u.uid, ...((await db().doc(`assinaturas/${u.uid}`).get()).data() || {}) };
});
