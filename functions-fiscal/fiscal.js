// Notas fiscais do AgroSafraPro pela Notaas (https://notaas.com.br, API https://platform.notaas.com.br/api/v1).
// A Notaas aceita produtor rural pessoa física (CPF + IE) e cuida da numeração das notas.
//
// Uma conta da Notaas (da AgroSafraPro) atende todas as fazendas: com a chave da organização (ntaas_org_...) cada
// produtor vira um "projeto" lá, com o próprio certificado A1 e a própria chave (ntaas_live_...). A chave do projeto
// fica em fiscalChaves/{fid}, coleção sem regra (o app não lê; só as funções). O certificado e a senha passam por aqui
// direto para a Notaas e não ficam guardados no Firebase.
//
// Segredo (Google Cloud > Secret Manager, ou `firebase functions:secrets:set NOTAAS_ORG_KEY`), nunca no app nem no chat:
//   NOTAAS_ORG_KEY   painel da Notaas > chaves de API da organização (ntaas_org_...)
//
// Dados:
//   fazendas/{fid}/fiscal/emitente   { cpfCnpj, nome, ie, fone, email, end{xLgr,nro,xCpl,xBairro,cMun,xMun,UF,CEP}, ambiente,
//                                      serie, certValidade, buscado, atualizado } (só as funções gravam; lê quem tem a aba Notas)
//   fazendas/{fid}/notas/{id}        notas emitidas (id do app) e recebidas (id = chave de acesso)
//   fiscalChaves/{fid}               { projeto, chave, cursor } (só as funções)
//   fiscalPedidos/{id}               nota confirmada com SIM no assistente (functions-assistente grava; pedidoChat emite)
//   chatSaida/{id}               aviso do resultado para a conversa (functions-assistente envia)
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { montarNotaas, lerXmlNFe } from "./nfe.js";

const ORG_KEY = defineSecret("NOTAAS_ORG_KEY");
const NF_API = defineString("FISCAL_API", { default: "https://platform.notaas.com.br/api/v1" });

const REGIAO = "southamerica-east1";
const OPC = { region: REGIAO, secrets: [ORG_KEY], timeoutSeconds: 120, memory: "256MiB" };
const db = () => getFirestore();
const so = (s) => String(s || "").replace(/\D/g, "");
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- acesso ----------
async function acesso(req, fid, admin) {
  if (!req.auth || !req.auth.token.email_verified) throw new HttpsError("unauthenticated", "Entre com a sua conta.");
  if (!fid || typeof fid !== "string") throw new HttpsError("invalid-argument", "Fazenda não informada.");
  const [m, f] = await Promise.all([db().doc(`fazendas/${fid}/membros/${req.auth.uid}`).get(), db().doc(`fazendas/${fid}`).get()]);
  if (!m.exists || !f.exists) throw new HttpsError("permission-denied", "Você não participa desta fazenda.");
  const r = m.data();
  if (r.papel === "suporte" && !(r.ate > Date.now())) throw new HttpsError("permission-denied", "O acesso de suporte venceu.");
  const pode = r.papel === "admin" || (r.papel === "suporte" && r.edita === true) || (!admin && (r.abas || []).includes("notas"));
  if (!pode) throw new HttpsError("permission-denied", admin ? "Só o administrador da fazenda pode mudar os dados fiscais." : "Seu acesso não inclui a aba Notas fiscais.");
  const a = await db().doc(`assinaturas/${f.data().dono}`).get();
  if (a.exists && !(a.data().ate > Date.now())) throw new HttpsError("failed-precondition", "A fazenda está em modo somente leitura (assinatura vencida).");
  return { fazenda: f.data(), papel: r.papel };
}
// Mesmo acesso de cima, para pedidos que chegam pelo assistente (já sem req.auth)
async function acessoUid(uid, fid) {
  const [m, f] = await Promise.all([db().doc(`fazendas/${fid}/membros/${uid}`).get(), db().doc(`fazendas/${fid}`).get()]);
  if (!m.exists || !f.exists) throw new HttpsError("permission-denied", "Você não participa desta fazenda.");
  const r = m.data();
  const pode = r.papel === "admin" || (r.papel === "suporte" && r.edita === true && r.ate > Date.now()) || (r.abas || []).includes("notas");
  if (!pode) throw new HttpsError("permission-denied", "Seu acesso não inclui a aba Notas fiscais.");
  const a = await db().doc(`assinaturas/${f.data().dono}`).get();
  if (a.exists && !(a.data().ate > Date.now())) throw new HttpsError("failed-precondition", "A fazenda está em modo somente leitura (assinatura vencida).");
}
const emRef = (fid) => db().doc(`fazendas/${fid}/fiscal/emitente`);
const chRef = (fid) => db().doc(`fiscalChaves/${fid}`);
async function emitente(fid) {
  const [d, c] = await Promise.all([emRef(fid).get(), chRef(fid).get()]);
  const e = d.exists ? d.data() : null;
  const k = c.exists ? c.data() : null;
  if (!e || !e.cpfCnpj || !k || !k.chave) throw new HttpsError("failed-precondition", "Cadastre primeiro os dados do emitente (aba Notas fiscais > Dados do emitente).");
  return { ...e, projeto: k.projeto, chave: k.chave, cursor: k.cursor || "" };
}

// ---------- Notaas ----------
function ligado() { return !!ORG_KEY.value(); }
async function api(metodo, caminho, corpo, { chave, bin = false, ok404 = false, form = null, idem = "" } = {}) {
  if (!ligado()) throw new HttpsError("failed-precondition", "O serviço de notas fiscais ainda não foi ligado (falta a chave da Notaas).");
  const h = { "x-api-key": chave || ORG_KEY.value(), Accept: bin ? "*/*" : "application/json" };
  if (corpo) h["Content-Type"] = "application/json";
  if (idem) h["Idempotency-Key"] = idem;
  const r = await fetch(NF_API.value() + caminho, { method: metodo, headers: h, body: form || (corpo ? JSON.stringify(corpo) : undefined) });
  if (ok404 && r.status === 404) return null;
  if (bin && r.ok) return Buffer.from(await r.arrayBuffer());
  const t = await r.text();
  let j = {};
  try { j = t ? JSON.parse(t) : {}; } catch { j = { texto: t }; }
  if (!r.ok) {
    console.warn("notaas", metodo, caminho, r.status, t.slice(0, 800));
    const e = typeof j.error === "object" && j.error ? j.error : j;
    const lista = e.errors || e.details || e.issues;
    const det = Array.isArray(lista) ? lista.map((x) => (typeof x === "string" ? x : [x.field || x.path, x.message || x.description].filter(Boolean).join(": "))).filter(Boolean).join("; ") : "";
    const msg = [typeof j.error === "string" ? j.error : "", e.message || e.description || "", det].filter(Boolean).join(": ") || `Erro ${r.status} no serviço fiscal`;
    const err = new HttpsError(r.status === 429 ? "resource-exhausted" : "failed-precondition", msg.slice(0, 600));
    err.status = r.status;
    throw err;
  }
  return j;
}

// ---------- status ----------
export const status = onCall(OPC, async (req) => {
  const { fid } = req.data || {};
  await acesso(req, fid, false);
  const [d, c] = await Promise.all([emRef(fid).get(), chRef(fid).get()]);
  const e = d.exists ? d.data() : null;
  const cadastrado = !!(e && e.cpfCnpj && c.exists && c.data().chave);
  return { ligado: ligado(), emitente: cadastrado, cert: e && e.certValidade ? { validade: e.certValidade, nome: e.certNome || "" } : null };
});

// ---------- dados do emitente (vira um projeto na Notaas) ----------
export const configurar = onCall(OPC, async (req) => {
  const { fid, emitente: e } = req.data || {};
  await acesso(req, fid, true);
  const doc = so(e && e.cpfCnpj);
  if (![11, 14].includes(doc.length)) throw new HttpsError("invalid-argument", "CPF ou CNPJ do emitente inválido.");
  const ie = so(e.ie);
  if (ie.length < 2 || ie.length > 14) throw new HttpsError("invalid-argument", "Informe a inscrição estadual de produtor rural (só números).");
  const end = e.end || {};
  if (so(end.cMun).length !== 7 || !end.UF) throw new HttpsError("invalid-argument", "Preencha o CEP do endereço da fazenda (para achar o município).");
  if (!e.email) throw new HttpsError("invalid-argument", "Informe um e-mail.");
  const ambiente = e.ambiente === "producao" ? "producao" : "homologacao";
  // Produtor rural pessoa física: série 920 a 969 (NT 2018.001). Empresa: 1 a 889.
  let serie = Math.floor(Number(e.serie) || 0);
  if (doc.length === 11 && !(serie >= 920 && serie <= 969)) serie = 920;
  if (doc.length === 14 && !(serie >= 1 && serie <= 889)) serie = 1;
  const nome = String(e.nome || "").trim().slice(0, 60);
  const corpo = {
    name: `${nome} (${fid})`.slice(0, 100),
    ...(doc.length === 11 ? { cpf: doc } : { cnpj: doc }),
    razaoSocial: nome, inscricaoEstadual: ie, regimeTributario: "3", crt: 3,
    codigoMunicipio: so(end.cMun), email: String(e.email).trim(), ...(so(e.fone) ? { telefone: so(e.fone) } : {}),
    endereco: { logradouro: end.xLgr || "", numero: end.nro || "SN", ...(end.xCpl ? { complemento: end.xCpl } : {}), bairro: end.xBairro || "ZONA RURAL", cidade: end.xMun || "", uf: end.UF, cep: so(end.CEP) },
    serieNfe: serie, ambiente: ambiente === "producao" ? 1 : 2,
  };
  const k = (await chRef(fid).get()).data() || {};
  if (k.projeto) await api("PATCH", `/org/projects/${k.projeto}`, corpo);
  else {
    const r = await api("POST", "/org/projects", corpo);
    const pr = r.project || r.data || r;
    const chave = r.apiKey || pr.apiKey || (r.apiKeys && r.apiKeys[0] && r.apiKeys[0].key) || "";
    if (!pr.id || !chave) { console.error("projeto notaas sem id/chave", Object.keys(r)); throw new HttpsError("internal", "A Notaas não devolveu a chave do projeto."); }
    await chRef(fid).set({ projeto: pr.id, chave, criado: Date.now() });
  }
  const antes = (await emRef(fid).get()).data() || {};
  await emRef(fid).set({
    cpfCnpj: doc, nome, ie, fone: so(e.fone), email: corpo.email,
    end: { xLgr: end.xLgr || "", nro: end.nro || "SN", xCpl: end.xCpl || "", xBairro: end.xBairro || "", cMun: so(end.cMun), xMun: end.xMun || "", UF: end.UF, CEP: so(end.CEP) },
    ambiente, serie, atualizado: Date.now(), por: req.auth.token.email || "",
    ...(antes.cpfCnpj && antes.cpfCnpj !== doc ? { certValidade: "", certNome: "" } : {}),
  }, { merge: true });
  return { ok: true, serie };
});

// ---------- certificado A1 (não fica guardado aqui) ----------
export const certificado = onCall({ ...OPC, memory: "512MiB" }, async (req) => {
  const { fid, arquivo, senha } = req.data || {};
  await acesso(req, fid, true);
  const e = await emitente(fid);
  if (!arquivo || typeof arquivo !== "string" || arquivo.length > 200000) throw new HttpsError("invalid-argument", "Envie o arquivo .pfx do certificado A1.");
  if (!senha) throw new HttpsError("invalid-argument", "Informe a senha do certificado.");
  const form = new FormData();
  form.append("file", new Blob([Buffer.from(arquivo, "base64")], { type: "application/x-pkcs12" }), "certificado.pfx");
  form.append("password", String(senha));
  const r = await api("POST", `/org/projects/${e.projeto}/certificate`, null, { form });
  const c = r.certificate || r.certificado || r;
  const validade = String(c.validTo || c.notAfter || c.validade || c.expiresAt || c.not_valid_after || "");
  const nome = String(c.subject || c.commonName || c.titular || c.nome || "");
  const docC = so(c.cpf || c.cnpj || c.documento || "");
  if (docC && docC !== so(e.cpfCnpj)) throw new HttpsError("invalid-argument", "Este certificado é de outro CPF/CNPJ.");
  await emRef(fid).set({ certValidade: validade, certNome: nome }, { merge: true });
  return { validade, nome };
});

// ---------- emitir NF-e de venda ----------
const STATUS = { queued: "processando", processing: "processando", issued: "autorizada", error: "rejeitada", cancelled: "cancelada", denied: "denegada" };
function guardar(s) {
  const st = STATUS[s.status] || (s.status ? String(s.status) : "processando");
  const cod = s.cStat || s.codigoStatus;
  return {
    status: st, nuvemId: s.invoiceId || s.id || "", chave: s.chaveAcesso || s.chave || "",
    ...(s.nNf || s.numero ? { numero: String(s.nNf || s.numero) } : {}), ...(s.serie ? { serie: String(s.serie) } : {}),
    motivo: [cod, s.xMotivo || s.motivo || s.errorMessage || s.error].filter((x) => x && typeof x !== "object").join(" - ").slice(0, 500),
    protocolo: s.nProt || s.protocolo || "", atualizado: Date.now(),
  };
}
async function consultar(e, id, vezes = 1) {
  let s = {};
  for (let i = 0; i < vezes; i++) {
    if (i) await espera(2000 + i * 1000);
    s = await api("GET", `/nfe/invoices/${id}/status`, null, { chave: e.chave });
    if (!["queued", "processing"].includes(s.status)) break;
  }
  return s;
}
// Emite a nota (usado pelo app e pelo assistente). Devolve { id, status, numero, ... }.
async function emitirNota({ fid, notaId, pedido, por }) {
  const em = await emitente(fid);
  const ref = notaId ? db().doc(`fazendas/${fid}/notas/${notaId}`) : db().collection(`fazendas/${fid}/notas`).doc();
  const velha = notaId ? (await ref.get()).data() : null;
  if (velha && !["rejeitada", "erro"].includes(velha.status)) throw new HttpsError("failed-precondition", "Esta nota já foi enviada. Só dá para reenviar nota rejeitada.");
  let m;
  try { m = montarNotaas(em, pedido || {}, { serie: em.serie }); }
  catch (e) { throw new HttpsError("invalid-argument", e.message); }
  const p = pedido || {}, it = p.item || {};
  const referencia = `${fid}-${ref.id}-${Date.now().toString(36)}`;
  const base = {
    tipo: "saida", origem: "emitida", ambiente: em.ambiente || "homologacao", numero: "", serie: String(m.resumo.serie), data: m.resumo.data,
    natOp: m.resumo.natOp, valor: m.resumo.valor,
    dest: { doc: so(p.dest && p.dest.doc), nome: (p.dest && p.dest.nome) || "", uf: (p.dest && p.dest.end && p.dest.end.UF) || "" },
    emit: { doc: em.cpfCnpj, nome: em.nome },
    itens: [{ ...m.resumo.item, unid: "KG", qtd: Number(it.kg) || 0 }],
    grao: it.grao || "", sacas: Math.round((Number(it.kg) || 0) / 60 * 100) / 100, precoSaca: Number(it.precoSaca) || 0,
    contratoId: p.contratoId || "", safraId: p.safraId || "", pedido: p, referencia,
    criado: velha ? velha.criado : Date.now(), por: por || "",
  };
  await ref.set({ ...base, status: "processando", motivo: "", nuvemId: "", chave: "" }, { merge: true });
  let r;
  try { r = await api("POST", "/nfe/emitir", m.corpo, { chave: em.chave, idem: referencia }); }
  catch (e) { await ref.set({ status: "erro", motivo: e.message, atualizado: Date.now() }, { merge: true }); throw e; }
  const id = r.invoiceId || r.id;
  let g = guardar({ ...r, invoiceId: id });
  await ref.set(g, { merge: true });
  // A Notaas autoriza em poucos segundos: espera um pouco para já mostrar o resultado
  if (id && g.status === "processando") {
    try { g = guardar({ ...(await consultar(em, id, 6)), invoiceId: id }); await ref.set(g, { merge: true }); }
    catch (e) { console.warn("status", e.message); }
  }
  return { id: ref.id, ...g, em, base };
}
export const emitir = onCall({ ...OPC, timeoutSeconds: 180 }, async (req) => {
  const { fid, notaId, pedido } = req.data || {};
  await acesso(req, fid, false);
  const { em, base, ...r } = await emitirNota({ fid, notaId, pedido, por: req.auth.token.email || "" });
  return r;
});

// ---------- nota confirmada no assistente (functions-assistente grava fiscalPedidos/{id} depois do SIM) ----------
// Emite, registra a entrega no contrato (como o app faz) e avisa na conversa (Telegram) com o DANFE em PDF.
const brl = (n) => "R$ " + (Math.round((Number(n) || 0) * 100) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const pedidoChat = onDocumentCreated({ document: "fiscalPedidos/{id}", region: REGIAO, secrets: [ORG_KEY], timeoutSeconds: 240, memory: "512MiB", maxInstances: 3 }, async (ev) => {
  const snap = ev.data;
  const q = snap && snap.data();
  if (!q || q.situacao !== "na fila") return;
  const avisar = (texto, extra = {}) => db().collection("chatSaida").add({ para: q.de, texto, criado: Date.now(), ...extra });
  await snap.ref.set({ situacao: "emitindo", inicio: Date.now() }, { merge: true });
  try {
    await acessoUid(q.uid, q.fid);
    const r = await emitirNota({ fid: q.fid, pedido: q.pedido, por: `${q.email || ""} (assistente)` });
    await snap.ref.set({ situacao: r.status, notaId: r.id, fim: Date.now() }, { merge: true });
    const teste = r.em.ambiente !== "producao" ? " (ambiente de teste, sem valor fiscal)" : "";
    if (r.status === "autorizada") {
      const p = q.pedido || {}, it = p.item || {};
      if (q.registrarEntrega && p.contratoId) {
        const cref = db().doc(`fazendas/${q.fid}/contratos/${p.contratoId}`);
        await db().runTransaction(async (t) => {
          const c = await t.get(cref);
          if (!c.exists) return;
          t.update(cref, { entregas: [...(c.data().entregas || []), { data: r.base.data, sc: Math.round((Number(it.kg) || 0) / 60 * 100) / 100, nf: String(r.numero || "") }] });
        });
      }
      let arquivo = "";
      try {
        const pdf = await api("GET", `/nfe/invoices/${r.nuvemId}/danfe`, null, { chave: r.em.chave, bin: true });
        arquivo = `assistente/${q.fid}/${r.id}.pdf`;
        await getStorage().bucket().file(arquivo).save(pdf, { contentType: "application/pdf" });
      } catch (e) { console.warn("danfe", e.message); arquivo = ""; }
      await avisar(`✅ *Nota nº ${r.numero} autorizada*${teste}
${r.base.dest.nome}: ${r.base.grao} ${r.base.sacas.toLocaleString("pt-BR")} sc, ${brl(r.base.valor)}${q.registrarEntrega && p.contratoId ? "\nEntrega registrada no contrato." : ""}${arquivo ? "" : "\nO DANFE está no app, aba Notas fiscais."}`,
        arquivo ? { arquivo, nomeArquivo: `NFe-${r.numero}.pdf`, legenda: `DANFE nota ${r.numero}` } : {});
    } else if (r.status === "processando") {
      await avisar(`A nota foi enviada e está aguardando a SEFAZ${teste}. Confira daqui a pouco no app (aba Notas fiscais > Atualizar).`);
    } else {
      await avisar(`❌ A SEFAZ não autorizou a nota${teste}.
Motivo: ${r.motivo || r.status}
Corrija e reenvie pelo app (aba Notas fiscais).`);
    }
  } catch (e) {
    console.error("pedidoChat", e);
    await snap.ref.set({ situacao: "erro", erro: String(e.message).slice(0, 500), fim: Date.now() }, { merge: true });
    await avisar(`❌ Não consegui emitir a nota: ${e.message}`);
  }
});

async function notaDe(fid, id) {
  const ref = db().doc(`fazendas/${fid}/notas/${id}`);
  const d = await ref.get();
  if (!d.exists) throw new HttpsError("not-found", "Nota não encontrada.");
  return { ref, n: d.data() };
}

// Consulta de novo uma nota emitida (quando ficou "processando")
export const atualizar = onCall(OPC, async (req) => {
  const { fid, id } = req.data || {};
  await acesso(req, fid, false);
  const em = await emitente(fid);
  const { ref, n } = await notaDe(fid, id);
  if (!n.nuvemId) throw new HttpsError("failed-precondition", "Esta nota não foi emitida pelo app.");
  const g = guardar({ ...(await consultar(em, n.nuvemId)), invoiceId: n.nuvemId });
  await ref.set(g, { merge: true });
  return g;
});

export const cancelar = onCall({ ...OPC, timeoutSeconds: 180 }, async (req) => {
  const { fid, id, justificativa } = req.data || {};
  await acesso(req, fid, false);
  const em = await emitente(fid);
  const { ref, n } = await notaDe(fid, id);
  if (!n.nuvemId || n.status !== "autorizada") throw new HttpsError("failed-precondition", "Só dá para cancelar nota autorizada emitida pelo app.");
  const j = String(justificativa || "").trim();
  if (j.length < 15) throw new HttpsError("invalid-argument", "Escreva o motivo do cancelamento com pelo menos 15 letras.");
  await api("POST", "/nfe/cancelar", { invoiceId: n.nuvemId, motivo: j.slice(0, 255) }, { chave: em.chave });
  let s = {};
  for (let i = 0; i < 6; i++) {
    await espera(2000 + i * 1000);
    s = await api("GET", `/nfe/invoices/${n.nuvemId}/status`, null, { chave: em.chave });
    if (s.status === "cancelled") break;
  }
  const ok = s.status === "cancelled";
  await ref.set(ok ? { status: "cancelada", cancelada: { em: Date.now(), motivo: j }, atualizado: Date.now() } : { motivoCanc: "Cancelamento enviado; confira daqui a pouco em Atualizar.", atualizado: Date.now() }, { merge: true });
  return { ok, pendente: !ok };
});

// Baixa o DANFE (PDF) ou o XML de uma nota emitida ou recebida pela SEFAZ
export const arquivo = onCall({ ...OPC, memory: "512MiB" }, async (req) => {
  const { fid, id, tipo } = req.data || {};
  await acesso(req, fid, false);
  const em = await emitente(fid);
  const { n } = await notaDe(fid, id);
  const t = tipo === "xml" ? "xml" : "pdf";
  let b;
  if (n.nuvemId) b = await api("GET", `/nfe/invoices/${n.nuvemId}/${t === "pdf" ? "danfe" : "xml"}`, null, { chave: em.chave, bin: true });
  else if (n.origem === "sefaz" && n.chave) b = await api("GET", `/recebidas/nfe/${n.chave}/${t}`, null, { chave: em.chave, bin: true });
  else throw new HttpsError("failed-precondition", "Esta nota foi importada do XML: o arquivo está no aparelho de quem importou.");
  return { nome: `NFe-${n.numero || n.chave || id}.${t}`, tipo: t === "xml" ? "application/xml" : "application/pdf", base64: b.toString("base64") };
});

// ---------- puxar as notas emitidas contra o CPF/CNPJ do produtor ----------
// A Notaas consulta a SEFAZ sozinha (Distribuição DF-e) e já dá ciência para liberar o XML completo.
function resumoDoc(d) {
  const e = d.emitente || {};
  return {
    tipo: "entrada", origem: "sefaz", chave: so(d.chaveAcesso), status: "resumo",
    emit: { doc: so(e.documento || e.cnpj || e.cpf), nome: e.nome || "", ie: e.ie || "" },
    numero: String(d.numero || ""), serie: String(d.serie || ""),
    valor: Number(d.valorTotal) || 0, data: String(d.dhEmissao || "").slice(0, 10), nsu: Number(d.nsu) || 0,
  };
}
export const buscar = onCall({ ...OPC, timeoutSeconds: 300, memory: "512MiB" }, async (req) => {
  const { fid } = req.data || {};
  await acesso(req, fid, false);
  const em = await emitente(fid);
  const doc = so(em.cpfCnpj);
  let cursor = em.cursor || "", novas = 0, completas = 0, canceladas = 0, voltas = 0;
  const col = db().collection(`fazendas/${fid}/notas`);
  while (voltas++ < 20) {
    const q = new URLSearchParams({ limite: "50", tipo: "nfe", ...(cursor ? { cursor } : {}) });
    const l = await api("GET", `/recebidas?${q}`, null, { chave: em.chave });
    const ds = l.items || l.data || [];
    for (const d of ds) {
      const ch = so(d.chaveAcesso);
      if (ch.length !== 44 || (d.papelEmpresa && d.papelEmpresa !== "dest")) continue;
      if (so((d.emitente || {}).documento) === doc) continue;
      const ref = col.doc(ch);
      const x = await ref.get();
      const antes = x.exists ? x.data() : null;
      const cancel = (d.eventos || []).some((v) => String(v.tpEvento) === "110111" && v.registered !== false);
      if (!antes || antes.status === "resumo") {
        let dados = {};
        if (d.nivelDetalhe === "completo") {
          try { const xml = await api("GET", `/recebidas/nfe/${ch}/xml`, null, { chave: em.chave, bin: true }); dados = lerXmlNFe(xml.toString("utf8")); }
          catch (e) { console.warn("xml", ch, e.message); }
        }
        await ref.set({ ...resumoDoc(d), ...dados, chave: ch, status: cancel ? "cancelada" : dados.itens ? "completa" : "resumo", tipo: "entrada", origem: "sefaz", criado: antes ? antes.criado || Date.now() : Date.now(), atualizado: Date.now() }, { merge: true });
        if (!antes) novas++;
        if (dados.itens) completas++;
      } else if (cancel && antes.status !== "cancelada") {
        await ref.set({ status: "cancelada", atualizado: Date.now() }, { merge: true }); canceladas++;
      }
    }
    const prox = l.nextCursor || "";
    if (prox) { cursor = prox; await chRef(fid).set({ cursor }, { merge: true }); }
    if (!prox || !ds.length) break;
  }
  await emRef(fid).set({ buscado: Date.now() }, { merge: true });
  return { novas, completas, canceladas };
});

// Manifestação do destinatário: confirmar, desconhecer ou dizer que a operação não aconteceu
const EVENTOS = { confirmacao: "210200", ciencia: "210210", desconhecimento: "210220", nao_realizada: "210240" };
export const manifestar = onCall(OPC, async (req) => {
  const { fid, id, tipo, justificativa } = req.data || {};
  await acesso(req, fid, false);
  const em = await emitente(fid);
  const { ref, n } = await notaDe(fid, id);
  const ev = EVENTOS[tipo];
  if (!ev || n.tipo !== "entrada" || !n.chave) throw new HttpsError("invalid-argument", "Manifestação inválida.");
  const j = String(justificativa || "").trim();
  if (tipo === "nao_realizada" && j.length < 15) throw new HttpsError("invalid-argument", "Explique com pelo menos 15 letras por que a operação não aconteceu.");
  const r = await api("POST", `/recebidas/nfe/${n.chave}/eventos`, { tpEvento: ev, ...(j ? { justificativa: j.slice(0, 255) } : {}) }, { chave: em.chave });
  const v = r.evento || r;
  const cod = String(v.cStat || "");
  const ok = v.registered === true || ["135", "136", "573"].includes(cod) || (!cod && v.registered !== false);
  await ref.set({ manifestacao: { tipo, status: ok ? "registrado" : "rejeitado", em: Date.now(), motivo: [cod, v.xMotivo].filter(Boolean).join(" - ") } }, { merge: true });
  if (!ok) throw new HttpsError("failed-precondition", "A SEFAZ não aceitou: " + ([cod, v.xMotivo].filter(Boolean).join(" - ") || "sem resposta"));
  return { ok };
});
