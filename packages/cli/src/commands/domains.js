'use strict';

// Custom domains (Supabase's `supabase domains`): Console routes on the linked
// project.

const api = require('../api');
const { output, requireArg, consoleProjectPath } = require('./_util');

function renderHostname(d, ui) {
  const custom = d.customHostname;
  if (!custom) {
    ui.info(`No custom domain. The API answers on ${d.projectDomain}.`);
    return;
  }
  ui.keyValue({ hostname: custom.hostname, status: custom.status, projectDomain: d.projectDomain });
  if (custom.status !== 'active') {
    ui.print('');
    ui.print('Publish these DNS records, then run `motherbase domains reverify`:');
    ui.table(custom.requiredRecords, [
      { key: 'type', label: 'TYPE' },
      { key: 'name', label: 'NAME' },
      { key: 'value', label: 'VALUE' },
    ]);
  }
  for (const check of custom.checks || []) {
    ui[check.ok ? 'success' : 'warn'](`${check.record} ${check.name}: ${check.ok ? 'ok' : `found ${check.found.join(', ') || 'nothing'}`}`);
  }
}

const hostnamePath = (ctx, suffix = '') => consoleProjectPath(ctx, `/custom-hostname${suffix}`);

const domains = {
  summary: 'Custom domain for the linked project\'s API',
  usage: 'motherbase domains <create|get|reverify|activate|delete> ...',
  subcommands: {
    create: {
      summary: 'Start using a custom hostname (prints the DNS records to publish)',
      usage: 'motherbase domains create --custom-hostname <api.example.com>',
      async run(ctx, _args, flags) {
        const hostname = requireArg(flags['custom-hostname'], 'custom-hostname');
        const data = await api.consoleRequest(ctx, 'POST', hostnamePath(ctx), { body: { hostname } });
        output(ctx, data, renderHostname);
      },
    },
    get: {
      summary: 'Show the custom hostname and its verification state',
      usage: 'motherbase domains get',
      async run(ctx) {
        output(ctx, await api.consoleRequest(ctx, 'GET', hostnamePath(ctx)), renderHostname);
      },
    },
    reverify: {
      summary: 'Check the DNS records again',
      usage: 'motherbase domains reverify',
      async run(ctx) {
        output(ctx, await api.consoleRequest(ctx, 'POST', hostnamePath(ctx, '/reverify')), renderHostname);
      },
    },
    activate: {
      summary: 'Serve the API on the verified hostname (TLS is issued on first request)',
      usage: 'motherbase domains activate',
      async run(ctx) {
        output(ctx, await api.consoleRequest(ctx, 'POST', hostnamePath(ctx, '/activate')), renderHostname);
      },
    },
    delete: {
      summary: 'Stop using the custom hostname',
      usage: 'motherbase domains delete',
      async run(ctx) {
        const data = await api.consoleRequest(ctx, 'DELETE', hostnamePath(ctx));
        output(ctx, data, (_d, ui) => ui.success('Custom hostname removed'));
      },
    },
  },
};

module.exports = { domains };
