/**
 * `repo.overview`: one repository at a glance, as the console's project tab reads it.
 *
 * Forgejo has no endpoint that answers this, so it is assembled: the repository's own record,
 * the account the token acts as, its latest release, and two open-item lists ordered by most
 * recent update. A count comes from the `X-Total-Count` header the list endpoints already
 * return, which is why the lists ask for one row each.
 *
 * The stats this forge cannot count exactly are left out rather than approximated: the contract
 * reads an omitted key as a fact the plugin does not have, while a zero or a guess would show as
 * a real answer. Forgejo classifies no issue as a bug, has no "issues with no labels" filter, and
 * gives no merged-since or closed-since count, so those five are omitted.
 */

import { z } from 'zod';
import { type RepoRef } from '@archon/forge';
import {
  REPO_OVERVIEW_DEFAULT_LIMIT,
  repoOverviewSchema,
  type ForgeRequest,
  type ForgeResponse,
} from '@archon/forge/operations';
import { handleForgejoActorSelf } from './events';
import { actor, userSchema } from './actor';
import { ForgejoError, forgejoRequest, forgejoSend, location, type Fetch } from './api';

const repoFactsSchema = z.object({
  full_name: z.string().min(1),
  html_url: z.url(),
  description: z.string().nullable().optional(),
  stars_count: z.number().int().nonnegative().optional(),
  forks_count: z.number().int().nonnegative().optional(),
  default_branch: z.string().min(1).optional(),
});

const releaseSchema = z.object({
  name: z.string().nullable().optional(),
  tag_name: z.string().min(1),
  html_url: z.url(),
});

/** An issue or pull request row, as a list returns it. */
const overviewItemSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.url(),
  state: z.enum(['open', 'closed']),
  updated_at: z.iso.datetime({ offset: true }),
  labels: z.array(z.object({ name: z.string().min(1) })).nullable().optional(),
  user: userSchema.optional(),
  pull_request: z
    .object({ draft: z.boolean().nullable().optional() })
    .nullable()
    .optional(),
});

type OverviewItem = z.infer<typeof overviewItemSchema>;

/** A list read and the count the same response reports for the whole list, when it reports one. */
async function readList(
  fetchImpl: Fetch,
  token: string,
  url: string,
  limit: number
): Promise<{ items: OverviewItem[]; total: number | null }> {
  const response = await forgejoSend(fetchImpl, token, url);
  if (!response.ok) {
    throw new ForgejoError(
      { kind: 'invalid_response', message: `Forgejo answered ${String(response.status)}` },
      response.status >= 500
    );
  }
  const total = response.headers.get('X-Total-Count');
  const items = z
    .array(overviewItemSchema)
    .parse(await response.json())
    .slice(0, limit);
  return { items, total: total === null ? null : Number(total) };
}

function overviewItem(repo: RepoRef, item: OverviewItem, kind: 'issue' | 'pr') {
  return {
    ref: { repo, number: item.number },
    kind,
    url: item.html_url,
    state: item.state,
    title: item.title,
    updatedAt: item.updated_at,
    ...(item.user === undefined ? {} : { author: actor(repo.host, item.user) }),
    ...(item.labels ? { labels: item.labels.map(label => label.name) } : {}),
    ...(kind === 'pr' && item.pull_request?.draft != null
      ? { is_draft: item.pull_request.draft }
      : {}),
  };
}

export async function handleForgejoRepoOverview(
  request: Extract<ForgeRequest, { op: 'repo.overview' }>,
  fetchImpl: Fetch,
  token: string
): Promise<ForgeResponse> {
  const { root, path } = location(request.repo);
  const limit = request.limit ?? REPO_OVERVIEW_DEFAULT_LIMIT;
  const repoUrl = `${root}/repos/${path}`;

  const facts = repoFactsSchema.parse(await forgejoRequest(fetchImpl, token, repoUrl));
  const releases = z
    .array(releaseSchema)
    .parse(await forgejoRequest(fetchImpl, token, `${repoUrl}/releases?limit=1`));
  const open = `state=open&sort=recentupdate&limit=${String(limit)}`;
  const issues = await readList(fetchImpl, token, `${repoUrl}/issues?type=issues&${open}`, limit);
  const pulls = await readList(fetchImpl, token, `${repoUrl}/issues?type=pulls&${open}`, limit);

  // The account the credential acts as, when it answers; a token without `read:user` leaves the
  // key out rather than failing the overview.
  const me = await handleForgejoActorSelf(
    { operationId: request.operationId, op: 'actor.self', repo: request.repo },
    fetchImpl,
    token
  );
  const login =
    me.ok && me.result.op === 'actor.self' ? (me.result.value.actor?.login ?? null) : null;

  const url = facts.html_url;
  /** One named stat, or nothing when the forge did not report its count. */
  const stat = (name: 'issues_open' | 'prs_open', count: number | null, page: string) =>
    count === null ? {} : { [name]: { count, url: `${url}/${page}` } };
  const value = repoOverviewSchema.parse({
    repo: request.repo,
    since: request.since,
    url,
    name: facts.full_name,
    // Forgejo answers an empty string for a repository with no description.
    ...(facts.description === undefined
      ? {}
      : { description: facts.description === '' ? null : facts.description }),
    ...(facts.stars_count === undefined ? {} : { stars: facts.stars_count }),
    ...(facts.forks_count === undefined ? {} : { forks: facts.forks_count }),
    ...(facts.default_branch === undefined ? {} : { default_branch: facts.default_branch }),
    latest_release:
      releases.length === 0
        ? null
        : { name: releases[0].name || releases[0].tag_name, url: releases[0].html_url },
    ...(login === null ? {} : { actor: { login } }),
    stats: {
      ...stat('issues_open', issues.total, 'issues?state=open&type=issues'),
      ...stat('prs_open', pulls.total, 'pulls?state=open'),
    },
    pull_requests: pulls.items.map(item => overviewItem(request.repo, item, 'pr')),
    issues: issues.items.map(item => overviewItem(request.repo, item, 'issue')),
  });

  return { operationId: request.operationId, ok: true, result: { op: 'repo.overview', value } };
}
