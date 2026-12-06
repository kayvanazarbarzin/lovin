'use client';
// Brand Core page (T-312): brands in scope, the selected brand's versions with their steps, a diff
// of two versions and the editor. After a step the page is re-read from the API (server wins).
import { t, type MessageKey } from '@lavin/i18n';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { coreStep, saveCore } from '../../app/(app)/content/brands/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { problemText } from './problems.ts';
import {
  EMPTY_SECTIONS,
  toForm,
  type Brand,
  type CoreForm,
  type CoreStep,
  type CoreVersion,
} from './brand-model.ts';
import { CoreDiff } from './CoreDiff.tsx';
import { CoreEditor } from './CoreEditor.tsx';
import { VersionList } from './VersionList.tsx';

export interface BrandsViewProps {
  brands: Brand[];
  brand: Brand | null;
  versions: CoreVersion[];
  canManage: boolean;
}

const DONE: Record<CoreStep | 'save', MessageKey> = {
  save: 'brand.core.saved',
  approve: 'brand.core.approved',
  rollback: 'brand.core.rolledBack',
};

function useSteps() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ text: '', failed: false });
  const run = async <T,>(action: () => Promise<Outcome<T>>, done: MessageKey) => {
    setBusy(true);
    const outcome = await action();
    setBusy(false);
    setNotice(
      outcome.ok ? { text: t(done), failed: false } : { text: problemText(outcome), failed: true },
    );
    if (outcome.ok) router.refresh();
    return outcome;
  };
  return { busy, notice, run };
}

function BrandList(props: { brands: Brand[]; selectedId: string | undefined }) {
  if (props.brands.length === 0) return <p className="text-sm text-muted">{t('brand.empty')}</p>;
  return (
    <nav aria-label={t('brand.list')}>
      <ul className="flex flex-col gap-1">
        {props.brands.map((brand) => (
          <li key={brand.id}>
            <a
              href={`/content/brands?brand=${brand.id}`}
              aria-current={brand.id === props.selectedId ? 'page' : undefined}
              className="block rounded-control px-2 py-1 text-sm hover:bg-subtle focus-visible:outline-2 focus-visible:outline-focus aria-[current=page]:bg-subtle aria-[current=page]:font-semibold"
            >
              {brand.name}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The editor starts from the current version, else the newest, else an empty form. */
function startingPoint(versions: CoreVersion[]) {
  const source = versions.find((version) => version.status === 'approved') ?? versions[0];
  return { form: toForm(source?.sections ?? EMPTY_SECTIONS), number: source?.number ?? null };
}

function Notice(props: { text: string; failed: boolean }) {
  return (
    <p role="status" className={props.failed ? 'text-danger-600' : 'text-success-600'}>
      {props.text}
    </p>
  );
}

function BrandPanel(props: BrandsViewProps & { brand: Brand }) {
  const { busy, notice, run } = useSteps();
  const [source, setSource] = useState(() => ({ ...startingPoint(props.versions), revision: 0 }));
  const { brand } = props;
  const load = (version: CoreVersion) =>
    setSource((current) => ({
      form: toForm(version.sections),
      number: version.number,
      revision: current.revision + 1,
    }));
  // The editor continues from the version just saved (nothing left to save until it changes).
  const save = async (form: CoreForm) => {
    const outcome = await run(() => saveCore(brand.id, form), DONE.save);
    if (outcome.ok) load(outcome.value);
  };
  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-lg font-semibold">{brand.name}</h2>
      <Notice {...notice} />
      <VersionList
        versions={props.versions}
        canManage={props.canManage}
        busy={busy}
        onLoad={load}
        onStep={(version, step) => void run(() => coreStep(brand.id, version.id, step), DONE[step])}
      />
      {props.versions.length > 1 ? (
        <CoreDiff key={props.versions[0]?.id} versions={props.versions} />
      ) : null}
      <CoreEditor
        key={source.revision}
        initial={source.form}
        sourceNumber={source.number}
        editable={props.canManage}
        busy={busy}
        onSave={(form) => void save(form)}
      />
    </div>
  );
}

export function BrandsView(props: BrandsViewProps) {
  return (
    <div className="grid gap-6 lg:grid-cols-[14rem_1fr]">
      <BrandList brands={props.brands} selectedId={props.brand?.id} />
      {props.brand ? <BrandPanel {...props} brand={props.brand} /> : null}
    </div>
  );
}
