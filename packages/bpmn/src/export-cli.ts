// pnpm workflows:export — rewrites workflows/bpmns and workflows/dmn from the designer models.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { workflowFiles } from './export.ts';

const root = resolve(import.meta.dirname, '../../..');
for (const [path, content] of await workflowFiles()) {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
  console.log(`wrote ${path}`);
}
