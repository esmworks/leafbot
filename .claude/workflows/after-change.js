export const meta = {
  name: 'after-change',
  description: 'Review a finished change: scope it, check only its own files, review by dimension, verify each finding',
  whenToUse:
    'After a change is committed on a branch and before it is merged. Args: the base to compare with (default "main"), as a string or {base}.',
  phases: [
    { title: 'Scope', detail: 'what changed against the base, grouped by package' },
    { title: 'Checks', detail: 'tests, types, lint and format of the changed files only, one at a time' },
    { title: 'Review', detail: 'one reviewer per dimension' },
    { title: 'Verify', detail: 'a skeptic tries to refute each finding' },
  ],
}

// Why a workflow: a change that touches the server, the app and the shared schemas is read better by
// reviewers that each look for one kind of problem than by one pass that looks for all of them, and
// a finding is worth reporting only once someone tried to refute it. The checks stay on the changed
// files: a run over the whole repository is slow, loads the machine, and is the person's to start.

const base = (typeof args === 'string' ? args : args?.base) || 'main'

// The pnpm workspace packages (pnpm-workspace.yaml); only these have a typecheck script.
const WORKSPACES = ['shared', 'client', 'server', 'app', 'desktop', 'computer', 'mobile', 'extension']

const SCOPE = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'What the change does, in two or three sentences' },
    packages: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            enum: [...WORKSPACES, 'other'],
            description: 'The workspace package the files belong to; "other" for files outside every package (docker, docs, scripts, .github…)',
          },
          files: { type: 'array', items: { type: 'string' } },
          tests: { type: 'array', items: { type: 'string' }, description: 'Test files of the changed code' },
        },
        required: ['name', 'files', 'tests'],
      },
    },
  },
  required: ['summary', 'packages'],
}

const CHECKS = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          passed: { type: 'boolean' },
          output: { type: 'string', description: 'The failing part only, at most 40 lines' },
        },
        required: ['command', 'passed', 'output'],
      },
    },
  },
  required: ['results'],
}

const FINDINGS = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          line: { type: 'integer' },
          problem: { type: 'string', description: 'What is wrong and why it blocks the merge' },
          reproduce: { type: 'string', description: 'A test, input or steps that show it' },
        },
        required: ['file', 'line', 'problem', 'reproduce'],
      },
    },
  },
  required: ['findings'],
}

const VERDICT = {
  type: 'object',
  properties: {
    refuted: { type: 'boolean' },
    reason: { type: 'string' },
  },
  required: ['refuted', 'reason'],
}

const DIMENSIONS = [
  {
    key: 'correctness',
    prompt:
      'Look for bugs the change adds: wrong conditions, missed cases, races between async steps, state left half-written on an error, database rows and migrations that disagree with the schema, a new field missing on one side of a client/server or desktop/server message.',
  },
  {
    key: 'safety',
    prompt:
      'Look for what the change lets through that it should not: a step that runs without the card or rule it needs, data one person can read or change of another, outside text (web pages, command output, files) treated as instructions, secrets written to logs, a route without its access check.',
  },
  {
    key: 'project-rules',
    prompt:
      'Read CLAUDE.md in the repository root and check the rules in it that apply to the changed files (and to the commit messages of the change). Report a broken rule only with the file and line that breaks it.',
  },
  {
    key: 'tests',
    prompt:
      'Check that each behaviour the change adds or changes has a test that would fail without it, and that the tests do not pass for the wrong reason (asserting on a fake, waiting on nothing, a skipped case). Name the missing test and what it should assert.',
  },
]

phase('Scope')
const scope = await agent(
  `List the change on this branch against "${base}": committed (git diff ${base}...HEAD) and not yet committed (git status). Group the changed files by package and name, for each package, the existing test files of the changed code (by path). Read nothing beyond what you need for that.`,
  { phase: 'Scope', schema: SCOPE, effort: 'low' },
)
if (!scope || !scope.packages.length) {
  log('Nothing changed against the base.')
  return { base, findings: [], checks: [] }
}
const files = scope.packages.flatMap((p) => p.files)
const tests = scope.packages.flatMap((p) => p.tests)
log(`${files.length} files in ${scope.packages.length} packages; ${tests.length} test files.`)

phase('Checks')
// One agent, one command at a time: tests, types and lint running together would load the machine.
const checks = await agent(
  [
    'Run these checks one after another, never at the same time, and never over the whole repository:',
    tests.length
      ? `- the changed code's tests by path, in one run: pnpm vitest run ${tests.join(' ')}`
      : '- no tests: the changed code has none',
    `- the types of each changed package: pnpm --filter ./<package> typecheck, for ${scope.packages.map((p) => p.name).filter((n) => WORKSPACES.includes(n)).join(', ') || 'none (no workspace package changed)'}`,
    `- lint and format of the changed .ts/.tsx/.js files only: pnpm eslint <files> and pnpm prettier --check <files>`,
    'Report each command and whether it passed; for a failure, only the failing part of its output.',
    `Changed files:\n${files.join('\n')}`,
  ].join('\n'),
  { phase: 'Checks', schema: CHECKS, effort: 'low' },
)

const reviewed = await pipeline(
  DIMENSIONS,
  (d) =>
    agent(
      `Review this change for one kind of problem only. ${d.prompt}\n\nThe change: ${scope.summary}\nCompare with "${base}" (git diff ${base}...HEAD, plus uncommitted changes). Files:\n${files.join('\n')}\n\nReport only what would block the merge, each with the file and line, why it is wrong, and a test, input or steps that show it. Do not run tests. Report nothing rather than a guess.`,
      { phase: 'Review', label: `review:${d.key}`, schema: FINDINGS },
    ),
  (r, d) =>
    parallel(
      (r?.findings ?? []).slice(0, 6).map((f) => () =>
        agent(
          `Try to refute this review finding about the change on this branch (compared with "${base}"). Read the code at ${f.file}:${f.line} and around it, and anything it depends on. Say refuted=true if the code is right, the case cannot happen, or the finding is about code the change did not touch; refuted=false only if you can follow the reproduction to a wrong result.\n\nFinding (${d.key}): ${f.problem}\nReproduce: ${f.reproduce}`,
          { phase: 'Verify', label: `verify:${f.file}:${f.line}`, schema: VERDICT },
        ).then((v) => (v && !v.refuted ? { ...f, dimension: d.key, why: v.reason } : null)),
      ),
    ).then((list) => {
      const over = (r?.findings?.length ?? 0) - 6
      if (over > 0) log(`${d.key}: ${over} more findings were not verified.`)
      return list.filter(Boolean)
    }),
)

const findings = reviewed.filter(Boolean).flat()
log(`${findings.length} findings survived verification.`)
return {
  base,
  summary: scope.summary,
  checks: checks?.results ?? [],
  findings,
}
