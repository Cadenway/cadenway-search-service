import type { SearchDeletedOrganizationReader } from '../../../../ports/outbound/http/organization-deletion/search-deleted-organization-reader.port.js';
import type { SearchOrganizationDeletionUnitOfWork } from '../../../../ports/outbound/persistence/organization-deletion/search-organization-deletion-unit-of-work.port.js';
import type { RecordOrganizationDeletionTransition } from '../record-organization-deletion-transition/record-organization-deletion-transition.use-case.js';

import type { RecoverDeletedOrganizationsInput } from './recover-deleted-organizations.input.js';
import type { RecoverDeletedOrganizationsOutput } from './recover-deleted-organizations.output.js';

const pageSize = 100;

/**
 * Records the final deletions Search missed, one page of `GET /internal/v1/deleted-organizations`
 * at a time, as organization-service's `listDeletedOrganizationsInternal` describes.
 *
 * The scan resumes from its persisted cursor. On the last page (`nextCursor: null`) it keeps the
 * cursor that produced that page, so the next periodic scan reads that page again and any later
 * tombstone, never the whole export. Recording a tombstone twice changes nothing.
 */
export class RecoverDeletedOrganizations {
  // #region Constructor
  /** Receives the scan position, the export reader and the deletion recorder. */
  public constructor(
    private readonly unitOfWork: SearchOrganizationDeletionUnitOfWork,
    private readonly reader: SearchDeletedOrganizationReader,
    private readonly record: Pick<RecordOrganizationDeletionTransition, 'execute'>,
  ) {}
  // #endregion

  // #region Methods
  /** Reads and records at most one page when the scan is due. */
  public async execute(
    input: RecoverDeletedOrganizationsInput,
  ): Promise<RecoverDeletedOrganizationsOutput> {
    const position = await this.unitOfWork.run((transaction) =>
      transaction.claimRecoveryScan(input.leaseUntil),
    );
    if (position === null) return 'idle';
    const page = await this.reader.listDeletedOrganizations(
      { ...(position.cursor === null ? {} : { cursor: position.cursor }), limit: pageSize },
      input.signal,
    );
    for (const organizationId of page.items) {
      input.signal?.throwIfAborted();
      await this.record.execute({
        organizationId,
        transition: { kind: 'deleted', sequence: null },
      });
    }
    const caughtUp = page.nextCursor === null;
    await this.unitOfWork.run((transaction) =>
      transaction.saveRecoveryScan(
        position.cursor,
        page.nextCursor ?? position.cursor,
        caughtUp ? input.rescanAt : null,
      ),
    );
    return caughtUp ? 'caught-up' : 'continued';
  }
  // #endregion
}
