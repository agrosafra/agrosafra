// Monta o pedido de NF-e de venda pedido pelo WhatsApp a partir da última nota emitida para o mesmo cliente
// (endereço, IE, CFOP, impostos e frete vêm de lá). Cliente novo: a primeira nota é feita pelo app.
// Sem Firestore nem rede: testável com `node testes/whatsapp.test.mjs`.
import { num, semAcento } from "./relatorios.js";

export const NCM_GRAO = { Soja: "12019000", Milho: "10059010", "Algodão": "52010020", "Feijão": "07133399", Gergelim: "12074090", Sorgo: "10079000", Trigo: "10019900" };
const so = (s) => String(s || "").replace(/\D/g, "");
const brl = (n) => "R$ " + (Math.round(num(n) * 100) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fn = (n, d = 0) => num(n).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
const docFmt = (d) => { d = so(d); return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4") : d; };
const dtBR = (ymd) => (/^\d{4}-\d{2}-\d{2}$/.test(ymd || "") ? ymd.split("-").reverse().join("/") : "");

export function acharGrao(g) {
  const q = semAcento(g);
  return Object.keys(NCM_GRAO).find((k) => semAcento(k) === q || q.startsWith(semAcento(k))) || "";
}

// Clientes que já receberam nota emitida pelo app (o pedido completo fica guardado na nota)
export function clientes(notas) {
  const m = new Map();
  [...notas].filter((n) => n.origem === "emitida" && n.pedido && n.pedido.dest && !n.teste && n.status !== "erro")
    .sort((a, b) => (b.criado || 0) - (a.criado || 0))
    .forEach((n) => {
      const d = n.pedido.dest, k = so(d.doc) || semAcento(d.nome);
      if (!m.has(k)) m.set(k, { nome: d.nome || "", doc: so(d.doc), cidade: (d.end && d.end.xMun) || "", uf: (d.end && d.end.UF) || "", ultima: n.data || "", grao: n.pedido.item && n.pedido.item.grao, precoSaca: n.pedido.item && n.pedido.item.precoSaca, notaId: n.id, pedido: n.pedido, ambiente: n.ambiente });
    });
  return [...m.values()];
}

export function acharCliente(lista, busca) {
  const d = so(busca);
  if (d.length >= 8) { const x = lista.filter((c) => c.doc.startsWith(d) || c.doc === d); if (x.length) return x; }
  const q = semAcento(busca);
  if (!q) return [];
  const ex = lista.filter((c) => semAcento(c.nome) === q);
  if (ex.length) return ex;
  return lista.filter((c) => semAcento(c.nome).includes(q) || q.split(/\s+/).filter((p) => p.length > 2).every((p) => semAcento(c.nome).includes(p)));
}

// a = { cliente, grao, kg, preco_saca, vencimento, contrato, placa, observacao }
export function prepararPedido(D, a, hoje) {
  const lista = clientes(D.notas || []);
  const achados = acharCliente(lista, a.cliente);
  if (!achados.length) {
    throw new Error(lista.length
      ? `Não achei nota anterior para "${a.cliente}". Clientes que já têm nota: ${lista.slice(0, 12).map((c) => c.nome).join("; ")}. Cliente novo: faça a primeira nota pelo app (aba Notas fiscais), depois dá para repetir por aqui.`
      : "Ainda não há nenhuma nota emitida pelo app. Faça a primeira nota de cada cliente pelo app (aba Notas fiscais); depois disso dá para repetir por aqui.");
  }
  if (achados.length > 1) throw new Error(`Achei mais de um cliente para "${a.cliente}": ${achados.map((c) => `${c.nome} (${docFmt(c.doc)}, ${c.cidade}-${c.uf})`).join("; ")}. Diga qual.`);
  const cli = achados[0];
  const base = JSON.parse(JSON.stringify(cli.pedido));

  // Contrato: pelo número, ou o contrato em aberto do mesmo comprador e grão
  const grao = a.grao ? acharGrao(a.grao) : (base.item && base.item.grao) || "";
  if (!grao) throw new Error(`Grão "${a.grao}" não reconhecido. Use: ${Object.keys(NCM_GRAO).join(", ")}.`);
  const cs = (D.contratos || []).filter((c) => {
    if (a.contrato) return semAcento(c.numero) === semAcento(a.contrato) || so(c.numero) === so(a.contrato) && so(a.contrato);
    const ent = (c.entregas || []).reduce((s, e) => s + num(e.sc), 0);
    return c.grao === grao && num(c.sacas) - ent > 0.5 && (semAcento(c.comprador).includes(semAcento(cli.nome).split(" ")[0]) || semAcento(cli.nome).includes(semAcento(c.comprador)));
  });
  if (a.contrato && !cs.length) throw new Error(`Não achei o contrato "${a.contrato}".`);
  const contrato = cs.length === 1 ? cs[0] : a.contrato ? cs[0] : (base.contratoId && cs.find((c) => c.id === base.contratoId)) || null;

  const kg = Math.round(num(a.kg));
  if (!(kg > 0)) throw new Error("Falta o peso líquido em kg.");
  if (kg > 2000000) throw new Error("Peso grande demais para uma nota. Confira os kg.");
  const preco = num(a.preco_saca) || (contrato && num(contrato.preco)) || 0;
  if (!(preco > 0)) throw new Error("Falta o preço por saca de 60 kg.");
  if (preco < 5 || preco > 3000) throw new Error(`Preço de ${brl(preco)} por saca parece errado. Confira.`);
  const venc = a.vencimento || (contrato && contrato.pagamento) || "";
  if (venc && !/^\d{4}-\d{2}-\d{2}$/.test(venc)) throw new Error("Vencimento inválido (use AAAA-MM-DD).");
  if (venc && venc < hoje) throw new Error("O vencimento está no passado.");

  const item = { ...(base.item || {}), grao, kg, precoSaca: preco };
  if (base.item && base.item.grao !== grao) { item.ncm = NCM_GRAO[grao]; item.descricao = ""; }
  const pedido = {
    ...base,
    contratoId: contrato ? contrato.id : "", safraId: contrato ? contrato.safraId || "" : base.safraId || "",
    item,
    frete: { ...(base.frete || {}), ...(a.placa ? { placa: String(a.placa).toUpperCase().replace(/[^A-Z0-9]/g, "") } : {}) },
    pagamento: { ...(base.pagamento || {}), venc },
    infCpl: a.observacao != null && a.observacao !== "" ? String(a.observacao).slice(0, 2000)
      : contrato && contrato.numero ? `Contrato nº ${contrato.numero}` : contrato ? "" : base.infCpl || "",
  };
  const valor = Math.round(kg * preco / 60 * 100) / 100;
  const d = pedido.dest;
  const resumo = [
    `*Nota fiscal de venda*${cli.ambiente === "homologacao" ? " (ambiente de teste, sem valor fiscal)" : ""}`,
    `Cliente: ${d.nome} (${docFmt(d.doc)})${d.end && d.end.xMun ? `, ${d.end.xMun}-${d.end.UF}` : ""}`,
    `Produto: ${grao}, ${fn(kg)} kg = ${fn(kg / 60, 2)} sc`,
    `Preço: ${brl(preco)}/sc`,
    `*Total: ${brl(valor)}*`,
    `Vencimento: ${venc ? dtBR(venc) : "à vista / não informado"}`,
    `Operação: ${pedido.natOp || ""} (CFOP ${item.cfop || "?"}, CST ${item.cst || "?"})`,
    contrato ? `Contrato: ${contrato.numero || contrato.comprador}` : "",
    pedido.frete.placa ? `Placa: ${pedido.frete.placa}` : "",
    pedido.infCpl ? `Observação: ${pedido.infCpl}` : "",
  ].filter(Boolean).join("\n");
  return { pedido, resumo, valor, cliente: d.nome, contrato: contrato ? { id: contrato.id, numero: contrato.numero || "" } : null };
}
