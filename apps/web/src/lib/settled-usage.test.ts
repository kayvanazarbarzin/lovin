// Guards T-620: in the browser every server action goes through `settled` or `answerOr`, so an
// answer that never comes leaves no panel busy and no page replaced.
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');
const HELPERS = new Set(['settled', 'answerOr', 'useFormAction']);
/** The type of a function that a shared runner gets and calls: its answer can be lost as well. */
const RUNS_ACTION = /=>\s*(?:Promise<[^>]*(?:Outcome|Done|Refusable)|ReturnType<typeof)/u;

const calls = (node: ts.Node): node is ts.CallExpression => ts.isCallExpression(node);
const guarded = (node: ts.Node): boolean =>
  calls(node.parent) && HELPERS.has(node.parent.expression.getText());

/** `useActionState(save, …)` or `<form action={save}>`: a loss there opens the error page. */
const inPlainForm = (node: ts.Node): boolean => {
  if (calls(node.parent) && node.parent.expression.getText() === 'useActionState') return true;
  const attribute = ts.findAncestor(node, ts.isJsxAttribute);
  const form = attribute?.name.getText() === 'action' ? attribute.parent.parent : undefined;
  return !!form && ts.isJsxOpeningLikeElement(form) && form.tagName.getText() === 'form';
};

/** Local names of the server actions a file imports (never types). */
function actionsOf(file: ts.SourceFile) {
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
    if (!/actions\.ts'$/u.test(statement.moduleSpecifier.getText())) continue;
    const named = statement.importClause?.namedBindings;
    const items = named && ts.isNamedImports(named) ? [...named.elements] : [];
    for (const item of items.filter((entry) => !entry.isTypeOnly)) names.add(item.name.text);
  }
  return names;
}

/** Lines that wait for a server action, or for one passed in as a function, without the helpers. */
function unguarded(path: string, source: string) {
  // Most files know no action. Reading them all closely took a busy CI runner over 5 s (T-623).
  if (!source.includes("actions.ts'") && !RUNS_ACTION.test(source)) return [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (!/^\s*(?:\/\/.*\n)*'use client'/u.test(source) && !path.includes('features')) return [];
  const actions = actionsOf(file);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isParameter(node) && node.type && RUNS_ACTION.test(node.type.getText()))
      actions.add(node.name.getText());
    if (calls(node) && actions.has(node.expression.getText()) && !guarded(node)) {
      const waits = ts.isAwaitExpression(node.parent) || ts.isPropertyAccessExpression(node.parent);
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      if (waits || ts.isVoidExpression(node.parent)) found.push(`${path}:${line}`);
    }
    if (ts.isIdentifier(node) && actions.has(node.text) && inPlainForm(node))
      found.push(`${path}: ${node.text} in a plain form`);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

it('finds a server action that is called without the helpers', () => {
  const head = "'use client';\nimport { save } from '../actions.ts';\n";
  const lines = (body: string) => unguarded('features/x.tsx', head + body);
  expect(lines('const a = async () => { await save(1); };')).toEqual(['features/x.tsx:3']);
  expect(lines('void save(1).then(show);')).toEqual(['features/x.tsx:3']);
  expect(
    lines('const run = async (call: () => Promise<Outcome<T>>) => await call();'),
  ).toHaveLength(1);
  expect(lines('const a = async () => { await settled(save(1)); };')).toEqual([]);
  expect(lines('run(() => save(1));')).toEqual([]);
  expect(lines('const f = () => <form action={save.bind(null, 1)} />;')).toHaveLength(1);
  expect(lines('const [state] = useActionState(save, null);')).toHaveLength(1);
  expect(lines('const f = () => <ActionForm action={save} />;')).toEqual([]);
  expect(lines('const f = () => <form onSubmit={() => run(() => save(1))} />;')).toEqual([]);
});

// Reads some 500 files: 0.4 s on a desktop, over 3 s on a busy CI runner; the usual 5 s are too few.
it('every server action in the browser goes through settled or answerOr', () => {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.tsx?$/u.test(path) && !/\.test\.|actions\.ts$/u.test(path))
    .map((path) => path.split(sep).join('/'));
  expect(files.length).toBeGreaterThan(300);
  expect(files.flatMap((path) => unguarded(path, readFileSync(join(SRC, path), 'utf8')))).toEqual(
    [],
  );
}, 30_000);
