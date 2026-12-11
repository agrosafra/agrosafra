// Avisos no celular do dono do AgroSafraPro (notificação do próprio app, pelo Firebase Cloud Messaging).
//
// O que avisa (só para os aparelhos da conta da empresa, COBRANCA_ISENTOS):
//   - conta nova (primeiro teste grátis criado; vem de cobranca.js > garantir)
//   - fazenda nova cadastrada (cobranca-fazendaNova)
//   - pedido de teste pelo site (marketing-contato)
//   - app instalado e aberto pela primeira vez num aparelho (avisos-instalou, chamado pelo app)
//
// Funções (codebase "cobranca", região southamerica-east1):
//   avisos-ligar      onCall, só a conta da empresa: guarda o token deste aparelho (e manda um aviso de teste)
//   avisos-desligar   onCall, só a conta da empresa: esquece o token deste aparelho
//   avisos-testar     onCall, só a conta da empresa: manda um aviso de teste para todos os aparelhos ligados
//   avisos-instalou   onCall, qualquer conta confirmada: o app foi aberto instalado pela primeira vez neste aparelho
//
// Dados (sem regra no firestore.rules = só as funções leem e gravam):
//   avisosAparelhos/{hash do token}   token, uid, email, aparelho, criado, usado
//   avisosInstalou/{uid}              ultimo (ms), plataformas[]
import { onCall, HttpsError } from "firebase-functions/v2/https";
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

// Manda para todos os aparelhos ligados. Nunca deixa um erro aqui derrubar quem chamou.
export async function avisar(msg) {
  try {
    const s = await db().collection("avisosAparelhos").get();
    if (s.empty) return { enviados: 0 };
    const docs = s.docs.filter((d) => d.get("token"));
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
  } catch (e) {
    console.error("avisar", e);
    return { enviados: 0, erro: e.message };
  }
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
  instalou: (q, plataforma) => ({ titulo: "App instalado", corpo: `${txt(q.nome, 60) || txt(q.email, 80)} instalou o AgroSafraPro${plataforma ? " no " + plataforma : ""}.`, tag: "instalou-" + q.uid }),
};

function soEmpresa(req) {
  const q = quem(req);
  if (!isento(q.email)) throw new HttpsError("permission-denied", "Só a conta do AgroSafraPro.");
  return q;
}

const opts = { region: REGIAO, maxInstances: 3 };

export const ligar = onCall(opts, async (req) => {
  const q = soEmpresa(req);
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
    const { tokens, ...m } = mensagem([token], { titulo: "Avisos ligados", corpo: "Pronto! Você vai receber aqui as contas novas, fazendas novas e pedidos de teste.", tag: "teste" });
    try { await getMessaging().send({ ...m, token }); } catch (e) { console.warn("aviso teste", e.code, e.message); return { ok: true, testeFalhou: e.code || e.message }; }
  }
  return { ok: true };
});

export const desligar = onCall(opts, async (req) => {
  soEmpresa(req);
  const token = txt(req.data && req.data.token, 4096);
  if (token) await db().doc(`avisosAparelhos/${idToken(token)}`).delete();
  return { ok: true };
});

export const testar = onCall(opts, async (req) => {
  soEmpresa(req);
  const r = await avisar({ titulo: "Teste do AgroSafraPro", corpo: "Se você está lendo isto, os avisos estão funcionando neste aparelho.", tag: "teste" });
  const n = (await db().collection("avisosAparelhos").count().get()).data().count;
  return { ...r, aparelhos: n };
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
