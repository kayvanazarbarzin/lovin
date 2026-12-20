// T-578: the choices a record picker shows — the "none" choice first, then the current pick when
// the shown records do not include it (so a search never drops what is selected), then the shown
// records (the search's matches, else the starting choices), each value once.

/** A choice of a select: the record id and its name. */
export interface Option {
  value: string;
  label: string;
}

export interface PickerInput {
  empty?: Option | undefined;
  shown: Option[];
  picked: Option | null;
}

export function pickerOptions({ empty, shown, picked }: PickerInput): Option[] {
  const head = empty ? [empty] : [];
  const rest = shown.filter((option) => option.value !== empty?.value);
  const kept =
    picked && picked.value && !rest.some((option) => option.value === picked.value) ? [picked] : [];
  return [...head, ...kept, ...rest];
}

/** The option of `value` among the lists, earliest first; null when none has it. */
export function optionOf(value: string, ...lists: (Option[] | Option | null)[]): Option | null {
  for (const list of lists) {
    const found = (Array.isArray(list) ? list : list ? [list] : []).find(
      (option) => option.value === value,
    );
    if (found) return found;
  }
  return null;
}
