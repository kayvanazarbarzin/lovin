'use client';
// Block editor of a content draft (T-315): each block has a kind, its own text direction
// (auto/rtl/ltr) and text; image blocks pick a library image of the draft's unit. Blocks can be
// added, moved and removed; "save" stores a new version under the draft's current version.
import type { Translate } from '@lavin/i18n';
import { Button } from '@lavin/ui';
import { useState } from 'react';
import { SelectField } from '../shell/SelectField.tsx';
import { useT } from '../shell/LocaleProvider.tsx';
import type { Asset } from './asset-model.ts';
import {
  BLOCK_TEXT_MAX,
  BLOCK_TYPES,
  blankBlock,
  DIRECTIONS,
  MAX_BLOCKS,
  moveBlock,
  type Block,
  type BlockType,
  type Direction,
} from './draft-model.ts';
import { TextArea } from './TextArea.tsx';

export interface DraftEditorProps {
  blocks: Block[];
  images: Asset[];
  busy: boolean;
  dirty: boolean;
  onChange: (blocks: Block[]) => void;
  onSave: () => void;
}

/** Image blocks need a library image, so the kind is offered only when the unit has one. */
const typeOptions = (t: Translate, images: Asset[]) =>
  BLOCK_TYPES.filter((type) => type !== 'image' || images.length > 0).map((type) => ({
    value: type,
    label: t(`draft.block.${type}`),
  }));

interface BlockProps {
  index: number;
  block: Block;
  images: Asset[];
  update: (index: number, change: Partial<Block>) => void;
  move: (index: number, step: -1 | 1) => void;
  remove: (index: number) => void;
}

function BlockSettings({ index, block, images, update }: BlockProps) {
  const t = useT();
  return (
    <div className="grid gap-2 md:grid-cols-3">
      <SelectField
        label={t('draft.blockType')}
        value={block.type}
        options={typeOptions(t, images)}
        onChange={(value) => {
          const type = value as BlockType;
          update(index, { type, asset_id: type === 'image' ? (images[0]?.id ?? null) : null });
        }}
      />
      <SelectField
        label={t('draft.direction')}
        value={block.dir}
        options={DIRECTIONS.map((dir) => ({ value: dir, label: t(`draft.dir.${dir}`) }))}
        onChange={(value) => update(index, { dir: value as Direction })}
      />
      {block.type === 'image' ? (
        <SelectField
          label={t('draft.image')}
          value={block.asset_id ?? ''}
          options={images.map((asset) => ({ value: asset.id, label: asset.title }))}
          onChange={(value) => update(index, { asset_id: value })}
        />
      ) : null}
    </div>
  );
}

function BlockEditor(props: BlockProps) {
  const t = useT();
  const { index, block } = props;
  const label = t('draft.blockLabel', { number: index + 1 });
  return (
    <fieldset
      data-testid="draft-block"
      className="flex flex-col gap-2 rounded-control border border-line bg-surface p-3"
    >
      <legend className="px-1 text-sm font-medium">{label}</legend>
      <BlockSettings {...props} />
      <TextArea
        label={block.type === 'image' ? t('draft.caption') : t('draft.text')}
        maxLength={BLOCK_TEXT_MAX}
        rows={block.type === 'paragraph' || block.type === 'list' ? 5 : 2}
        dir={block.dir}
        value={block.text}
        onChange={(text) => props.update(index, { text })}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={() => props.move(index, -1)}>
          {t('draft.moveUp', { number: index + 1 })}
        </Button>
        <Button type="button" variant="secondary" onClick={() => props.move(index, 1)}>
          {t('draft.moveDown', { number: index + 1 })}
        </Button>
        <Button type="button" variant="secondary" onClick={() => props.remove(index)}>
          {t('draft.remove', { number: index + 1 })}
        </Button>
      </div>
    </fieldset>
  );
}

function AddBlock(props: { onAdd: (type: BlockType) => void; full: boolean; images: Asset[] }) {
  const t = useT();
  const [type, setType] = useState<BlockType>('paragraph');
  return (
    <div className="flex flex-wrap items-end gap-2">
      <SelectField
        label={t('draft.newBlock')}
        value={type}
        options={typeOptions(t, props.images)}
        onChange={(value) => setType(value as BlockType)}
      />
      <Button
        type="button"
        variant="secondary"
        disabled={props.full}
        onClick={() => props.onAdd(type)}
      >
        {t('draft.addBlock')}
      </Button>
    </div>
  );
}

export function DraftEditor(props: DraftEditorProps) {
  const t = useT();
  const { blocks, onChange } = props;
  const update = (index: number, change: Partial<Block>) =>
    onChange(blocks.map((block, at) => (at === index ? { ...block, ...change } : block)));
  const firstImage = props.images[0]?.id ?? null;
  const add = (type: BlockType) =>
    onChange([...blocks, { ...blankBlock(type), asset_id: type === 'image' ? firstImage : null }]);
  const handlers = {
    images: props.images,
    update,
    move: (index: number, step: -1 | 1) => onChange(moveBlock(blocks, index, step)),
    remove: (index: number) => onChange(blocks.filter((_, at) => at !== index)),
  };
  return (
    <section aria-label={t('draft.editor')} className="flex flex-col gap-3">
      {blocks.map((block, index) => (
        <BlockEditor key={index} index={index} block={block} {...handlers} />
      ))}
      <AddBlock onAdd={add} full={blocks.length >= MAX_BLOCKS} images={props.images} />
      <Button type="button" disabled={props.busy || !props.dirty} onClick={props.onSave}>
        {t('draft.save')}
      </Button>
    </section>
  );
}
