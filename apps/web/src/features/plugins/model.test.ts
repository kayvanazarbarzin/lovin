import { describe, expect, it } from 'vitest';
import { framable, frameSourcePolicy, PLUGIN_ID } from './model.ts';

describe('plugin UI slots (T-547)', () => {
  const web = new URL('https://lavin.example.ir');

  it('frames a plugin origin of its own host, never Lavin’s host or a URL with a path', () => {
    expect(framable('https://notes.plugins.example.net', web)).toBe(true);
    expect(framable('http://127.0.0.1:9101', new URL('http://localhost:3000'))).toBe(true);
    expect(framable('https://lavin.example.ir', web)).toBe(false);
    expect(framable('https://lavin.example.ir:8443', web)).toBe(false);
    expect(framable('https://notes.example.net/slots', web)).toBe(false);
    expect(framable("https://a.example.net 'unsafe-inline'", web)).toBe(false);
    expect(framable('javascript:alert(1)', web)).toBe(false);
  });

  it('lists the plugin origins in frame-src after self', () => {
    expect(frameSourcePolicy([])).toBe("frame-src 'self'");
    expect(frameSourcePolicy(['https://a.example.net', 'http://127.0.0.1:9101'])).toBe(
      "frame-src 'self' https://a.example.net http://127.0.0.1:9101",
    );
  });

  it('takes only plugin ids in the registry form', () => {
    expect(PLUGIN_ID.test('acme.lead-sync')).toBe(true);
    expect(PLUGIN_ID.test('../admin')).toBe(false);
    expect(PLUGIN_ID.test('Acme')).toBe(false);
  });
});
