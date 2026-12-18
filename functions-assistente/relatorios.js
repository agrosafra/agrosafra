// Contas dos relatórios do agente do WhatsApp, iguais às do app (public/index.html: stats, costLines, insMov, finMov,
// saldoConta). Sem Firestore nem rede: testável com `node testes/whatsapp.test.mjs`.
// D = { talhoes, safras, manejos, custos, diesel, chuvas, romaneios, receitas, contas, insumos, estoque, contratos, notas }

export const num = (v) => {
  if (typeof v === "number") return isFinite(v) ? v : 0;
  let s = String(v || "").trim().replace(/[R$\s]/g, "");
  if (s.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  const n = parseFloat(s);
  return isFinite(n) ? n : 0;
};
export const sum = (a) => a.reduce((x, y) => x + (+y || 0), 0);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const nk = (s) => String(s || "").trim().toLowerCase();
export const semAcento = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

const TIPO_CAT = { "Dessecação": "Defensivos", "Tratamento de sementes": "Defensivos", "Preparo de solo": "Máquinas e serviços", Plantio: "Sementes", "Adubação": "Fertilizantes", "Pulverização": "Defensivos", Colheita: "Máquinas e serviços", Outro: "Outros" };

export function criar(D0) {
  const D = {};
  for (const k of ["talhoes", "safras", "manejos", "custos", "diesel", "chuvas", "romaneios", "receitas", "contas", "insumos", "estoque", "contratos", "notas"]) D[k] = Array.isArray(D0[k]) ? D0[k] : [];
  const T = (id) => D.talhoes.find((t) => t.id === id);
  const manArea = (m) => num(m.area) || sum((m.talhoes || []).map((i) => T(i)?.area));
  const manIns = (m) => sum((m.produtos || []).map((p) => num(p.dose) * num(p.preco))) * manArea(m);
  const manServ = (m) => num(m.servico) * manArea(m);
  const manCost = (m) => manIns(m) + manServ(m);
  const dCompras = () => D.diesel.filter((d) => d.tipo === "compra");
  const dAbast = () => D.diesel.filter((d) => d.tipo !== "compra");
  const dPreco = () => { const c = dCompras(); const l = sum(c.map((d) => num(d.litros))); return l ? sum(c.map((d) => num(d.litros) * num(d.preco))) / l : 0; };
  const dValor = (d) => num(d.litros) * (d.tipo === "compra" ? num(d.preco) : num(d.preco) || dPreco());

  function costLines(sid) {
    const out = [];
    dAbast().filter((d) => !sid || d.safraId === sid).forEach((d) => out.push({ orig: "diesel", data: d.data, categoria: "Combustível", valor: dValor(d), safraId: d.safraId, talhaoId: d.talhaoId || "" }));
    D.manejos.filter((m) => m.status !== "planejado" && (!sid || m.safraId === sid)).forEach((m) => {
      const ins = manIns(m), sv = manServ(m);
      if (ins) out.push({ orig: "manejo", data: m.data, categoria: TIPO_CAT[m.tipo] || "Outros", valor: ins, safraId: m.safraId, m });
      if (sv) out.push({ orig: "manejo", data: m.data, categoria: "Máquinas e serviços", valor: sv, safraId: m.safraId, m });
    });
    D.custos.filter((c) => !sid || c.safraId === sid).forEach((c) => out.push({ orig: "manual", data: c.data, categoria: c.categoria || "Outros", valor: num(c.valor), safraId: c.safraId, talhaoId: c.talhaoId || "", pago: c.pago }));
    return out;
  }

  function stats(s) {
    const tal = D.talhoes.filter((t) => (s.talhoes || []).includes(t.id));
    const area = sum(tal.map((t) => num(t.area)));
    const mans = D.manejos.filter((m) => m.safraId === s.id);
    const custo = sum(costLines(s.id).map((l) => l.valor));
    const previsto = sum(mans.filter((m) => m.status === "planejado").map(manCost));
    const roms = D.romaneios.filter((r) => r.safraId === s.id);
    const prod = sum(mans.filter((m) => m.status !== "planejado" && m.tipo === "Colheita").map((m) => num(m.producao))) + sum(roms.map((r) => num(r.liquido) / 60));
    const preco = num(s.preco);
    const colh = new Set(roms.map((r) => r.talhaoId));
    const aRest = colh.size ? sum(tal.filter((t) => !colh.has(t.id)).map((t) => num(t.area))) : (prod ? 0 : area);
    const aCol = area - aRest;
    const receita = (prod + aRest * num(s.meta)) * preco;
    return { tal, area, custo, previsto, prod, receita, est: aRest > 0, res: receita - custo, ha: area ? custo / area : 0,
      sacHa: prod ? (colh.size && aCol > 0 ? prod / aCol : area ? prod / area : 0) : 0, aCol, aRest, pe: preco && area ? custo / area / preco : 0 };
  }

  function talhaoCost(t, sid) {
    let v = 0;
    costLines(sid).forEach((l) => {
      if (l.orig === "manejo") { const ts = l.m.talhoes || []; if (ts.includes(t.id)) { const a = sum(ts.map((i) => T(i)?.area)); v += a ? l.valor * num(t.area) / a : 0; } }
      else if (l.talhaoId === t.id) v += l.valor;
      else if (!l.talhaoId) { const s = D.safras.find((x) => x.id === l.safraId); if (s && (s.talhoes || []).includes(t.id)) { const a = sum((s.talhoes || []).map((i) => T(i)?.area)); v += a ? l.valor * num(t.area) / a : 0; } }
    });
    return v;
  }

  // Estoque (igual a insMov do app)
  function prodIns(p) {
    if (p.insumoId) { const i = D.insumos.find((x) => x.id === p.insumoId); if (i) return i; }
    const k = nk(p.nome), u = String(p.unid || "").split("/")[0];
    return k ? D.insumos.find((x) => nk(x.nome) === k && (!u || u === x.unid)) : null;
  }
  function insMov(i) {
    const ent = D.estoque.filter((e) => e.insumoId === i.id); const comp = ent.filter((e) => e.tipo !== "ajuste");
    const q = sum(comp.map((e) => num(e.qtd))); const pm = q ? sum(comp.map((e) => num(e.qtd) * num(e.preco))) / q : 0;
    let sai = 0, prev = 0;
    D.manejos.forEach((m) => (m.produtos || []).forEach((p) => { if (prodIns(p) !== i) return; const v = num(p.dose) * manArea(m); if (m.status === "planejado") prev += v; else sai += v; }));
    const entQ = sum(ent.map((e) => num(e.qtd)));
    return { saldo: entQ - sai, prev, pm, valor: Math.max(0, entQ - sai) * pm };
  }

  // Movimentos de caixa (igual a finMov do app)
  function finMov() {
    const out = [];
    const effR = (x) => (x.recebido ? (x.recebidoEm || x.data) : x.data) || "";
    const effC = (x) => (x.pago ? (x.pagoEm || x.data) : x.data) || "";
    D.receitas.forEach((r) => out.push({ col: "receitas", data: effR(r), venc: r.data, cat: r.categoria, desc: r.descricao, quem: r.cliente || "", valor: num(r.valor), ok: !!r.recebido, contaId: r.contaId || "" }));
    D.custos.filter((c) => c.pagamento !== "barter").forEach((c) => out.push({ col: "custos", data: effC(c), venc: c.data, cat: c.categoria, desc: c.descricao, quem: (c.nf && c.nf.fornecedor) || "", valor: -num(c.valor), ok: !!c.pago, contaId: c.contaId || "" }));
    D.estoque.filter((e) => e.tipo !== "ajuste" && num(e.valor)).forEach((e) => { const i = D.insumos.find((x) => x.id === e.insumoId) || {}; out.push({ col: "estoque", data: e.pago === false ? "" : (e.pagoEm || e.data || ""), venc: e.pago === false ? (e.venc || e.data) : e.data, cat: "Estoque: " + (i.tipo || "insumo"), desc: e.descricao || ("Compra de " + (i.nome || "insumo")), quem: e.fornecedor || "", valor: -num(e.valor), ok: e.pago !== false, contaId: e.contaId || "" }); });
    dCompras().forEach((d) => out.push({ col: "diesel", data: d.data || "", venc: d.data, cat: "Combustível", desc: "Compra de diesel", quem: d.fornecedor || "", valor: -dValor(d), ok: true, contaId: d.contaId || "" }));
    return out;
  }
  const saldoConta = (c, ate) => num(c.saldoIni) + sum(finMov().filter((m) => m.ok && m.contaId === c.id && m.data && m.data >= (c.dataIni || "") && m.data <= ate).map((m) => m.valor));

  return { D, T, manArea, manCost, costLines, stats, talhaoCost, insMov, finMov, saldoConta };
}

// Acha uma safra pelo nome (sem acento, parcial). Sem nome: a mais recente.
export function acharSafra(D, nome) {
  const ss = [...D.safras].sort((a, b) => (b.criado || 0) - (a.criado || 0) || String(b.nome || "").localeCompare(String(a.nome || "")));
  if (!nome) return ss[0] || null;
  const q = semAcento(nome);
  return ss.find((s) => semAcento(s.nome) === q) || ss.find((s) => semAcento(s.nome).includes(q)) || ss.find((s) => q.split(/\s+/).every((p) => semAcento(s.nome).includes(p))) || null;
}

// ---------- relatórios (o que vai para a IA, já calculado) ----------
export function rSafras(R, dinheiro) {
  return [...R.D.safras].sort((a, b) => (b.criado || 0) - (a.criado || 0)).map((s) => {
    const st = R.stats(s);
    return {
      safra: s.nome, cultura: s.cultura || "", area_ha: r1(st.area), talhoes: st.tal.map((t) => t.nome),
      producao_sc: r1(st.prod), produtividade_sc_ha: r1(st.sacHa), area_colhida_ha: r1(st.aCol), meta_sc_ha: num(s.meta),
      ...(dinheiro ? {
        custo_realizado: r2(st.custo), custo_por_ha: r2(st.ha), custo_previsto_planejado: r2(st.previsto),
        preco_sc_usado: num(s.preco), receita_estimada: r2(st.receita), receita_e_estimativa: st.est, resultado_estimado: r2(st.res),
        ponto_equilibrio_sc_ha: r1(st.pe),
      } : {}),
    };
  });
}

export function rCustos(R, s, agrupar) {
  const linhas = R.costLines(s.id);
  const st = R.stats(s);
  const grupo = {};
  if (agrupar === "talhao") {
    st.tal.forEach((t) => { const v = R.talhaoCost(t, s.id); grupo[t.nome] = { valor: r2(v), por_ha: r2(num(t.area) ? v / num(t.area) : 0), area_ha: r1(t.area) }; });
  } else {
    linhas.forEach((l) => { const k = agrupar === "mes" ? String(l.data || "sem data").slice(0, 7) : l.categoria; grupo[k] = r2((grupo[k] || 0) + l.valor); });
  }
  const aPagar = R.D.custos.filter((c) => c.safraId === s.id && c.pago === false);
  return { safra: s.nome, area_ha: r1(st.area), total: r2(st.custo), por_ha: r2(st.ha), agrupado_por: agrupar || "categoria", grupos: grupo,
    lancamentos_a_pagar: aPagar.length, valor_a_pagar: r2(sum(aPagar.map((c) => num(c.valor)))) };
}

export function rFinanceiro(R, hoje, dias) {
  const ate = addDias(hoje, dias);
  const mv = R.finMov().filter((m) => !m.ok);
  const fmt = (m) => ({ venc: m.venc, descricao: m.desc, quem: m.quem, valor: r2(Math.abs(m.valor)), tipo: m.valor >= 0 ? "receber" : "pagar" });
  const venc = mv.filter((m) => m.venc && m.venc < hoje).sort((a, b) => a.venc.localeCompare(b.venc));
  const prox = mv.filter((m) => m.venc && m.venc >= hoje && m.venc <= ate).sort((a, b) => a.venc.localeCompare(b.venc));
  const tot = (l, s) => r2(sum(l.filter((m) => (s > 0 ? m.valor >= 0 : m.valor < 0)).map((m) => Math.abs(m.valor))));
  return {
    hoje, ate,
    saldo_contas: R.D.contas.map((c) => ({ conta: c.nome + (c.banco ? " (" + c.banco + ")" : ""), saldo: r2(R.saldoConta(c, hoje)) })),
    vencidos: { a_pagar: tot(venc, -1), a_receber: tot(venc, 1), itens: venc.slice(0, 25).map(fmt) },
    proximos: { a_pagar: tot(prox, -1), a_receber: tot(prox, 1), itens: prox.slice(0, 40).map(fmt) },
  };
}

export function rEstoque(R, dinheiro) {
  return [...R.D.insumos].filter((i) => i.ativo !== false).sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || ""), "pt")).map((i) => {
    const m = R.insMov(i);
    return { produto: i.nome, tipo: i.tipo || "", unidade: i.unid || "", saldo: r2(m.saldo), previsto_em_operacoes_planejadas: r2(m.prev), minimo: num(i.minimo),
      abaixo_do_minimo: num(i.minimo) > 0 && m.saldo < num(i.minimo), ...(dinheiro ? { preco_medio: r2(m.pm), valor_em_estoque: r2(m.valor) } : {}) };
  });
}

export function rContratos(R, safraId, dinheiro) {
  const cs = R.D.contratos.filter((c) => !safraId || c.safraId === safraId);
  const por = {};
  const lista = cs.sort((a, b) => String(b.data || "").localeCompare(String(a.data || ""))).map((c) => {
    const ent = sum((c.entregas || []).map((e) => num(e.sc)));
    const k = c.grao || "Grão"; const g = por[k] || (por[k] = { vendidas_sc: 0, entregues_sc: 0, valor: 0, sc_com_preco: 0 });
    g.vendidas_sc += num(c.sacas); g.entregues_sc += ent; if (num(c.preco)) { g.valor += num(c.sacas) * num(c.preco); g.sc_com_preco += num(c.sacas); }
    return { comprador: c.comprador, numero: c.numero || "", grao: c.grao, tipo: c.tipo || "", sacas: num(c.sacas), entregues_sc: r1(ent), a_entregar_sc: r1(num(c.sacas) - ent),
      entrega_ate: c.entregaFim || "", pagamento: c.pagamento || "", ...(dinheiro ? { preco_sc: num(c.preco) } : {}) };
  });
  const resumo = Object.fromEntries(Object.entries(por).map(([k, g]) => [k, { vendidas_sc: r1(g.vendidas_sc), entregues_sc: r1(g.entregues_sc), a_entregar_sc: r1(g.vendidas_sc - g.entregues_sc),
    ...(dinheiro ? { preco_medio_sc: r2(g.sc_com_preco ? g.valor / g.sc_com_preco : 0), valor_total: r2(g.valor) } : {}) }]));
  return { resumo_por_grao: resumo, contratos: lista.slice(0, 30) };
}

export function rChuvas(R, desde, ate) {
  const l = R.D.chuvas.filter((c) => c.data && c.data >= desde && c.data <= ate).sort((a, b) => a.data.localeCompare(b.data));
  const mes = {};
  l.forEach((c) => { const k = c.data.slice(0, 7); mes[k] = r1((mes[k] || 0) + num(c.mm)); });
  return { desde, ate, total_mm: r1(sum(l.map((c) => num(c.mm)))), dias_com_chuva: new Set(l.filter((c) => num(c.mm) > 0).map((c) => c.data)).size, por_mes: mes,
    ultimas: l.slice(-10).map((c) => ({ data: c.data, mm: num(c.mm), pluviometro: c.pluv || "" })) };
}

export function rRomaneios(R, s) {
  const l = R.D.romaneios.filter((r) => !s || r.safraId === s.id);
  const por = {};
  l.forEach((r) => { const t = R.T(r.talhaoId); const k = t ? t.nome : "Sem talhão"; const g = por[k] || (por[k] = { cargas: 0, liquido_kg: 0, area_ha: t ? num(t.area) : 0 }); g.cargas++; g.liquido_kg += num(r.liquido); });
  const destino = {};
  l.forEach((r) => { const k = r.destino || "Sem destino"; destino[k] = r1((destino[k] || 0) + num(r.liquido) / 60); });
  return { safra: s ? s.nome : "todas", cargas: l.length, liquido_kg: Math.round(sum(l.map((r) => num(r.liquido)))), sacas: r1(sum(l.map((r) => num(r.liquido))) / 60),
    por_talhao: Object.fromEntries(Object.entries(por).map(([k, g]) => [k, { cargas: g.cargas, sacas: r1(g.liquido_kg / 60), sc_ha: g.area_ha ? r1(g.liquido_kg / 60 / g.area_ha) : null }])),
    sacas_por_destino: destino,
    ultimas: [...l].sort((a, b) => String(b.data || "").localeCompare(String(a.data || ""))).slice(0, 8).map((r) => ({ data: r.data, numero: r.numero || "", talhao: R.T(r.talhaoId)?.nome || "", placa: r.placa || "", sacas: r1(num(r.liquido) / 60), destino: r.destino || "" })) };
}

export function rOperacoes(R, desde, tipo) {
  const q = semAcento(tipo || "");
  const l = R.D.manejos.filter((m) => (m.data || "") >= desde && (!q || semAcento(m.tipo).includes(q))).sort((a, b) => String(b.data || "").localeCompare(String(a.data || "")));
  return l.slice(0, 30).map((m) => ({ data: m.data, tipo: m.tipo, situacao: m.status || "", talhoes: (m.talhoes || []).map((i) => R.T(i)?.nome).filter(Boolean), area_ha: r1(R.manArea(m)),
    produtos: (m.produtos || []).map((p) => [p.nome, p.dose ? num(p.dose) + " " + (p.unid || "/ha") : ""].filter(Boolean).join(" ")), safra: R.D.safras.find((s) => s.id === m.safraId)?.nome || "" }));
}

export function rNotas(R, desde, tipo) {
  const l = R.D.notas.filter((n) => !n.teste && (n.data || "") >= desde && (!tipo || tipo === "todas" || (tipo === "emitidas" ? n.origem === "emitida" : n.origem !== "emitida")))
    .sort((a, b) => String(b.data || "").localeCompare(String(a.data || "")) || (b.criado || 0) - (a.criado || 0));
  return { quantidade: l.length, valor_total: r2(sum(l.filter((n) => n.status !== "cancelada").map((n) => num(n.valor)))),
    notas: l.slice(0, 25).map((n) => ({ data: n.data, numero: n.numero || "", situacao: n.status || "", tipo: n.origem === "emitida" ? "emitida" : "recebida",
      quem: n.origem === "emitida" ? (n.dest && n.dest.nome) || "" : (n.emit && n.emit.nome) || "", valor: r2(num(n.valor)), grao: n.grao || "", sacas: n.sacas || null,
      teste_sem_valor_fiscal: n.ambiente === "homologacao", motivo: n.status === "rejeitada" || n.status === "erro" ? n.motivo || "" : undefined })) };
}

export function addDias(ymd, d) {
  const t = new Date(ymd + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + (Number(d) || 0)); return t.toISOString().slice(0, 10);
}
