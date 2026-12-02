import { describe, expect, it, vi } from 'vitest';

import type { SearchDeletedOrganizationReader } from '../../../../ports/outbound/http/organization-deletion/search-deleted-organization-reader.port.js';
import type { SearchOrganizationDeletionTransaction } from '../../../../ports/outbound/persistence/organization-deletion/search-organization-deletion-transaction.port.js';
import type { RecordOrganizationDeletionTransition } from '../record-organization-deletion-transition/record-organization-deletion-transition.use-case.js';

import { SearchAuthorityReadError } from '../../../../../domain/errors/authority/search-authority-read.error.js';

import { RecoverDeletedOrganizations } from './recover-deleted-organizations.use-case.js';

const atelierNordId = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e10';
const studioPivotId = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
const input = {
  leaseUntil: new Date('2026-12-20T09:02:00Z'),
  rescanAt: new Date('2026-12-20T09:10:00Z'),
  nextFullScanAt: new Date('2026-12-21T09:00:00Z'),
};

function fixture(cursor: string | null | undefined) {
  const transaction = {
    claimRecoveryScan: vi.fn(() => Promise.resolve(cursor === undefined ? null : { cursor })),
    saveRecoveryScan: vi.fn(() => Promise.resolve()),
  };
  const list = vi.fn<SearchDeletedOrganizationReader['listDeletedOrganizations']>();
  const record = vi
    .fn<RecordOrganizationDeletionTransition['execute']>()
    .mockResolvedValue('applied');
  const useCase = new RecoverDeletedOrganizations(
    { run: (work) => work(transaction as unknown as SearchOrganizationDeletionTransaction) },
    { listDeletedOrganizations: list },
    { execute: record },
  );
  return { useCase, transaction, list, record };
}

describe('RecoverDeletedOrganizations', () => {
  it('reads nothing while the scan is not due', async () => {
    const { useCase, list } = fixture(undefined);
    await expect(useCase.execute(input)).resolves.toBe('idle');
    expect(list).not.toHaveBeenCalled();
  });

  it('records each tombstone as a final deletion and continues from the next cursor', async () => {
    const { useCase, transaction, list, record } = fixture(null);
    list.mockResolvedValueOnce({ items: [studioPivotId, atelierNordId], nextCursor: 'page-2' });
    await expect(useCase.execute(input)).resolves.toBe('continued');
    expect(list).toHaveBeenCalledWith({ limit: 100 }, undefined);
    expect(record.mock.calls.map(([call]) => call)).toEqual([
      { organizationId: studioPivotId, transition: { kind: 'deleted', sequence: null } },
      { organizationId: atelierNordId, transition: { kind: 'deleted', sequence: null } },
    ]);
    expect(transaction.saveRecoveryScan).toHaveBeenCalledExactlyOnceWith(null, 'page-2', null);
  });

  it('keeps the cursor of the last page and schedules the next scan', async () => {
    const { useCase, transaction, list } = fixture('page-2');
    list.mockResolvedValueOnce({ items: [atelierNordId], nextCursor: null });
    await expect(useCase.execute(input)).resolves.toBe('caught-up');
    expect(list).toHaveBeenCalledWith({ cursor: 'page-2', limit: 100 }, undefined);
    expect(transaction.saveRecoveryScan).toHaveBeenCalledExactlyOnceWith(
      'page-2',
      'page-2',
      input.rescanAt,
    );
  });

  it('passes the next full rescan time when claiming the scan', async () => {
    const { useCase, transaction, list } = fixture(null);
    list.mockResolvedValueOnce({ items: [], nextCursor: null });
    await useCase.execute(input);
    expect(transaction.claimRecoveryScan).toHaveBeenCalledWith(
      input.leaseUntil,
      input.nextFullScanAt,
    );
  });

  it('restarts from the first page when the export rejects the saved cursor', async () => {
    const { useCase, transaction, list, record } = fixture('expired-cursor');
    list.mockRejectedValueOnce(new SearchAuthorityReadError('invalid-request'));
    await expect(useCase.execute(input)).resolves.toBe('restarted');
    expect(record).not.toHaveBeenCalled();
    expect(transaction.saveRecoveryScan).toHaveBeenCalledExactlyOnceWith(
      'expired-cursor',
      null,
      null,
    );
  });

  it('leaves the position for a retry after the lease when the export cannot be read', async () => {
    const { useCase, transaction, list, record } = fixture(null);
    list.mockRejectedValueOnce(new Error('organization-service unavailable'));
    await expect(useCase.execute(input)).rejects.toThrow('organization-service unavailable');
    expect(record).not.toHaveBeenCalled();
    expect(transaction.saveRecoveryScan).not.toHaveBeenCalled();
  });
});
