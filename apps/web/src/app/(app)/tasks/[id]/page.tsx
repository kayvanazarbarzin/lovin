// One task (T-569): its facts, checklist, subtasks, dependencies, comments with mentions and
// attachments. Outside the caller's scope the API answers 404 and the page shows "forbidden". Edit
// forms show for `tasks.task.edit` (a subtask: `tasks.task.create`); the API decides each action.
import { notFound } from 'next/navigation';
import { Forbidden } from '../../../../features/shell/Forbidden.tsx';
import type { Board } from '../../../../features/tasks/board-model.ts';
import { TaskAttachments } from '../../../../features/tasks/TaskAttachments.tsx';
import { TaskChecklist } from '../../../../features/tasks/TaskChecklist.tsx';
import { TaskComments } from '../../../../features/tasks/TaskComments.tsx';
import { TaskDependencies, TaskSubtasks } from '../../../../features/tasks/TaskRelations.tsx';
import { TaskSummary } from '../../../../features/tasks/TaskSummary.tsx';
import { loadBoard, loadTask } from '../../../../features/tasks/task-load.ts';
import {
  dependencyChoices,
  mentionChoices,
  type TaskDetail,
} from '../../../../features/tasks/task-model.ts';
import { getLocale, getT } from '../../../../lib/locale.ts';
import { loadMe } from '../../../../lib/me.ts';
import { allows, type Permissions } from '../../../../lib/navigation.ts';
import { requireSession } from '../../../../lib/session.ts';
import { UUID } from '../../../../lib/uuid.ts';

export const dynamic = 'force-dynamic';

interface SectionsProps {
  task: TaskDetail;
  board: Board | null;
  permissions: Permissions;
  meId: string | undefined;
  csrf: string;
}

function TaskSections({ task, board, permissions, meId, csrf }: SectionsProps) {
  const canEdit = allows(permissions, 'tasks.task.edit');
  const cards = board?.columns.flatMap((column) => column.tasks) ?? [];
  const columns = Object.fromEntries(
    board?.columns.map((column) => [column.id, column.name]) ?? [],
  );
  return (
    <>
      <TaskChecklist taskId={task.id} items={task.checklist} canEdit={canEdit} />
      <TaskSubtasks
        taskId={task.id}
        subtasks={task.subtasks}
        columns={columns}
        canCreate={allows(permissions, 'tasks.task.create')}
      />
      <TaskDependencies
        taskId={task.id}
        items={task.depends_on}
        choices={dependencyChoices(task, cards)}
        canEdit={canEdit}
      />
      <TaskComments
        taskId={task.id}
        comments={task.comments}
        people={task.people}
        choices={mentionChoices(task.people, meId)}
        canEdit={canEdit}
      />
      <TaskAttachments
        taskId={task.id}
        items={task.attachments}
        people={task.people}
        canEdit={canEdit}
        csrf={csrf}
      />
    </>
  );
}

export default async function TaskPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!UUID.test(id)) notFound();
  const session = await requireSession(`/tasks/${id}`);
  const [task, me, t, locale] = await Promise.all([
    loadTask(session, id),
    loadMe(),
    getT(),
    getLocale(),
  ]);
  if (!task) return <Forbidden title="tasks.page.title" />;
  const board = await loadBoard(session, task.board_id);
  return (
    <main className="flex max-w-4xl flex-col gap-8 p-6">
      <TaskSummary task={task} board={board} t={t} locale={locale} />
      <TaskSections
        task={task}
        board={board}
        permissions={me?.permissions ?? {}}
        meId={me?.id}
        csrf={session.csrf}
      />
    </main>
  );
}
