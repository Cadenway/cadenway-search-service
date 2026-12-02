import type { SQL } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import {
  bigint,
  check,
  index,
  integer,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const systemAccess = sql`current_setting('app.system_access', true) = 'on'`;

/**
 * Deletion state per organization: the highest applied `deletionSequence` and, once
 * `organization.deleted.v1` or the deleted-organization export is seen, the permanent tombstone.
 * The erasure of the organization's index documents and queue rows completes at `erased_at`.
 */
export const searchOrganizationDeletions = pgTable(
  'search_organization_deletions',
  {
    organizationId: uuid('organization_id').primaryKey(),
    deletionSequence: bigint('deletion_sequence', { mode: 'number' }).default(0).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    erasedAt: timestamp('erased_at', { withTimezone: true }),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    attempts: integer('attempts').default(0).notNull(),
    erasureToken: uuid('erasure_token'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('search_organization_deletions_erasure_index')
      .on(table.nextAttemptAt, table.deletedAt, table.organizationId)
      .where(sql`${table.deletedAt} is not null and ${table.erasedAt} is null`),
    check(
      'search_organization_deletions_sequence_check',
      sql`${table.deletionSequence} between 0 and 9007199254740991`,
    ),
    check(
      'search_organization_deletions_attempts_check',
      sql`${table.attempts} between 0 and 1000000`,
    ),
    check(
      'search_organization_deletions_erasure_check',
      sql`${table.erasedAt} is null or ${table.deletedAt} is not null`,
    ),
    pgPolicy('search_organization_deletions_system_only', {
      using: systemAccess,
      withCheck: systemAccess,
    }),
  ],
).enableRLS();

/** Singleton position of the scan of `GET /internal/v1/deleted-organizations`. */
export const searchOrganizationDeletionRecovery = pgTable(
  'search_organization_deletion_recovery',
  {
    id: integer('id').primaryKey(),
    cursor: text('cursor'),
    nextScanAt: timestamp('next_scan_at', { withTimezone: true }).defaultNow().notNull(),
    nextFullScanAt: timestamp('next_full_scan_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('search_organization_deletion_recovery_singleton_check', sql`${table.id} = 1`),
    check(
      'search_organization_deletion_recovery_cursor_check',
      sql`${table.cursor} is null or length(${table.cursor}) between 1 and 1024`,
    ),
    pgPolicy('search_organization_deletion_recovery_system_only', {
      using: systemAccess,
      withCheck: systemAccess,
    }),
  ],
).enableRLS();

/**
 * Holds when the organization in `column` has no deletion tombstone. Work for a deleted
 * organization is dropped. The uncorrelated subquery keeps `column` bound to the outer table
 * whether or not the statement qualifies it.
 */
export function isLiveOrganization(column: PgColumn): SQL {
  return sql`${column} not in (select "organization_id" from "search_organization_deletions" where "deleted_at" is not null)`;
}
