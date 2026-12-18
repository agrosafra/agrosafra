// Testes do assistente (Telegram/WhatsApp) sem rede (Firestore e IA simulados): node testes/assistente.test.mjs
// Precisa de `npm ci` em functions-assistente.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import * as R from "../functions-assistente/relatorios.js";
import { prepararPedido, clientes } from "../functions-assistente/nota.js";
import { assinaturaOk, lerMensagens, partes } from "../functions-assistente/wa.js";
import { segredoOk, lerAtualizacao, cliente as tgCliente } from "../functions-assistente/telegram.js";
import { tratar, gerarCodigo, SIM, NAO, CODIGO } from "../functions-assistente/agente.js";

let ok = 0;
const t = async (nome, f) => { await f(); ok++; console.log("ok -", nome); };

// ---------- Firestore de mentira (só o que o agente usa) ----------
function fakeDb(dados = {}) {
  const m = new Map(Object.entries(dados).map(([k, v]) => [k, structuredClone(v)]));
  let seq = 0;
  const snap = (path) => ({ id: path.split("/").pop(), exists: m.has(path), data: () => structuredClone(m.get(path)), ref: doc(path) });
  function doc(path) {
    return {
      id: path.split("/").pop(), path,
      parent: { parent: { id: path.split("/").slice(-3, -2)[0] } },
      get: async () => snap(path),
      set: async (v, o) => { m.set(path, o && o.merge && m.has(path) ? merge(m.get(path), v) : structuredClone(v)); },
      create: async (v) => { if (m.has(path)) { const e = new Error("existe"); e.code = 6; throw e; } m.set(path, structuredClone(v)); },
      update: async (v) => { m.set(path, { ...m.get(path), ...v }); },
      delete: async () => { m.delete(path); },
    };
  }
  const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b)) { if (v && typeof v === "object" && v.constructor && v.constructor.name === "NumericIncrementTransform") o[k] = (o[k] || 0) + v.operand; else o[k] = structuredClone(v); } return o; };
  const filhos = (col) => [...m.keys()].filter((k) => k.startsWith(col + "/") && k.split("/").length === col.split("/").length + 1);
  function query(lista, filtros = []) {
    const q = {
      where: (c, op, v) => query(lista, [...filtros, [c, v]]),
      limit: () => q,
      get: async () => { const docs = lista().filter((p) => filtros.every(([c, v]) => m.get(p)[c] === v)).map(snap); return { docs, empty: !docs.length }; },
    };
    return q;
  }
  const db = {
    m, doc,
    collection: (col) => ({ ...query(() => filhos(col)), doc: (id) => doc(`${col}/${id || "auto" + (++seq)}`), add: async (v) => { const d = doc(`${col}/auto${++seq}`); await d.set(v); return d; } }),
    collectionGroup: (nome) => query(() => [...m.keys()].filter((k) => k.split("/").slice(-2, -1)[0] === nome)),
    runTransaction: async (f) => f({ get: (r) => r.get(), set: (r, v, o) => r.set(v, o), update: (r, v) => r.update(v), delete: (r) => r.delete() }),
    batch: () => { const ops = []; return { set: (r, v) => ops.push(() => r.set(v)), delete: (r) => ops.push(() => r.delete()), commit: async () => { for (const o of ops) await o(); } }; },
  };
  return db;
}

// ---------- dados de uma fazenda ----------
const FID = "faz1", UID = "u1", FONE = "tg:777", WAFONE = "5566999990000";
const AGORA = Date.UTC(2026, 11, 18, 15, 0, 0);
const pedidoCargill = {
  op: "vmt", natOp: "Venda de produção do estabelecimento", contratoId: "c1", safraId: "s1",
  dest: { doc: "60498706000157", nome: "Cargill Agrícola S.A.", indIEDest: 1, ie: "131234567", email: "", end: { CEP: "78890000", xMun: "Sorriso", UF: "MT", cMun: "5107925", xLgr: "Rod. BR 163", nro: "km 1", xBairro: "Distrito" } },
  item: { grao: "Soja", ncm: "12019000", descricao: "", kg: 30000, precoSaca: 115, cfop: "5101", cst: "51", pICMS: 0, pRedBC: 0 },
  frete: { mod: 1, placa: "QBA1C23", ufPlaca: "MT", transp: { doc: "", nome: "" } }, pagamento: { venc: "2026-12-01", tPag: "18" }, infCpl: "Contrato nº 123",
};
const base = {
  [`fazendas/${FID}`]: { nome: "Fazenda Boa Vista", municipio: "Nova Ubiratã", dono: UID },
  [`fazendas/${FID}/membros/${UID}`]: { uid: UID, email: "dono@x.com", nome: "Danilo", papel: "admin", abas: [] },
  [`fazendas/${FID}/membros/u2`]: { uid: "u2", email: "func@x.com", nome: "Zé", papel: "func", abas: ["chuva"] },
  [`fazendas/${FID}/talhoes/t1`]: { nome: "T-01", area: 100 },
  [`fazendas/${FID}/talhoes/t2`]: { nome: "T-02", area: 50 },
  [`fazendas/${FID}/safras/s1`]: { nome: "Soja 2026/27", cultura: "Soja", talhoes: ["t1", "t2"], meta: 60, preco: 120, criado: 2 },
  [`fazendas/${FID}/safras/s0`]: { nome: "Milho 2ª safra 2026", cultura: "Milho", talhoes: ["t1"], meta: 100, preco: 50, criado: 1 },
  [`fazendas/${FID}/custos/k1`]: { data: "2026-10-01", categoria: "Fertilizantes", valor: 150000, pago: true, safraId: "s1", talhaoId: "" },
  [`fazendas/${FID}/custos/k2`]: { data: "2026-12-20", categoria: "Defensivos", valor: 30000, pago: false, safraId: "s1", talhaoId: "t1", descricao: "Fungicida" },
  [`fazendas/${FID}/manejos/m1`]: { tipo: "Plantio", data: "2026-10-05", status: "realizado", safraId: "s1", talhoes: ["t1", "t2"], area: 0, produtos: [{ nome: "Semente X", dose: 1, preco: 300, insumoId: "i1" }], servico: 100 },
  [`fazendas/${FID}/romaneios/r1`]: { safraId: "s1", talhaoId: "t1", liquido: 360000, data: "2027-01-20", destino: "Cargill" },
  [`fazendas/${FID}/chuvas/h1`]: { data: "2026-12-02", mm: 30 },
  [`fazendas/${FID}/chuvas/h2`]: { data: "2026-12-10", mm: 12.5 },
  [`fazendas/${FID}/chuvas/h3`]: { data: "2026-11-10", mm: 40 },
  [`fazendas/${FID}/contas/cc`]: { nome: "Conta Sicredi", banco: "Sicredi", saldoIni: 10000, dataIni: "2026-01-01" },
  [`fazendas/${FID}/receitas/rc1`]: { data: "2026-12-25", descricao: "Venda soja", valor: 50000, recebido: false, cliente: "Cargill" },
  [`fazendas/${FID}/insumos/i1`]: { nome: "Semente X", unid: "sc", minimo: 200 },
  [`fazendas/${FID}/estoque/e1`]: { tipo: "compra", insumoId: "i1", qtd: 300, preco: 300, valor: 90000, data: "2026-09-01", pago: true, contaId: "cc" },
  [`fazendas/${FID}/contratos/c1`]: { comprador: "Cargill", numero: "123", grao: "Soja", sacas: 10000, preco: 118, safraId: "s1", pagamento: "2027-03-10", entregas: [{ sc: 500 }] },
  [`fazendas/${FID}/notas/n1`]: { origem: "emitida", tipo: "saida", status: "autorizada", data: "2026-11-30", criado: 5, numero: "10", valor: 57500, ambiente: "homologacao", dest: { nome: "Cargill Agrícola S.A." }, pedido: pedidoCargill },
  [`fazendas/${FID}/fiscal/emitente`]: { cpfCnpj: "12345678909", nome: "Danilo", ambiente: "homologacao" },
  [`fiscalChaves/${FID}`]: { chave: "ntaas_live_x", projeto: "p1" },
};
const dadosFazenda = (db) => {
  const D = {};
  for (const c of ["talhoes", "safras", "manejos", "custos", "diesel", "chuvas", "romaneios", "receitas", "contas", "insumos", "estoque", "contratos", "notas"])
    D[c] = [...db.m.entries()].filter(([k]) => k.startsWith(`fazendas/${FID}/${c}/`)).map(([k, v]) => ({ id: k.split("/").pop(), ...v }));
  return D;
};

// IA de mentira: devolve as respostas da lista em ordem e guarda os pedidos
function fakeIA(roteiro) {
  const chamadas = [];
  return { chamadas, f: () => ({ beta: { messages: { create: async (p) => { chamadas.push(structuredClone(p)); const r = roteiro.shift(); return typeof r === "function" ? r(p) : r; } } } }) };
}
const fala = (texto) => ({ stop_reason: "end_turn", content: [{ type: "text", text: texto }] });
const usa = (name, input, id = "tu" + Math.random()) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });
function fakeWA() { const enviadas = []; return { enviadas, texto: async (para, texto) => enviadas.push({ para, texto }), lido: async () => {} }; }
const ultimoResultado = (p) => JSON.parse(p.messages[p.messages.length - 1].content[0].content);

// ---------- relatórios ----------
await t("resumo da safra igual ao app (custo, custo/ha, produtividade)", () => {
  const db = fakeDb(base);
  const Rx = R.criar(dadosFazenda(db));
  const [s] = R.rSafras(Rx, true);
  assert.equal(s.safra, "Soja 2026/27");
  // 150.000 + 30.000 (custos) + plantio 150 ha × (1×300 + 100) = 60.000 → 240.000
  assert.equal(s.custo_realizado, 240000);
  assert.equal(s.custo_por_ha, 1600);
  assert.equal(s.producao_sc, 6000); // 360.000 kg / 60
  assert.equal(s.produtividade_sc_ha, 60); // só T-01 colhido (100 ha)
  assert.equal(s.receita_estimada, (6000 + 50 * 60) * 120);
  const semR = R.rSafras(Rx, false)[0];
  assert.equal(semR.custo_realizado, undefined);
});
await t("custos por talhão rateiam os gerais pela área", () => {
  const Rx = R.criar(dadosFazenda(fakeDb(base)));
  const c = R.rCustos(Rx, Rx.D.safras.find((s) => s.id === "s1"), "talhao");
  assert.equal(c.grupos["T-01"].valor, 100000 + 30000 + 40000); // 2/3 do adubo + fungicida + 2/3 do plantio
  assert.equal(c.grupos["T-02"].valor, 50000 + 20000);
  assert.equal(c.valor_a_pagar, 30000);
});
await t("financeiro: saldo da conta, a pagar e a receber", () => {
  const f = R.rFinanceiro(R.criar(dadosFazenda(fakeDb(base))), "2026-12-18", 30);
  assert.equal(f.saldo_contas[0].saldo, 10000 - 90000);
  assert.equal(f.proximos.a_pagar, 30000);
  assert.equal(f.proximos.a_receber, 50000);
});
await t("estoque, chuva e contratos", () => {
  const Rx = R.criar(dadosFazenda(fakeDb(base)));
  const e = R.rEstoque(Rx, true)[0];
  assert.equal(e.saldo, 150); assert.equal(e.abaixo_do_minimo, true);
  const c = R.rChuvas(Rx, "2026-12-01", "2026-12-31");
  assert.equal(c.total_mm, 42.5); assert.equal(c.dias_com_chuva, 2);
  const k = R.rContratos(Rx, null, true);
  assert.equal(k.resumo_por_grao.Soja.a_entregar_sc, 9500);
  assert.equal(R.acharSafra(Rx.D, "milho").id, "s0");
  assert.equal(R.acharSafra(Rx.D, "").id, "s1");
});

// ---------- nota ----------
await t("prepara a nota repetindo os dados da última nota do cliente", () => {
  const D = dadosFazenda(fakeDb(base));
  const p = prepararPedido(D, { cliente: "cargill", kg: 37000, preco_saca: 0 }, "2026-12-18");
  assert.equal(p.pedido.dest.doc, "60498706000157");
  assert.equal(p.pedido.item.kg, 37000);
  assert.equal(p.pedido.item.precoSaca, 118); // do contrato
  assert.equal(p.pedido.contratoId, "c1");
  assert.equal(p.pedido.pagamento.venc, "2027-03-10");
  assert.equal(p.pedido.item.cfop, "5101");
  assert.equal(p.valor, 72766.67);
  assert.match(p.resumo, /Total: R\$ 72\.766,67/);
  assert.match(p.resumo, /ambiente de teste/);
});
await t("nota: troca de grão ajusta o NCM; cliente desconhecido e preço absurdo dão erro", () => {
  const D = dadosFazenda(fakeDb(base));
  const p = prepararPedido(D, { cliente: "60498706", grao: "milho", kg: 30000, preco_saca: 55 }, "2026-12-18");
  assert.equal(p.pedido.item.ncm, "10059010"); assert.equal(p.pedido.contratoId, "");
  assert.throws(() => prepararPedido(D, { cliente: "Bunge", kg: 1000, preco_saca: 100 }, "2026-12-18"), /Não achei nota anterior.*Cargill/);
  assert.throws(() => prepararPedido(D, { cliente: "cargill", kg: 1000, preco_saca: 11800 }, "2026-12-18"), /parece errado/);
  assert.throws(() => prepararPedido(D, { cliente: "cargill", kg: 0, preco_saca: 100 }, "2026-12-18"), /peso/);
  assert.equal(clientes([{ ...D.notas[0], teste: true }]).length, 0);
});

// ---------- WhatsApp ----------
await t("assinatura do webhook e leitura das mensagens", () => {
  const corpo = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "99" }, contacts: [{ wa_id: WAFONE, profile: { name: "Danilo" } }], messages: [{ id: "wamid.1", from: WAFONE, timestamp: "1766070000", type: "text", text: { body: "oi" } }], statuses: [] } }] }] });
  const sig = "sha256=" + crypto.createHmac("sha256", "seg").update(corpo).digest("hex");
  assert.equal(assinaturaOk(Buffer.from(corpo), sig, "seg"), true);
  assert.equal(assinaturaOk(Buffer.from(corpo), sig, "outro"), false);
  assert.equal(assinaturaOk(Buffer.from(corpo), undefined, "seg"), false);
  const [m] = lerMensagens(JSON.parse(corpo));
  assert.deepEqual([m.id, m.de, m.nome, m.texto, m.telefoneId], ["wamid.1", "wa:" + WAFONE, "Danilo", "oi", "99"]);
  assert.equal(partes("a".repeat(9000)).length, 3);
});
await t("só SIM claro confirma; código AGRO", () => {
  for (const s of ["sim", "Sim!", "SIM", "s", "confirmo", "pode emitir", "sim 👍"]) assert.ok(SIM.test(s), s);
  for (const s of ["sim, mas muda o preço", "simone", "pode", "emite pra bunge", "não"]) assert.ok(!SIM.test(s), s);
  assert.ok(NAO.test("não")); assert.ok(NAO.test("cancela essa")); assert.ok(!NAO.test("nota"));
  assert.equal("AGRO 123456".match(CODIGO)[1], "123456"); assert.equal("/start 123456".match(CODIGO)[1], "123456");
  assert.ok(!CODIGO.test("agro 12345")); assert.ok(!CODIGO.test("370000")); assert.ok(!CODIGO.test("/start"));
});

await t("Telegram: segredo do webhook, leitura da mensagem e envio com reserva sem formatação", async () => {
  assert.equal(segredoOk("abc", "abc"), true); assert.equal(segredoOk("abd", "abc"), false); assert.equal(segredoOk(undefined, "abc"), false);
  const m = lerAtualizacao({ update_id: 5, message: { message_id: 9, date: 1766070000, chat: { id: 777, type: "private" }, from: { first_name: "Danilo", last_name: "C" }, text: "oi" } });
  assert.deepEqual([m.id, m.de, m.nome, m.texto, m.tipo], ["tg5", "tg:777", "Danilo C", "oi", "text"]);
  assert.equal(lerAtualizacao({ update_id: 6, message: { chat: { id: -1, type: "group" }, text: "oi" } }), null);
  assert.equal(lerAtualizacao({ update_id: 7, message: { chat: { id: 1, type: "private" }, voice: {} } }).tipo, "audio");
  const chamadas = [];
  const fetchFn = async (url, o) => { const b = JSON.parse(o.body); chamadas.push({ url, b }); const ruim = b.parse_mode && b.text.includes("*solto"); return { ok: !ruim, status: ruim ? 400 : 200, json: async () => (ruim ? { ok: false, description: "can't parse entities" } : { ok: true, result: {} }) }; };
  const c = tgCliente({ token: "T", fetchFn });
  await c.texto("tg:777", "*ok*");
  await c.texto("tg:777", "um *solto");
  assert.equal(chamadas[0].url, "https://api.telegram.org/botT/sendMessage"); assert.equal(chamadas[0].b.chat_id, "777"); assert.equal(chamadas[0].b.parse_mode, "Markdown");
  assert.equal(chamadas.length, 3); assert.equal(chamadas[2].b.parse_mode, undefined);
});

// ---------- conversa completa ----------
await t("número não ligado recebe instruções; código liga o número", async () => {
  const db = fakeDb(base), wa = fakeWA();
  await tratar({ id: "a", de: FONE, texto: "oi", tipo: "text" }, { db, wa, emails: ["*"], anthropic: () => { throw new Error("não devia chamar a IA"); }, agora: AGORA });
  assert.match(wa.enviadas[0].texto, /Assistente no Telegram/);
  const cod = await gerarCodigo(db, { uid: UID, email: "dono@x.com", nome: "Danilo Colombo", fid: FID }, AGORA);
  await tratar({ id: "b", de: FONE, texto: `/start ${cod}`, tipo: "text" }, { db, wa, emails: ["*"], anthropic: null, agora: AGORA + 60000 });
  assert.match(wa.enviadas[1].texto, /Pronto, Danilo!.*Fazenda Boa Vista/s);
  assert.equal(db.m.get(`chatContas/${FONE}`).uid, UID);
  await tratar({ id: "b2", de: FONE, texto: "/start", tipo: "text" }, { db, wa, emails: ["*"], anthropic: null, agora: AGORA + 60000 });
  assert.match(wa.enviadas.at(-1).texto, /Pode perguntar/);
  assert.equal(db.m.has(`chatCodigos/${cod}`), false);
  await tratar({ id: "c", de: "551100000000", texto: `AGRO ${cod}`, tipo: "text" }, { db, wa, emails: ["*"], anthropic: null, agora: AGORA + 60000 });
  assert.match(wa.enviadas[3].texto, /inválido ou vencido/);
  for (let i = 0; i < 5; i++) await tratar({ id: "d" + i, de: "551100000000", texto: "AGRO 000000", tipo: "text" }, { db, wa, emails: ["*"], anthropic: null, agora: AGORA + 60000 });
  assert.match(wa.enviadas.at(-1).texto, /Muitos códigos errados/);
});

const ligado = () => ({ ...base, [`chatContas/${FONE}`]: { uid: UID, email: "dono@x.com", nome: "Danilo", fid: FID } });

await t("conta não liberada não chega na IA", async () => {
  const db = fakeDb(ligado()), wa = fakeWA();
  await tratar({ id: "a", de: FONE, texto: "oi", tipo: "text" }, { db, wa, emails: ["outra@x.com"], anthropic: () => { throw new Error("x"); }, agora: AGORA });
  assert.match(wa.enviadas[0].texto, /não está liberado/);
});

await t("pergunta de relatório: a IA chama a ferramenta e responde; histórico guardado", async () => {
  const db = fakeDb(ligado()), wa = fakeWA();
  const ia = fakeIA([usa("chuvas", { desde: "2026-12-01", ate: "2026-12-18" }), (p) => { const r = ultimoResultado(p); return fala(`Choveu ${String(r.total_mm).replace(".", ",")} mm em dezembro.`); }]);
  await tratar({ id: "a", de: FONE, texto: "quanto choveu em dezembro?", tipo: "text" }, { db, wa, emails: ["*"], anthropic: ia.f, agora: AGORA });
  assert.equal(wa.enviadas[0].texto, "Choveu 42,5 mm em dezembro.");
  const p0 = ia.chamadas[0];
  assert.equal(p0.model, "claude-opus-5-5"); assert.equal(p0.fallbacks, "default");
  assert.match(p0.messages[0].content, /Fazenda Boa Vista.*Hoje: 18\/12\/2026/s);
  assert.equal(db.m.get(`chatConversas/${FONE}`).hist.length, 2);
  assert.equal(db.m.get(`chatUso/${UID}_2026-12`).n, 1);
});

await t("funcionário sem a aba não vê custos", async () => {
  const d = ligado(); d[`chatContas/${FONE}`] = { uid: "u2", email: "func@x.com", nome: "Zé", fid: FID };
  const db = fakeDb(d), wa = fakeWA();
  let visto;
  const ia = fakeIA([usa("custos_safra", { agrupar: "categoria" }), (p) => { visto = p.messages[p.messages.length - 1].content[0]; return fala("Você não tem acesso aos custos."); }]);
  await tratar({ id: "a", de: FONE, texto: "quanto gastei?", tipo: "text" }, { db, wa, emails: ["*"], anthropic: ia.f, agora: AGORA });
  assert.equal(visto.is_error, true); assert.match(visto.content, /não inclui a aba Custos/);
  assert.match(ia.chamadas[0].messages[0].content, /NÃO vê valores/);
});

await t("nota: IA prepara, SIM manda para a fila da função fiscal, sem SIM nada sai", async () => {
  const db = fakeDb(ligado()), wa = fakeWA();
  const ia = fakeIA([usa("preparar_nota", { cliente: "Cargill", kg: 37000, preco_saca: 118 }), (p) => fala("Confira:\n" + ultimoResultado(p).resumo + "\nResponda SIM para enviar.")]);
  await tratar({ id: "a", de: FONE, texto: "emite nota pra cargill 37 mil kg soja a 118", tipo: "text" }, { db, wa, emails: ["*"], anthropic: ia.f, agora: AGORA });
  assert.match(wa.enviadas[0].texto, /Total: R\$ 72\.766,67/);
  assert.ok(db.m.get(`chatConversas/${FONE}`).pendente);
  assert.equal([...db.m.keys()].some((k) => k.startsWith("fiscalPedidos/")), false);
  // "sim, mas..." vai para a IA, não emite
  const ia2 = fakeIA([fala("O que quer mudar?")]);
  await tratar({ id: "b", de: FONE, texto: "sim, mas muda o preço", tipo: "text" }, { db, wa, emails: ["*"], anthropic: ia2.f, agora: AGORA + 60000 });
  assert.equal([...db.m.keys()].some((k) => k.startsWith("fiscalPedidos/")), false);
  assert.match(ia2.chamadas[0].messages.at(-1).content, /nota preparada esperando SIM/);
  // SIM
  await tratar({ id: "c", de: FONE, texto: "Sim", tipo: "text" }, { db, wa, emails: ["*"], anthropic: () => { throw new Error("SIM não passa pela IA"); }, agora: AGORA + 120000 });
  const fp = [...db.m.entries()].find(([k]) => k.startsWith("fiscalPedidos/"))[1];
  assert.equal(fp.situacao, "na fila"); assert.equal(fp.fid, FID); assert.equal(fp.pedido.item.kg, 37000); assert.equal(fp.de, FONE); assert.equal(fp.origem, "telegram");
  assert.match(wa.enviadas.at(-1).texto, /Enviando a nota de Cargill/);
  assert.equal(db.m.get(`chatConversas/${FONE}`).pendente, null);
});

await t("nota vencida (mais de 15 min) não é emitida com SIM", async () => {
  const db = fakeDb(ligado()), wa = fakeWA();
  const ia = fakeIA([usa("preparar_nota", { cliente: "Cargill", kg: 1000, preco_saca: 118 }), fala("ok"), fala("A nota expirou, quer preparar de novo?")]);
  await tratar({ id: "a", de: FONE, texto: "nota cargill 1000 kg", tipo: "text" }, { db, wa, emails: ["*"], anthropic: ia.f, agora: AGORA });
  await tratar({ id: "b", de: FONE, texto: "sim", tipo: "text" }, { db, wa, emails: ["*"], anthropic: ia.f, agora: AGORA + 16 * 60000 });
  assert.equal([...db.m.keys()].some((k) => k.startsWith("fiscalPedidos/")), false);
});

await t("NÃO descarta a nota; emissão desligada avisa", async () => {
  const db = fakeDb(ligado()), wa = fakeWA();
  const ia = fakeIA([usa("preparar_nota", { cliente: "Cargill", kg: 1000, preco_saca: 118 }), fala("ok")]);
  await tratar({ id: "a", de: FONE, texto: "nota", tipo: "text" }, { db, wa, emails: ["*"], anthropic: ia.f, agora: AGORA });
  await tratar({ id: "b", de: FONE, texto: "não", tipo: "text" }, { db, wa, emails: ["*"], anthropic: null, agora: AGORA + 1000 });
  assert.match(wa.enviadas.at(-1).texto, /descartada/);
  db.m.delete(`fiscalChaves/${FID}`);
  let visto;
  const ia2 = fakeIA([usa("preparar_nota", { cliente: "Cargill", kg: 1000, preco_saca: 118 }), (p) => { visto = ultimoResultado(p); return fala("não ligado"); }]);
  await tratar({ id: "c", de: FONE, texto: "nota", tipo: "text" }, { db, wa, emails: ["*"], anthropic: ia2.f, agora: AGORA + 2000 });
  assert.match(visto.erro, /ainda não está ligada/);
});

await t("limite de mensagens do mês", async () => {
  const d = ligado(); d[`planos/${UID}`] = { waCota: 1 }; d[`chatUso/${UID}_2026-12`] = { n: 1 };
  const db = fakeDb(d), wa = fakeWA();
  await tratar({ id: "a", de: FONE, texto: "oi", tipo: "text" }, { db, wa, emails: ["*"], anthropic: () => { throw new Error("x"); }, agora: AGORA });
  assert.match(wa.enviadas[0].texto, /limite de 1 mensagens/);
});

await t("áudio pede texto", async () => {
  const db = fakeDb(ligado()), wa = fakeWA();
  await tratar({ id: "a", de: FONE, texto: "", tipo: "audio" }, { db, wa, emails: ["*"], anthropic: null, agora: AGORA });
  assert.match(wa.enviadas[0].texto, /áudio/);
});

console.log(`\n${ok} testes ok`);
