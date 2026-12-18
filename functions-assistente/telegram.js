// Telegram Bot API (core.telegram.org/bots/api): ler as atualizações do webhook e responder.
import crypto from "node:crypto";
import { partes } from "./wa.js";

// O Telegram manda o segredo combinado no setWebhook (secret_token) no cabeçalho X-Telegram-Bot-Api-Secret-Token
export function segredoOk(cabecalho, segredo) {
  if (!segredo || !cabecalho) return false;
  const a = Buffer.from(String(cabecalho)), b = Buffer.from(String(segredo));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Mensagem recebida (só conversa particular com o robô; grupos são ignorados)
export function lerAtualizacao(u) {
  const m = u && (u.message || u.edited_message);
  if (!m || !m.chat || m.chat.type !== "private") return null;
  const tipo = m.text != null ? "text" : m.voice || m.audio ? "audio" : m.photo ? "image" : m.document ? "document" : "outro";
  return {
    id: `tg${u.update_id}`, de: `tg:${m.chat.id}`, chat: m.chat.id, msgId: m.message_id,
    nome: [m.from && m.from.first_name, m.from && m.from.last_name].filter(Boolean).join(" "),
    tipo, texto: String(m.text || m.caption || ""), em: (Number(m.date) * 1000) || Date.now(),
  };
}

export function cliente({ token, fetchFn = fetch, api = "https://api.telegram.org" }) {
  const url = (metodo) => `${api}/bot${token}/${metodo}`;
  async function chamar(metodo, corpo) {
    const r = await fetchFn(url(metodo), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) { const e = new Error(`Telegram ${metodo} ${r.status}: ${j.description || ""}`); e.status = r.status; e.descricao = j.description || ""; throw e; }
    return j.result;
  }
  const chatDe = (de) => String(de).replace(/^tg:/, "");
  return {
    async texto(de, texto) {
      for (const t of partes(texto)) {
        // *negrito* e _itálico_ do jeito "Markdown" do Telegram; se o texto tiver um asterisco solto, manda sem formatação
        try { await chamar("sendMessage", { chat_id: chatDe(de), text: t, parse_mode: "Markdown", link_preview_options: { is_disabled: true } }); }
        catch (e) { if (e.status !== 400) throw e; await chamar("sendMessage", { chat_id: chatDe(de), text: t, link_preview_options: { is_disabled: true } }); }
      }
    },
    async lido() {},
    async digitando(de) { try { await chamar("sendChatAction", { chat_id: chatDe(de), action: "typing" }); } catch (e) { console.warn("digitando", e.message); } },
    async documento(de, buffer, nome, legenda, mime = "application/pdf") {
      const form = new FormData();
      form.append("chat_id", chatDe(de));
      if (legenda) form.append("caption", legenda.slice(0, 1000));
      form.append("document", new Blob([buffer], { type: mime }), nome);
      const r = await fetchFn(url("sendDocument"), { method: "POST", body: form });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(`Telegram sendDocument ${r.status}: ${j.description || ""}`);
    },
    // Liga o webhook (chamado uma vez pela função assistente-ligarTelegram)
    ligarWebhook: (urlWebhook, segredo) => chamar("setWebhook", { url: urlWebhook, secret_token: segredo, allowed_updates: ["message"], drop_pending_updates: true }),
    eu: () => chamar("getMe", {}),
  };
}
