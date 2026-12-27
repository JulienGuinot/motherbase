import type { Server } from 'socket.io';
import BaseContext from '../../context/base-context';
import { logActivity } from '../../lib/activity-log';
import { errorMessage } from '../../lib/errors';
import { modelOfRoom } from '../socket.service';

/**
 * Tells the database which tables have a realtime subscriber, so that a write
 * nobody listens to queues nothing (see the table_events migration).
 */
export class TableWatchService extends BaseContext {
  private readonly watched = new Set<string>();
  /** One change at a time: the last subscriber leaving and a new one joining must not cross. */
  private tail: Promise<void> = Promise.resolve();

  /** No socket is connected yet: whatever the table holds belongs to a process that is gone. */
  async start(io: Server): Promise<void> {
    await this.clear();
    io.of('/').adapter.on('delete-room', (room: string) => {
      const model = modelOfRoom(room);
      if (model) void this.sync(model);
    });
  }

  /** Resolves once a write to this table is heard. Never rejects: REST writes are heard anyway. */
  sync(model: string): Promise<void> {
    this.tail = this.tail.then(() => this.apply(model)).catch(error => {
      logActivity('error', 'realtime', `[realtime] could not watch "${model}": ${errorMessage(error)}`);
    });
    return this.tail;
  }

  /** After a restore, which put back the table as it was in the dump. */
  async resync(): Promise<void> {
    const models = [...this.watched];
    this.watched.clear();
    await this.clear();
    await Promise.all(models.map(model => this.sync(model)));
  }

  /** A leftover row only costs a few useless events: never a reason not to start. */
  private async clear(): Promise<void> {
    try {
      await this.di.prisma.$executeRaw`DELETE FROM "platform"."realtime_watched_tables"`;
    } catch (error) {
      logActivity('error', 'realtime', `[realtime] could not clear the watched tables: ${errorMessage(error)}`);
    }
  }

  private async apply(model: string): Promise<void> {
    const wanted = this.di.SocketService.getSubscriberSocketIds(model).size > 0;
    if (wanted === this.watched.has(model)) return;
    if (wanted) {
      await this.di.prisma.$executeRaw`
        INSERT INTO "platform"."realtime_watched_tables" ("model") VALUES (${model}) ON CONFLICT DO NOTHING`;
      this.watched.add(model);
    } else {
      await this.di.prisma.$executeRaw`DELETE FROM "platform"."realtime_watched_tables" WHERE "model" = ${model}`;
      this.watched.delete(model);
    }
  }
}
