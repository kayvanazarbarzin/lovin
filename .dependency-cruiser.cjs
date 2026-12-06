/** Module boundaries (AGENTS.md §4): other code may import only a module's or package's index.ts. */
module.exports = {
  forbidden: [
    {
      name: 'no-api-module-internals',
      comment: 'Import another API module only through its index.ts.',
      severity: 'error',
      from: { path: '^apps/api/src/modules/([^/]+)/' },
      to: {
        path: '^apps/api/src/modules/[^/]+/(?!index\\.ts$)',
        pathNot: '^apps/api/src/modules/$1/',
      },
    },
    {
      name: 'no-workspace-package-internals',
      comment: 'Import another workspace package only through its src/index.ts.',
      severity: 'error',
      from: { path: '^(apps|services|packages)/([^/]+)/' },
      to: {
        path: '^(apps|services|packages)/[^/]+/(?!src/index\\.ts$)',
        pathNot: '^$1/$2/',
      },
    },
    {
      name: 'ai-gateway-no-business-or-pbx-code',
      comment:
        'ADR-004 §4 / AI-007: the AI gateway never reaches business data or the PBX. Its own ' +
        'pg use is limited to aiml/conf (settings, prompts, traces); tools go through the Core API.',
      severity: 'error',
      from: { path: '^services/ai-gateway/', pathNot: '\\.test\\.ts$' },
      to: {
        path: [
          '^apps/',
          '^services/(?!ai-gateway/)',
          '^packages/(authz|bpmn|contracts|events|files|http)/',
          '^tools/',
          '^database/',
        ],
      },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(node_modules|\\.next|dist|coverage)' },
    tsConfig: { fileName: 'tsconfig.base.json' },
    tsPreCompilationDeps: true,
  },
};
