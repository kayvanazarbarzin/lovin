// SPDX-License-Identifier: MIT-0
// The sample's slot page (T-549, docs/plugins/ui-slots.md). It asks Lavin for its context over a
// MessageChannel, then posts the one-time context token in a form to this plugin's own server,
// which checks it and answers with the slot's page. The token never goes into a URL.
/* global document, window, MessageChannel, setTimeout */
const status = document.getElementById('status');
const slot = status.dataset.slot;
const lavinOrigin = status.dataset.lavinOrigin || '*';
let opened = false;

function open(context) {
  if (opened || !context || context.type !== 'lavin.plugin.context' || context.slot !== slot) return;
  opened = true;
  const form = document.createElement('form');
  form.method = 'post';
  form.action = '/slots/' + slot;
  for (const [name, value] of [
    ['token', context.token],
    ['locale', context.locale],
    ['dir', context.dir],
  ]) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = String(value ?? '');
    form.append(input);
  }
  document.body.append(form);
  form.submit();
}

// Lavin may still be loading: ask again, with a new channel each time, until it answers.
function ask() {
  if (opened) return;
  const channel = new MessageChannel();
  channel.port1.onmessage = (event) => open(event.data);
  window.parent.postMessage({ type: 'lavin.plugin.ready' }, lavinOrigin, [channel.port2]);
  setTimeout(ask, 300);
}

ask();
