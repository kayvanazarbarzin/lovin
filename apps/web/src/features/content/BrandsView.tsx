'use client';
// Brand Core page (T-312): brands in scope, the selected brand's versions with their steps, a diff
// of two versions and the editor; managers also create and rename brands (T-312b). After a step
// the page is re-read from the API (server wins).
import { type MessageKey } from '@lavin/i18n';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  coreStep,
  createBrand,
  renameBrand,
  saveCore,
} from '../../app/(app)/content/brands/actions.ts';
import type { Outcome } from '../../lib/api-call.ts';
import { settled } from '../../lib/settled.ts';
import { CreateBrandForm, RenameBrandForm } from './BrandForms.tsx';
import { problemText } from './problems.ts';
import {
  EMPTY_SECTIONS,
  toForm,
  type Brand,
  type BrandUnit,
  type CoreForm,
  type CoreStep,
  type CoreVersion,
} from './brand-model.ts';
import { CoreDiff } from './CoreDiff.tsx';
import { CoreEditor } from './CoreEditor.tsx';
import { VersionList } from './VersionList.tsx';
import { useT } from '../shell/LocaleProvider.tsx';

export interface BrandsViewProps {
  brands: Brand[];
  brand: Brand | null;
  versions: CoreVersion[];
  /** Units that can still get a brand (managers only). */
  units: BrandUnit[];
  canManage: boolean;
}

const DONE: Record<CoreStep | 'save', MessageKey> = {
  save: 'brand.core.saved',
  approve: 'brand.core.approved',
  rollback: 'brand.core.rolledBack',
};

function useSteps() {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ text: '', failed: false });
  const run = async <T,>(action: () => Promise<Outcome<T>>, done: MessageKey) => {
    setBusy(true);
    const outcome = await settled(action());
    setBusy(false);
    setNotice(
      outcome.ok
        ? { text: t(done), failed: false }
        : { text: problemText(outcome, t), failed: true },
    );
    if (outcome.ok) router.refresh();
    return outcome;
  };
  return { busy, notice, run, router };
}

type Steps = ReturnType<typeof useSteps>;

function BrandList(props: { brands: Brand[]; selectedId: string | undefined }) {
  const t = useT();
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

function BrandHeader(props: { brand: Brand; canManage: boolean; steps: Steps }) {
  const { brand } = props;
  const { busy, run } = props.steps;
  return (
    <>
      <h2>{brand.name}</h2>
      {props.canManage ? (
        <RenameBrandForm
          key={brand.version}
          brand={brand}
          busy={busy}
          onRename={(name) =>
            void run(() => renameBrand(brand.id, brand.version, name), 'brand.rename.done')
          }
        />
      ) : null}
    </>
  );
}

function BrandPanel(props: BrandsViewProps & { brand: Brand; steps: Steps }) {
  const { busy, run } = props.steps;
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
      <BrandHeader brand={brand} canManage={props.canManage} steps={props.steps} />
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
  const steps = useSteps();
  const create = async (unitId: string, name: string) => {
    const outcome = await steps.run(() => createBrand(unitId, name), 'brand.create.done');
    if (outcome.ok) steps.router.push(`/content/brands?brand=${outcome.value.id}`);
  };
  return (
    <div className="grid gap-6 lg:grid-cols-[14rem_1fr]">
      <div className="flex flex-col gap-6">
        <BrandList brands={props.brands} selectedId={props.brand?.id} />
        {props.canManage && props.units.length > 0 ? (
          <CreateBrandForm
            units={props.units}
            busy={steps.busy}
            onCreate={(unitId, name) => void create(unitId, name)}
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-6">
        <Notice {...steps.notice} />
        {props.brand ? <BrandPanel {...props} brand={props.brand} steps={steps} /> : null}
      </div>
    </div>
  );
}
