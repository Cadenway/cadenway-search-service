import { describe, expect, it, vi } from 'vitest';

import type { SearchErasureGeneration } from '../../../../models/organization-deletion/search-erasure-generation.model.js';
import type { SearchOrganizationPurge } from '../../../../models/organization-deletion/search-organization-purge.model.js';
import type { SearchOrganizationDeletionTransaction } from '../../../../ports/outbound/persistence/organization-deletion/search-organization-deletion-transaction.port.js';
import type { SearchOrganizationEraserPort } from '../../../../ports/outbound/search/organization-deletion/search-organization-eraser.port.js';

import { EraseDeletedOrganization } from './erase-deleted-organization.use-case.js';

const atelierNordId = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e10';
const active: SearchErasureGeneration = {
  id: '01938f6e-0000-7000-8000-000000000071',
  indexUid: 'search_active',
  engineCreatedAt: '2026-11-20T13:05:00.100Z',
  live: true,
};
const retired: SearchErasureGeneration = {
  id: '01938f6e-0000-7000-8000-000000000072',
  indexUid: 'search_retired',
  engineCreatedAt: '2026-11-19T13:05:00.100Z',
  live: false,
};
const input = {
  token: '019a7a10-0000-7000-8000-000000000001',
  retryAt: new Date('2026-12-20T09:00:30Z'),
};
const clean: SearchOrganizationPurge = { removed: 0, held: false };

function fixture(
  purges: readonly SearchOrganizationPurge[],
  claimed: string | null = atelierNordId,
  completed = true,
) {
  const results = [...purges];
  const transaction = {
    claimNextErasure: vi.fn(() => Promise.resolve(claimed)),
    purgeOrganization: vi.fn(() => Promise.resolve(results.shift() ?? clean)),
    listErasureGenerations: vi.fn(() => Promise.resolve([active, retired])),
    deferErasure: vi.fn(() => Promise.resolve()),
    completeErasure: vi.fn(() => Promise.resolve(completed)),
  };
  const erase = vi.fn<SearchOrganizationEraserPort['erase']>().mockResolvedValue(undefined);
  const useCase = new EraseDeletedOrganization(
    { run: (work) => work(transaction as unknown as SearchOrganizationDeletionTransaction) },
    { erase },
  );
  return { useCase, transaction, erase };
}

describe('EraseDeletedOrganization', () => {
  it('stays idle without a due tombstone', async () => {
    const { useCase, erase } = fixture([], null);
    await expect(useCase.execute(input)).resolves.toBe('idle');
    expect(erase).not.toHaveBeenCalled();
  });

  it('waits while a worker still holds a physical write of the organization', async () => {
    const { useCase, transaction, erase } = fixture([{ removed: 1, held: true }]);
    await expect(useCase.execute(input)).resolves.toBe('waiting');
    expect(transaction.claimNextErasure).toHaveBeenCalledWith(input.token);
    expect(transaction.deferErasure).toHaveBeenCalledExactlyOnceWith(
      atelierNordId,
      input.token,
      input.retryAt,
    );
    expect(erase).not.toHaveBeenCalled();
    expect(transaction.completeErasure).not.toHaveBeenCalled();
  });

  it('erases every unpurged generation, then completes after a pass that found nothing', async () => {
    const { useCase, transaction, erase } = fixture([{ removed: 3, held: false }, clean]);
    await expect(useCase.execute(input)).resolves.toBe('erased');
    expect(
      erase.mock.calls.map(([generation, organizationId]) => [generation, organizationId]),
    ).toEqual([
      [active, atelierNordId],
      [retired, atelierNordId],
    ]);
    expect(transaction.completeErasure).toHaveBeenCalledExactlyOnceWith(atelierNordId, input.token);
  });

  it('runs another pass at once when the final pass still removed rows', async () => {
    const { useCase, transaction } = fixture([clean, { removed: 1, held: false }]);
    await expect(useCase.execute(input)).resolves.toBe('waiting');
    expect(transaction.completeErasure).not.toHaveBeenCalled();
    expect(transaction.deferErasure).toHaveBeenCalledExactlyOnceWith(
      atelierNordId,
      input.token,
      expect.any(Date),
    );
  });

  it('records nothing when another attempt took over the lease', async () => {
    const { useCase } = fixture([clean, clean], atelierNordId, false);
    await expect(useCase.execute(input)).resolves.toBe('waiting');
  });

  it('keeps the lease after an engine failure so the erasure resumes after its backoff', async () => {
    const { useCase, transaction, erase } = fixture([clean]);
    const failure = new Error('engine unavailable');
    erase.mockRejectedValueOnce(failure);
    await expect(useCase.execute(input)).rejects.toBe(failure);
    expect(transaction.completeErasure).not.toHaveBeenCalled();
    expect(transaction.deferErasure).not.toHaveBeenCalled();
  });
});
