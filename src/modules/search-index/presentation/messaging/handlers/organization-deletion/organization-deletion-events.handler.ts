import {
  ORGANIZATION_DELETED_V1,
  ORGANIZATION_DELETION_CANCELLED_V1,
  ORGANIZATION_DELETION_SCHEDULED_V1,
  eventSchemas as organizationEvents,
} from '@cadenway/contracts/events/organization-service';
import type { EventConsumers } from '@cadenway/nest-messaging';

import type { RecordOrganizationDeletionTransition } from '../../../../application/use-cases/commands/organization-deletion/record-organization-deletion-transition/record-organization-deletion-transition.use-case.js';

/** Local handler names; the durables are `search-service__<handler>`. */
export const organizationDeletionHandlerNames = {
  scheduled: 'record-organization-deletion-scheduled-v1',
  cancelled: 'record-organization-deletion-cancelled-v1',
  deleted: 'record-organization-deleted-v1',
} as const;

/**
 * Registers the three deletion events of organization-service. Each handler commits the deletion
 * state before the kit acknowledges the delivery. A redelivery or an older transition changes
 * nothing, so the handlers are idempotent without a receipt.
 */
export async function subscribeOrganizationDeletionEvents(
  consumers: Pick<EventConsumers, 'subscribe'>,
  record: Pick<RecordOrganizationDeletionTransition, 'execute'>,
): Promise<void> {
  await consumers.subscribe({
    handler: organizationDeletionHandlerNames.scheduled,
    schemas: organizationEvents,
    event: ORGANIZATION_DELETION_SCHEDULED_V1,
    deliverPolicy: 'all',
    handle: async (payload, context): Promise<void> => {
      context.signal.throwIfAborted();
      await record.execute({
        organizationId: payload.organizationId,
        transition: { kind: 'scheduled', sequence: payload.deletionSequence },
      });
    },
  });
  await consumers.subscribe({
    handler: organizationDeletionHandlerNames.cancelled,
    schemas: organizationEvents,
    event: ORGANIZATION_DELETION_CANCELLED_V1,
    deliverPolicy: 'all',
    handle: async (payload, context): Promise<void> => {
      context.signal.throwIfAborted();
      await record.execute({
        organizationId: payload.organizationId,
        transition: { kind: 'cancelled', sequence: payload.deletionSequence },
      });
    },
  });
  await consumers.subscribe({
    handler: organizationDeletionHandlerNames.deleted,
    schemas: organizationEvents,
    event: ORGANIZATION_DELETED_V1,
    deliverPolicy: 'all',
    handle: async (payload, context): Promise<void> => {
      context.signal.throwIfAborted();
      await record.execute({
        organizationId: payload.organizationId,
        transition: { kind: 'deleted', sequence: payload.deletionSequence },
      });
    },
  });
}
