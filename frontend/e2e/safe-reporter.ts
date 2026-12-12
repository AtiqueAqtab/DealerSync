import {basename} from 'node:path';
import type {FullResult, Reporter, TestCase, TestResult} from '@playwright/test/reporter';

export default class SafeReporter implements Reporter {
    private readonly counts = new Map<string, number>();

    printsToStdio() {
        // Opt out of Playwright's automatic screen reporter, including raw failure output.
        return true;
    }

    onTestEnd(test: TestCase, result: TestResult) {
        this.counts.set(result.status, (this.counts.get(result.status) ?? 0) + 1);
        const location = result.error?.location ?? test.location;
        console.log(`[browser test] ${result.status}: ${test.title} (${basename(location.file)}:${location.line})`);
    }

    onEnd(result: FullResult) {
        const counts = ['passed', 'failed', 'timedOut', 'skipped', 'interrupted'].map(
            status => `${this.counts.get(status) ?? 0} ${status}`,
        );
        console.log(`[browser summary] ${result.status}: ${counts.join(', ')}`);
    }
}
