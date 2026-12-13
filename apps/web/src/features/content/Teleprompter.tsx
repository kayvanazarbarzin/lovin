'use client';
// Teleprompter (T-518, CNT-011): the lines of a script draft in large type on a dark screen,
// scrolling at the chosen speed (lines per second) once started; font size, speed and a mirror for
// a beam-splitter glass are set beside it, and the space key starts or pauses. Nothing moves until
// the reader presses start, and the text can still be scrolled by hand.
import { Button } from '@lavin/ui';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useT } from '../shell/LocaleProvider.tsx';
import { FONT, lineHeight, nextOffset, SPEED } from './teleprompter-model.ts';

function Range(props: {
  label: string;
  value: number;
  bounds: { min: number; max: number; step: number };
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      <span>
        {props.label}: <output dir="ltr">{props.value}</output>
      </span>
      <input
        type="range"
        min={props.bounds.min}
        max={props.bounds.max}
        step={props.bounds.step}
        value={props.value}
        onChange={(event) => props.onChange(Number(event.target.value))}
      />
    </label>
  );
}

function useScroll(screen: RefObject<HTMLDivElement | null>, speed: number, fontSize: number) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    // scrollTop snaps to whole pixels, so a slow speed would never move or a fast one would run
    // ahead: the exact offset lives here and is taken from the screen again after a hand scroll.
    let offset = screen.current?.scrollTop ?? 0;
    let frame = requestAnimationFrame(function step(now) {
      const element = screen.current;
      if (element) {
        const max = element.scrollHeight - element.clientHeight;
        if (Math.abs(element.scrollTop - offset) >= 1) offset = element.scrollTop;
        offset = nextOffset(offset, { speed, fontSize, elapsedMs: now - last, max });
        element.scrollTop = offset;
        if (offset >= max) setPlaying(false);
      }
      last = now;
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, fontSize, screen]);
  return { playing, setPlaying };
}

function useTeleprompter() {
  const screen = useRef<HTMLDivElement>(null);
  const [fontSize, setFontSize] = useState<number>(FONT.initial);
  const [speed, setSpeed] = useState<number>(SPEED.initial);
  const [mirror, setMirror] = useState(false);
  const { playing, setPlaying } = useScroll(screen, speed, fontSize);
  const restart = () => {
    setPlaying(false);
    screen.current?.scrollTo({ top: 0 });
  };
  const toggle = () => setPlaying(!playing);
  return {
    screen,
    fontSize,
    setFontSize,
    speed,
    setSpeed,
    mirror,
    setMirror,
    playing,
    toggle,
    restart,
  };
}

function Controls({ prompter }: { prompter: ReturnType<typeof useTeleprompter> }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-end gap-6">
      <Range
        label={t('teleprompter.fontSize')}
        value={prompter.fontSize}
        bounds={FONT}
        onChange={prompter.setFontSize}
      />
      <Range
        label={t('teleprompter.speed')}
        value={prompter.speed}
        bounds={SPEED}
        onChange={prompter.setSpeed}
      />
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={prompter.mirror}
          onChange={(event) => prompter.setMirror(event.target.checked)}
        />
        {t('teleprompter.mirror')}
      </label>
      <Button onClick={prompter.toggle} aria-pressed={prompter.playing}>
        {prompter.playing ? t('teleprompter.pause') : t('teleprompter.start')}
      </Button>
      <Button variant="secondary" onClick={prompter.restart}>
        {t('teleprompter.restart')}
      </Button>
    </div>
  );
}

export function Teleprompter(props: { lines: string[] }) {
  const t = useT();
  const prompter = useTeleprompter();
  const { fontSize, mirror } = prompter;
  return (
    <div className="flex flex-col gap-4">
      <Controls prompter={prompter} />
      <div
        ref={prompter.screen}
        role="region"
        aria-label={t('teleprompter.screen')}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key !== ' ') return;
          event.preventDefault();
          prompter.toggle();
        }}
        className="h-[70vh] overflow-y-auto rounded-control bg-black px-8 py-[35vh] text-white"
        style={{ fontSize, lineHeight, transform: mirror ? 'scaleX(-1)' : undefined }}
      >
        {props.lines.map((line, index) => (
          <p key={index} dir="auto" className="mb-[0.5em] text-center">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}

/** The draft page's way in, shown for video scripts. */
export function TeleprompterLink(props: { draftId: string }) {
  const t = useT();
  return (
    <a className="text-sm underline" href={`/content/drafts/${props.draftId}/teleprompter`}>
      {t('teleprompter.open')}
    </a>
  );
}
