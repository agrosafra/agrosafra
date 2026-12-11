// Notas fiscais do AgroSafraPro pela ACBr API (https://acbr.api.br), compatível com a antiga API da Nuvem Fiscal
// (encerrada em 31/07/2026): mesmos caminhos, escopos e campos; muda só o endereço e o login.
//
// Uma conta da ACBr API (da AgroSafraPro) atende todas as fazendas: cada produtor é cadastrado lá como "empresa"
// pelo CPF/CNPJ, com o próprio certificado digital A1. O certificado e a senha passam por aqui direto para a ACBr API
// e não ficam guardados no Firebase.
//
// Segredos (Google Cloud > Secret Manager, ou `firebase functions:secrets:set NOME`), nunca no app nem no chat:
//   FISCAL_CLIENT_ID      console.acbr.api.br > credenciais da API (client_id)
//   FISCAL_CLIENT_SECRET  idem (client_secret)
//
// Dados:
//   fazendas/{fid}/fiscal/emitente   { cpfCnpj, nome, ie, fone, email, end{xLgr,nro,xCpl,xBairro,cMun,xMun,UF,CEP}, ambiente,
//                                      serie, proxNumero, nsu, certValidade, atualizado } (só as funções gravam; lê quem tem a aba Notas)
//   fazendas/{fid}/notas/{id}        notas emitidas (id = referência) e recebidas (id = chave de acesso)
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import { getFirestore } from "firebase-admin/firestore";
import { montarNFe, lerXmlNFe } from "./nfe.js";

const NF_ID = defineSecret("FISCAL_CLIENT_ID");
const NF_SECRET = defineSecret("FISCAL_CLIENT_SECRET");
const NF_API = defineString("FISCAL_API", { default: "https://prod.acbr.api.br" });
const NF_AUTH = defineString("FISCAL_AUTH", { default: "https://auth.acbr.api.br/realms/ACBrAPI/protocol/openid-connect/token" });
const NF_ESCOPOS = defineString("FISCAL_ESCOPOS", { default: "empresa nfe distribuicao-nfe" });

const REGIAO = "southamerica-east1";
const OPC = { region: REGIAO, secrets: [NF_ID, NF_SECRET], timeoutSeconds: 120, memory: "256MiB" };
const db = () => getFirestore();
const so = (s) => String(s || "").replace(/\D/g, "");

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
const emRef = (fid) => db().doc(`fazendas/${fid}/fiscal/emitente`);
async function emitente(fid) {
  const d = await emRef(fid).get();
  const e = d.exists ? d.data() : null;
  if (!e || !e.cpfCnpj) throw new HttpsError("failed-precondition", "Cadastre primeiro os dados do emitente (aba Notas fiscais > Dados do emitente).");
  return e;
}

// ---------- ACBr API ----------
let TOKEN = { v: "", ate: 0 };
async function token() {
  if (TOKEN.v && TOKEN.ate > Date.now() + 60000) return TOKEN.v;
  if (!NF_ID.value() || !NF_SECRET.value()) throw new HttpsError("failed-precondition", "O serviço de notas fiscais ainda não foi ligado (faltam as credenciais da ACBr API).");
  const r = await fetch(NF_AUTH.value(), {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: NF_ID.value(), client_secret: NF_SECRET.value(), scope: NF_ESCOPOS.value() }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) { console.error("token acbr api", r.status, j); throw new HttpsError("failed-precondition", "Não foi possível entrar na ACBr API. Confira as credenciais."); }
  TOKEN = { v: j.access_token, ate: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return TOKEN.v;
}
async function api(metodo, caminho, corpo, { bin = false, ok404 = false } = {}) {
  const r = await fetch(NF_API.value() + caminho, {
    method: metodo,
    headers: { Authorization: "Bearer " + (await token()), ...(corpo ? { "Content-Type": "application/json" } : {}), Accept: bin ? "*/*" : "application/json" },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  if (ok404 && r.status === 404) return null;
  if (bin && r.ok) return Buffer.from(await r.arrayBuffer());
  const t = await r.text();
  let j = {};
  try { j = t ? JSON.parse(t) : {}; } catch { j = { texto: t }; }
  if (!r.ok) {
    console.warn("acbr api", metodo, caminho, r.status, t.slice(0, 800));
    const e = j.error || j;
    const det = Array.isArray(e.errors) ? e.errors.map((x) => x.message || x.description || "").filter(Boolean).join("; ") : "";
    const err = new HttpsError("failed-precondition", [e.message || e.description || `Erro ${r.status} no serviço fiscal`, det].filter(Boolean).join(": ").slice(0, 600));
    err.status = r.status;
    throw err;
  }
  return j;
}

// ---------- status ----------
export const status = onCall(OPC, async (req) => {
  const { fid } = req.data || {};
  await acesso(req, fid, false);
  const ligado = !!(NF_ID.value() && NF_SECRET.value());
  const d = await emRef(fid).get();
  const e = d.exists ? d.data() : null;
  let cert = null;
  if (ligado && e && e.cpfCnpj) {
    try {
      const c = await api("GET", `/empresas/${so(e.cpfCnpj)}/certificado`, null, { ok404: true });
      if (c) cert = { validade: c.not_valid_after || "", nome: c.nome_razao_social || c.subject_name || "" };
    } catch (err) { if (err.status !== 404) console.warn("certificado", err.message); }
  }
  return { ligado, emitente: !!(e && e.cpfCnpj), cert };
});

// ---------- dados do emitente (cadastro na ACBr API) ----------
export const configurar = onCall(OPC, async (req) => {
  const { fid, emitente: e } = req.data || {};
  await acesso(req, fid, true);
  const doc = so(e && e.cpfCnpj);
  if (![11, 14].includes(doc.length)) throw new HttpsError("invalid-argument", "CPF ou CNPJ do emitente inválido.");
  if (!so(e.ie)) throw new HttpsError("invalid-argument", "Informe a inscrição estadual de produtor rural.");
  const end = e.end || {};
  if (so(end.cMun).length !== 7 || !end.UF) throw new HttpsError("invalid-argument", "Preencha o CEP do endereço da fazenda (para achar o município).");
  if (!e.email) throw new HttpsError("invalid-argument", "Informe um e-mail.");
  const ambiente = e.ambiente === "producao" ? "producao" : "homologacao";
  const serie = Math.max(1, Math.min(999, Number(e.serie) || 1));
  const prox = Math.max(1, Math.floor(Number(e.proxNumero) || 1));
  const corpo = {
    cpf_cnpj: doc, inscricao_estadual: so(e.ie), nome_razao_social: String(e.nome || "").trim().slice(0, 60), email: String(e.email).trim(),
    ...(so(e.fone) ? { fone: so(e.fone) } : {}),
    endereco: { logradouro: end.xLgr || "", numero: end.nro || "SN", complemento: end.xCpl || undefined, bairro: end.xBairro || "ZONA RURAL", codigo_municipio: so(end.cMun), cidade: end.xMun || "", uf: end.UF, cep: so(end.CEP) },
  };
  const existe = await api("GET", `/empresas/${doc}`, null, { ok404: true });
  if (existe) await api("PUT", `/empresas/${doc}`, corpo); else await api("POST", "/empresas", corpo);
  await api("PUT", `/empresas/${doc}/nfe`, { CRT: 3, ambiente });
  // Notas recebidas: a ACBr API consulta a SEFAZ sozinha a cada 4 horas e dá ciência para liberar o XML completo
  await api("PUT", `/empresas/${doc}/distnfe`, { distribuicao_automatica: true, distribuicao_intervalo_horas: 4, ciencia_automatica: true, ambiente });
  const antes = (await emRef(fid).get()).data() || {};
  await emRef(fid).set({
    cpfCnpj: doc, nome: corpo.nome_razao_social, ie: so(e.ie), fone: so(e.fone), email: corpo.email,
    end: { xLgr: end.xLgr || "", nro: end.nro || "SN", xCpl: end.xCpl || "", xBairro: end.xBairro || "", cMun: so(end.cMun), xMun: end.xMun || "", UF: end.UF, CEP: so(end.CEP) },
    ambiente, serie, proxNumero: prox,
    nsu: antes.cpfCnpj === doc && antes.ambiente === ambiente ? antes.nsu || 0 : 0,
    atualizado: Date.now(), por: req.auth.token.email || "",
  }, { merge: true });
  return { ok: true };
});

// ---------- certificado A1 (não fica guardado aqui) ----------
export const certificado = onCall({ ...OPC, memory: "512MiB" }, async (req) => {
  const { fid, arquivo, senha } = req.data || {};
  await acesso(req, fid, true);
  const e = await emitente(fid);
  if (!arquivo || typeof arquivo !== "string" || arquivo.length > 200000) throw new HttpsError("invalid-argument", "Envie o arquivo .pfx do certificado A1.");
  if (!senha) throw new HttpsError("invalid-argument", "Informe a senha do certificado.");
  const c = await api("PUT", `/empresas/${so(e.cpfCnpj)}/certificado`, { certificado: arquivo, password: String(senha) });
  if (c.cpf_cnpj && so(c.cpf_cnpj) !== so(e.cpfCnpj)) throw new HttpsError("invalid-argument", "Este certificado é de outro CPF/CNPJ.");
  await emRef(fid).set({ certValidade: c.not_valid_after || "", certNome: c.nome_razao_social || "" }, { merge: true });
  return { validade: c.not_valid_after || "", nome: c.nome_razao_social || c.subject_name || "" };
});

// ---------- emitir NF-e de venda ----------
const STATUS = { autorizado: "autorizada", rejeitado: "rejeitada", denegado: "denegada", cancelado: "cancelada", pendente: "processando", erro: "erro" };
function guardar(dfe) {
  const a = dfe.autorizacao || {};
  return {
    status: STATUS[dfe.status] || dfe.status || "processando",
    nuvemId: dfe.id || "", chave: dfe.chave || a.chave_acesso || "",
    motivo: [a.codigo_status, a.motivo_status || a.mensagem].filter(Boolean).join(" - ").slice(0, 500),
    protocolo: a.numero_protocolo || "", atualizado: Date.now(),
  };
}
export const emitir = onCall(OPC, async (req) => {
  const { fid, notaId, pedido } = req.data || {};
  await acesso(req, fid, false);
  const em = await emitente(fid);
  const ref = notaId ? db().doc(`fazendas/${fid}/notas/${notaId}`) : db().collection(`fazendas/${fid}/notas`).doc();
  const velha = notaId ? (await ref.get()).data() : null;
  if (velha && !["rejeitada", "erro"].includes(velha.status)) throw new HttpsError("failed-precondition", "Esta nota já foi enviada. Só dá para reenviar nota rejeitada.");
  // Confere o pedido antes de gastar um número da série
  try { montarNFe(em, pedido || {}, { numero: 1, serie: 1, ambiente: "homologacao" }); }
  catch (e) { throw new HttpsError("invalid-argument", e.message); }
  // Número: reaproveita o da nota rejeitada (a SEFAZ não usou); senão pega o próximo da série
  let numero, serie;
  if (velha && velha.numero) { numero = Number(velha.numero); serie = Number(velha.serie) || em.serie || 1; }
  else {
    await db().runTransaction(async (t) => {
      const d = (await t.get(emRef(fid))).data();
      numero = Number(d.proxNumero) || 1; serie = Number(d.serie) || 1;
      t.update(emRef(fid), { proxNumero: numero + 1 });
    });
  }
  const referencia = `${fid}-${ref.id}-${Date.now().toString(36)}`;
  let corpo;
  try { corpo = montarNFe(em, pedido || {}, { numero, serie, ambiente: em.ambiente || "homologacao", referencia }); }
  catch (e) { throw new HttpsError("invalid-argument", e.message); }
  const p = pedido || {}, it = p.item || {};
  const base = {
    tipo: "saida", origem: "emitida", ambiente: corpo.ambiente, numero: String(numero), serie: String(serie), data: corpo.infNFe.ide.dhEmi.slice(0, 10),
    natOp: corpo.infNFe.ide.natOp, valor: corpo.infNFe.total.ICMSTot.vNF,
    dest: { doc: so(p.dest && p.dest.doc), nome: (p.dest && p.dest.nome) || "", uf: (p.dest && p.dest.end && p.dest.end.UF) || "" },
    emit: { doc: em.cpfCnpj, nome: em.nome },
    itens: [{ descricao: corpo.infNFe.det[0].prod.xProd, ncm: corpo.infNFe.det[0].prod.NCM, cfop: corpo.infNFe.det[0].prod.CFOP, unid: "KG", qtd: Number(it.kg) || 0, vUnit: corpo.infNFe.det[0].prod.vUnCom, valor: corpo.infNFe.det[0].prod.vProd }],
    grao: it.grao || "", sacas: Math.round((Number(it.kg) || 0) / 60 * 100) / 100, precoSaca: Number(it.precoSaca) || 0,
    contratoId: p.contratoId || "", safraId: p.safraId || "", pedido: p, referencia,
    criado: velha ? velha.criado : Date.now(), por: req.auth.token.email || "",
  };
  await ref.set({ ...base, status: "processando", motivo: "" }, { merge: true });
  let dfe;
  try { dfe = await api("POST", "/nfe", corpo); }
  catch (e) { await ref.set({ status: "erro", motivo: e.message, atualizado: Date.now() }, { merge: true }); throw e; }
  const g = guardar(dfe);
  await ref.set(g, { merge: true });
  return { id: ref.id, ...g, numero };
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
  const { ref, n } = await notaDe(fid, id);
  if (!n.nuvemId) throw new HttpsError("failed-precondition", "Esta nota não foi emitida pelo app.");
  const g = guardar(await api("GET", `/nfe/${n.nuvemId}`));
  await ref.set(g, { merge: true });
  return g;
});

export const cancelar = onCall(OPC, async (req) => {
  const { fid, id, justificativa } = req.data || {};
  await acesso(req, fid, false);
  const { ref, n } = await notaDe(fid, id);
  if (!n.nuvemId || n.status !== "autorizada") throw new HttpsError("failed-precondition", "Só dá para cancelar nota autorizada emitida pelo app.");
  const j = String(justificativa || "").trim();
  if (j.length < 15) throw new HttpsError("invalid-argument", "Escreva o motivo do cancelamento com pelo menos 15 letras.");
  const ev = await api("POST", `/nfe/${n.nuvemId}/cancelamento`, { justificativa: j.slice(0, 255) });
  const ok = ev.status === "registrado";
  await ref.set(ok ? { status: "cancelada", cancelada: { em: Date.now(), motivo: j, protocolo: ev.numero_protocolo || "" }, atualizado: Date.now() } : { motivoCanc: [ev.codigo_status, ev.motivo_status].filter(Boolean).join(" - "), atualizado: Date.now() }, { merge: true });
  if (!ok) throw new HttpsError("failed-precondition", "A SEFAZ não aceitou o cancelamento: " + ([ev.codigo_status, ev.motivo_status].filter(Boolean).join(" - ") || ev.status));
  return { ok };
});

// Baixa o DANFE (PDF) ou o XML de uma nota emitida ou recebida pela SEFAZ
export const arquivo = onCall({ ...OPC, memory: "512MiB" }, async (req) => {
  const { fid, id, tipo } = req.data || {};
  await acesso(req, fid, false);
  const { n } = await notaDe(fid, id);
  const t = tipo === "xml" ? "xml" : "pdf";
  let b;
  if (n.nuvemId) b = await api("GET", `/nfe/${n.nuvemId}/${t}`, null, { bin: true });
  else if (n.nuvemDocId) b = await api("GET", `/distribuicao/nfe/documentos/${n.nuvemDocId}/${t}`, null, { bin: true });
  else throw new HttpsError("failed-precondition", "Esta nota foi importada do XML: o arquivo está no aparelho de quem importou.");
  return { nome: `NFe-${n.numero || n.chave || id}.${t}`, tipo: t === "xml" ? "application/xml" : "application/pdf", base64: b.toString("base64") };
});

// ---------- puxar as notas emitidas contra o CPF/CNPJ do produtor (Distribuição DF-e) ----------
function resumoDoc(d) {
  return {
    tipo: "entrada", origem: "sefaz", ambiente: d.ambiente || "", chave: d.chave_acesso || "", status: "resumo",
    emit: { doc: d.emitente_cpf_cnpj || "", nome: d.emitente_nome_razao_social || "", ie: d.emitente_inscricao_estadual || "" },
    valor: Number(d.valor_nfe) || 0, data: String(d.data_emissao || d.created_at || "").slice(0, 10), nsu: Number(d.nsu) || 0, nuvemDocId: d.id,
  };
}
export const buscar = onCall({ ...OPC, timeoutSeconds: 300, memory: "512MiB" }, async (req) => {
  const { fid } = req.data || {};
  await acesso(req, fid, false);
  const em = await emitente(fid);
  const doc = so(em.cpfCnpj), amb = em.ambiente || "homologacao";
  // Pede uma consulta nova à SEFAZ; se a SEFAZ pedir para esperar (regra de 1 hora), segue com o que já chegou
  try { await api("POST", "/distribuicao/nfe", { cpf_cnpj: doc, ambiente: amb, tipo_consulta: "dist-nsu" }); }
  catch (e) { console.warn("distribuicao", e.message); }
  let nsu = Number(em.nsu) || 0, novas = 0, completas = 0, canceladas = 0, voltas = 0;
  const col = db().collection(`fazendas/${fid}/notas`);
  while (voltas++ < 10) {
    const q = new URLSearchParams({ cpf_cnpj: doc, ambiente: amb, $top: "50", ...(nsu ? { dist_nsu: String(nsu + 1) } : {}) });
    const l = await api("GET", `/distribuicao/nfe/documentos?${q}`);
    const ds = (l.data || []).filter((d) => Number(d.nsu) > nsu).sort((a, b) => Number(a.nsu) - Number(b.nsu));
    if (!ds.length) break;
    for (const d of ds) {
      const ch = so(d.chave_acesso);
      if (ch.length === 44) {
        const ref = col.doc(ch);
        if (d.tipo_documento === "evento") {
          if (d.tipo_evento === "110111") { const x = await ref.get(); if (x.exists) { await ref.set({ status: "cancelada", atualizado: Date.now() }, { merge: true }); canceladas++; } }
        } else if (so(d.emitente_cpf_cnpj) !== doc) {
          const x = await ref.get();
          const antes = x.exists ? x.data() : null;
          if (d.resumo) {
            if (!antes) { await ref.set({ ...resumoDoc(d), criado: Date.now() }); novas++; }
          } else if (!antes || antes.status === "resumo") {
            let dados = {};
            try { const xml = await api("GET", `/distribuicao/nfe/documentos/${d.id}/xml`, null, { bin: true }); dados = lerXmlNFe(xml.toString("utf8")); }
            catch (e) { console.warn("xml", ch, e.message); }
            await ref.set({ ...resumoDoc(d), ...dados, chave: ch, status: dados.itens ? "completa" : "resumo", tipo: "entrada", origem: "sefaz", nuvemDocId: d.id, criado: antes ? antes.criado || Date.now() : Date.now(), atualizado: Date.now() }, { merge: true });
            if (!antes) novas++;
            completas++;
          }
        }
      }
      nsu = Math.max(nsu, Number(d.nsu) || 0);
    }
    await emRef(fid).set({ nsu, buscado: Date.now() }, { merge: true });
    if (ds.length < 50) break;
  }
  await emRef(fid).set({ buscado: Date.now() }, { merge: true });
  return { novas, completas, canceladas, nsu };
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
  const r = await api("POST", "/distribuicao/nfe/manifestacoes", { cpf_cnpj: so(em.cpfCnpj), ambiente: em.ambiente || "homologacao", chave_acesso: n.chave, tipo_evento: ev, ...(j ? { justificativa: j.slice(0, 255) } : {}) });
  const ok = r.status === "registrado" || r.status === "pendente";
  await ref.set({ manifestacao: { tipo, status: r.status || "", em: Date.now(), motivo: [r.codigo_status, r.motivo_status].filter(Boolean).join(" - ") } }, { merge: true });
  if (!ok) throw new HttpsError("failed-precondition", "A SEFAZ não aceitou: " + ([r.codigo_status, r.motivo_status].filter(Boolean).join(" - ") || r.status));
  return { ok, status: r.status };
});

