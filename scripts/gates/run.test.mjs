import assert from 'node:assert/strict'
import test from 'node:test'
import { formatDiagnostics, runAllGates } from './run.mjs'

test('runAllGates executes every suite, normalizes, sorts, and deduplicates diagnostics', async () => {
  const calls = []
  const diagnostics = await runAllGates({
    rootDir: '/fixture',
    runCommand: async () => ({ code: 0, stdout: '', stderr: '' }),
    gateRunners: [
      {
        name: 'first suite',
        rule: 'G1',
        run: async () => {
          calls.push('first')
          return [
            { rule: 'G2', file: 'web\\src\\z.ts', line: 9, message: 'unused', dependency: 'pkg' },
            { rule: 'G1', file: 'api/src/b.ts', message: 'type error' },
            { rule: 'G2', file: 'web/src/z.ts', line: 9, message: 'unused', dependency: 'pkg' },
          ]
        },
      },
      {
        name: 'failing suite',
        rule: 'G4',
        run: async () => {
          calls.push('second')
          throw new Error('runner\nexploded')
        },
      },
      {
        name: 'last suite',
        rule: 'G10',
        run: async () => {
          calls.push('third')
          return [{ rule: 'G10', file: 'api/package.json', dependency: 'left-pad', message: 'unused dependency' }]
        },
      },
      {
        name: 'G11 suite',
        rule: 'G11',
        run: async () => {
          calls.push('fourth')
          return [{ rule: 'G11', file: 'web/src/api/client.ts', line: 4, message: 'local URL' }]
        },
      },
      {
        name: 'G12 suite',
        rule: 'G12',
        run: async () => {
          calls.push('fifth')
          return [{ rule: 'G12', file: 'api/src/seed/run-seed.ts', message: 'seed is not repeatable' }]
        },
      },
    ],
  })

  assert.deepEqual(calls, ['first', 'second', 'third', 'fourth', 'fifth'])
  assert.deepEqual(diagnostics, [
    { rule: 'G1', file: 'api/src/b.ts', message: 'type error' },
    { rule: 'G2', file: 'web/src/z.ts', line: 9, dependency: 'pkg', message: 'unused' },
    { rule: 'G4', file: '<gates>', message: 'failing suite gate runner failed: runner exploded' },
    { rule: 'G10', file: 'api/package.json', dependency: 'left-pad', message: 'unused dependency' },
    { rule: 'G11', file: 'web/src/api/client.ts', line: 4, message: 'local URL' },
    { rule: 'G12', file: 'api/src/seed/run-seed.ts', message: 'seed is not repeatable' },
  ])
})

test('formatDiagnostics prints one stable line per diagnostic and an overall summary', () => {
  assert.equal(formatDiagnostics([
    { rule: 'G2', file: 'web/src/App.tsx', line: 4, message: 'no-explicit-any' },
    { rule: 'G10', file: 'api/package.json', dependency: 'left-pad', message: 'unused dependency' },
  ]), [
    'Gates FAILED: 2 finding(s) across 2 rule(s).',
    '[G2] web/src/App.tsx:4 — no-explicit-any',
    '[G10] api/package.json [left-pad] — unused dependency',
  ].join('\n'))
  assert.equal(formatDiagnostics([]), 'Gates PASSED: 12 rules, 0 findings.')
})