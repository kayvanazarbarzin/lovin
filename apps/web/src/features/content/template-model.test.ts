import { describe, expect, it } from 'vitest';
import { defaultLayout, isLayout, isPending, type Render } from './template-model.ts';

describe('template layout', () => {
  it('starts images large and pages at body size, both valid', () => {
    expect(defaultLayout('story').font_size).toBe(48);
    expect(defaultLayout('email').font_size).toBe(16);
    expect(isLayout(defaultLayout('landing'))).toBe(true);
  });

  it('refuses bad colours, sizes and alignments', () => {
    const layout = defaultLayout('post');
    expect(isLayout({ ...layout, accent: 'red' })).toBe(false);
    expect(isLayout({ ...layout, font_size: 11 })).toBe(false);
    expect(isLayout({ ...layout, align: 'end' as 'start' })).toBe(false);
  });

  it('treats queued and running renders as pending', () => {
    const render = { status: 'running' } as Render;
    expect(isPending(render)).toBe(true);
    expect(isPending({ ...render, status: 'failed' })).toBe(false);
  });
});
