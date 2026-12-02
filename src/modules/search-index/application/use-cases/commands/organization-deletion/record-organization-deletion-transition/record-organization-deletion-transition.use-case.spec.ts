import { describe, expect, it, vi } from 'vitest';

import type { OrganizationDeletionState } from '../../../../../domain/value-objects/organization-deletion/organization-deletion-state.value-object.js';
import type { SearchOrganizationDeletionTransaction } from '../../../../ports/outbound/persistence/organization-deletion/search-organization-deletion-transaction.port.js';

import { RecordOrganizationDeletionTransition } from './record-organization-deletion-transition.use-case.js';

const atelierNordId = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e10';

function fixture(initial: OrganizationDeletionState | null): {
  readonly useCase: RecordOrganizationDeletionTransition;
  readonly transaction: {
    readonly saveState: ReturnType<
      typeof vi.fn<SearchOrganizationDeletionTransaction['saveState']>
    >;
    readonly purgeOrganization: ReturnType<
      typeof vi.fn<SearchOrganizationDeletionTransaction['purgeOrganization']>
    >;
  };
} {
  let state = initial;
  const transaction = {
    readState: vi.fn(() => Promise.resolve(state)),
    saveState: vi.fn<SearchOrganizationDeletionTransaction['saveState']>((_, next) => {
      state = next;
      return Promise.resolve();
    }),
    purgeOrganization: vi
      .fn<SearchOrganizationDeletionTransaction['purgeOrganization']>()
      .mockResolvedValue({ removed: 0, held: false }),
  };
  const useCase = new RecordOrganizationDeletionTransition({
    run: (work) => work(transaction as unknown as SearchOrganizationDeletionTransaction),
  });
  return { useCase, transaction };
}

describe('RecordOrganizationDeletionTransition', () => {
  it('records a scheduling by its sequence without purging anything', async () => {
    const { useCase, transaction } = fixture(null);
    await expect(
      useCase.execute({
        organizationId: atelierNordId,
        transition: { kind: 'scheduled', sequence: 1 },
      }),
    ).resolves.toBe('applied');
    expect(transaction.saveState).toHaveBeenCalledExactlyOnceWith(atelierNordId, {
      sequence: 1,
      deleted: false,
    });
    expect(transaction.purgeOrganization).not.toHaveBeenCalled();
  });

  it('ignores a scheduling delivered after its cancellation', async () => {
    const { useCase, transaction } = fixture(null);
    await useCase.execute({
      organizationId: atelierNordId,
      transition: { kind: 'cancelled', sequence: 2 },
    });
    await expect(
      useCase.execute({
        organizationId: atelierNordId,
        transition: { kind: 'scheduled', sequence: 1 },
      }),
    ).resolves.toBe('ignored');
    expect(transaction.saveState).toHaveBeenCalledOnce();
  });

  it('writes the tombstone and purges queued work at the final deletion, once', async () => {
    const { useCase, transaction } = fixture({ sequence: 5, deleted: false });
    const deleted = {
      organizationId: atelierNordId,
      transition: { kind: 'deleted', sequence: 3 },
    } as const;
    await expect(useCase.execute(deleted)).resolves.toBe('applied');
    await expect(useCase.execute(deleted)).resolves.toBe('ignored');
    await expect(
      useCase.execute({
        organizationId: atelierNordId,
        transition: { kind: 'cancelled', sequence: 9 },
      }),
    ).resolves.toBe('ignored');
    expect(transaction.saveState).toHaveBeenCalledExactlyOnceWith(atelierNordId, {
      sequence: 5,
      deleted: true,
    });
    expect(transaction.purgeOrganization).toHaveBeenCalledExactlyOnceWith(atelierNordId);
  });
});
