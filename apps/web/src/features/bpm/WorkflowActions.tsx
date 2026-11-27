'use client';

import { useState, useTransition } from 'react';
import { toBpmnXml, type Design } from '@lavin/bpmn';
import { t, type MessageKey } from '@lavin/i18n';
import { Button, Input } from '@lavin/ui';
import { saveWorkflowDraft } from '../../app/admin/bpm/designer/actions.ts';

export function WorkflowActions({
  design,
  setKey,
}: {
  design: Design;
  setKey: (key: string) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<MessageKey>();
  const save = () =>
    startTransition(async () => {
      try {
        const xml = await toBpmnXml(design, { draft: true });
        const id = await saveWorkflowDraft({ key: design.key, xml });
        setMessage(id ? 'bpm.designer.saved' : 'bpm.designer.saveFailed');
      } catch {
        setMessage('bpm.designer.saveFailed');
      }
    });
  return (
    <div className="flex flex-wrap items-end gap-2 border-b border-line bg-surface p-2">
      <Input
        label={t('bpm.designer.key')}
        value={design.key}
        dir="ltr"
        maxLength={120}
        onChange={(event) => setKey(event.target.value)}
      />
      <Button
        size="sm"
        disabled={pending || !/^[A-Z]+-[A-Z0-9-]+$/.test(design.key)}
        onClick={save}
      >
        {t('bpm.designer.saveDraft')}
      </Button>
      <span role="status">{message ? t(message) : null}</span>
    </div>
  );
}
