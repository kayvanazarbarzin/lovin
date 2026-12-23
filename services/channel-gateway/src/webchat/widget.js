// Lavin webchat widget (T-208). Embed on an allowed site:
//   <script src="https://<lavin-host>/public/webchat/widget.js" data-account="<account alias>" defer></script>
// Plain script, no dependencies, no eval/innerHTML: all text goes in through textContent, styles
// through a constructed stylesheet, so it also runs under the host page's CSP. Persian/RTL first;
// labels and the consent text come from the server (i18n). The visitor token lives in
// sessionStorage of the host page for this tab only.
/* global document, fetch, crypto, sessionStorage, setInterval, clearInterval, CSSStyleSheet, URL */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || !script.dataset.account) return;
  var base =
    new URL(script.src).origin + '/public/webchat/' + encodeURIComponent(script.dataset.account);
  var storageKey = 'lavin-webchat:' + script.dataset.account;
  var state = { token: sessionStorage.getItem(storageKey), last: null, seen: {}, timer: null };
  var css =
    ':host{all:initial;position:fixed;inset-block-end:16px;inset-inline-end:16px;z-index:2147483000;' +
    'font-family:Vazirmatn,Tahoma,sans-serif;direction:rtl}' +
    'button{font:inherit;cursor:pointer;border:0;border-radius:8px;padding:8px 14px;background:#0f766e;color:#fff;touch-action:manipulation}' +
    'button:hover{background:#115e59}' +
    ':focus-visible{outline:2px solid #0f766e;outline-offset:2px}header :focus-visible{outline-color:#fff}' +
    '.panel{display:none;flex-direction:column;inline-size:min(320px,calc(100vw - 32px));block-size:min(440px,calc(100vh - 32px));background:#fff;' +
    'border:1px solid #d0d7e2;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.15);overflow:hidden}' +
    '.open .panel{display:flex}.open .launcher{display:none}' +
    'header{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:#0f766e;color:#fff}' +
    'header button{background:transparent;padding:4px 8px}' +
    '.log{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:12px;display:flex;flex-direction:column;gap:8px;background:#f6f8fb}' +
    '.msg{max-inline-size:80%;padding:8px 10px;border-radius:10px;white-space:pre-wrap;overflow-wrap:anywhere;color:#111}' +
    '.in{align-self:flex-start;background:#d5efeb}.out{align-self:flex-end;background:#fff;border:1px solid #d0d7e2}' +
    '.consent{padding:12px;display:flex;flex-direction:column;gap:8px;color:#111;font-size:14px}' +
    'form{display:none;gap:6px;padding:8px;border-block-start:1px solid #d0d7e2}.ready form{display:flex}.ready .consent{display:none}' +
    'input{flex:1;min-inline-size:0;font:inherit;padding:8px;border:1px solid #d0d7e2;border-radius:8px}' +
    '.error{color:#b00020;font-size:13px;padding:0 12px 8px;min-block-size:1em}';

  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function call(method, path, body) {
    var headers = { 'content-type': 'application/json' };
    if (state.token) headers.authorization = 'Bearer ' + state.token;
    return fetch(base + path, {
      method: method,
      mode: 'cors',
      credentials: 'omit',
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (response) {
      if (!response.ok) throw new Error(String(response.status));
      return response.status === 204 ? null : response.json();
    });
  }

  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    var hex = Array.prototype.map
      .call(bytes, function (b) {
        return (b + 256).toString(16).slice(1);
      })
      .join('');
    return (
      hex.slice(0, 8) +
      '-' +
      hex.slice(8, 12) +
      '-' +
      hex.slice(12, 16) +
      '-' +
      hex.slice(16, 20) +
      '-' +
      hex.slice(20)
    );
  }

  function attachStyles(root) {
    if (root.adoptedStyleSheets && typeof CSSStyleSheet === 'function') {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [sheet];
    } else root.appendChild(element('style', '', css));
  }

  /** Header, message log, consent box, form and error line of the open panel. */
  function buildPanel(config, ui) {
    var labels = config.labels;
    var panel = element('section', 'panel');
    panel.setAttribute('aria-label', labels.title);
    var header = element('header');
    header.appendChild(element('strong', '', labels.title));
    ui.close = element('button', '', labels.close);
    header.appendChild(ui.close);
    ui.log = element('div', 'log');
    ui.log.setAttribute('aria-live', 'polite');
    var consent = element('div', 'consent');
    consent.appendChild(element('p', '', config.consent_text));
    ui.accept = element('button', 'accept', labels.consent_accept);
    consent.appendChild(ui.accept);
    ui.form = element('form');
    ui.input = element('input');
    ui.input.placeholder = labels.placeholder;
    ui.input.maxLength = 2000;
    ui.input.autocomplete = 'off';
    ui.input.setAttribute('aria-label', labels.placeholder);
    ui.form.appendChild(ui.input);
    ui.form.appendChild(element('button', 'send', labels.send));
    ui.error = element('div', 'error');
    ui.error.setAttribute('role', 'status');
    [header, ui.log, consent, ui.form, ui.error].forEach(function (part) {
      panel.appendChild(part);
    });
    return panel;
  }

  function build(config) {
    var host = element('div');
    host.setAttribute('data-testid', 'lavin-webchat');
    var root = host.attachShadow({ mode: 'open' });
    attachStyles(root);
    var ui = { labels: config.labels };
    ui.frame = element('div', state.token ? 'frame ready' : 'frame');
    ui.launcher = element('button', 'launcher', config.labels.open);
    ui.frame.appendChild(ui.launcher);
    ui.frame.appendChild(buildPanel(config, ui));
    root.appendChild(ui.frame);
    document.body.appendChild(host);
    return ui;
  }

  function render(ui, messages) {
    messages.forEach(function (message) {
      state.last = message.at;
      if (state.seen[message.id]) return;
      state.seen[message.id] = true;
      // `in` = from the visitor; shown on the visitor's own side.
      var bubble = element(
        'div',
        'msg ' + (message.direction === 'in' ? 'out' : 'in'),
        message.text || '',
      );
      bubble.setAttribute('data-direction', message.direction);
      ui.log.appendChild(bubble);
    });
    ui.log.scrollTop = ui.log.scrollHeight;
  }

  function poll(ui) {
    if (!state.token) return;
    var query = state.last ? '?after=' + encodeURIComponent(state.last) : '';
    call('GET', '/messages' + query)
      .then(function (result) {
        render(ui, result.messages);
      })
      .catch(function () {});
  }

  function wireOpenClose(ui) {
    ui.launcher.addEventListener('click', function () {
      ui.frame.classList.add('open');
      // The launcher disappears, so the keyboard moves into the panel (and back on close).
      (state.token ? ui.input : ui.accept).focus();
      poll(ui);
      state.timer =
        state.timer ||
        setInterval(function () {
          poll(ui);
        }, 2000);
    });
    ui.close.addEventListener('click', function () {
      ui.frame.classList.remove('open');
      ui.launcher.focus();
      clearInterval(state.timer);
      state.timer = null;
    });
  }

  function failed(ui) {
    return function () {
      ui.error.textContent = ui.labels.error;
    };
  }

  function wire(ui) {
    wireOpenClose(ui);
    ui.accept.addEventListener('click', function () {
      call('POST', '/sessions', { consent: true })
        .then(function (session) {
          state.token = session.token;
          sessionStorage.setItem(storageKey, session.token);
          ui.frame.classList.add('ready');
          ui.input.focus();
        })
        .catch(failed(ui));
    });
    ui.form.addEventListener('submit', function (event) {
      event.preventDefault();
      var text = ui.input.value.trim();
      if (!text) return;
      ui.error.textContent = '';
      call('POST', '/messages', { text: text, client_msg_id: newId() })
        .then(function () {
          ui.input.value = '';
          poll(ui);
        })
        .catch(failed(ui));
    });
  }

  call('GET', '/config')
    .then(function (config) {
      wire(build(config));
    })
    .catch(function () {});
})();
