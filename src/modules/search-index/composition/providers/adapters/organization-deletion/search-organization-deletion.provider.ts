import { randomUUID } from 'node:crypto';

import { CONFIG } from '@cadenway/nest-common';
import { SystemTransactionRunner } from '@cadenway/nest-common/database';
import type { DatabaseSchema } from '@cadenway/nest-common/database';
import { EventConsumers } from '@cadenway/nest-messaging';
import type {
  BeforeApplicationShutdown,
  FactoryProvider,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Logger } from '@nestjs/common';

import type { AppConfig } from '../../../../../../config/app-config.js';
import { EraseDeletedOrganization } from '../../../../application/use-cases/commands/organization-deletion/erase-deleted-organization/erase-deleted-organization.use-case.js';
import { RecordOrganizationDeletionTransition } from '../../../../application/use-cases/commands/organization-deletion/record-organization-deletion-transition/record-organization-deletion-transition.use-case.js';
import { RecoverDeletedOrganizations } from '../../../../application/use-cases/commands/organization-deletion/recover-deleted-organizations/recover-deleted-organizations.use-case.js';
import type { MeilisearchIndexAdapter } from '../../../../infrastructure/adapters/meilisearch/meilisearch-index.adapter.js';
import { MeilisearchSearchOrganizationEraserAdapter } from '../../../../infrastructure/adapters/meilisearch/meilisearch-search-organization-eraser.adapter.js';
import { DrizzleSearchOrganizationDeletionUnitOfWork } from '../../../../infrastructure/persistence/drizzle/transactions/organization-deletion/drizzle-search-organization-deletion.unit-of-work.js';
import { subscribeOrganizationDeletionEvents } from '../../../../presentation/messaging/handlers/organization-deletion/organization-deletion-events.handler.js';
import { SEARCH_AUTHORITIES } from '../../../tokens/authority/search-authorities.token.js';
import { SEARCH_INDEX_ENGINE } from '../../../tokens/rebuild/search-index-engine.token.js';
import type { SearchAuthorities } from '../authority/search-authorities.provider.js';

/** Lease of one recovery page; a failed read retries after it. Erasures lease in the database. */
const leaseMs = 120_000;

/** Wait before checking again whether a held physical write of the organization settled. */
const heldWriteRetryMs = 30_000;

/** Interval between two scans of the deleted-organization export once caught up. */
const rescanMs = 600_000;

/** Interval between two full rescans from the first page of the export. */
const fullRescanMs = 86_400_000;

/** Interval between two passes while nothing is due. */
const idleDelayMs = 5_000;

/** Operations the worker runs once the deletion is enabled. */
interface OrganizationDeletionOperations {
  // #region Properties
  /** Applies one deletion transition. */
  readonly record: RecordOrganizationDeletionTransition;

  /** Erases one deleted organization from the index. */
  readonly erase: EraseDeletedOrganization;

  /** Reads one page of the deleted-organization export. */
  readonly recover: RecoverDeletedOrganizations;
  // #endregion
}

/** Subscribes the deletion events, then erases and recovers deleted organizations in a loop. */
class SearchOrganizationDeletionWorker
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  // #region Properties
  /** Cancellation shared by all operations of this replica. */
  private readonly shutdown = new AbortController();

  /** Structured worker log without organization names or upstream bodies. */
  private readonly logger = new Logger(SearchOrganizationDeletionWorker.name);

  /** Next pass, if scheduled. */
  private timer?: ReturnType<typeof setTimeout>;

  /** Pending pass to await before shutdown. */
  private inFlight?: Promise<void>;
  // #endregion

  // #region Constructor
  /** Receives the consumers and the operations, or null while the deletion is disabled. */
  public constructor(
    private readonly consumers: EventConsumers,
    private readonly operations: OrganizationDeletionOperations | null,
  ) {}
  // #endregion

  // #region Methods
  /** Subscribes before the first page of the export, as `listDeletedOrganizationsInternal` asks. */
  public async onApplicationBootstrap(): Promise<void> {
    if (this.operations === null) return;
    await subscribeOrganizationDeletionEvents(this.consumers, this.operations.record);
    this.schedule(100);
  }

  /** Stops new passes and cancels the external calls of the current one. */
  public async beforeApplicationShutdown(): Promise<void> {
    this.shutdown.abort();
    clearTimeout(this.timer);
    await this.inFlight;
  }

  private schedule(delay: number): void {
    if (this.shutdown.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.run();
    }, delay);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    const operations = this.operations;
    if (operations === null) return;
    let delay = idleDelayMs;
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(60_000)]);
    // Unfinished erasures resume from their tombstones before, and whatever happens to, the
    // export read.
    try {
      const erasure = await operations.erase.execute({
        token: randomUUID(),
        retryAt: new Date(Date.now() + heldWriteRetryMs),
        signal,
      });
      if (erasure === 'erased') delay = 25;
    } catch (error: unknown) {
      this.warn('Search organization erasure failed', error);
    }
    try {
      const now = Date.now();
      const recovery = await operations.recover.execute({
        leaseUntil: new Date(now + leaseMs),
        rescanAt: new Date(now + rescanMs),
        nextFullScanAt: new Date(now + fullRescanMs),
        signal,
      });
      if (recovery === 'continued' || recovery === 'restarted') delay = 25;
    } catch (error: unknown) {
      this.warn('Search deletion recovery failed', error);
    } finally {
      this.schedule(delay);
    }
  }

  private warn(msg: string, error: unknown): void {
    if (this.shutdown.signal.aborted) return;
    this.logger.warn({ msg, errorClass: error instanceof Error ? error.name : 'UnknownError' });
  }
  // #endregion
}

/** Enables the organization deletion behind `SEARCH_ORGANIZATION_DELETION_ENABLED`. */
export const searchOrganizationDeletionProvider: FactoryProvider<SearchOrganizationDeletionWorker> =
  {
    provide: SearchOrganizationDeletionWorker,
    inject: [
      CONFIG,
      EventConsumers,
      SystemTransactionRunner,
      SEARCH_INDEX_ENGINE,
      SEARCH_AUTHORITIES,
    ],
    useFactory: (
      config: AppConfig,
      consumers: EventConsumers,
      system: SystemTransactionRunner<DatabaseSchema>,
      engine: MeilisearchIndexAdapter | null,
      authorities: SearchAuthorities | null,
    ): SearchOrganizationDeletionWorker => {
      if (!config.SEARCH_ORGANIZATION_DELETION_ENABLED) {
        return new SearchOrganizationDeletionWorker(consumers, null);
      }
      if (engine === null || authorities === null) {
        throw new Error(
          'The organization deletion requires Meilisearch and the Search authorities.',
        );
      }
      const unitOfWork = new DrizzleSearchOrganizationDeletionUnitOfWork(system);
      const record = new RecordOrganizationDeletionTransition(unitOfWork);
      return new SearchOrganizationDeletionWorker(consumers, {
        record,
        erase: new EraseDeletedOrganization(
          unitOfWork,
          new MeilisearchSearchOrganizationEraserAdapter(engine),
        ),
        recover: new RecoverDeletedOrganizations(
          unitOfWork,
          authorities.deletedOrganizations,
          record,
        ),
      });
    },
  };
