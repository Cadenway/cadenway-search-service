import {
  GetSearchMembershipInternalResponse,
  ListDeletedOrganizationsInternalQueryParams,
  ListDeletedOrganizationsInternalResponse,
  ListSearchOrganizationsInternalQueryParams,
  ListSearchOrganizationsInternalResponse,
} from '@cadenway/contracts/validators/internal/organization-service';
import type { InternalHttpClient } from '@cadenway/nest-common';
import { z } from 'zod';

import type { SearchAuthorityModel } from '../../../application/models/authority/search-authority.model.js';
import type { SearchDeletedOrganizationReader } from '../../../application/ports/outbound/http/organization-deletion/search-deleted-organization-reader.port.js';
import type { SearchDelegatedAuthority } from '../../../application/ports/outbound/http/authority/search-delegated-authority.port.js';
import type { SearchSystemAuthority } from '../../../application/ports/outbound/http/authority/search-system-authority.port.js';
import {
  authorityQueryPath,
  parseAuthorityInput,
  requestAuthorityJson,
  searchSystemClaims,
  searchUserClaims,
} from './search-authority-http.js';
import { assertAuthorityPage } from './search-authority-response.js';

const ORGANIZATIONS_PATH = '/internal/v1/search-organizations';
const MEMBERSHIP_PATH = '/internal/v1/search-membership';
const DELETED_ORGANIZATIONS_PATH = '/internal/v1/deleted-organizations';

/**
 * The membership proof without the default of `apiTokenGeneration`: a release of
 * organization-service from before the deletion leaves it out, and the closed-shape check of the
 * response compares the wire with the parsed value. Search ignores the generation.
 */
const SearchMembershipResponse = GetSearchMembershipInternalResponse.extend({
  apiTokenGeneration: z.int().min(0).optional(),
});

/** Reads the organization roster and live membership from the owning service. */
export class OrganizationSearchAuthorityAdapter
  implements
    Pick<SearchSystemAuthority, 'listOrganizations'>,
    Pick<SearchDelegatedAuthority, 'getMembership'>,
    SearchDeletedOrganizationReader
{
  // #region Constructor
  /** Takes a signed client for the organization-service audience. */
  public constructor(private readonly client: Pick<InternalHttpClient, 'fetch'>) {}
  // #endregion

  // #region Methods
  /** Uses a non-tenant system token to page active organization identifiers. */
  public async listOrganizations(
    query: SearchAuthorityModel['pageRequest'],
    signal?: AbortSignal,
  ): ReturnType<SearchSystemAuthority['listOrganizations']> {
    const params = parseAuthorityInput(ListSearchOrganizationsInternalQueryParams, query);
    const result = await requestAuthorityJson(
      this.client,
      { path: authorityQueryPath(ORGANIZATIONS_PATH, params), claims: searchSystemClaims(null) },
      ListSearchOrganizationsInternalResponse,
      signal,
    );
    const ids = result.items.map((id) => id.toLowerCase());
    assertAuthorityPage(result, params, ids, true);
    return { items: ids, nextCursor: result.nextCursor };
  }

  /** Uses a non-tenant system token to page the tombstones of deleted organizations. */
  public async listDeletedOrganizations(
    query: Parameters<SearchDeletedOrganizationReader['listDeletedOrganizations']>[0],
    signal?: AbortSignal,
  ): ReturnType<SearchDeletedOrganizationReader['listDeletedOrganizations']> {
    const params = parseAuthorityInput(ListDeletedOrganizationsInternalQueryParams, query);
    const result = await requestAuthorityJson(
      this.client,
      {
        path: authorityQueryPath(DELETED_ORGANIZATIONS_PATH, params),
        claims: searchSystemClaims(null),
      },
      ListDeletedOrganizationsInternalResponse,
      signal,
    );
    const ids = result.items.map((item) => item.organizationId.toLowerCase());
    // Tombstones come in deletion order, not by identifier.
    assertAuthorityPage(result, params, ids, false);
    return { items: ids, nextCursor: result.nextCursor };
  }

  /** Obtains current delegated-user evidence, or null for confirmed absence. */
  public async getMembership(
    organizationId: string,
    userId: string,
    signal?: AbortSignal,
  ): ReturnType<SearchDelegatedAuthority['getMembership']> {
    const membership = await requestAuthorityJson(
      this.client,
      {
        path: MEMBERSHIP_PATH,
        claims: searchUserClaims(organizationId, userId),
        allowMissingMembership: true,
      },
      SearchMembershipResponse,
      signal,
    );
    if (membership === null) return null;
    const { memberId, role, version } = membership;
    return { memberId, role, version };
  }
  // #endregion
}
