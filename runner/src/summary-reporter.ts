import type { FullConfig, Reporter, Suite, TestCase } from '@playwright/test/reporter';
import { appendFileSync } from 'node:fs';

/** Prints one line per adapter instance, in CI also as job summary. */
export default class SummaryReporter implements Reporter {
  private suite?: Suite;

  onBegin(_config: FullConfig, suite: Suite) {
    this.suite = suite;
  }

  onEnd() {
    // the top level `describe` is the adapter, or gw2.me for the tests of the stack itself
    const groups = new Map<string, TestCase[]>();

    for(const test of this.suite?.allTests() ?? []) {
      // titlePath: root, project, file, ...describes, test
      const group = test.titlePath().slice(3, -1).join(' › ');
      groups.set(group, [...groups.get(group) ?? [], test]);
    }

    const rows = Array.from(groups, ([group, tests]) => {
      const passed = tests.filter((test) => test.outcome() === 'expected').length;
      const failed = tests.filter((test) => test.outcome() === 'unexpected').map(({ title }) => title);
      const version = tests.flatMap(({ annotations }) => annotations).find(({ type }) => type === 'version')?.description ?? '';
      // tests that didn't run (e.g. because of `maxFailures`) are not successful
      const ok = passed === tests.length;

      return { group, version, ok, result: `${passed}/${tests.length} passed`, failed: failed.join(', ') };
    });

    console.log(`\n${rows.map((row) => `${row.ok ? '✓' : '✗'} ${row.group} ${row.version} - ${row.result}${row.failed ? ` - failed: ${row.failed}` : ''}`).join('\n')}`);

    if(process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
        `### gw2.me \`${process.env.IMAGE_VERSION || 'latest'}\``,
        '',
        '| | Adapter | Version | Result | Failed |',
        '|---|---|---|---|---|',
        ...rows.map((row) => `| ${row.ok ? '✅' : '❌'} | ${row.group} | ${row.version} | ${row.result} | ${row.failed} |`),
        ''
      ].join('\n'));
    }
  }

  printsToStdio() {
    return false;
  }
}
