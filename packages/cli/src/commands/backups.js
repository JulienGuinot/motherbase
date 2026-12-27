'use strict';

// `backups`: the dumps the server takes and keeps (Supabase's name for the
// group). `db dump` is another thing: a dump written on this machine.

const api = require('../api');
const prompt = require('../prompt');
const { output, parseKeyValues } = require('./_util');
const { CliError } = require('../context');

const subcommands = {
  list: {
    summary: 'List database backups',
    usage: 'motherbase backups list',
    async run(ctx) {
      const data = await api.adminRequest(ctx, 'GET', '/backups/list');
      output(ctx, data, (d, ui) => ui.json(d));
    },
  },
  create: {
    summary: 'Create a database backup on the server',
    usage: 'motherbase backups create [file]',
    async run(ctx, args) {
      const body = args[0] ? { file: args[0] } : {};
      const data = await api.adminRequest(ctx, 'POST', '/backups', { body });
      output(ctx, data, (d, ui) => ui.success(`Backup created${d && d.file ? `: ${d.file}` : ''}`));
    },
  },
  restore: {
    summary: 'Restore the database from a server dump or offsite key',
    usage: 'motherbase backups restore <file> | --key <remoteKey>  --confirm',
    async run(ctx, args, flags) {
      const file = args[0];
      const key = flags.key;
      if (!file && !key) throw new CliError('Provide a <file> or --key <remoteKey>.');
      if (!flags.confirm && !flags.yes) {
        const ok = await prompt.confirm('This will overwrite the database. Continue?');
        if (!ok) throw new CliError('Aborted.');
      }
      const body = key ? { key, confirm: 'RESTORE' } : { file, confirm: 'RESTORE' };
      const data = await api.adminRequest(ctx, 'POST', '/backups/restore', { body });
      output(ctx, data, (d, ui) => ui.success('Restore complete'));
    },
  },
  config: {
    summary: 'Show the backup schedule and retention, or change them',
    usage: 'motherbase backups config [--set key=value ...]',
    async run(ctx, _args, flags) {
      const sets = [].concat(flags.set || []).filter(Boolean);
      if (sets.length) {
        const data = await api.adminRequest(ctx, 'PUT', '/backups/config', { body: parseKeyValues(sets) });
        output(ctx, data, (d, ui) => ui.success('Backup config saved'));
        return;
      }
      const data = await api.adminRequest(ctx, 'GET', '/backups/config');
      output(ctx, data, (d, ui) => ui.keyValue(d || {}));
    },
  },
};

module.exports = {
  summary: 'Database backups on the server: take, list, restore, schedule',
  usage: 'motherbase backups <list|create|restore|config> ...',
  subcommands,
};
