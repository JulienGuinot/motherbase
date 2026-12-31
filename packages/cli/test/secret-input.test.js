'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const read = (flags, options, input = '') =>
  spawnSync(
    process.execPath,
    ['-e', `require(${JSON.stringify(path.resolve(__dirname, '../src/secret-input.js'))})
      .secretInput(${JSON.stringify(flags)}, 'secret', ${JSON.stringify(options)})
      .then(v => process.stdout.write(JSON.stringify([v])), e => { process.stderr.write(e.message); process.exit(1); })`],
    { input, encoding: 'utf8' },
  );

test('--secret-stdin takes the value from standard input, less its final newline', () => {
  assert.strictEqual(read({ 'secret-stdin': true }, {}, 'two\nlines \n').stdout, JSON.stringify(['two\nlines ']));
  assert.match(read({ 'secret-stdin': true }, {}, '').stderr, /nothing on standard input/);
  assert.match(read({ 'secret-stdin': true, secret: 'x' }, {}, 'y').stderr, /either/);
});

test('--secret still works, and an optional one may be left out', () => {
  assert.strictEqual(read({ secret: 'x' }, { required: true }).stdout, '["x"]');
  assert.strictEqual(read({}, {}).stdout, '[null]');
});

test('without a terminal a missing secret is an error, never an empty value or a hang', () => {
  assert.match(read({}, { required: true }).stderr, /--secret-stdin/);
  assert.match(read({ secret: true }, {}).stderr, /--secret-stdin/);
});
