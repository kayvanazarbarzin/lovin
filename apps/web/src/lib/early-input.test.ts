import { beforeEach, describe, expect, it } from 'vitest';
import { EARLY_INPUT } from './early-input.ts';

type Listener = (event: { target: unknown; isTrusted?: boolean }) => void;

class Field extends EventTarget {
  isConnected = true;
  known: string | undefined;
  told: string[] = [];
  _valueTracker = { setValue: (value: string) => void (this.known = value) };
  readonly tagName: string;
  readonly type: string;
  value: string;
  checked: boolean;
  constructor(tagName: string, type: string, value: string, checked = false) {
    super();
    this.tagName = tagName;
    this.type = type;
    this.value = value;
    this.checked = checked;
    for (const name of ['input', 'change', 'click'])
      this.addEventListener(name, () => this.told.push(name));
  }
  hydrate() {
    Object.assign(this, { __reactProps$test: {} });
  }
}

const listeners = new Map<string, Listener>();
let tick: (() => void) | undefined;

/** The browser's change of `field`, then what the script does at its next check. */
const change = (field: object) => listeners.get('input')?.({ target: field });

beforeEach(() => {
  listeners.clear();
  tick = undefined;
  new Function('addEventListener', 'setInterval', 'clearInterval', EARLY_INPUT)(
    (name: string, listener: Listener) => listeners.set(name, listener),
    (check: () => void) => {
      tick = check;
      return 1;
    },
    () => {
      tick = undefined;
    },
  );
});

describe('early input', () => {
  it('tells React of a text typed before hydration, once and only when React is there', () => {
    const field = new Field('INPUT', 'password', 'secret');
    change(field);
    tick?.();
    expect(field.told).toEqual([]);
    field.hydrate();
    tick?.();
    expect(field.told).toEqual(['input']);
    expect(field.known).not.toBe('secret');
    expect(field.value).toBe('secret');
    expect(tick).toBeUndefined();
  });

  it.each([
    ['a cleared text', new Field('TEXTAREA', 'textarea', ''), 'input', '.'],
    ['a ticked box', new Field('INPUT', 'checkbox', 'on', true), 'click', 'false'],
    ['a picked option', new Field('INPUT', 'radio', 'on', true), 'click', 'false'],
    ['a chosen entry', new Field('SELECT', 'select-one', 'viewer'), 'change', 'viewer.'],
    ['a chosen file', new Field('INPUT', 'file', 'a.pdf'), 'change', 'a.pdf.'],
  ])('uses the event React listens to for %s', (_name, field, type, known) => {
    change(field);
    field.hydrate();
    tick?.();
    expect(field.told).toEqual([type]);
    expect(field.known).toBe(known);
  });

  it('gives back what React cleared while it was told of an earlier field', () => {
    const group = new Field('INPUT', 'text', 'sales');
    const role = new Field('SELECT', 'select-one', 'viewer');
    const box = new Field('INPUT', 'checkbox', 'on', true);
    for (const field of [group, role, box]) {
      change(field);
      field.hydrate();
    }
    group.addEventListener('input', () => {
      role.value = '';
      box.checked = false;
    });
    const seen: unknown[] = [];
    role.addEventListener('change', () => seen.push(role.value));
    box.addEventListener('click', () => seen.push(box.checked));
    tick?.();
    expect(seen).toEqual(['viewer', true]);
    expect(tick).toBeUndefined();
  });

  it('tries again while React stops the event on its way', () => {
    const field = new Field('INPUT', 'text', 'x');
    const deliver = field.dispatchEvent.bind(field);
    field.dispatchEvent = () => true;
    change(field);
    field.hydrate();
    tick?.();
    expect(field.told).toEqual([]);
    field.dispatchEvent = deliver;
    tick?.();
    expect(field.told).toEqual(['input']);
  });

  it('tells React at once when a button is pressed before the next check', () => {
    const [name, box] = [new Field('INPUT', 'text', 'x'), new Field('INPUT', 'checkbox', 'on')];
    for (const field of [name, box]) change(field);
    listeners.get('click')?.({ target: {}, isTrusted: true });
    expect(name.told).toEqual([]);
    for (const field of [name, box]) field.hydrate();
    listeners.get('click')?.({ target: {}, isTrusted: false });
    expect(name.told).toEqual([]);
    listeners.get('click')?.({ target: box, isTrusted: true });
    expect([name.told, box.told]).toEqual([[], []]);
    listeners.get('submit')?.({ target: {}, isTrusted: true });
    expect([name.told, box.told]).toEqual([['input'], ['click']]);
    expect(tick).toBeUndefined();
  });

  it('leaves hydrated fields, other elements and removed fields alone', () => {
    const ready = new Field('INPUT', 'text', 'x');
    ready.hydrate();
    change(ready);
    change(new Field('DIV', '', 'x'));
    expect(tick).toBeUndefined();
    const removed = new Field('INPUT', 'text', 'x');
    change(removed);
    removed.isConnected = false;
    removed.hydrate();
    tick?.();
    expect(removed.told).toEqual([]);
    expect(tick).toBeUndefined();
  });
});
