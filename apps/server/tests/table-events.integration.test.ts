import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { createClient, type MotherbaseClient } from '@motherbase/client';
import prisma from '../lib/prisma';
import { RlsPool } from '../lib/rls-pool';
import { invalidateCatalog } from '../services/rest-api/catalog';
import { RestApiService } from '../services/rest-api/rest-api.service';
import { TableEventsService } from '../services/events/table-events.service';
import { SocketService } from '../services/socket.service';
import { RealtimeBroadcastService } from '../services/realtime/realtime-broadcast.service';
import { RealtimeOutboxService } from '../services/realtime/realtime-outbox.service';
import { RealtimePostgresService } from '../services/realtime/realtime-postgres.service';
import { RealtimePresenceService } from '../services/realtime/realtime-presence.service';
import { RealtimeTopicService } from '../services/realtime/realtime-topic.service';
import { TableWatchService } from '../services/realtime/table-watch.service';
import { lockOutbox } from './fixtures/outbox-lock';

/**
 * Webhooks and realtime hear every write, whoever makes it. Real database,
 * outbox, socket and SDK; only the webhook sender is replaced.
 */

const TOKENS: Record<string, { id: string; role: string }> = {
  alice: { id: 'alice', role: 'USER' },
  bob: { id: 'bob', role: 'USER' },
};

const pool = new RlsPool();
const dispatch = vi.fn(async (_model: string, _action: string, _rows: unknown[]) => {});
const deps: Record<string, any> = {
  prisma,
  RlsPool: pool,
  EventDispatcherService: { dispatch },
  SettingsService: { get: async () => ({ enablePostgresChanges: true, maxChannelsPerClient: 100, privateOnly: false }) },
  RealtimeAdminService: {
    setIO: () => {},
    pushEvent: () => {},
    isModelEnabled: async () => true,
    getModelConfig: async () => ({ respectRls: true }),
  },
};
for (const [name, Service] of Object.entries({
  SocketService, RealtimeTopicService, RealtimePresenceService, RealtimePostgresService, RealtimeBroadcastService,
  RealtimeOutboxService, TableEventsService, TableWatchService, RestApiService,
})) deps[name] = new Service(deps as any);

const http = createServer();
const io = new Server(http, { path: '/ws' });
const clients: MotherbaseClient[] = [];
let url: string;

const sql = (statement: string) => prisma.$executeRawUnsafe(statement);

async function drain(): Promise<void> {
  while (await deps.RealtimeOutboxService.processNext()) { /* until empty */ }
}

/** What the webhooks were sent, one entry per dispatch. */
async function webhookEvents() {
  await drain();
  // Other test files write to their own tables meanwhile.
  return dispatch.mock.calls.map(([model, action, rows]) => ({ model, action, rows })).filter(event => event.model.startsWith('te_'));
}

const queued = async () => Number((await prisma.$queryRawUnsafe<any[]>(`SELECT count(*) AS n FROM "platform"."realtime_outbox" WHERE "model" LIKE 'te\\_%'`))[0].n);

async function listen(token: string, table: string) {
  const client = createClient(url, undefined, {
    storage: { get: () => ({ accessToken: token, user: { id: token } }) as any, set: () => {} },
  });
  clients.push(client);
  const changes: Array<{ type: string; new: any; old: any }> = [];
  const channel = client.channel(`changes:${table}`).on('postgres_changes', { event: '*', schema: 'public', table }, change => {
    changes.push({ type: change.eventType, new: change.new, old: change.old });
  });
  await new Promise<void>((resolve, reject) => channel.subscribe((status, err) => (status === 'SUBSCRIBED' ? resolve() : reject(err ?? status))));
  return { client, changes };
}

async function webhookOn(...events: string[]) {
  await prisma.webhook.create({ data: { name: 'table-events', url: 'https://example.test', events, secret: 'whsec_x' } });
}

let unlockOutbox: () => Promise<void>;

beforeAll(async () => {
  unlockOutbox = await lockOutbox();
  await sql(`DROP TABLE IF EXISTS te_notes, te_log, te_parts, te_users CASCADE`);
  await sql(`CREATE TABLE te_notes (id bigint PRIMARY KEY, owner text, body text, password text)`);
  await sql(`ALTER TABLE te_notes ENABLE ROW LEVEL SECURITY`);
  await sql(`CREATE POLICY te_notes_own ON te_notes TO authenticated USING (te_notes.owner = auth.uid()) WITH CHECK (true)`);
  await sql(`CREATE TABLE te_log (id serial PRIMARY KEY, note bigint)`);
  await sql(`CREATE TABLE te_parts (id int, day date, PRIMARY KEY (id, day)) PARTITION BY RANGE (day)`);
  await sql(`CREATE TABLE te_parts_2026 PARTITION OF te_parts FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')`);
  await sql(`CREATE OR REPLACE FUNCTION te_log_note() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN INSERT INTO te_log (note) VALUES (NEW.id); RETURN NULL; END $$`);
  await sql(`CREATE TRIGGER te_log_note AFTER INSERT ON te_notes FOR EACH ROW EXECUTE FUNCTION te_log_note()`);
  await sql(`GRANT ALL ON te_notes, te_log, te_parts TO authenticated, service_role`);
  invalidateCatalog();

  io.use((socket, next) => {
    const user = TOKENS[String((socket.handshake.auth as { token?: string })?.token)];
    if (user) socket.data.user = user;
    next();
  });
  deps.SocketService.initialize(io);
  await deps.TableWatchService.start(io);
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  await prisma.webhook.deleteMany();
  await sql(`TRUNCATE te_notes, te_log, te_parts`);
  await sql(`DELETE FROM "platform"."realtime_outbox"`);
  dispatch.mockClear();
});

afterEach(() => { for (const client of clients.splice(0)) client.realtime.disconnect(); });

afterAll(async () => {
  io.close();
  await prisma.webhook.deleteMany();
  await sql(`DROP TABLE IF EXISTS te_notes, te_log, te_parts CASCADE`);
  await sql(`DROP FUNCTION IF EXISTS te_log_note()`);
  await sql(`DELETE FROM "platform"."realtime_outbox"`);
  await pool.end();
  await unlockOutbox();
});

describe('webhooks', () => {
  it('hear a write made in SQL, masked, and only the identity of a deleted row', async () => {
    await webhookOn('te_notes.*');
    await sql(`INSERT INTO te_notes VALUES (9007199254740993, 'alice', 'one', 'secret')`);
    await sql(`UPDATE te_notes SET body = 'two'`);
    await sql(`DELETE FROM te_notes`);

    const events = await webhookEvents();
    expect(events.map(event => event.action)).toEqual(['created', 'updated', 'deleted']);
    expect(events[0].rows[0]).toMatchObject({ owner: 'alice', body: 'one' });
    expect(JSON.stringify(events)).not.toContain('secret');
    expect(events[1].rows[0]).toMatchObject({ body: 'two' });
    expect(Object.keys(events[2].rows[0] as object)).toEqual(['id']);
    // Through JSON this id would have become ...992.
    expect(String((events[2].rows[0] as any).id)).toBe('9007199254740993');
  });

  it('hear what a trigger writes behind a REST write, and the REST write once', async () => {
    await webhookOn('*');
    await deps.RestApiService.handlePost('te_notes', { id: 1, owner: 'alice', body: 'x' }, { id: 'alice', role: 'USER' });
    // The REST write dispatches after its commit; only the trigger's goes through the outbox.
    const events = await webhookEvents();
    expect(events.filter(event => event.model === 'te_notes')).toHaveLength(1);
    expect(events.filter(event => event.model === 'te_log')).toMatchObject([{ action: 'created', rows: [{ note: expect.anything() }] }]);
  });

  it('name the parent table for a write to a partition', async () => {
    await webhookOn('te_parts.created');
    await sql(`INSERT INTO te_parts VALUES (1, '2026-02-01')`);
    await sql(`INSERT INTO te_parts_2026 VALUES (2, '2026-02-01')`);
    expect((await webhookEvents()).map(event => [event.model, (event.rows[0] as any).id])).toEqual([['te_parts', 1], ['te_parts', 2]]);
  });

  it('keep every row of a bulk write, in order', async () => {
    await webhookOn('te_log.created');
    await sql(`INSERT INTO te_log (id, note) SELECT i, i FROM generate_series(1, 250) i`);
    const events = await webhookEvents();
    expect(events.map(event => event.rows.length)).toEqual([100, 100, 50]);
    expect(events.flatMap(event => event.rows.map((row: any) => row.id))).toEqual(Array.from({ length: 250 }, (_, i) => i + 1));
  });

  it('send nothing for a rolled-back write, nor past the row limit, which must not fail the write', async () => {
    await webhookOn('*');
    await expect(prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe(`INSERT INTO te_log (note) VALUES (1)`);
      throw new Error('undo');
    })).rejects.toThrow('undo');
    await sql(`INSERT INTO te_log (note) SELECT i FROM generate_series(1, 10001) i`);
    expect(await queued()).toBe(0);
  });

  it('cost nothing when nobody listens', async () => {
    await webhookOn('te_parts.*', 'te_log.deleted');
    await sql(`INSERT INTO te_log (note) VALUES (1)`);
    expect(await queued()).toBe(0);
  });
});

describe('realtime', () => {
  it('delivers a write made in SQL to the subscribers whose policies show the row', async () => {
    const alice = await listen('alice', 'te_notes');
    const bob = await listen('bob', 'te_notes');
    await sql(`INSERT INTO te_notes VALUES (1, 'alice', 'hers', null), (2, 'bob', 'his', null)`);
    // The visibility check reads the row as it is now, so it must still be there.
    await drain();
    await sql(`DELETE FROM te_notes`);
    await drain();

    await vi.waitFor(() => expect([alice.changes.length, bob.changes.length]).toEqual([2, 2]));
    expect(alice.changes.map(change => [change.type, Number(change.new?.id ?? change.old?.id)])).toEqual([['INSERT', 1], ['DELETE', 1]]);
    expect(bob.changes.map(change => [change.type, Number(change.new?.id ?? change.old?.id)])).toEqual([['INSERT', 2], ['DELETE', 2]]);
    expect(Object.keys(alice.changes[1].old)).toEqual(['id']);
  });

  it('stops queueing once the last subscriber has left', async () => {
    const { client } = await listen('alice', 'te_notes');
    client.realtime.disconnect();
    await vi.waitFor(async () => expect(await prisma.realtimeWatchedTable.count()).toBe(0));
    await sql(`INSERT INTO te_notes VALUES (1, 'alice', 'x', null)`);
    expect(await queued()).toBe(0);
  });

  it('listens again after a restore replaced the list of watched tables', async () => {
    const { changes } = await listen('alice', 'te_notes');
    await sql(`DELETE FROM "platform"."realtime_watched_tables"`);
    await deps.TableWatchService.resync();
    await sql(`INSERT INTO te_notes VALUES (1, 'alice', 'x', null)`);
    await drain();
    await vi.waitFor(() => expect(changes).toHaveLength(1));
  });
});
