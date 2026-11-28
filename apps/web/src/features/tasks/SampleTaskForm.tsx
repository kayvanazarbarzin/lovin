'use client';
// Style-guide sample of a user-task form (T-115); the real one opens from a kanban card (T-116).
import { TaskForm, type TaskFormSpec } from '@lavin/ui';
import { useState } from 'react';

const form: TaskFormSpec = {
  title: 'تأیید محتوا',
  properties: {
    channel: { type: 'string', title: 'کانال انتشار', enum: ['سایت', 'بله'] },
    publishOn: { type: 'string', title: 'تاریخ انتشار', format: 'date' },
    budget: { type: 'integer', title: 'بودجه (ریال)', minimum: 0 },
    urgent: { type: 'boolean', title: 'فوری' },
    note: { type: 'string', title: 'یادداشت', maxLength: 200 },
  },
  required: ['channel', 'publishOn', 'budget'],
};

export function SampleTaskForm() {
  const [sent, setSent] = useState<string>();
  return (
    <div className="flex flex-col gap-2">
      <TaskForm form={form} onSubmit={(data) => setSent(JSON.stringify(data))} />
      {sent ? (
        <output dir="ltr" className="text-xs text-muted">
          {sent}
        </output>
      ) : null}
    </div>
  );
}
