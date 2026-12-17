// Sugestões dos clientes para melhorar o AgroSafraPro.
//
// Uma função só (codebase "cobranca", região southamerica-east1), para não pesar na cota de CPU do deploy:
//   sugestoes  onCall, com data.acao:
//     "enviar"  qualquer conta com e-mail confirmado: grava uma sugestão nova e avisa no celular do dono
//     "minhas"  qualquer conta com e-mail confirmado: só as sugestões dessa própria conta, com a resposta
//     "painel"  só contas de COBRANCA_ISENTOS (a conta da empresa): todas as sugestões
//     "salvar"  só contas de COBRANCA_ISENTOS: muda a situação, escreve a resposta ou exclui
//
// Dados (sem regra no firestore.rules = ninguém lê nem grava pelo app; só esta função):
//   sugestoes/{id}          uid, email, nome, fazenda, tipo, aba, texto, status, resposta, criado, atualizado, respondido
//   sugestoesLimite/{uid}   dia, n   (no máximo LIMITE_DIA sugestões por conta por dia, contra abuso)
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getFirestore } from "firebase-admin/firestore";
import { isento, quem } from "./cobranca.js";
import { avisar } from "./avisos.js";

const REGIAO = "southamerica-east1";
const db = () => getFirestore();
const txt = (v, n) => String(v ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);

export const TIPOS = { ideia: "Ideia nova", melhoria: "Melhoria", problema: "Problema", elogio: "Elogio", outro: "Outro" };
export const STATUS = { nova: "Nova", analise: "Em análise", planejada: "Vamos fazer", feita: "Feita", recusada: "Não vamos fazer" };
export const LIMITE_DIA = 10;
const diaMT = (t = Date.now()) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/Cuiaba" });

// Limpa o que chegou do app. Devolve null se não tiver texto.
export function limparSugestao(d = {}) {
  const s = {
    tipo: TIPOS[d.tipo] ? d.tipo : "ideia",
    aba: txt(d.aba, 40),
    texto: txt(d.texto, 2000),
    fazenda: txt(d.fazenda, 80),
  };
  return s.texto.length >= 3 ? s : null;
}

export const textoAviso = (s) => ({
  titulo: "Nova sugestão no AgroSafraPro",
  corpo: `${txt(s.nome, 60) || txt(s.email, 80) || "Um cliente"} (${(TIPOS[s.tipo] || "Sugestão").toLowerCase()}): ${txt(s.texto, 160)}`,
  url: "https://app.agrosafrapro.com.br/#sugestoes",
  tag: "sugestao-" + Date.now(),
});

// O que o cliente vê das próprias sugestões (sem campos internos)
const doCliente = (id, s) => ({ id, tipo: s.tipo, aba: s.aba || "", texto: s.texto, status: s.status, resposta: s.resposta || "", criado: s.criado, respondido: s.respondido || 0 });

async function enviar(q, req) {
  const s = limparSugestao(req.data);
  if (!s) throw new HttpsError("invalid-argument", "Escreva a sua sugestão.");
  const agora = Date.now();
  const hoje = diaMT(agora);
  const lim = db().doc(`sugestoesLimite/${q.uid}`);
  const ref = db().collection("sugestoes").doc();
  const nome = txt(req.auth.token.name, 80);
  await db().runTransaction(async (tx) => {
    const l = await tx.get(lim);
    const n = l.exists && l.get("dia") === hoje ? l.get("n") || 0 : 0;
    if (n >= LIMITE_DIA) throw new HttpsError("resource-exhausted", "Você já mandou muitas sugestões hoje. Tente de novo amanhã.");
    tx.set(lim, { dia: hoje, n: n + 1 });
    tx.set(ref, { ...s, uid: q.uid, email: q.email, nome, status: "nova", resposta: "", criado: agora, atualizado: agora, respondido: 0 });
  });
  if (!isento(q.email)) await avisar(textoAviso({ ...s, nome, email: q.email }));
  return { ok: true, id: ref.id };
}

async function minhas(q) {
  const r = await db().collection("sugestoes").where("uid", "==", q.uid).limit(200).get();
  return { sugestoes: r.docs.map((d) => doCliente(d.id, d.data())).sort((a, b) => b.criado - a.criado) };
}

async function painel() {
  const r = await db().collection("sugestoes").orderBy("criado", "desc").limit(1000).get();
  return { sugestoes: r.docs.map((d) => ({ id: d.id, ...d.data() })) };
}

async function salvar(req) {
  const d = req.data || {};
  const id = txt(d.id, 60);
  if (!id) throw new HttpsError("invalid-argument", "Sugestão sem código.");
  const ref = db().doc(`sugestoes/${id}`);
  const ant = await ref.get();
  if (!ant.exists) throw new HttpsError("not-found", "Sugestão não encontrada.");
  if (d.excluir) { await ref.delete(); return { ok: true }; }
  const agora = Date.now();
  const novo = { atualizado: agora };
  if (d.status !== undefined) {
    if (!STATUS[d.status]) throw new HttpsError("invalid-argument", "Situação inválida.");
    novo.status = d.status;
  }
  if (d.resposta !== undefined) {
    novo.resposta = txt(d.resposta, 2000);
    if (novo.resposta !== (ant.get("resposta") || "")) novo.respondido = novo.resposta ? agora : 0;
  }
  if (d.nota !== undefined) novo.nota = txt(d.nota, 2000);
  await ref.set(novo, { merge: true });
  return { ok: true };
}

export const sugestoes = onCall({ region: REGIAO, maxInstances: 3 }, async (req) => {
  const q = quem(req);
  const acao = req.data && req.data.acao;
  if (acao === "enviar") return enviar(q, req);
  if (acao === "minhas") return minhas(q);
  if (acao === "painel" || acao === "salvar") {
    if (!isento(q.email)) throw new HttpsError("permission-denied", "Só a conta do AgroSafraPro.");
    return acao === "painel" ? painel() : salvar(req);
  }
  throw new HttpsError("invalid-argument", "Ação inválida.");
});
