#!/usr/bin/env node
// Reports node:test coverage for the unit test files, taking the file list from package.json's
// `test:unit` script so the two entries cannot drift apart.
//
// WHY a separate entry point: `test:unit` chains one `node --test` per file with `&&` so it
// stops at the first failing file. A single `node --test` over the whole list is what makes a
// combined coverage report possible — node:test aggregates coverage per process — but it keeps
// going after a failure and orders the report by completion. That is the wrong shape for a
// fix loop and the right shape for a coverage reading, so the two stay separate commands.
//
// This does not run the suite twice: it reports coverage and exits with the test result.

const { spawnSync } = require('node:child_process');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');

const projectDir = path.resolve(__dirname, '..');
const pkg = JSON.parse(readFileSync(path.join(projectDir, 'package.json'), 'utf8'));

// test:unit is a `&&` chain of `node --test <file>` commands; the operands are the test files.
const files = pkg.scripts['test:unit']
    .split('&&')
    .map(command => command.trim().replace(/^node\s+--test\s+/, ''))
    .filter(command => command && !command.startsWith('-'));

if (files.length === 0) {
    console.error('test:unit lists no test files');
    process.exit(1);
}

const missing = files.filter(file => !existsSync(path.join(projectDir, file)));
if (missing.length > 0) {
    console.error('test:unit lists files that do not exist:\n' + missing.join('\n'));
    process.exit(1);
}

// `--test-timeout=<ms>` lets the mutation run fail a hung test quickly instead of waiting for
// Stryker to kill the process, which also names the timeout in the report. A mutator can hang
// a test by breaking the code that resolves a promise, so this is the common case there.
const timeoutArg = process.argv.find(argument => argument.startsWith('--test-timeout='));
const timeoutFlags = timeoutArg ? [timeoutArg] : [];

// Vendored third-party code is excluded: its coverage says nothing about these tests.
const result = spawnSync(process.execPath, [
    '--test',
    ...timeoutFlags,
    '--experimental-test-coverage',
    '--test-coverage-include=src/**',
    '--test-coverage-exclude=src/lib/purify*',
    ...files
], { cwd: projectDir, stdio: 'inherit' });

process.exit(result.status === null ? 1 : result.status);
