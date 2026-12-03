import { describe, expect, test } from 'bun:test';
import { runForgeOverviewConformance } from '@archon/forge/conformance';
import { forgejoPluginMetadata, handleForgejoOperation } from './operations';
import type { Fetch } from './api';

const repo = { host: 'codeberg.org', path: 'alice/project' };
const web = 'https://codeberg.org/alice/project';

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function issue(number: number, overrides: Record<string, unknown> = {}) {
  return {
    number,
    html_url: `${web}/issues/${String(number)}`,
    title: `Item ${String(number)}`,
    body: 'Body',
    state: 'open',
    labels: [{ id: 1, name: 'engine' }],
    pull_request: null,
    user: { id: 9, login: 'bob' },
    updated_at: `2026-12-0${String(number)}T09:00:00Z`,
    ...overrides,
  };
}

/** A fetch that serves one repository with two open issues, one open draft pull request, one
 *  release, and the two counts the list endpoints report. */
function overviewFetch(calls: string[]): Fetch {
  return async input => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/repos/alice/project')) {
      return json({
        full_name: 'alice/project',
        html_url: web,
        description: '',
        stars_count: 4,
        forks_count: 2,
        default_branch: 'main',
      });
    }
    if (url.includes('/releases')) {
      return json([{ name: '', tag_name: 'v1.2.0', html_url: `${web}/releases/tag/v1.2.0` }]);
    }
    if (url.endsWith('/user')) return json({ id: 9, login: 'bob' });
    if (url.includes('type=issues')) {
      return json([issue(2), issue(1)], 200, { 'X-Total-Count': '7' });
    }
    if (url.includes('type=pulls')) {
      return json([issue(3, { pull_request: { draft: true } })], 200, { 'X-Total-Count': '1' });
    }
    return json({}, 404);
  };
}

describe('repo.overview', () => {
  test('counts what the forge counts, and omits the stats it cannot', async () => {
    const calls: string[] = [];
    const response = await handleForgejoOperation(
      {
        operationId: 'ov-1',
        op: 'repo.overview',
        repo,
        since: '2026-11-26T00:00:00Z',
      },
      { token: 'tok', fetch: overviewFetch(calls) }
    );
    expect(response).toMatchObject({
      ok: true,
      result: {
        op: 'repo.overview',
        value: {
          repo,
          since: '2026-11-26T00:00:00Z',
          url: web,
          name: 'alice/project',
          // Forgejo answers an empty string where the contract says null: no description.
          description: null,
          stars: 4,
          forks: 2,
          default_branch: 'main',
          // An unnamed release is named by its tag, so the console shows the version it means.
          latest_release: { name: 'v1.2.0', url: `${web}/releases/tag/v1.2.0` },
          actor: { login: 'bob' },
          stats: {
            issues_open: { count: 7, url: `${web}/issues?state=open&type=issues` },
            prs_open: { count: 1, url: `${web}/pulls?state=open` },
          },
        },
      },
    });
    // The stats Forgejo cannot count exactly are absent, never zero: a caller hides an omitted
    // key and would show a zero as a real answer.
    const value = (response as { result: { value: Record<string, unknown> } }).result.value;
    const stats = value.stats as Record<string, unknown>;
    expect(Object.keys(stats).sort()).toEqual(['issues_open', 'prs_open']);
  });

  // The contract's own check: a stat the fixture says the forge cannot report must be absent,
  // never zero, and both lists must hold the requested numbers in order.
  test('passes the contract overview conformance', async () => {
    const calls: string[] = [];
    const failures = await runForgeOverviewConformance(
      request => handleForgejoOperation(request, { token: 'tok', fetch: overviewFetch(calls) }),
      forgejoPluginMetadata,
      [
        {
          name: 'two issues, one draft pull request, a release and a description',
          request: {
            operationId: 'ov-c1',
            op: 'repo.overview',
            repo,
            since: '2026-11-26T00:00:00Z',
            limit: 5,
          },
          expected: {
            counts: { issues_open: 7, prs_open: 1 },
            absent: [
              'issues_unlabeled',
              'issues_bugs',
              'issues_assigned_to_actor',
              'prs_draft',
              'prs_review_requested_from_actor',
              'prs_merged_since',
              'issues_closed_since',
            ],
            pullRequests: [3],
            issues: [2, 1],
          },
        },
      ]
    );
    expect(failures).toEqual([]);
  });

  test('lists open items most recently updated first, with their author, labels and draft state', async () => {
    const calls: string[] = [];
    const response = await handleForgejoOperation(
      {
        operationId: 'ov-2',
        op: 'repo.overview',
        repo,
        since: '2026-11-26T00:00:00Z',
        limit: 1,
      },
      { token: 'tok', fetch: overviewFetch(calls) }
    );
    const value = (response as { result: { value: Record<string, unknown> } }).result.value;
    expect(value.issues).toEqual([
      {
        ref: { repo, number: 2 },
        kind: 'issue',
        url: `${web}/issues/2`,
        state: 'open',
        title: 'Item 2',
        updatedAt: '2026-12-02T09:00:00Z',
        author: { host: 'codeberg.org', id: '9', login: 'bob', type: null },
        labels: ['engine'],
      },
    ]);
    expect(value.pull_requests).toEqual([
      {
        ref: { repo, number: 3 },
        kind: 'pr',
        url: `${web}/issues/3`,
        state: 'open',
        title: 'Item 3',
        updatedAt: '2026-12-03T09:00:00Z',
        author: { host: 'codeberg.org', id: '9', login: 'bob', type: null },
        labels: ['engine'],
        is_draft: true,
      },
    ]);
    // One request per list, each asking for what the caller's limit bounds: no page walk.
    expect(calls.filter(url => url.includes('type=issues')).length).toBe(1);
    expect(calls.filter(url => url.includes('type=pulls')).length).toBe(1);
    expect(calls.some(url => url.includes('sort=recentupdate'))).toBe(true);
  });

  test('a repository with no release says none, rather than omitting the fact', async () => {
    const bare: Fetch = async input => {
      const url = String(input);
      if (url.endsWith('/repos/alice/project'))
        return json({ full_name: 'alice/project', html_url: web, description: 'A project' });
      if (url.includes('/releases')) return json([]);
      if (url.endsWith('/user')) return json({ id: 9, login: 'bob' });
      if (url.includes('type=issues')) return json([], 200, { 'X-Total-Count': '0' });
      if (url.includes('type=pulls')) return json([], 200, { 'X-Total-Count': '0' });
      return json({}, 404);
    };
    const response = await handleForgejoOperation(
      { operationId: 'ov-3', op: 'repo.overview', repo, since: '2026-11-26T00:00:00Z' },
      { token: 'tok', fetch: bare }
    );
    expect(response).toMatchObject({
      ok: true,
      result: {
        value: {
          description: 'A project',
          latest_release: null,
          stats: {
            issues_open: { count: 0, url: `${web}/issues?state=open&type=issues` },
            prs_open: { count: 0, url: `${web}/pulls?state=open` },
          },
          issues: [],
          pull_requests: [],
        },
      },
    });
  });
});
