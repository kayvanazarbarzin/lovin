type Field = (HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) & {
  /** React's own note of the last value it knows; it ignores an event that brings no new one. */
  _valueTracker?: { setValue: (value: string) => void };
};

/** Runs in the browser from its source text, so it may use nothing from outside its own body. */
function tellReactOfEarlyInput() {
  const waiting = new Map<Field, { value: string; checked: boolean }>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const hydrated = (field: Field) =>
    Object.keys(field).some((key) => key.startsWith('__reactProps$'));
  const delivered = (event: Event) => waiting.delete(event.target as Field);
  /** Repeats the change as the event React listens to for this kind of field. */
  const tell = (field: Field, { value, checked }: { value: string; checked: boolean }) => {
    const ticked = 'checked' in field && ['checkbox', 'radio'].includes(field.type);
    const file = field.type === 'file';
    if (ticked) field.checked = checked;
    else if (!file && field.value !== value) field.value = value;
    field._valueTracker?.setValue(ticked ? String(!checked) : `${value}.`);
    const type = ticked ? 'click' : file || field.tagName === 'SELECT' ? 'change' : 'input';
    field.addEventListener(type, delivered, { once: true });
    field.dispatchEvent(new Event(type, { bubbles: true }));
  };
  const check = () => {
    for (const [field, typed] of [...waiting])
      if (!field.isConnected) waiting.delete(field);
      else if (hydrated(field)) tell(field, typed);
    if (waiting.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
  const fields = ['INPUT', 'SELECT', 'TEXTAREA'];
  const note = ({ target }: Event) => {
    const field = target as Field;
    if (!fields.includes(field.tagName)) return;
    if (hydrated(field) && !waiting.has(field)) return;
    waiting.delete(field);
    waiting.set(field, { value: field.value, checked: 'checked' in field && field.checked });
    timer ??= setInterval(check, 100);
  };
  // A button pressed between two checks would send the old values, so React is told before it hears
  // of the press. Not when a box is pressed: the redraw would take its new tick back.
  const tellNow = ({ isTrusted, target }: Event) =>
    isTrusted && !fields.includes((target as Field).tagName) && check();
  addEventListener('input', note, true);
  addEventListener('change', note, true);
  addEventListener('click', tellNow, true);
  addEventListener('submit', tellNow, true);
}

/**
 * Inline script of the root layout (T-616). React keeps what was typed or chosen before it hydrated
 * a field, but does not tell the component: the field looks filled while its form sends the old,
 * often empty, value. The script notes such changes and repeats them in the same order once React
 * owns the fields. Telling React of one field redraws the form and empties the others, so each gets
 * its noted value back first; a field that still has it is not written, which keeps the caret and
 * a phone keyboard's composition. While a part of the page is still loading, React stops the event
 * before it reaches the field; the script then tries again. React's experimental build repeats such
 * changes by itself: when the stable one does, this file can go.
 */
export const EARLY_INPUT = `(${tellReactOfEarlyInput.toString()})()`;
