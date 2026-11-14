const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');

// The coverage entry is a repository tool, not src/ code, so it has its own entry rather than
// joining test:unit. What matters here is that a bad --test-timeout stops the run before node
// starts, with a message naming the problem: forwarding it as-is would fail mid-run instead.
const coverage = path.resolve(__dirname, 'coverage.cjs');

function run(...args) {
    const result = spawnSync(process.execPath, [coverage, ...args], { encoding: 'utf8' });
    return { status: result.status, stderr: result.stderr };
}

test('coverage rejects a --test-timeout that is not a positive whole number', () => {
    for (const value of ['abc', '-1', '0', '1.5', '1e3', ' 1000', '99999999999999999999', '']) {
        const result = run(`--test-timeout=${value}`);
        assert.equal(result.status, 1, `--test-timeout=${value} must be refused`);
        assert.match(result.stderr, /positive whole number of milliseconds/, value);
    }
});

test('coverage rejects more than one --test-timeout', () => {
    const result = run('--test-timeout=1000', '--test-timeout=2000');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /at most one/);
});
