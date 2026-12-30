/**
 * ESLint flat config (2026-10-31).
 *
 * Philosophy: catch real correctness problems, let Prettier own formatting.
 *   - TypeScript type-checking is handled by tsc; lint covers runtime hazards,
 *     unused code, unsafe directives and module-boundary rules.
 *   - Node globals come from the globals package instead of disabling no-undef.
 *   - Production code (src/ + runtime/) must not use explicit any; this is
 *     enforced here and independently by the TypeScript-AST gate in
 *     scripts/check-any.mjs. Tests may use any for doubles, so they get a
 *     narrow test-only override.
 *   - Boundary directions are enforced here; cycle detection stays in
 *     scripts/check-structure.mjs.
 */
import js from '@eslint/js'
import boundaries from 'eslint-plugin-boundaries'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const TS_FILES = ['src/**/*.ts', 'runtime/**/*.ts', 'shared/**/*.ts', 'tests/**/*.ts']
const JS_FILES = ['scripts/**/*.mjs', '*.mjs']

const noUnused = [
  'error',
  { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
]

export default defineConfig([
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  globalIgnores([
    'node_modules/**',
    'lib/**',
    'coverage/**',
    '.dsh/**',
    'local-workspace/**',
    '.review-tmp/**',
    'runtime/ext/**',
    'skills/**',
    'docs/**',
    'blender/addon/**',
    '**/*.d.ts',
  ]),
  {
    files: JS_FILES,
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
    rules: {
      'no-unused-vars': noUnused,
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: TS_FILES,
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
    rules: {
      // TypeScript already resolves identifiers; no-undef would only create noise.
      'no-undef': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': noUnused,
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // Tests need doubles for dynamic host services; keep any local to tests.
    files: ['tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    // Host-layer boundaries: frozen, explicitly allowed edges only. New files
    // and directories must be registered here; new cross-element edges must be
    // added to the policy list, never waived per file.
    files: ['src/**/*.ts'],
    plugins: { boundaries },
    settings: {
      'boundaries/elements': [
        { type: 'modeling', pattern: 'src/modeling' },
        { type: 'tools', pattern: 'src/tools' },
        { type: 'host', pattern: 'src/host' },
        { type: 'contracts', pattern: 'src/contracts' },
        { type: 'ui', pattern: 'src/ui' },
        { type: 'tui', pattern: 'src/tui' },
        { type: 'headless', pattern: 'src/headless' },
        { type: 'utils', pattern: 'src/utils' },
        { type: 'gateway-client', pattern: 'src/gateway-client' },
        { type: 'surfaces-web', pattern: 'src/surfaces/web' },
        { type: 'surfaces', pattern: 'src/surfaces' },
        { type: 'features-dnn', pattern: 'src/features/dnn' },
        { type: 'features', pattern: 'src/features' },
      ],
      'boundaries/files': [
        { pattern: 'src/index.ts', category: 'entry' },
        { pattern: 'src/constants.ts', category: 'constants' },
        { pattern: 'src/plugin*.ts', category: 'plugin' },
        { pattern: 'src/supervisor.ts', category: 'supervisor' },
        { pattern: 'src/surfaces/core/**', category: 'surfaces-core' },
        { pattern: 'src/modeling/web/view/**', category: 'modeling-web-client' },
        {
          pattern: 'src/modeling/web/host-read-transport-contract.ts',
          category: 'modeling-web-client',
        },
      ],
      'boundaries/ignore': ['lib/**'],
      'import/resolver': { typescript: { project: './tsconfig.json' } },
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          policies: [
            {
              from: { element: { type: 'modeling' } },
              allow: { to: { element: { types: ['contracts', 'host', 'tools'] } } },
            },
            {
              from: { file: { categories: 'entry' } },
              allow: { to: { file: { categories: 'plugin' } } },
            },
            {
              from: { file: { categories: 'entry' } },
              allow: { to: { element: { types: ['utils'] } } },
            },
            {
              from: { element: { type: 'tools' } },
              allow: {
                to: {
                  element: {
                    types: [
                      'constants',
                      'contracts',
                      'gateway-client',
                      'host',
                      'supervisor',
                      'ui',
                      'utils',
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: 'headless' } },
              allow: {
                to: {
                  element: {
                    types: ['constants', 'contracts', 'gateway-client', 'host', 'tools', 'ui'],
                  },
                },
              },
            },
            {
              from: { element: { type: 'host' } },
              allow: {
                to: {
                  element: {
                    types: ['constants', 'contracts', 'gateway-client', 'supervisor', 'tui'],
                  },
                },
              },
            },
            {
              from: { element: { type: 'contracts' } },
              allow: { to: { element: { types: ['constants', 'host', 'ui'] } } },
            },
            {
              from: { element: { type: 'ui' } },
              allow: { to: { element: { types: ['contracts'] } } },
            },
            {
              from: { element: { type: 'tui' } },
              allow: { to: { element: { types: ['contracts', 'gateway-client'] } } },
            },
            {
              from: { element: { type: 'utils' } },
              allow: { to: { element: { types: ['contracts'] } } },
            },
            {
              from: { file: { categories: 'constants' } },
              allow: { to: { element: { types: ['contracts'] } } },
            },
            {
              from: { file: { categories: 'plugin' } },
              allow: {
                to: {
                  element: {
                    types: [
                      'constants',
                      'contracts',
                      'headless',
                      'host',
                      'modeling',
                      'supervisor',
                      'tools',
                      'tui',
                      'ui',
                      'utils',
                    ],
                  },
                },
              },
            },
            {
              from: { file: { categories: 'plugin' } },
              allow: { to: { file: { categories: 'plugin' } } },
            },
            {
              from: { file: { categories: 'plugin' } },
              allow: { to: { file: { categories: 'constants' } } },
            },
            {
              from: { element: { type: 'tools' } },
              allow: { to: { file: { categories: 'constants' } } },
            },
            {
              from: { element: { type: 'headless' } },
              allow: { to: { file: { categories: 'constants' } } },
            },
            {
              from: { element: { type: 'host' } },
              allow: { to: { file: { categories: 'constants' } } },
            },
            {
              from: { element: { type: 'contracts' } },
              allow: { to: { file: { categories: 'constants' } } },
            },
            {
              from: { element: { type: 'tools' } },
              allow: { to: { file: { categories: 'supervisor' } } },
            },
            {
              from: { element: { type: 'tools' } },
              allow: { to: { file: { categories: 'surfaces-core' } } },
            },
            {
              from: { element: { type: 'tui' } },
              allow: { to: { file: { categories: 'surfaces-core' } } },
            },
            {
              from: { element: { type: 'surfaces-web' } },
              allow: { to: { file: { categories: 'surfaces-core' } } },
            },
            {
              from: { element: { type: 'surfaces-web' } },
              allow: { to: { file: { categories: 'modeling-web-client' } } },
            },
            {
              from: { element: { type: 'surfaces' } },
              allow: { to: { element: { types: ['contracts'] } } },
            },
            {
              from: { element: { type: 'surfaces-web' } },
              allow: {
                to: { element: { types: ['constants', 'contracts', 'features', 'features-dnn'] } },
              },
            },
            {
              from: { element: { type: 'features' } },
              allow: {
                to: {
                  element: { types: ['constants', 'contracts', 'host', 'gateway-client', 'utils'] },
                },
              },
            },
            {
              from: { element: { type: 'features-dnn' } },
              allow: {
                to: {
                  element: { types: ['constants', 'contracts', 'host', 'gateway-client', 'utils'] },
                },
              },
            },
            {
              from: { element: { type: 'host' } },
              allow: { to: { element: { types: ['features-dnn'] } } },
            },
            {
              from: { element: { type: 'host' } },
              allow: { to: { file: { categories: 'supervisor' } } },
            },
            {
              from: { file: { categories: 'plugin' } },
              allow: { to: { file: { categories: 'supervisor' } } },
            },
            {
              from: { file: { categories: 'plugin' } },
              allow: { to: { element: { types: ['features-dnn'] } } },
            },
            {
              from: { file: { categories: 'supervisor' } },
              allow: {
                to: { element: { types: ['contracts', 'host'] } },
              },
            },
            {
              from: { file: { categories: 'supervisor' } },
              allow: { to: { file: { categories: 'constants' } } },
            },
            {
              from: { element: { type: 'gateway-client' } },
              allow: { to: { element: { types: ['contracts', 'utils'] } } },
            },
            {
              from: { element: { type: 'gateway-client' } },
              allow: {
                to: { file: { categories: ['constants'] } },
              },
            },
          ],
        },
      ],
      'boundaries/no-unknown-files': ['error'],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/modeling/rollout.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...[
          'Identifier[name=/^DSH_BLENDER_MODELING_ROLLOUT/]',
          'Literal[value=/^DSH_BLENDER_MODELING_ROLLOUT/]',
          'TemplateElement[value.raw=/^DSH_BLENDER_MODELING_ROLLOUT/]',
          ':matches(IfStatement, ConditionalExpression, WhileStatement, DoWhileStatement) > CallExpression.test[callee.property.name=/^(preset|catalog|router|preload|softNorms|operators|taskActions|taskInvocation|taskProjection|taskTransport|taskPanel|externalFence|kernelActions|graphActions|effectActions|primitiveActions|joinActions|meshActions|sculptActions|pureActions|recipeActions|evaluationEvidence|viewEvidence)$/]',
          'CallExpression[callee.property.name=/^(preset|catalog|router|preload|softNorms|operators|taskActions|taskInvocation|taskProjection|taskTransport|taskPanel|externalFence|kernelActions|graphActions|effectActions|primitiveActions|joinActions|meshActions|sculptActions|pureActions|recipeActions|evaluationEvidence|viewEvidence)$/] > ArrowFunctionExpression > Literal[raw=/^(true|false)$/]',
          'Identifier[name=/^(ModelingRollout|modelingMatrix)$/]',
          'ImportDeclaration[source.value=/rollout(\\.js)?$/] ImportNamespaceSpecifier',
          'ExportAllDeclaration[source.value=/rollout(\\.js)?$/]',
          'ImportExpression[source.value=/rollout(\\.js)?$/]',
        ].map((selector) => ({
          selector,
          message:
            'Use modelingSelectors callbacks. Only the rollout policy owns flags and defaults.',
        })),
      ],
    },
  },
  {
    // Runtime (backend) boundaries: directory elements plus one category for
    // the loose root modules. Every directory may import the root modules;
    // cross-directory edges are frozen to the measured matrix.
    files: ['runtime/**/*.ts'],
    plugins: { boundaries },
    settings: {
      'boundaries/elements': [
        { type: 'runtime-catalog', pattern: 'runtime/catalog' },
        { type: 'runtime-config', pattern: 'runtime/config' },
        { type: 'runtime-kernel', pattern: 'runtime/kernel' },
        { type: 'runtime-paths', pattern: 'runtime/paths' },
        { type: 'runtime-core', pattern: 'runtime/core' },
        { type: 'runtime-display', pattern: 'runtime/display' },
        { type: 'runtime-execution', pattern: 'runtime/execution' },
        { type: 'runtime-gateway', pattern: 'runtime/gateway' },
        { type: 'runtime-http', pattern: 'runtime/http' },
        { type: 'runtime-launch', pattern: 'runtime/launch' },
        { type: 'runtime-transport', pattern: 'runtime/transport' },
        { type: 'runtime-vision', pattern: 'runtime/vision' },
        { type: 'runtime-services', pattern: 'runtime/services' },
        { type: 'runtime-capabilities', pattern: 'runtime/capabilities' },
        { type: 'runtime-trio', pattern: 'runtime/tripo' },
        { type: 'runtime-diagnostics', pattern: 'runtime/diagnostics' },
      ],
      'boundaries/files': [{ pattern: 'runtime/*.ts', category: 'runtime-root' }],
      'boundaries/ignore': ['lib/**'],
      'import/resolver': { typescript: { project: './runtime/tsconfig.json' } },
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          policies: [
            {
              from: { file: { categories: 'runtime-root' } },
              allow: {
                to: {
                  element: {
                    types: [
                      'runtime-catalog',
                      'runtime-core',
                      'runtime-display',
                      'runtime-execution',
                      'runtime-gateway',
                      'runtime-http',
                      'runtime-launch',
                      'runtime-transport',
                      'runtime-vision',
                      'runtime-services',
                      'runtime-capabilities',
                      'runtime-trio',
                    ],
                  },
                },
              },
            },
            {
              from: { file: { categories: 'runtime-root' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-config' } },
              allow: {
                to: {
                  element: {
                    types: ['runtime-core', 'runtime-display', 'runtime-transport'],
                  },
                },
              },
            },
            {
              from: { element: { type: 'runtime-config' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { file: { categories: 'runtime-root' } },
              allow: { to: { element: { types: ['runtime-config'] } } },
            },
            {
              from: { file: { categories: 'runtime-root' } },
              allow: { to: { element: { types: ['runtime-kernel', 'runtime-paths'] } } },
            },
            {
              from: { element: { type: 'runtime-paths' } },
              allow: { to: { element: { types: ['runtime-config'] } } },
            },
            {
              from: { element: { type: 'runtime-paths' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-kernel' } },
              allow: { to: { element: { types: ['runtime-config', 'runtime-paths'] } } },
            },
            {
              from: { element: { type: 'runtime-core' } },
              allow: { to: { element: { types: ['runtime-kernel'] } } },
            },
            {
              from: { element: { type: 'runtime-core' } },
              allow: { to: { element: { types: ['runtime-config', 'runtime-paths'] } } },
            },
            {
              // Doctor discovers active hosts from the shared endpoint records
              // owned by the gateway module (shared registry).
              from: { element: { type: 'runtime-core' } },
              allow: { to: { element: { types: ['runtime-gateway'] } } },
            },
            {
              from: { element: { type: 'runtime-gateway' } },
              allow: { to: { element: { types: ['runtime-config', 'runtime-vision'] } } },
            },
            {
              from: { element: { type: 'runtime-display' } },
              allow: { to: { element: { types: ['runtime-config'] } } },
            },
            {
              from: { element: { type: 'runtime-http' } },
              allow: { to: { element: { types: ['runtime-config'] } } },
            },
            {
              from: { element: { type: 'runtime-launch' } },
              allow: { to: { element: { types: ['runtime-config', 'runtime-transport'] } } },
            },
            {
              from: { element: { type: 'runtime-execution' } },
              allow: { to: { element: { types: ['runtime-config'] } } },
            },
            {
              from: { element: { type: 'runtime-execution' } },
              allow: { to: { element: { types: ['runtime-kernel'] } } },
            },
            {
              from: { element: { type: 'runtime-transport' } },
              allow: { to: { element: { types: ['runtime-config', 'runtime-paths'] } } },
            },
            {
              from: { element: { type: 'runtime-catalog' } },
              allow: { to: { element: { types: ['runtime-core'] } } },
            },
            {
              from: { element: { type: 'runtime-catalog' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-core' } },
              allow: {
                to: {
                  element: {
                    types: [
                      'runtime-catalog',
                      'runtime-display',
                      'runtime-execution',
                      'runtime-launch',
                      'runtime-transport',
                      'runtime-vision',
                      'runtime-services',
                      'runtime-capabilities',
                      'runtime-trio',
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: 'runtime-core' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-display' } },
              allow: {
                to: { element: { types: ['runtime-capabilities'] } },
              },
            },
            {
              from: { element: { type: 'runtime-display' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-execution' } },
              allow: {
                to: {
                  element: { types: ['runtime-core', 'runtime-transport', 'runtime-capabilities'] },
                },
              },
            },
            {
              from: { element: { type: 'runtime-execution' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-gateway' } },
              allow: {
                to: {
                  element: {
                    types: [
                      'runtime-core',
                      'runtime-http',
                      'runtime-transport',
                      'runtime-services',
                      'runtime-capabilities',
                      'runtime-trio',
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: 'runtime-gateway' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-http' } },
              allow: {
                to: { element: { types: ['runtime-catalog', 'runtime-core', 'runtime-services'] } },
              },
            },
            {
              // /headless outer route normalizes the canonical request before queue hand-off.
              from: { element: { type: 'runtime-http' } },
              allow: { to: { element: { types: ['runtime-execution'] } } },
            },
            {
              from: { element: { type: 'runtime-http' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-launch' } },
              allow: { to: { element: { types: ['runtime-core', 'runtime-capabilities'] } } },
            },
            {
              from: { element: { type: 'runtime-launch' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-transport' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-vision' } },
              allow: {
                to: {
                  element: { types: ['runtime-core', 'runtime-capabilities', 'runtime-config'] },
                },
              },
            },
            {
              from: { element: { type: 'runtime-vision' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-services' } },
              allow: {
                to: {
                  element: {
                    types: [
                      'runtime-core',
                      'runtime-execution',
                      'runtime-capabilities',
                      // JobStore keeps the legacy workDir copy path.
                      'runtime-config',
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: 'runtime-services' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              from: { element: { type: 'runtime-trio' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
            {
              // Offline diagnostics CLI reads local files only; its sole runtime
              // import is runtime/home.ts (plus shared redaction pure helpers).
              from: { element: { type: 'runtime-diagnostics' } },
              allow: { to: { file: { categories: 'runtime-root' } } },
            },
          ],
        },
      ],
      'boundaries/no-unknown-files': ['error'],
    },
  },
  {
    // Shared cross-process primitives: node built-ins and shared-internal
    // relative imports only. Neither src/ nor runtime/ may be imported back.
    files: ['shared/**/*.ts'],
    plugins: { boundaries },
    settings: {
      'boundaries/elements': [{ type: 'shared', pattern: 'shared' }],
      'boundaries/ignore': ['lib/**'],
      'import/resolver': { typescript: { project: './shared/tsconfig.json' } },
    },
    rules: {
      'boundaries/dependencies': ['error', { default: 'disallow', policies: [] }],
      'boundaries/no-unknown-files': ['error'],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'src/**',
                'runtime/**',
                '../src/**',
                '../runtime/**',
                '../../src/**',
                '../../runtime/**',
                'lib/**',
                '../lib/**',
              ],
              message: 'shared 只能 import node: 内置与 shared 内部模块。',
            },
          ],
        },
      ],
    },
  },
  {
    // Shared observability is the sole shared adapter allowed to load the
    // approved logging libraries; other shared modules stay pure primitives.
    files: ['shared/**/*.ts'],
    ignores: ['shared/observability/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'pino', message: 'pino 只允许在 shared/observability 适配器使用' },
            { name: 'pino-roll', message: 'pino-roll 只允许在 shared/observability 适配器使用' },
            {
              name: 'prom-client',
              message: 'prom-client 只允许在 runtime/core/observability 使用',
            },
          ],
          patterns: [
            {
              group: [
                'src/**',
                'runtime/**',
                '../src/**',
                '../runtime/**',
                '../../src/**',
                '../../runtime/**',
                'lib/**',
                '../lib/**',
              ],
              message: 'shared 只能 import node: 内置与 shared 内部模块。',
            },
            {
              group: ['@opentelemetry/*', '@sentry/*', 'otel-*'],
              message: '不引入遥测 SDK，只做本地诊断。',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['shared/observability/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'src/**',
                'runtime/**',
                '../src/**',
                '../runtime/**',
                '../../src/**',
                '../../runtime/**',
                'lib/**',
                '../lib/**',
              ],
              message: 'shared/observability 只能 import node: 内置、shared 内部与批准的日志库。',
            },
            {
              group: ['@opentelemetry/*', '@sentry/*', 'otel-*'],
              message: '不引入遥测 SDK，只做本地诊断。',
            },
            { group: ['prom-client'], message: 'prom-client 属于 runtime/core/observability。' },
          ],
        },
      ],
    },
  },
  {
    // Offline diagnostics CLI: local file reading only; never open network sockets
    // or import the shared logger (which would load pino).
    files: ['runtime/diagnostics/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'node:http',
                'node:https',
                'node:http2',
                'node:net',
                'node:tls',
                'node:dgram',
                'http',
                'https',
                'net',
                'tls',
                'undici',
                'axios',
              ],
              message: '诊断 CLI 只读本地文件，不发起网络请求。',
            },
            {
              group: ['#shared/observability/logger.js', '../shared/observability/logger.js'],
              message: '诊断 CLI 只使用 shared/observability 的脱敏/截断纯函数，不创建 logger。',
            },
          ],
        },
      ],
    },
  },
  {
    // src/runtime never reaches into lib/: cross-process primitives come from
    // shared/ and the rest goes through a source module or a contract.
    files: ['src/**/*.ts', 'runtime/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'lib/**',
                '../lib/**',
                '../../lib/**',
                '../../../lib/**',
                '../../../../lib/**',
              ],
              message:
                'src/runtime 不得 import lib/：构建产物只能由 Node 运行时加载，源码用 #shared 或相对源码',
            },
          ],
        },
      ],
    },
  },
  {
    // Route handlers receive RequestContext only; the router owns req/res and
    // types them in deps.ts. Responses go through ctx.json/stream/raw so a
    // handler cannot bypass the envelope or write headers directly. This block
    // is last so its rule override keeps the lib/ ban as well.
    files: ['runtime/http/routes/**/*.ts'],
    ignores: ['runtime/http/routes/deps.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'node:http',
                'node:http/*',
                '../response.js',
                '../../response.js',
                '../../../response.js',
              ],
              message: 'handler 只接收 RequestContext，响应走 ctx.json/stream/raw',
            },
            {
              group: [
                'lib/**',
                '../lib/**',
                '../../lib/**',
                '../../../lib/**',
                '../../../../lib/**',
              ],
              message:
                'src/runtime 不得 import lib/：构建产物只能由 Node 运行时加载，源码用 #shared 或相对源码',
            },
          ],
        },
      ],
    },
  },
  {
    // Host handlers write through ctx.raw only. hostCorsHeaders/clampItemsLimit
    // remain available from response.js; only the generic json/stream helpers
    // are barred so CORS and host-specific envelopes cannot be bypassed.
    files: ['runtime/http/host/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '../response.js',
              importNames: ['json', 'streamJson'],
              message:
                'host 响应只走 ctx.raw；hostCorsHeaders/clampItemsLimit 仍可从 response.js 取',
            },
            {
              name: '../../response.js',
              importNames: ['json', 'streamJson'],
              message:
                'host 响应只走 ctx.raw；hostCorsHeaders/clampItemsLimit 仍可从 response.js 取',
            },
          ],
          patterns: [
            {
              group: ['node:http', 'node:http/*'],
              message: 'host handler 只接收 RequestContext，响应走 ctx.raw',
            },
            {
              group: [
                'lib/**',
                '../lib/**',
                '../../lib/**',
                '../../../lib/**',
                '../../../../lib/**',
              ],
              message:
                'src/runtime 不得 import lib/：构建产物只能由 Node 运行时加载，源码用 #shared 或相对源码',
            },
          ],
        },
      ],
    },
  },
  {
    // Client-safe modeling view: browser-safe imports only. The global src/runtime
    // block above bans lib/; flat config overrides the whole rule, so keep it here too.
    files: ['src/modeling/web/view/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'lib/**',
                '../lib/**',
                '../../lib/**',
                '../../../lib/**',
                '../../../../lib/**',
              ],
              message:
                'src/runtime 不得 import lib/：构建产物只能由 Node 运行时加载，源码用 #shared 或相对源码',
            },
            {
              group: [
                'node:*',
                'fs',
                'fs/*',
                'path',
                'path/*',
                'crypto',
                'crypto/*',
                'sqlite*',
                'child_process',
                'child_process/*',
                'net',
                'net/*',
                'http',
                'http/*',
                'https',
                'https/*',
                'os',
                'os/*',
                'url',
                'url/*',
                'worker_threads',
              ],
              message: '建模任务视图的客户端安全模块不得引入 Node 内置模块',
            },
            {
              group: [
                '../host-read-transport.js',
                '../host-read-transport-state.js',
                '../../tasks/**',
                '../../host/**',
                '../../tools/**',
              ],
              message: '建模任务视图只能依赖 host-read-transport-contract.js 与浏览器安全模块',
            },
          ],
        },
      ],
    },
  },
])
