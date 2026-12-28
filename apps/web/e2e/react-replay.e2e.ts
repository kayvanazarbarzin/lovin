// T-617: the React copy inside Next.js must take over the server's page when a part of it becomes
// ready one turn after React met it (its script file has just arrived). The copy in Next.js 15.5
// lost its place there, reported error #418, built the page again and what was typed was gone; it
// needed a patch of ours, Next.js 16.5.3 does not (T-625). On a real page that moment comes about
// once in 100 slow loads; here a small page meets it every time.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';

const next = dirname(createRequire(import.meta.url).resolve('next/package.json'));
const MODULES = {
  react: 'react/cjs/react.production.js',
  'react-dom': 'react-dom/cjs/react-dom.production.js',
  scheduler: 'scheduler/cjs/scheduler.production.js',
  client: 'react-dom/cjs/react-dom-client.production.js',
};

/** The files Next.js bundles for the browser, as one script that sets `React` and `ReactClient`. */
function reactOfNext() {
  const modules = Object.entries(MODULES).map(([name, file]) => {
    const source = readFileSync(join(next, 'dist/compiled', file), 'utf8');
    return `${JSON.stringify(name)}: (module, exports, require) => {${source}\n}`;
  });
  return `(() => {
    const modules = {${modules.join(',')}};
    const loaded = {};
    const load = (path) => {
      const name = path.replace('next/dist/compiled/', '');
      if (loaded[name]) return loaded[name].exports;
      const module = (loaded[name] = { exports: {} });
      modules[name](module, module.exports, load);
      return module.exports;
    };
    Object.assign(window, { React: load('react'), ReactClient: load('client') });
  })()`;
}

/** Hydrates the page with a part that is still loading and ready one turn after React asks. */
const HYDRATE = `new Promise((resolve) => {
  const { createElement, startTransition } = React;
  const part = createElement('span', null, 'x');
  const loading = { status: 'pending', then(done) { this.done = done; } };
  const arrive = () => {
    loading.status = 'fulfilled';
    loading.done?.(part);
  };
  let asked = 0;
  const lazyPart = {
    $$typeof: Symbol.for('react.lazy'),
    _payload: loading,
    _init() {
      if (loading.status === 'fulfilled') return part;
      if (asked++ === 0) queueMicrotask(arrive);
      throw loading;
    },
  };
  const Ready = () => {
    React.useEffect(() => resolve({ asked, errors }), []);
    return createElement('main', null, createElement('input'), createElement('div', null, lazyPart));
  };
  const errors = [];
  const onRecoverableError = (error) => errors.push(error.message);
  startTransition(() => {
    ReactClient.hydrateRoot(document.querySelector('#root'), createElement(Ready), {
      onRecoverableError,
    });
  });
})`;

test('a part of the page that arrives at the wrong moment keeps the typed text', async ({
  page,
}) => {
  await page.setContent('<div id="root"><main><input><div><span>x</span></div></main></div>');
  const field = page.locator('input');
  await field.fill('typed early');
  await page.addScriptTag({ content: reactOfNext() });
  expect(await page.evaluate(HYDRATE)).toEqual({ asked: 1, errors: [] });
  await expect(field).toHaveValue('typed early');
});
