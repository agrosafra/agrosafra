// AgroSafra: idioma do app (Português padrão, Español opcional).
// A escolha fica salva no aparelho (localStorage). Sem escolha, usa o idioma do navegador.
// Em espanhol, carrega o dicionário i18n-es.js e traduz o que aparece na tela (textos, dicas, avisos e PDFs).
// Os dados salvos (culturas, categorias, tipos) continuam em português no banco: só a tela muda.
(function () {
  var K = 'agrosafra-idioma', lang = null;
  try { lang = localStorage.getItem(K); } catch (e) {}
  if (lang !== 'pt' && lang !== 'es') lang = /^es\b/i.test(navigator.language || '') ? 'es' : 'pt';
  var I = window.I18N = {
    lang: lang,
    t: function (s) { return s; },
    set: function (l) { try { localStorage.setItem(K, l); } catch (e) {} location.reload(); },
    // Seletor pronto para colocar em qualquer tela (os nomes dos idiomas não são traduzidos)
    picker: function () {
      return '<span class="lang" data-noi18n>' + [['pt', 'Português'], ['es', 'Español']].map(function (x) {
        return '<button type="button" class="lk' + (x[0] === lang ? ' on' : '') + '" data-lang="' + x[0] + '">' + x[1] + '</button>';
      }).join(' · ') + '</span>';
    }
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-lang]');
    if (!b) return;
    e.preventDefault();
    if (b.dataset.lang !== I.lang) I.set(b.dataset.lang);
  }, true);
  if (lang !== 'es') return;
  document.documentElement.lang = 'es';

  I.init = function (DATA) {
    var D = new Map(), PH = new Map(), ES = new Set();
    var cap = function (s) { return s.charAt(0).toUpperCase() + s.slice(1); };
    Object.keys(DATA).forEach(function (k) {
      var v = DATA[k]; D.set(k, v); ES.add(v);
      if (/^[a-zà-ú]/.test(k)) { var K2 = cap(k); if (!D.has(K2)) { D.set(K2, cap(v)); ES.add(cap(v)); } }
    });
    // Palavras que existem em espanhol não são trocadas no meio de um texto (para não estragar o que o usuário escreveu)
    var esWords = new Set();
    ES.forEach(function (v) { v.split(/[^\p{L}]+/u).forEach(function (w) { if (w) esWords.add(w); }); });
    var CURTAS = { em: 1, com: 1, na: 1, nas: 1, do: 1, ao: 1, ou: 1, sem: 1, um: 1, uma: 1, dia: 1, ano: 1, 'já': 1, 'até': 1, 'não': 1, 'mês': 1, Em: 1, Com: 1, Na: 1, Do: 1, Sem: 1, Um: 1, Uma: 1 };
    var EXTRA = { em: 'en', com: 'con', na: 'en la', nas: 'en las', do: 'del', ao: 'al', ou: 'o', sem: 'sin', um: 'un', uma: 'una', 'já': 'ya', 'até': 'hasta', 'não': 'no', 'mês': 'mes', pela: 'por la', pelo: 'por el', pelos: 'por los', pelas: 'por las', 'à': 'a la', 'às': 'a las', e: 'y', 'é': 'es', mais: 'más', 'há': 'hace' };
    Object.keys(EXTRA).forEach(function (k) { PH.set(k, EXTRA[k]); });
    D.forEach(function (v, k) {
      if (k === v) return;
      var multi = /\s/.test(k);
      if (!multi) {
        if (k.length <= 3 && !CURTAS[k]) return;
        if (esWords.has(k)) return;
      }
      if (!PH.has(k)) PH.set(k, v);
    });
    var keys = Array.from(PH.keys()).sort(function (a, b) { return b.length - a.length; });
    var reEsc = function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
    var RE = new RegExp('(?<![\\p{L}\\d])(?:' + keys.map(reEsc).join('|') + ')(?![\\p{L}\\d])', 'gu');
    var MES = { jan: 'ene', fev: 'feb', abr: 'abr', mai: 'may', ago: 'ago', set: 'sep', out: 'oct', dez: 'dic' };
    var RE_MES = /(?<![\p{L}])(jan|fev|abr|mai|ago|set|out|dez)(?=[\s/.\-]?\d|\.?$)/gu;

    function tr(s) {
      if (!s || typeof s !== 'string') return s;
      var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s), core = m[2];
      if (!core || !/\p{L}/u.test(core)) return s;
      var r = D.get(core);
      if (r == null) {
        var c2 = core.replace(/\s+/g, ' ');
        r = D.get(c2);
        if (r == null) {
          var p = /^(.*?)([.!?:…]+)$/.exec(c2);
          if (p && D.has(p[1])) r = D.get(p[1]) + p[2];
        }
        if (r == null) {
          if (ES.has(c2)) return s;
          r = c2.replace(RE, function (w) { return PH.get(w); }).replace(RE_MES, function (w) { return MES[w] || w; });
          // pergunta em espanhol abre com ¿
          if (/\?$/.test(r) && !/[¿]/.test(r) && /^(Eliminar|Cancelar|Quitar)\b/.test(r)) r = '¿' + r;
        }
      }
      return m[1] + r + m[3];
    }
    I.t = tr;

    var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, NOSCRIPT: 1, CODE: 1, PRE: 1 };
    var ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
    var done = new WeakMap();
    function txt(n) {
      if (done.get(n) === n.data) return;
      var o = tr(n.data);
      done.set(n, o);
      if (o !== n.data) n.data = o;
    }
    function attrs(el) {
      for (var i = 0; i < ATTRS.length; i++) {
        var a = ATTRS[i], v = el.getAttribute(a);
        if (!v) continue;
        var mk = '_i18n_' + a;
        if (el[mk] === v) continue;
        var o = tr(v); el[mk] = o;
        if (o !== v) el.setAttribute(a, o);
      }
      if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit') && el.value && el._i18n_v !== el.value) { el._i18n_v = el.value = tr(el.value); }
    }
    function blocked(el) {
      for (var p = el; p && p.nodeType === 1; p = p.parentNode) {
        if (SKIP[p.nodeName] || p.hasAttribute('data-noi18n') || p.isContentEditable) return true;
      }
      return false;
    }
    var filter = { acceptNode: function (x) {
      if (x.nodeType !== 1) return NodeFilter.FILTER_ACCEPT;
      if (x.nodeName === 'TEXTAREA') { attrs(x); return NodeFilter.FILTER_REJECT; }
      return SKIP[x.nodeName] || x.hasAttribute('data-noi18n') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    } };
    function walk(root) {
      if (root.nodeType === 3) { if (root.parentNode && !blocked(root.parentNode)) txt(root); return; }
      if (root.nodeType !== 1) return;
      if (root.nodeName === 'TEXTAREA') { if (!blocked(root.parentNode)) attrs(root); return; }
      if (blocked(root)) return;
      attrs(root);
      var tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, filter), x;
      while ((x = tw.nextNode())) { if (x.nodeType === 3) txt(x); else attrs(x); }
    }
    I.walk = walk;
    new MutationObserver(function (rs) {
      for (var i = 0; i < rs.length; i++) {
        var r = rs[i];
        if (r.type === 'childList') { for (var j = 0; j < r.addedNodes.length; j++) walk(r.addedNodes[j]); }
        else if (r.type === 'characterData') { if (r.target.parentNode && !blocked(r.target.parentNode)) txt(r.target); }
        else if (r.type === 'attributes' && !blocked(r.target.nodeName === 'TEXTAREA' ? r.target.parentNode : r.target)) attrs(r.target);
      }
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS.concat(['value']) });
    if (document.body) walk(document.documentElement);
    else document.addEventListener('DOMContentLoaded', function () { walk(document.documentElement); });

    // Janelas do navegador (alert, confirm, prompt)
    ['alert', 'confirm', 'prompt'].forEach(function (f) {
      var o = window[f];
      window[f] = function (msg, def) { return o.call(window, tr(String(msg == null ? '' : msg)), def); };
    });
    // PDFs (jsPDF): traduz o texto escrito no arquivo
    var _j;
    function patch(j) {
      try {
        var J = j && j.jsPDF;
        if (!J || J._i18n) return;
        var P = function () {
          var d = new (Function.prototype.bind.apply(J, [null].concat(Array.prototype.slice.call(arguments))))();
          var t0 = d.text;
          d.text = function (t) {
            var a = Array.prototype.slice.call(arguments);
            if (typeof t === 'string') a[0] = tr(t);
            else if (Array.isArray(t)) a[0] = t.map(function (x) { return typeof x === 'string' ? tr(x) : x; });
            return t0.apply(this, a);
          };
          return d;
        };
        P._i18n = 1; P.API = J.API; P.prototype = J.prototype;
        Object.keys(J).forEach(function (k) { if (!(k in P)) P[k] = J[k]; });
        j.jsPDF = P;
      } catch (e) {}
    }
    try {
      Object.defineProperty(window, 'jspdf', { configurable: true, get: function () { patch(_j); return _j; }, set: function (v) { _j = v; patch(v); } });
    } catch (e) {}
  };
  document.write('<script src="/i18n-es.js" charset="utf-8"><\/script>');
})();
