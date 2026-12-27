import type { RealtimeOutbox } from '@prisma/client';
import { maskRow } from '../../constants/admin.constants';
import BaseContext from '../../context/base-context';
import { rlsContextFor } from '../../lib/rls-claims';
import { withOwnerRole } from '../../lib/with-owner-role';
import { getCatalog } from '../rest-api/catalog';
import { deletedIdentity, isRestExposable, REST_SCHEMA, relationSql, toRestModel } from '../rest-api/rest-model';
import type { EventAction } from './event-dispatcher.service';

/**
 * Delivers the row changes the database triggers queued: the writes that did
 * not come through the REST API. Same rules as its own events: internal tables
 * are never announced, secrets are masked, a deletion carries only the identity
 * of the row.
 */
export class TableEventsService extends BaseContext {
  async deliver(event: Pick<RealtimeOutbox, 'id' | 'dbName' | 'action' | 'destination'>): Promise<void> {
    const table = (await getCatalog()).table(REST_SCHEMA, event.dbName);
    // Dropped or renamed since, or not a table the API shows.
    if (!table || !isRestExposable(table)) return;
    const model = toRestModel(table);
    if (model.system) return;

    const action = event.action as EventAction;
    const { rows, raw } = await this.readRows(event.id, relationSql(model));
    const identity = deletedIdentity(table);
    const payloads = action === 'deleted'
      ? rows.map(row => Object.fromEntries(identity.map(column => [column, row[column]])))
      : rows.map(row => maskRow(row));

    if (event.destination === 'webhook') {
      await this.di.EventDispatcherService.dispatch(model.model, action, payloads);
      return;
    }
    const audience = action === 'deleted'
      ? await this.di.RealtimeBroadcastService.deletedRowsAudience(model, identity.includes('id') ? rows.map(row => row.id) : [], raw)
      : undefined;
    await this.di.RealtimeBroadcastService.deliverPersisted(model, action, payloads, audience);
  }

  /** Through the table's own row type, so that values decode as they do for a REST write. */
  private readRows(id: string, relation: string): Promise<{ rows: Array<Record<string, unknown>>; raw: string }> {
    return this.di.RlsPool.withRlsTx(rlsContextFor({ serviceRole: true }), client => withOwnerRole(client, async () => {
      const { rows } = await client.query(
        `SELECT restored.* FROM "platform"."realtime_outbox" event
         CROSS JOIN LATERAL jsonb_array_elements(event."payloads") WITH ORDINALITY AS element(value, position)
         CROSS JOIN LATERAL jsonb_populate_record(NULL::${relation}, element.value) restored
         WHERE event."id" = $1 ORDER BY element.position`,
        [id],
      );
      const { rows: [stored] } = await client.query('SELECT "payloads"::text AS raw FROM "platform"."realtime_outbox" WHERE "id" = $1', [id]);
      return { rows, raw: stored?.raw ?? '[]' };
    }));
  }
}
