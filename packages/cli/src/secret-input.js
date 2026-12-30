'use strict';

// Where a command takes a password or a secret from. `--password <value>` stays,
// but a command line is readable by every process of the machine and is kept in
// the shell history, so there are two ways around it: standard input for a
// script (`--password-stdin`), and a masked prompt for a person.

const fs = require('fs');
const prompt = require('./prompt');
const { CliError } = require('./context');

function readStdin() {
  // Only the newline that `echo` or an editor adds: a secret may end in a space.
  return fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
}

/**
 * The value of `--<name>`, or undefined when it was not given and is optional.
 * A bare `--<name>` asks for it, as a missing required one does on a terminal.
 */
async function secretInput(flags, name, { required = false, label = name } = {}) {
  const value = flags[name];
  if (flags[`${name}-stdin`]) {
    if (value !== undefined) throw new CliError(`pass either --${name} or --${name}-stdin`);
    const piped = module.exports.readStdin();
    if (!piped) throw new CliError(`--${name}-stdin was given nothing on standard input`);
    return piped;
  }
  if (typeof value === 'string' && value) return value;
  if (value === undefined && !required) return undefined;
  if (!process.stdin.isTTY) {
    throw new CliError(`--${name} is required: pipe it in with --${name}-stdin, or run this in a terminal to be asked`);
  }
  const typed = await prompt.password(`${label[0].toUpperCase()}${label.slice(1)}: `);
  if (!typed) throw new CliError(`${label} is required`);
  return typed;
}

module.exports = { secretInput, readStdin };
