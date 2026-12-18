// WhatsApp Cloud API (oficial da Meta): conferir a assinatura do webhook, ler as mensagens e responder.
// Docs: developers.facebook.com/docs/whatsapp/cloud-api
// Ainda NÃO publicado (o Danilo escolheu começar pelo Telegram, 18/12/2026). Para ligar: uma função onRequest como a
// assistente-telegram, que confere assinaturaOk() e grava lerMensagens() em chatEntrada, e este cliente em funcoes.js (canal "wa:").
import crypto from "node:crypto";

// O webhook vem assinado com o "App Secret" do app da Meta (cabeçalho X-Hub-Signature-256: sha256=<hmac>)
export function assinaturaOk(rawBody, cabecalho, segredo) {
  if (!segredo || !cabecalho || !rawBody) return false;
  const esperado = "sha256=" + crypto.createHmac("sha256", segredo).update(rawBody).digest("hex");
  const a = Buffer.from(String(cabecalho)), b = Buffer.from(esperado);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Mensagens recebidas no corpo do webhook (ignora avisos de entrega/leitura)
export function lerMensagens(corpo) {
  const out = [];
  for (const e of (corpo && corpo.entry) || []) for (const c of e.changes || []) {
    const v = c.value || {};
    if (c.field && c.field !== "messages") continue;
    const nomes = Object.fromEntries((v.contacts || []).map((x) => [x.wa_id, (x.profile && x.profile.name) || ""]));
    for (const m of v.messages || []) {
      out.push({
        id: String(m.id || ""), de: m.from ? `wa:${m.from}` : "", nome: nomes[m.from] || "", tipo: m.type || "",
        texto: m.type === "text" ? String((m.text && m.text.body) || "")
          : m.type === "button" ? String((m.button && m.button.text) || "")
          : m.type === "interactive" ? String((m.interactive && ((m.interactive.button_reply && m.interactive.button_reply.title) || (m.interactive.list_reply && m.interactive.list_reply.title))) || "") : "",
        em: Number(m.timestamp) * 1000 || Date.now(), telefoneId: (v.metadata && v.metadata.phone_number_id) || "",
      });
    }
  }
  return out.filter((m) => m.id && m.de);
}

// Corta textos longos (limite de 4096 caracteres por mensagem), de preferência numa quebra de linha
export function partes(texto, max = 3800) {
  const t = String(texto || "").trim();
  if (!t) return [];
  const out = [];
  let r = t;
  while (r.length > max) {
    let i = r.lastIndexOf("\n", max);
    if (i < max * 0.5) i = r.lastIndexOf(" ", max);
    if (i < max * 0.5) i = max;
    out.push(r.slice(0, i).trim()); r = r.slice(i).trim();
  }
  if (r) out.push(r);
  return out;
}

export function cliente({ api, telefoneId, token, fetchFn = fetch }) {
  const num = (de) => String(de).replace(/^wa:/, "");
  const url = (p) => `${api.replace(/\/$/, "")}/${telefoneId}/${p}`;
  async function post(p, corpo) {
    const r = await fetchFn(url(p), { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
    const t = await r.text();
    if (!r.ok) { const e = new Error(`WhatsApp ${r.status}: ${t.slice(0, 500)}`); e.status = r.status; throw e; }
    return t ? JSON.parse(t) : {};
  }
  return {
    async texto(para, texto) {
      for (const body of partes(texto)) await post("messages", { messaging_product: "whatsapp", recipient_type: "individual", to: num(para), type: "text", text: { preview_url: false, body } });
    },
    // Marca como lida e mostra "digitando…" enquanto a resposta é preparada
    async lido(msgId) {
      try { await post("messages", { messaging_product: "whatsapp", status: "read", message_id: msgId, typing_indicator: { type: "text" } }); }
      catch (e) { console.warn("lido", e.message); }
    },
    async documento(para, buffer, nome, legenda, mime = "application/pdf") {
      const form = new FormData();
      form.append("messaging_product", "whatsapp");
      form.append("type", mime);
      form.append("file", new Blob([buffer], { type: mime }), nome);
      const r = await fetchFn(url("media"), { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.id) throw new Error(`WhatsApp media ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
      await post("messages", { messaging_product: "whatsapp", to: num(para), type: "document", document: { id: j.id, filename: nome, ...(legenda ? { caption: legenda.slice(0, 1000) } : {}) } });
    },
  };
}
