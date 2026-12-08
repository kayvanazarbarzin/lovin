'use client';
// Channel preview of a draft (T-315): the blocks as the chosen channel would show them, each in
// its own direction, with the character count and warnings for the channel's limits and the image
// aspect ratio (see draft-model.ts for the limits).
import { useState } from 'react';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Asset } from './asset-model.ts';
import {
  CHANNELS,
  previewText,
  previewWarnings,
  textLimit,
  type Block,
  type Channel,
} from './draft-model.ts';

function PreviewBlock({ block, images }: { block: Block; images: Map<string, Asset> }) {
  const t = useT();
  if (block.type === 'image') {
    const asset = images.get(block.asset_id ?? '');
    return (
      <figure className="rounded-control border border-dashed border-line p-2 text-sm text-muted">
        <span>{asset?.title ?? t('draft.preview.missingImage')}</span>
        {block.text ? <figcaption dir={block.dir}>{block.text}</figcaption> : null}
      </figure>
    );
  }
  if (block.type === 'list')
    return (
      <ul dir={block.dir} className="list-inside list-disc">
        {block.text.split('\n').map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
    );
  const style = {
    heading: 'font-semibold',
    quote: 'border-s-4 border-line ps-2 italic',
    cta: 'self-start rounded-control bg-subtle px-3 py-1 font-medium',
    paragraph: '',
  }[block.type];
  return (
    <p dir={block.dir} className={`whitespace-pre-wrap ${style}`}>
      {block.text}
    </p>
  );
}

function PreviewChecks(props: { blocks: Block[]; channel: Channel; assets: Asset[] }) {
  const t = useT();
  const aspects = new Map(
    props.assets.map((asset) => [asset.id, asset.file?.aspect_ratio ?? null]),
  );
  const warnings = previewWarnings(props.blocks, props.channel, aspects);
  const max = textLimit(props.blocks, props.channel);
  const length = previewText(props.blocks).length;
  return (
    <>
      {max !== undefined ? (
        <p className="text-sm text-muted">{t('draft.preview.count', { length, max })}</p>
      ) : null}
      <ul data-testid="draft-warnings" aria-live="polite" className="flex flex-col gap-1">
        {warnings.map((warning) => (
          <li
            key={warning.key + JSON.stringify(warning.params)}
            className="text-sm text-danger-700"
          >
            {t(warning.key, warning.params)}
          </li>
        ))}
      </ul>
    </>
  );
}

export function DraftPreview({ blocks, assets }: { blocks: Block[]; assets: Asset[] }) {
  const t = useT();
  const [channel, setChannel] = useState<Channel>('bale');
  const images = new Map(assets.map((asset) => [asset.id, asset]));
  return (
    <section aria-label={t('draft.preview.title')} className="flex flex-col gap-3">
      <SelectField
        label={t('draft.preview.channel')}
        value={channel}
        options={CHANNELS.map((key) => ({ value: key, label: t(`draft.channel.${key}`) }))}
        onChange={(value) => setChannel(value as Channel)}
      />
      <div
        data-testid="draft-preview"
        className="flex max-w-md flex-col gap-2 rounded-control border border-line bg-surface p-3"
      >
        {blocks.map((block, index) => (
          <PreviewBlock key={index} block={block} images={images} />
        ))}
      </div>
      <PreviewChecks blocks={blocks} channel={channel} assets={assets} />
    </section>
  );
}
