// Assistente do AgroSafraPro por mensagem (Telegram; WhatsApp preparado em wa.js): responde perguntas sobre a fazenda com os dados do app e prepara notas fiscais.
// A IA (Claude) só lê dados e PREPARA a nota; quem manda para a SEFAZ é o código, e só depois de a pessoa responder
// "SIM" ao resumo (ver confirmar()). A emissão em si é feita pela função fiscal-pedidoWhatsapp (codebase fiscal).
//
// Coleções (sem regra no firestore.rules: o app não lê nem grava, só as funções):
//   chatContas/{de}            { uid, email, nome, fid, desde }          conversa ligada a uma conta (de = "tg:<chat id>" ou "wa:<fone>")
//   chatCodigos/{codigo}   { uid, email, nome, fid, ate }            código de 6 dígitos para ligar o número (10 min)
//   chatTentativas/{de}  { n, desde }                               códigos errados nas últimas 24 h
//   chatConversas/{de}   { hist:[{r,t,em}], pendente:{pedido,resumo,fid,ate}, atualizado }
//   chatUso/{dono}_{AAAA-MM} { n }                                    mensagens no mês (limite por dono)
//   chatEntrada/{msgId}    mensagem recebida (o id evita responder duas vezes quando a Meta reenvia)
//   chatSaida/{id}         { para, texto, arquivo? }                  mensagem a enviar (usada pela função fiscal)
//   fiscalPedidos/{id}         { fid, uid, email, pedido, de, ... }     nota confirmada, para a função fiscal emitir
import Anthropic from "@anthropic-ai/sdk";
import { FieldValue } from "firebase-admin/firestore";
import * as R from "./relatorios.js";
import { prepararPedido, clientes, acharCliente } from "./nota.js";

export const MODELO = "claude-opus-5-5";
export const COTA_PADRAO = 300; // mensagens por mês por dono de fazenda (planos/{dono}.waCota muda)
const HIST_MAX = 16, HIST_HORAS = 6, PENDENTE_MIN = 15, VOLTAS_MAX = 8;
const COLTAB = { talhoes: "mapa", safras: "safras", manejos: "manejo", custos: "custos", diesel: "diesel", chuvas: "chuva", romaneios: "romaneios", receitas: "financeiro", contas: "financeiro", insumos: "estoque", estoque: "estoque", contratos: "contratos", notas: "notas" };
const EXTRA = { manejos: ["aplicacoes"], custos: ["financeiro"], estoque: ["aplicacoes"], insumos: ["aplicacoes"] };

// Só "sim" claro, a mensagem inteira (ex.: "sim, mas muda o preço" NÃO emite: vai para a IA corrigir)
export const SIM = /^\s*(sim|s|ss|sim sim|confirmo|confirma|confirmado|pode emitir|emite|emitir)\s*[.!👍✅]*\s*$/iu;
export const NAO = /^\s*(n[aã]o|nao|n|cancela|cancelar|desiste|para)\b/i;
export const CODIGO = /^\s*(?:\/start[\s_]*(?:agro)?|agro)[\s\-:_]*(\d{6})\s*$/i;

const hojeMT = (ms) => new Date(ms - 4 * 3600000).toISOString().slice(0, 10); // horário de MT (UTC-4)
const mesDe = (ms) => hojeMT(ms).slice(0, 7);

// ---------------- system prompt (fixo, para o cache) ----------------
const SISTEMA = `Você é o assistente do AgroSafraPro, app de gestão agrícola, conversando por mensagem (Telegram) com alguém de uma fazenda (dono, administrador ou funcionário). Você responde em português do Brasil, como um colega que conhece a fazenda: direto, cordial, sem enrolação.

O que você faz:
- Responde perguntas e monta relatórios com os dados do app, usando as ferramentas. Nunca invente números: se a ferramenta não trouxe, diga que não tem esse dado no app.
- Prepara notas fiscais de venda de grãos com a ferramenta preparar_nota. Você NÃO emite a nota: depois de preparar, mostre o resumo que a ferramenta devolveu, exatamente como veio, e diga para a pessoa responder *SIM* para enviar à SEFAZ ou corrigir o que estiver errado. Nunca diga que a nota foi emitida ou enviada.
- Para nota de cliente que nunca recebeu nota pelo app, ou para cancelar nota, oriente a fazer pelo app (aba Notas fiscais).

Como responder no chat:
- Curto: o essencial em poucas linhas. Relatório: no máximo uns 15 itens; ofereça detalhar.
- Formatação: *negrito* com um asterisco, _itálico_ com sublinhado, listas com "• ". Nada de tabelas, títulos com #, crases, colchetes nem **dois asteriscos**.
- Números no padrão brasileiro: R$ 1.234,56; 1.234 sc; 52,3 sc/ha; datas dd/mm/aaaa.
- Se faltar algo para preparar a nota (cliente, quantidade em kg, preço por saca), pergunte só o que falta. Toneladas viram kg (1 t = 1.000 kg). Sacas viram kg (1 sc = 60 kg).
- Se a pergunta não for sobre a fazenda ou o app, responda em uma linha que você só ajuda com a fazenda e o AgroSafraPro.
- Se uma ferramenta disser que a pessoa não tem acesso a uma parte do app, explique isso com educação.

As ferramentas já trazem as contas feitas pelo app (custo por hectare, produtividade, saldos). Use esses valores em vez de recalcular.`;

const TOOLS = [
  { name: "resumo_safras", description: "Lista as safras da fazenda com área, produção, produtividade e (se a pessoa tem acesso a valores) custo, custo/ha, receita estimada, resultado e ponto de equilíbrio. Use para visão geral e comparação de safras.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "custos_safra", description: "Custos de uma safra agrupados por categoria, por talhão ou por mês, com total e custo por hectare.", input_schema: { type: "object", properties: { safra: { type: "string", description: "Nome ou parte do nome da safra. Vazio = a safra mais recente." }, agrupar: { type: "string", enum: ["categoria", "talhao", "mes"] } }, required: ["agrupar"], additionalProperties: false } },
  { name: "financeiro", description: "Saldo das contas bancárias, contas a pagar e a receber vencidas e as que vencem nos próximos dias.", input_schema: { type: "object", properties: { dias: { type: "integer", description: "Quantos dias à frente olhar (padrão 30)." } }, additionalProperties: false } },
  { name: "estoque", description: "Saldo de cada insumo no estoque (defensivos, fertilizantes, sementes...), o previsto em operações planejadas e o que está abaixo do mínimo.", input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "comercializacao", description: "Contratos de venda de grãos: sacas vendidas, entregues, a entregar e preço médio por grão.", input_schema: { type: "object", properties: { safra: { type: "string", description: "Nome da safra para filtrar; vazio = todas." } }, additionalProperties: false } },
  { name: "colheita_romaneios", description: "Romaneios de colheita (cargas): sacas por talhão, produtividade, destino e últimas cargas.", input_schema: { type: "object", properties: { safra: { type: "string", description: "Nome da safra; vazio = a mais recente." } }, additionalProperties: false } },
  { name: "chuvas", description: "Chuva registrada (mm) num período, total e por mês.", input_schema: { type: "object", properties: { desde: { type: "string", description: "AAAA-MM-DD" }, ate: { type: "string", description: "AAAA-MM-DD" } }, required: ["desde", "ate"], additionalProperties: false } },
  { name: "operacoes", description: "Operações de manejo e aplicações (plantio, pulverização, adubação, colheita...) a partir de uma data.", input_schema: { type: "object", properties: { desde: { type: "string", description: "AAAA-MM-DD" }, tipo: { type: "string", description: "Filtro opcional pelo tipo, ex.: Pulverização." } }, required: ["desde"], additionalProperties: false } },
  { name: "notas_fiscais", description: "Notas fiscais emitidas e recebidas a partir de uma data, com situação (autorizada, rejeitada, cancelada...).", input_schema: { type: "object", properties: { desde: { type: "string", description: "AAAA-MM-DD" }, tipo: { type: "string", enum: ["todas", "emitidas", "recebidas"] } }, required: ["desde"], additionalProperties: false } },
  { name: "clientes_nota", description: "Clientes (compradores) que já receberam nota emitida pelo app e por isso podem receber nota por aqui. Use para achar o cliente certo.", input_schema: { type: "object", properties: { busca: { type: "string", description: "Parte do nome ou do CNPJ/CPF; vazio = todos." } }, additionalProperties: false } },
  { name: "preparar_nota", description: "Prepara (não emite) uma NF-e de venda de grãos para um cliente que já recebeu nota pelo app, repetindo endereço, impostos e frete da última nota dele. Devolve o resumo para a pessoa confirmar com SIM.", input_schema: { type: "object", properties: {
    cliente: { type: "string", description: "Nome ou CNPJ/CPF do comprador." }, grao: { type: "string", description: "Soja, Milho, Algodão, Feijão, Gergelim, Sorgo ou Trigo. Vazio = o da última nota." },
    kg: { type: "number", description: "Peso líquido em kg." }, preco_saca: { type: "number", description: "Preço por saca de 60 kg em reais. 0 = usar o preço do contrato." },
    vencimento: { type: "string", description: "AAAA-MM-DD ou vazio." }, contrato: { type: "string", description: "Número do contrato, se a pessoa disse." },
    placa: { type: "string", description: "Placa do caminhão, se a pessoa disse." }, observacao: { type: "string", description: "Informações complementares, só se a pessoa pediu." } },
    required: ["cliente", "kg"], additionalProperties: false } },
  { name: "trocar_fazenda", description: "Lista as fazendas da pessoa e, se informado o nome, passa a responder sobre aquela fazenda.", input_schema: { type: "object", properties: { fazenda: { type: "string", description: "Nome da fazenda; vazio = só listar." } }, additionalProperties: false } },
];

// ---------------- acesso ----------------
export function liberado(email, lista) {
  const e = String(email || "").toLowerCase();
  return lista.includes("*") || lista.includes(e);
}

async function contexto(db, num, agora) {
  const [m, f] = await Promise.all([db.doc(`fazendas/${num.fid}/membros/${num.uid}`).get(), db.doc(`fazendas/${num.fid}`).get()]);
  if (!m.exists || !f.exists) return { erro: "Você não participa mais da fazenda que estava ligada a esta conversa. Abra o app e ligue de novo na aba Fazenda > Assistente no Telegram." };
  const r = m.data();
  if (r.papel === "suporte" && !(r.ate > agora)) return { erro: "O seu acesso de suporte a esta fazenda venceu." };
  const fz = f.data();
  const a = await db.doc(`assinaturas/${fz.dono}`).get();
  const vencida = a.exists && !(a.data().ate > agora);
  const admin = r.papel === "admin" || r.papel === "suporte";
  const abas = r.abas || [];
  return { fid: num.fid, fazenda: { id: num.fid, ...fz }, papel: r.papel, admin, abas, vencida, dono: fz.dono, podeNota: r.papel === "admin" || (r.papel === "suporte" && r.edita === true) || abas.includes("notas"),
    dinheiro: admin || abas.includes("custos") || abas.includes("financeiro") };
}
const pode = (ctx, col) => ctx.admin || ctx.abas.includes(COLTAB[col]) || (EXTRA[col] || []).some((t) => ctx.abas.includes(t));

// Lê as coleções da fazenda que a pessoa pode ver (as outras voltam vazias)
function leitor(db, ctx) {
  const cache = {};
  return async (cols) => {
    const D = {};
    await Promise.all(cols.map(async (c) => {
      if (!pode(ctx, c)) { D[c] = []; return; }
      if (!cache[c]) cache[c] = db.collection(`fazendas/${ctx.fid}/${c}`).get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() })));
      D[c] = await cache[c];
    }));
    return D;
  };
}

// ---------------- ferramentas ----------------
async function ferramenta(nome, a, x) {
  const { ctx, ler, hoje, db, de } = x;
  a = a || {};
  const sem = (aba) => ({ erro: `O acesso desta conta não inclui a aba ${aba}.` });
  switch (nome) {
    case "resumo_safras": {
      if (!pode(ctx, "safras")) return sem("Safras");
      const D = await ler(["talhoes", "safras", "manejos", "custos", "diesel", "romaneios"]);
      return { safras: R.rSafras(R.criar(D), ctx.dinheiro), valores_visiveis: ctx.dinheiro };
    }
    case "custos_safra": {
      if (!ctx.dinheiro) return sem("Custos");
      const D = await ler(["talhoes", "safras", "manejos", "custos", "diesel"]);
      const s = R.acharSafra(D, a.safra);
      if (!s) return { erro: `Safra "${a.safra || ""}" não encontrada.`, safras: D.safras.map((x) => x.nome) };
      return R.rCustos(R.criar(D), s, a.agrupar);
    }
    case "financeiro": {
      if (!pode(ctx, "receitas")) return sem("Financeiro");
      const D = await ler(["receitas", "custos", "estoque", "insumos", "diesel", "contas"]);
      return R.rFinanceiro(R.criar(D), hoje, Math.min(Math.max(Number(a.dias) || 30, 1), 365));
    }
    case "estoque": {
      if (!pode(ctx, "insumos")) return sem("Estoque");
      const D = await ler(["insumos", "estoque", "manejos", "talhoes"]);
      return { produtos: R.rEstoque(R.criar(D), ctx.dinheiro) };
    }
    case "comercializacao": {
      if (!pode(ctx, "contratos")) return sem("Comercialização");
      const D = await ler(["contratos", "safras"]);
      const s = a.safra ? R.acharSafra(D, a.safra) : null;
      if (a.safra && !s) return { erro: `Safra "${a.safra}" não encontrada.`, safras: D.safras.map((x) => x.nome) };
      return R.rContratos(R.criar(D), s && s.id, ctx.dinheiro);
    }
    case "colheita_romaneios": {
      if (!pode(ctx, "romaneios")) return sem("Romaneios");
      const D = await ler(["romaneios", "talhoes", "safras"]);
      const s = R.acharSafra(D, a.safra);
      return R.rRomaneios(R.criar(D), s);
    }
    case "chuvas": {
      if (!pode(ctx, "chuvas")) return sem("Chuva");
      const D = await ler(["chuvas"]);
      return R.rChuvas(R.criar(D), String(a.desde || R.addDias(hoje, -30)), String(a.ate || hoje));
    }
    case "operacoes": {
      if (!pode(ctx, "manejos")) return sem("Manejo/Aplicações");
      const D = await ler(["manejos", "talhoes", "safras"]);
      return { operacoes: R.rOperacoes(R.criar(D), String(a.desde || R.addDias(hoje, -30)), a.tipo) };
    }
    case "notas_fiscais": {
      if (!pode(ctx, "notas")) return sem("Notas fiscais");
      const D = await ler(["notas"]);
      return R.rNotas(R.criar(D), String(a.desde || R.addDias(hoje, -30)), a.tipo);
    }
    case "clientes_nota": {
      if (!pode(ctx, "notas")) return sem("Notas fiscais");
      const D = await ler(["notas"]);
      const l = clientes(D.notas);
      const achados = a.busca ? acharCliente(l, a.busca) : l;
      return { clientes: achados.slice(0, 20).map((c) => ({ nome: c.nome, doc: c.doc, cidade: c.cidade, uf: c.uf, ultima_nota: c.ultima, grao: c.grao, ultimo_preco_sc: c.precoSaca })) };
    }
    case "preparar_nota": {
      if (!ctx.podeNota) return sem("Notas fiscais");
      if (ctx.vencida) return { erro: "A assinatura da fazenda venceu: o app está em modo somente leitura e não dá para emitir notas." };
      const [em, ch] = await Promise.all([db.doc(`fazendas/${ctx.fid}/fiscal/emitente`).get(), db.doc(`fiscalChaves/${ctx.fid}`).get()]);
      if (!em.exists || !em.data().cpfCnpj || !ch.exists || !ch.data().chave) return { erro: "A emissão de notas ainda não está ligada nesta fazenda (falta cadastrar o emissor e o certificado no app, em Fazenda > Emissor das notas fiscais)." };
      const D = await ler(["notas", "contratos"]);
      let p;
      try { p = prepararPedido(D, a, hoje); } catch (e) { return { erro: e.message }; }
      await db.doc(`chatConversas/${de}`).set({ pendente: { pedido: p.pedido, resumo: p.resumo, fid: ctx.fid, valor: p.valor, cliente: p.cliente, ate: x.agora + PENDENTE_MIN * 60000 } }, { merge: true });
      x.preparou = true;
      return { ok: true, resumo: p.resumo, instrucao: `Mostre o resumo e peça para responder SIM em até ${PENDENTE_MIN} minutos para enviar à SEFAZ, ou dizer o que corrigir.` };
    }
    case "trocar_fazenda": {
      const ms = await db.collectionGroup("membros").where("uid", "==", x.num.uid).get();
      const fz = (await Promise.all(ms.docs.map(async (d) => { const fid = d.ref.parent.parent.id; const f = await db.doc(`fazendas/${fid}`).get(); return f.exists ? { fid, nome: f.data().nome || fid, papel: d.data().papel, ate: d.data().ate } : null; })))
        .filter((f) => f && (f.papel !== "suporte" || f.ate > x.agora));
      if (!a.fazenda) return { atual: ctx.fazenda.nome, fazendas: fz.map((f) => f.nome) };
      const q = R.semAcento(a.fazenda);
      const alvo = fz.find((f) => R.semAcento(f.nome) === q) || fz.find((f) => R.semAcento(f.nome).includes(q));
      if (!alvo) return { erro: `Fazenda "${a.fazenda}" não encontrada.`, fazendas: fz.map((f) => f.nome) };
      await db.doc(`chatContas/${de}`).set({ fid: alvo.fid }, { merge: true });
      await db.doc(`chatConversas/${de}`).set({ hist: [], pendente: null }, { merge: true });
      x.trocou = alvo.nome;
      return { ok: true, agora: alvo.nome, aviso: "A conversa recomeça falando desta fazenda." };
    }
    default: return { erro: "Ferramenta desconhecida." };
  }
}

// ---------------- conversa com a IA ----------------
async function conversar({ anthropic, hist, texto, x }) {
  const ctx = x.ctx;
  const cab = `[Fazenda: ${ctx.fazenda.nome || ""}${ctx.fazenda.municipio ? " (" + ctx.fazenda.municipio + ")" : ""}. Quem escreve: ${x.num.nome || x.num.email} (${ctx.papel === "admin" ? "administrador" : ctx.papel === "suporte" ? "suporte" : "funcionário, abas: " + ctx.abas.join(", ")}). Hoje: ${x.hoje.split("-").reverse().join("/")}.${ctx.dinheiro ? "" : " Esta pessoa NÃO vê valores em R$."}${ctx.vencida ? " A assinatura da fazenda está vencida (somente leitura)." : ""}${x.pendente ? " Há uma nota preparada esperando SIM: " + x.pendente.cliente + ", R$ " + x.pendente.valor + "." : ""}]`;
  const messages = [];
  for (const h of hist) {
    const role = h.r === "a" ? "assistant" : "user";
    if (messages.length && messages[messages.length - 1].role === role) messages[messages.length - 1].content += "\n" + h.t;
    else if (messages.length || role === "user") messages.push({ role, content: h.t });
  }
  const atual = `${cab}\n${texto}`;
  if (messages.length && messages[messages.length - 1].role === "user") messages[messages.length - 1].content += "\n" + atual;
  else messages.push({ role: "user", content: atual });

  let resp;
  for (let volta = 0; volta < VOLTAS_MAX; volta++) {
    resp = await anthropic.beta.messages.create({
      model: MODELO, max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      // Consultas e relatórios curtos: esforço baixo gasta menos e responde mais rápido
      output_config: { effort: "low" },
      cache_control: { type: "ephemeral" },
      system: SISTEMA, tools: TOOLS, messages,
    });
    if (resp.stop_reason === "refusal") return "Não consigo ajudar com isso por aqui.";
    if (resp.stop_reason !== "tool_use") break;
    messages.push({ role: "assistant", content: resp.content });
    const usos = resp.content.filter((b) => b.type === "tool_use");
    const resultados = await Promise.all(usos.map(async (u) => {
      try { const r = await ferramenta(u.name, u.input, x); return { type: "tool_result", tool_use_id: u.id, content: JSON.stringify(r), ...(r && r.erro ? { is_error: true } : {}) }; }
      catch (e) { console.error("ferramenta", u.name, e); return { type: "tool_result", tool_use_id: u.id, content: "Erro ao ler os dados: " + e.message, is_error: true }; }
    }));
    messages.push({ role: "user", content: resultados });
  }
  const txt = (resp.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
  return txt || "Não consegui montar a resposta agora. Tente perguntar de outro jeito.";
}

const AJUDA = "Pode perguntar, por exemplo:\n• Quanto já gastei na soja?\n• O que vence de contas esta semana?\n• Quanto choveu em dezembro?\n• Emite nota pra Cargill de 37.000 kg de soja a 118 a saca\n\nA nota só vai para a SEFAZ depois que você confere o resumo e responde *SIM*.";

// ---------------- ligar a conversa (código de 6 dígitos: /start 123456 no Telegram, AGRO 123456 no WhatsApp) ----------------
async function ligarNumero(db, de, codigo, agora) {
  // Contra chute de código: no máximo 5 erros por número a cada 24 horas
  const tref = db.doc(`chatTentativas/${de}`);
  const tt = await tref.get();
  const tent = tt.exists && agora - (tt.data().desde || 0) < 86400000 ? tt.data() : { n: 0, desde: agora };
  if (tent.n >= 5) return "Muitos códigos errados. Tente de novo amanhã ou fale com o suporte do AgroSafraPro.";
  const ref = db.doc(`chatCodigos/${codigo}`);
  const c = await ref.get();
  if (!c.exists || !(c.data().ate > agora)) { await tref.set({ n: tent.n + 1, desde: tent.desde }); return "Código inválido ou vencido. No app, vá na aba Fazenda > Assistente no Telegram e gere outro."; }
  const d = c.data();
  // Um número por conta: desliga números antigos desta conta
  const velhos = await db.collection("chatContas").where("uid", "==", d.uid).get();
  const b = db.batch();
  velhos.docs.filter((v) => v.id !== de).forEach((v) => b.delete(v.ref));
  b.set(db.doc(`chatContas/${de}`), { uid: d.uid, email: d.email, nome: d.nome || "", fid: d.fid, desde: agora });
  b.set(db.doc(`chatConversas/${de}`), { hist: [], pendente: null, atualizado: agora });
  b.delete(ref);
  await b.commit();
  const f = await db.doc(`fazendas/${d.fid}`).get();
  return `Pronto${d.nome ? ", " + d.nome.split(" ")[0] : ""}! Esta conversa está ligada à sua conta do AgroSafraPro${f.exists ? ` (fazenda *${f.data().nome}*)` : ""}.\n\n${AJUDA}`;
}

// ---------------- confirmação da nota (sem IA) ----------------
async function confirmar(db, de, num, conv, texto, agora) {
  const p = conv.pendente;
  if (!p || !(p.ate > agora) || p.fid !== num.fid) return null;
  if (NAO.test(texto)) {
    await db.doc(`chatConversas/${de}`).set({ pendente: null }, { merge: true });
    return "Ok, a nota foi descartada. Nada foi enviado à SEFAZ.";
  }
  if (!SIM.test(texto)) return null;
  // Confere de novo o acesso na hora de emitir
  const m = await db.doc(`fazendas/${num.fid}/membros/${num.uid}`).get();
  const r = m.exists ? m.data() : {};
  if (!(r.papel === "admin" || (r.papel === "suporte" && r.edita === true && r.ate > agora) || (r.abas || []).includes("notas"))) return "Seu acesso não inclui a aba Notas fiscais.";
  const ref = db.collection("fiscalPedidos").doc();
  await db.runTransaction(async (t) => {
    const c = await t.get(db.doc(`chatConversas/${de}`));
    const pp = c.exists ? c.data().pendente : null;
    if (!pp || pp.ate !== p.ate) throw new Error("pendente mudou");
    t.set(ref, { fid: num.fid, uid: num.uid, email: num.email, de, pedido: pp.pedido, registrarEntrega: true, origem: de.split(":")[0] === "wa" ? "whatsapp" : "telegram", criado: agora, situacao: "na fila" });
    t.set(db.doc(`chatConversas/${de}`), { pendente: null }, { merge: true });
  });
  return `Enviando a nota de ${p.cliente} para a SEFAZ… Eu aviso aqui assim que ela for autorizada.`;
}

// ---------------- entrada principal ----------------
// m = { id, de, nome, tipo, texto }; deps = { db, wa, anthropic(), emails: [], agora: ms }
export async function tratar(m, deps) {
  const { db, wa } = deps;
  const agora = deps.agora || Date.now();
  const de = m.de;
  const responder = (t) => wa.texto(de, t);
  const texto = String(m.texto || "").trim().slice(0, 3000);

  const cod = texto.match(CODIGO);
  if (cod) return responder(await ligarNumero(db, de, cod[1], agora));

  const nd = await db.doc(`chatContas/${de}`).get();
  if (!nd.exists) return responder("Olá! Sou o assistente do AgroSafraPro. Para conversar comigo sobre a sua fazenda, abra o app, vá na aba *Fazenda*, no quadro *Assistente no Telegram*, e toque em *Ligar no Telegram*.");
  const num = nd.data();
  if (/^\/(start|ajuda|help)\b/i.test(texto)) return responder(AJUDA);
  if (!liberado(num.email, deps.emails)) return responder("O assistente ainda não está liberado para a sua conta.");
  if (!texto) return responder(m.tipo === "audio" ? "Ainda não consigo ouvir áudio. Me manda por escrito, por favor." : m.tipo === "image" || m.tipo === "document" ? "Por enquanto eu só leio texto. Fotos de romaneio continuam pelo app." : "Me manda a pergunta por escrito, por favor.");

  if (wa.digitando) await wa.digitando(de); else if (m.id && wa.lido) await wa.lido(m.id);
  const ctx = await contexto(db, num, agora);
  if (ctx.erro) return responder(ctx.erro);

  const cref = db.doc(`chatConversas/${de}`);
  const cd = await cref.get();
  const conv = cd.exists ? cd.data() : {};

  const conf = await confirmar(db, de, num, conv, texto, agora);
  if (conf) return responder(conf);

  // Limite de mensagens por dono de fazenda no mês (cada mensagem chama a IA)
  const plano = await db.doc(`planos/${ctx.dono}`).get();
  const cota = (plano.exists && Number(plano.data().waCota)) || COTA_PADRAO;
  const uref = db.doc(`chatUso/${ctx.dono}_${mesDe(agora)}`);
  const usado = await db.runTransaction(async (t) => { const u = await t.get(uref); const n = (u.exists ? u.data().n : 0) + 1; if (n > cota) return -1; t.set(uref, { n, dono: ctx.dono, atualizado: agora }, { merge: true }); return n; });
  if (usado < 0) return responder(`A fazenda chegou ao limite de ${cota} mensagens com o assistente neste mês. O app continua funcionando normalmente.`);

  const hist = (conv.hist || []).filter((h) => agora - (h.em || 0) < HIST_HORAS * 3600000).slice(-HIST_MAX);
  const x = { ctx, num, de, db, agora, hoje: hojeMT(agora), ler: leitor(db, ctx), pendente: conv.pendente && conv.pendente.ate > agora ? conv.pendente : null };
  let resposta;
  try { resposta = await conversar({ anthropic: deps.anthropic(), hist, texto, x }); }
  catch (e) {
    console.error("IA", e);
    await uref.set({ n: FieldValue.increment(-1) }, { merge: true });
    if (e instanceof Anthropic.RateLimitError) return responder("Muita gente falando comigo agora. Tente de novo em um minuto.");
    if (e instanceof Anthropic.AuthenticationError) return responder("O assistente está mal configurado. Já avisei o suporte.");
    return responder("Não consegui responder agora. Tente de novo em instantes.");
  }
  const novo = x.trocou ? [] : [...hist, { r: "u", t: texto, em: agora }, { r: "a", t: resposta.slice(0, 4000), em: Date.now() }].slice(-HIST_MAX);
  await cref.set({ hist: novo, atualizado: Date.now() }, { merge: true });
  return responder(resposta);
}

// ---------------- código para ligar o número (chamado pelo app) ----------------
export async function gerarCodigo(db, { uid, email, nome, fid }, agora) {
  for (let i = 0; i < 5; i++) {
    const codigo = String(100000 + Math.floor(Math.random() * 900000));
    const ref = db.doc(`chatCodigos/${codigo}`);
    const ok = await db.runTransaction(async (t) => { const c = await t.get(ref); if (c.exists && c.data().ate > agora) return false; t.set(ref, { uid, email, nome: nome || "", fid, ate: agora + 10 * 60000 }); return true; });
    if (ok) return codigo;
  }
  throw new Error("sem código livre");
}
