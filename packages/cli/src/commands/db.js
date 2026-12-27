'use strict';

const fs = require('fs');
const path = require('path');
const api = require('../api');
const rls = require('./rls');
const { subcommands: backups } = require('./backups');
const { output, alias, renamed } = require('./_util');
const { CliError } = require('../context');

const subcommands = {
  tables: {
    summary: 'List database tables',
    usage: 'motherbase db tables',
    async run(ctx) {
      const data = await api.adminRequest(ctx, 'GET', '/schema/tables');
      const tables = (data && data.tables) || data || [];
      output(ctx, data, (_d, ui) =>
        ui.table(Array.isArray(tables) ? tables : [], [
          { key: 'name', label: 'TABLE' },
          { key: 'schema', label: 'SCHEMA' },
        ]),
      );
    },
  },
  sql: {
    summary: 'Run SQL from -e "..." or a file',
    usage: 'motherbase db sql -e "select 1" | motherbase db sql <file.sql>',
    async run(ctx, args, flags) {
      let sql = flags.e || flags.execute;
      if (!sql && args[0]) sql = fs.readFileSync(path.resolve(ctx.cwd, args[0]), 'utf8');
      if (!sql) throw new CliError('Provide SQL via -e "..." or a file path.');
      const data = await api.adminRequest(ctx, 'POST', '/sql', { body: { sql } });
      output(ctx, data, (d, ui) => {
        if (d && Array.isArray(d.rows)) ui.table(d.rows);
        else if (Array.isArray(d)) ui.table(d);
        else ui.json(d);
      });
    },
  },
};

// Supabase's local-files workflow: push, pull, diff, reset, dump, seed.
Object.assign(subcommands, require('../migration/commands').dbSubcommands);
// Studio's Database section: indexes, enum types, roles, column privileges, publications.
Object.assign(subcommands, require('./db-catalog'));

// Supabase's `db lint`: the same advisor as `rls lint`.
subcommands.lint = alias(rls.subcommands.lint, 'motherbase db lint [--level critical|warning|info]');

// The server backups lived here before they had their group.
subcommands.backup = renamed(backups.create, 'backups create');
subcommands.restore = renamed(backups.restore, 'backups restore');
subcommands.backups = renamed(
  { run: (ctx, args, flags) => (args[0] === 'config' ? backups.config : backups.list).run(ctx, args.slice(1), flags) },
  'backups list|config',
);

module.exports = {
  summary: 'Database: tables, SQL, dumps, indexes, types, roles, publications',
  usage: 'motherbase db <push|pull|diff|reset|dump|seed|tables|sql|lint|indexes|types|roles|column-privileges|publications> ...',
  subcommands,
};
