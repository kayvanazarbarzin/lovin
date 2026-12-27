import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOST_FILES } from './lost-files.ts';

type Listener = (event: object) => void;

/** As much of a script or style element as the inline script uses. */
class File {
  heard: string[] = [];
  after = vi.fn((next: File) => void placed.push(next));
  private readonly loaded: (() => void)[] = [];
  readonly localName: string;
  readonly given: Record<string, string>;
  sheet: object | null = null;
  noModule = false;
  constructor(localName: string, given: Record<string, string> = {}) {
    this.localName = localName;
    this.given = given;
  }
  get src() {
    return this.given['src'] ?? '';
  }
  get href() {
    return this.given['href'] ?? '';
  }
  get rel() {
    return this.given['rel'] ?? '';
  }
  get attributes() {
    return Object.entries(this.given).map(([name, value]) => ({ name, value }));
  }
  setAttribute(name: string, value: string) {
    this.given[name] = value;
  }
  hasAttribute(name: string) {
    return name in this.given;
  }
  addEventListener(_type: 'load', listener: () => void) {
    this.loaded.push(listener);
  }
  dispatchEvent(event: Event) {
    this.heard.push(event.type);
  }
  arrive() {
    for (const listener of this.loaded) listener();
  }
}

const script = (name: string, more = {}) =>
  new File('script', { src: `/_next/static/${name}.js`, ...more });
const style = (name: string) =>
  new File('link', { rel: 'stylesheet', href: `/_next/static/${name}.css` });

let placed: File[];
let listeners: Map<string, Listener>;
const reload = vi.fn();
const button = { addEventListener: vi.fn() };
const notice = { removeAttribute: vi.fn(), querySelector: () => button };

/** Runs the inline script in a page that already holds `files`, `ran` of whose scripts have run. */
function open(files: File[] = [], ran = 0) {
  const document = {
    querySelectorAll: () => files,
    createElement: (name: string) => new File(name),
    getElementById: () => notice,
    addEventListener: (type: string, listener: Listener) => listeners.set(`file ${type}`, listener),
  };
  new Function('document', 'window', 'location', 'addEventListener', LOST_FILES)(
    document,
    ran ? { webpackChunk_N_E: Array.from({ length: ran }) } : {},
    { reload },
    (type: string, listener: Listener) => listeners.set(`page ${type}`, listener),
  );
}

/** The browser's own word about a file; returns whether anybody else gets to hear it. */
function say(type: 'load' | 'error', target: File, isTrusted = true) {
  const stopImmediatePropagation = vi.fn();
  listeners.get(`file ${type}`)?.({ type, target, isTrusted, stopImmediatePropagation });
  return stopImmediatePropagation.mock.calls.length === 0;
}
const pageLoaded = () => listeners.get('page load')?.({});

beforeEach(() => {
  vi.useFakeTimers();
  placed = [];
  listeners = new Map();
  notice.removeAttribute.mockClear();
});
afterEach(() => void vi.useRealTimers());

describe('lost files', () => {
  it('asks again for a lost script and tells its first element when it is there', () => {
    open();
    const lost = script('page', { async: '' });
    expect(say('error', lost)).toBe(false);
    vi.advanceTimersByTime(199);
    expect(placed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(placed.map((file) => file.given)).toEqual([{ src: '/_next/static/page.js', async: '' }]);
    expect(lost.heard).toEqual([]);
    placed[0]?.arrive();
    expect(lost.heard).toEqual(['load']);
    expect(notice.removeAttribute).not.toHaveBeenCalled();
  });

  it('waits longer each time and shows the notice after the fourth try', () => {
    open();
    const lost = script('page');
    say('error', lost);
    for (const wait of [200, 1000, 3000, 10_000]) {
      const before = placed.length;
      vi.advanceTimersByTime(wait - 1);
      expect(placed).toHaveLength(before);
      vi.advanceTimersByTime(1);
      expect(placed).toHaveLength(before + 1);
      expect(notice.removeAttribute).not.toHaveBeenCalled();
      say('error', placed[before] as File);
    }
    expect(notice.removeAttribute).toHaveBeenCalledWith('hidden');
    const [, press] = button.addEventListener.mock.calls[0] as ['click', () => void];
    press();
    expect(reload).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_000);
    expect(placed).toHaveLength(4);
    // The page stays as it is: its loader is not told, or it would open the error page.
    expect(lost.heard).toEqual([]);
  });

  it('tells the loader of a file lost for good when it was asked for by the open page', () => {
    open();
    const lost = script('next-page', { 'data-webpack': '_N_E:chunk-1' });
    say('error', lost);
    for (const [index, wait] of [200, 1000, 3000, 10_000].entries()) {
      vi.advanceTimersByTime(wait);
      say('error', placed[index] as File);
    }
    expect(lost.heard).toEqual(['error']);
  });

  it('leaves other files and events made by scripts alone', () => {
    open();
    expect(say('error', new File('img', { src: '/_next/static/logo.png' }))).toBe(true);
    expect(say('error', new File('script', { src: 'https://meet.example/api.js' }))).toBe(true);
    expect(say('error', new File('link', { rel: 'preload', href: '/_next/static/a.js' }))).toBe(
      true,
    );
    expect(say('error', script('page'), false)).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(placed).toEqual([]);
  });
});

describe('files lost before the script could listen', () => {
  it('asks again for the silent scripts when fewer have run than came', () => {
    const [ran, lost, late] = [script('ran'), script('lost'), script('late')];
    open([ran, lost, late], 1);
    say('load', late);
    pageLoaded();
    vi.advanceTimersByTime(200);
    expect(placed.map((file) => file.src)).toEqual([
      '/_next/static/ran.js',
      '/_next/static/lost.js',
    ]);
  });

  it('asks for nothing when every silent script has run', () => {
    const old = script('polyfills');
    old.noModule = true;
    open([script('one'), script('two'), old], 2);
    pageLoaded();
    vi.advanceTimersByTime(60_000);
    expect(placed).toEqual([]);
  });

  it('asks again for a style sheet that is not there', () => {
    const [there, lost] = [style('there'), style('lost')];
    there.sheet = {};
    open([there, lost]);
    pageLoaded();
    vi.advanceTimersByTime(200);
    expect(placed.map((file) => file.href)).toEqual(['/_next/static/lost.css']);
  });

  it('can stand inside a script element', () => {
    expect(LOST_FILES).not.toMatch(/<\/script|<!--/iu);
  });
});
