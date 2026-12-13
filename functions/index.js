// Lê a foto de um romaneio ou de uma nota fiscal com o Claude e devolve os dados para o app conferir.
// A chave da API fica no Secret Manager (firebase functions:secrets:set ANTHROPIC_API_KEY), nunca no app.
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import Anthropic from "@anthropic-ai/sdk";

initializeApp();
const ANTHROPIC_API_KEY = defineSecret("ANTHROPIC_API_KEY");
const MODELO = process.env.MODELO_ROMANEIO || "claude-opus-5-5";
const TIPOS = ["image/jpeg", "image/png", "image/webp", "image/gif"];

const PROMPT_ROMANEIO = `Esta é a foto de um romaneio de carga de grãos (ticket de pesagem de armazém/cerealista no Brasil). Leia os dados e responda SOMENTE com um objeto JSON com estas chaves (use null quando não aparecer; números sem separador de milhar, ponto como decimal; pesos em kg; percentuais como número):
{"numero":string|null,"data":"AAAA-MM-DD"|null,"placa":string|null,"motorista":string|null,"destino":string|null (nome do armazém/empresa),"produto":string|null,"bruto":number|null,"tara":number|null,"umidade":number|null,"impureza":number|null,"avariados":number|null,"descontoKg":number|null (soma de todos os descontos em kg, se o romaneio mostrar),"liquido":number|null (peso líquido final, já com descontos, em kg),"obs":string|null (qualquer dado relevante que não coube acima, ex. talhão ou fazenda escrito no romaneio)}
Se a imagem não for um romaneio, responda {} .
Exemplo: {"numero":"12345","data":"2027-02-14","placa":"QBA1C23","motorista":null,"destino":"Armazém X","produto":"Soja","bruto":48200,"tara":15300,"umidade":15.2,"impureza":1.1,"avariados":null,"descontoKg":620,"liquido":32280,"obs":null}`;

const PROMPT_NOTA = `Esta é a foto de uma nota fiscal ou comprovante de compra de uma fazenda no Brasil (DANFE de NF-e, NFC-e, cupom fiscal, nota de serviço ou recibo). Leia e responda SOMENTE com um objeto JSON com estas chaves (null quando não aparecer; números sem separador de milhar, ponto como decimal; valores em reais):
{"fornecedor":string|null (nome de quem vendeu/emitiu),"cnpj":string|null (CNPJ ou CPF do emitente),"numero":string|null (número da nota),"data":"AAAA-MM-DD"|null (data de emissão),"total":number|null (valor total da nota),"itens":string|null (resumo curto do que foi comprado, até 80 caracteres),"categoria":uma destas: "Sementes", "Fertilizantes", "Defensivos", "Combustível", "Máquinas e serviços", "Mão de obra", "Arrendamento", "Frete e armazenagem", "Administrativo", "Outros" ou null,"parcelas":[{"vencimento":"AAAA-MM-DD","valor":number}] (duplicatas/fatura/boletos; lista vazia se for à vista)}
Se a imagem não for uma nota ou comprovante, responda {} .
Exemplo: {"fornecedor":"Agropecuária Exemplo Ltda","cnpj":"12.345.678/0001-90","numero":"004512","data":"2026-11-03","total":18450.5,"itens":"Óleo lubrificante 15W40, filtros","categoria":"Máquinas e serviços","parcelas":[{"vencimento":"2026-12-03","valor":9225.25},{"vencimento":"2027-01-03","valor":9225.25}]}`;

// Quem pode usar: administrador, quem tem a aba, ou o suporte do AgroSafra enquanto o prazo liberado pelo dono valer
// (suporte com prazo vencido fica sem acesso, igual às regras do Firestore).
export const temAba = (d, aba) => !!d && (d.papel === "suporte" ? Number(d.ate) > Date.now()
  : d.papel === "admin" || (Array.isArray(d.abas) && d.abas.includes(aba)));

// ---------- Limite de uso da IA e assinatura ----------
// A cota é por DONO da conta (somando todas as fazendas dele), por mês: criar várias fazendas não aumenta o limite.
// Perguntas da IA Agro e leituras de foto (romaneio/nota) têm cotas separadas.
// Para mudar a cota de um cliente, grave planos/{uid do dono} { iaCota, leituraCota } pelo console (o app não consegue).
const COTAS = { ia: Number(process.env.IA_COTA || 30), leitura: Number(process.env.LEITURA_COTA || 80) };
const NOME_COTA = { ia: "iaCota", leitura: "leituraCota" };
const mesAtual = () => new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 7);

// Confere quem pede: membro com a aba, fazenda existente e assinatura do dono em dia (vencida = sem IA).
// Devolve o dono e a cota do mês. Mesma regra do Firestore: sem documento de assinatura = conta antiga, liberada.
async function acessoIA(db, uid, fid, aba) {
  const [m, f] = await Promise.all([db.doc(`fazendas/${fid}/membros/${uid}`).get(), db.doc(`fazendas/${fid}`).get()]);
  if (!temAba(m.exists ? m.data() : null, aba) || !f.exists) throw new HttpsError("permission-denied", "Sem acesso a esta aba.");
  const dono = f.get("dono");
  if (!dono) throw new HttpsError("permission-denied", "Fazenda sem dono.");
  const a = await db.doc(`assinaturas/${dono}`).get();
  if (a.exists && !(Number(a.get("ate")) > Date.now())) {
    throw new HttpsError("permission-denied", "O acesso desta conta está vencido. Renove a assinatura em Fazenda > Assinatura para voltar a usar a IA.");
  }
  return dono;
}

async function cotaDe(db, dono, tipo) {
  const p = await db.doc(`planos/${dono}`).get();
  const c = p.exists ? Number(p.get(NOME_COTA[tipo])) : NaN;
  return Number.isFinite(c) ? c : COTAS[tipo];
}

const usoRef = (db, dono) => db.doc(`usoIA/${dono}_${mesAtual()}`);

// Reserva 1 uso antes de chamar a IA (em transação, para duas chamadas ao mesmo tempo não passarem do limite).
async function reservar(db, dono, tipo) {
  const cota = await cotaDe(db, dono, tipo);
  const ref = usoRef(db, dono);
  const usadas = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const n = s.exists ? Number(s.get(tipo) || 0) : 0;
    if (n >= cota) return -1;
    tx.set(ref, { [tipo]: n + 1, dono, mes: mesAtual(), atualizado: Date.now() }, { merge: true });
    return n + 1;
  });
  if (usadas < 0) {
    throw new HttpsError("resource-exhausted", tipo === "ia"
      ? `A cota de ${cota} perguntas da IA deste mês acabou. Ela volta no dia 1º.`
      : `A cota de ${cota} leituras por IA deste mês acabou. Preencha à mão; ela volta no dia 1º.`);
  }
  return { usadas, cota };
}

// Se a IA falhou, devolve o uso reservado (a pessoa não perde a pergunta).
async function devolver(db, dono, tipo) {
  try { await usoRef(db, dono).set({ [tipo]: FieldValue.increment(-1) }, { merge: true }); } catch (e) { console.warn("devolver uso", e.message); }
}

// Cada tipo de documento: texto para o Claude e aba que a pessoa precisa ter.
const DOCS = {
  romaneio: { prompt: PROMPT_ROMANEIO, aba: "romaneios" },
  nota: { prompt: PROMPT_NOTA, aba: "custos" },
};

export const lerDocumento = onCall(
  { region: "southamerica-east1", secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 120, memory: "512MiB", maxInstances: 5 },
  async (req) => {
    if (!req.auth || !req.auth.token.email_verified) throw new HttpsError("unauthenticated", "Entre com sua conta.");
    const { fid, imagem, tipo, doc = "romaneio" } = req.data || {};
    const D = DOCS[doc];
    if (!D) throw new HttpsError("invalid-argument", "Tipo de documento desconhecido.");
    if (typeof fid !== "string" || !fid || typeof imagem !== "string") throw new HttpsError("invalid-argument", "Faltou a foto.");
    if (imagem.length > 7_000_000) throw new HttpsError("invalid-argument", "Foto grande demais.");
    const mediaType = TIPOS.includes(tipo) ? tipo : "image/jpeg";

    // Só quem é da fazenda e tem a aba do documento (ou é administrador) pode usar.
    const db = getFirestore();
    const dono = await acessoIA(db, req.auth.uid, fid, D.aba);
    await reservar(db, dono, "leitura");

    const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY.value() });
    let response;
    try {
      response = await client.messages.create({
        model: MODELO,
        max_tokens: 16000,
        // Copiar números de uma foto não precisa de raciocínio longo: esforço baixo gasta bem menos tokens de saída
        // (é o que mais pesa no custo) e mantém a leitura. A IA Agro continua no esforço padrão (diagnósticos).
        output_config: { effort: "low" },
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: mediaType, data: imagem } },
            { type: "text", text: D.prompt },
          ],
        }],
      });
    } catch (error) {
      await devolver(db, dono, "leitura");
      if (error instanceof Anthropic.RateLimitError) throw new HttpsError("resource-exhausted", "Muitas leituras seguidas.");
      if (error instanceof Anthropic.AuthenticationError) { console.error("Chave da API Anthropic inválida"); throw new HttpsError("failed-precondition", "Leitura por IA mal configurada."); }
      if (error instanceof Anthropic.APIError) { console.error(`API ${error.status}: ${error.message}`); throw new HttpsError("unavailable", "A leitura por IA falhou. Tente de novo."); }
      throw error;
    }
    if (response.stop_reason === "refusal") return {};
    let text = "";
    for (const block of response.content) if (block.type === "text") text += block.text;
    const a = text.indexOf("{"), b = text.lastIndexOf("}");
    if (a < 0 || b < a) return {};
    try {
      const j = JSON.parse(text.slice(a, b + 1));
      return j && typeof j === "object" && !Array.isArray(j) ? j : {};
    } catch {
      return {};
    }
  }
);

// ---------- IA Agro: assistente agronômico (fotos de doenças/pragas, laudo de solo, dúvidas de campo) ----------
// Cota mensal por dono da conta (veja acessoIA e reservar lá em cima).
const MODELO_IA = process.env.MODELO_IA || "claude-opus-5-5";
const PROMPT_IA = `Você é o assistente agronômico do AgroSafra, um app de gestão de fazendas no Brasil. Fale português do Brasil, de forma direta e prática, como um agrônomo experiente conversando com o produtor.

Assuntos que você atende: tudo do agro (lavouras de grãos, fibras, café, cana, hortifrúti, pastagens e pecuária a pasto, doenças, pragas, plantas daninhas, nutrição e fertilidade do solo, análise de solo e foliar, calagem e gessagem, adubação, cultivares, plantio, colheita, armazenagem, clima e janela de aplicação, tecnologia de aplicação, máquinas agrícolas, custos e gestão da fazenda, mercado de grãos, legislação rural básica).
Se a pergunta não tiver relação com o agro, diga em uma frase que você só responde assuntos do agro e sugira como reformular. Não escreva código, textos de outros assuntos nem conteúdo fora do agro.

Ao analisar FOTOS de plantas, folhas, frutos, insetos ou lavoura:
- Diga o diagnóstico mais provável e até 2 alternativas, com o grau de certeza (alto, médio, baixo) e o que na foto leva a isso.
- Diga o que olhar no campo para confirmar (sintomas, partes da planta, distribuição na lavoura, nível de infestação ou nível de dano econômico).
- Indique o manejo: cultural, biológico e químico. No químico, cite grupos químicos ou ingredientes ativos, nunca marcas comerciais, e lembre que o produto precisa ter registro no MAPA para a cultura e o alvo (consulta no AGROFIT) e receituário agronômico.
- Se a foto não der para avaliar (desfocada, longe, escura), peça outra foto e diga como tirar.

Ao interpretar ANÁLISE DE SOLO (foto ou PDF do laudo):
- Liste os resultados principais (pH, MO, P, K, Ca, Mg, Al, H+Al, CTC, V%, m%, S e micronutrientes quando houver), com a unidade, e classifique cada um (muito baixo a muito alto) para a região e o extrator informados; se a região não estiver clara, use a referência do Cerrado (Embrapa) e diga isso.
- Calcule a necessidade de calcário pelo método de saturação por bases (mostre a conta, V2 conforme a cultura e PRNT considerado) e diga se cabe gessagem.
- Sugira adubação de correção e de manutenção para a cultura informada (P2O5, K2O, N quando couber, micronutrientes), em kg/ha.
- Se algum valor estiver ilegível, diga qual e não invente números.

Use os dados da fazenda enviados (cultura, cultivar, área, região) quando ajudarem. Seja objetivo: títulos curtos, listas e números. Não ultrapasse o necessário.
Termine respostas de diagnóstico ou recomendação com uma linha lembrando que a orientação não substitui a visita e a receita de um engenheiro agrônomo.`;

export const usoIA = onCall({ region: "southamerica-east1", maxInstances: 5 }, async (req) => {
  if (!req.auth || !req.auth.token.email_verified) throw new HttpsError("unauthenticated", "Entre com sua conta.");
  const fid = req.data && req.data.fid;
  if (typeof fid !== "string" || !fid) throw new HttpsError("invalid-argument", "Fazenda?");
  const db = getFirestore();
  const dono = await acessoIA(db, req.auth.uid, fid, "ia");
  const u = await usoRef(db, dono).get();
  return { usadas: u.exists ? Number(u.get("ia") || 0) : 0, cota: await cotaDe(db, dono, "ia"), mes: mesAtual() };
});

export const perguntarIA = onCall(
  { region: "southamerica-east1", secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 300, memory: "512MiB", maxInstances: 5 },
  async (req) => {
    if (!req.auth || !req.auth.token.email_verified) throw new HttpsError("unauthenticated", "Entre com sua conta.");
    const { fid, pergunta = "", anexos = [], historico = [], contexto = "" } = req.data || {};
    if (typeof fid !== "string" || !fid) throw new HttpsError("invalid-argument", "Fazenda?");
    if (typeof pergunta !== "string" || pergunta.length > 4000) throw new HttpsError("invalid-argument", "Pergunta longa demais.");
    if (!Array.isArray(anexos) || anexos.length > 4) throw new HttpsError("invalid-argument", "Mande até 4 arquivos por vez.");
    if (!pergunta.trim() && !anexos.length) throw new HttpsError("invalid-argument", "Escreva a pergunta ou mande uma foto.");
    let total = 0;
    const blocos = [];
    for (const a of anexos) {
      if (!a || typeof a.dados !== "string") throw new HttpsError("invalid-argument", "Arquivo inválido.");
      total += a.dados.length;
      if (a.tipo === "application/pdf") blocos.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: a.dados } });
      else blocos.push({ type: "image", source: { type: "base64", media_type: TIPOS.includes(a.tipo) ? a.tipo : "image/jpeg", data: a.dados } });
    }
    if (total > 9_000_000) throw new HttpsError("invalid-argument", "Arquivos grandes demais. Mande menos fotos ou um PDF menor.");

    const db = getFirestore();
    const dono = await acessoIA(db, req.auth.uid, fid, "ia");
    const { usadas, cota } = await reservar(db, dono, "ia");

    // Conversa anterior (só texto, últimas trocas) para a IA entender a continuação.
    const msgs = [];
    for (const h of (Array.isArray(historico) ? historico : []).slice(-8)) {
      const role = h && h.role === "assistant" ? "assistant" : "user";
      const t = String((h && h.texto) || "").slice(0, 6000);
      if (!t) continue;
      if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += "\n\n" + t;
      else msgs.push({ role, content: t });
    }
    while (msgs.length && msgs[0].role !== "user") msgs.shift();
    if (msgs.length && msgs[msgs.length - 1].role === "user") msgs.pop();
    const ctx = String(contexto || "").slice(0, 4000);
    const texto = (ctx ? `Dados da fazenda (do app):\n${ctx}\n\n` : "") + (pergunta.trim() || "Analise o que mandei.");
    msgs.push({ role: "user", content: [...blocos, { type: "text", text: texto }] });

    const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY.value() });
    let resp;
    try {
      resp = await client.messages.stream({
        model: MODELO_IA,
        max_tokens: 16000,
        thinking: { type: "adaptive" },
        system: PROMPT_IA,
        messages: msgs,
      }).finalMessage();
    } catch (error) {
      await devolver(db, dono, "ia");
      if (error instanceof Anthropic.RateLimitError) throw new HttpsError("resource-exhausted", "Muitas perguntas seguidas. Tente em um minuto.");
      if (error instanceof Anthropic.AuthenticationError) { console.error("Chave da API Anthropic inválida"); throw new HttpsError("failed-precondition", "IA mal configurada."); }
      if (error instanceof Anthropic.APIError) { console.error(`API ${error.status}: ${error.message}`); throw new HttpsError("unavailable", "A IA falhou. Tente de novo."); }
      throw error;
    }
    let resposta = "";
    for (const b of resp.content) if (b.type === "text") resposta += b.text;
    if (resp.stop_reason === "refusal" || !resposta.trim()) resposta = "Não consegui responder a isso. Reformule a pergunta sobre a sua lavoura ou mande outra foto.";
    return { resposta, usadas, cota };
  }
);

// A cobrança (Asaas) fica no codebase separado functions-cobranca, para publicar sem a chave da Anthropic.
