import { describe, expect, it, vi } from 'vitest';

vi.mock('@grafana/runtime', () => ({ getBackendSrv: vi.fn() }));

import { getBackendSrv } from '@grafana/runtime';
import { fetchPolicy, fetchWorkflow, isOwnershipConflict, normalizeListing, postClaim, postRelease, previewPolicy, savePolicy, silenceAlert, startWorkflow, transitionWorkflow } from './api';

describe('listing normalization', () => {
  it('preserves level counts in a prototype-safe dictionary', () => {
    const input = JSON.parse('{"summary":{"byLevel":{"critical":4,"__proto__":2,"constructor":3,"invalid":"x"}}}');
    const listing = normalizeListing(input);
    expect(Object.getPrototypeOf(listing.summary.byLevel)).toBeNull();
    expect(listing.summary.byLevel.critical).toBe(4);
    expect(listing.summary.byLevel.__proto__).toBe(2);
    expect(listing.summary.byLevel.constructor).toBe(3);
    expect(listing.summary.byLevel.invalid).toBe(0);
  });
});

describe('Grafana silences', () => {
  const alert = {
    fingerprint: 'abc', startsAt: '2026-01-01T10:00:00.123456Z', endsAt: '2099-01-01T11:00:00Z',
    labels: { alertname: 'disk "full"', instance: 'host.*', device: '' },
    status: { state: 'active', silencedBy: [] },
  };
  const problem = normalizeListing({ problems: [{ ...alert, id: 'a', status: 'active', endsAt: '' }] }).problems[0];
  function backend() {
    const get = vi.fn().mockResolvedValue([alert]);
    const post = vi.fn().mockResolvedValue({ silenceID: 'id' });
    vi.mocked(getBackendSrv).mockReturnValue({ get, post } as unknown as ReturnType<typeof getBackendSrv>);
    return { get, post };
  }
  const submit = () => silenceAlert(problem, 15, ' maintenance ', 'operator');

  it('rechecks the occurrence, then sends literal equality matchers and a bounded interval', async () => {
    const { get, post } = backend();
    get.mockResolvedValue([{ ...alert, startsAt: '2026-01-01T11:00:00.123456000+01:00' }]);
    const result = await submit();
    expect(get.mock.calls[0].slice(0, 2)).toEqual(['/api/alertmanager/grafana/api/v2/alerts', { filter: 'alertname="disk \\"full\\""' }]);
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body] = post.mock.calls[0];
    expect(url).toBe('/api/alertmanager/grafana/api/v2/silences');
    expect(body).toMatchObject({ createdBy: 'operator', comment: 'maintenance' });
    expect(body.matchers).toEqual(Object.entries(alert.labels).map(([name, value]) => ({ name, value, isRegex: false, isEqual: true })));
    expect(Date.parse(body.endsAt) - Date.parse(body.startsAt)).toBe(900_000);
    expect(result).toEqual({ status: 'created', until: body.endsAt });
  });

  it('never silences stale, ambiguous, expired or already silenced instances', async () => {
    const { get, post } = backend();
    for (const alerts of [
      [], [{ ...alert, fingerprint: 'other' }], [{ ...alert, startsAt: '2026-01-01T10:00:00.123457Z' }],
      [{ ...alert, startsAt: 'bad' }], [{ ...alert, endsAt: '2000-01-01T10:00:00Z' }],
      [{ ...alert, labels: { ...alert.labels, extra: 'new' } }],
      [alert, { ...alert, labels: { alertname: alert.labels.alertname, instance: 'host.*', host: 'second' } }],
    ]) {
      get.mockResolvedValueOnce(alerts);
      expect((await submit()).status).toBe('changed');
    }
    get.mockResolvedValueOnce([{ ...alert, status: { state: 'suppressed', silencedBy: ['s'] } }]);
    expect((await submit()).status).toBe('already');
    expect(post).not.toHaveBeenCalled();
  });

  it('distinguishes a denial from an unconfirmed write without retrying', async () => {
    const { get, post } = backend();
    get.mockRejectedValueOnce({ status: 403 });
    expect((await submit()).status).toBe('forbidden');
    expect(post).not.toHaveBeenCalled();
    post.mockRejectedValueOnce({ status: 403 }).mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({});
    expect((await submit()).status).toBe('forbidden');
    expect((await submit()).status).toBe('unknown');
    expect((await submit()).status).toBe('unknown');
    expect(post).toHaveBeenCalledTimes(3);
  });
});

describe('policy and workflow response boundaries', () => {
  it('accepts a well-formed policy and rejects a malformed workflow collection', async () => {
    const response = {
      revision: 1, defaultsApplied: false, occupancy: [],
      doc: { schemaVersion: 1, severityKey: 'priority', levels: [{ id: 'low', rank: 1, tone: 'blue', name: { ru: 'Низкий', en: 'Low' }, aliases: [] }],
        workflows: [], routing: [], defaultWorkflow: null, views: { recent: '1h', history: '7d', columns: ['name'] }, source: { recoveredTrustMinutes: 60 } },
    };
    const get = vi.fn().mockResolvedValue(response);
    vi.mocked(getBackendSrv).mockReturnValue({ get } as unknown as ReturnType<typeof getBackendSrv>);
    expect((await fetchPolicy()).doc.severityKey).toBe('priority');
    get.mockResolvedValue({ ...response, doc: { ...response.doc, workflows: 'invalid' } });
    await expect(fetchPolicy()).rejects.toThrow('invalid policy response');
  });

  it('rejects malformed workflow edges rather than enabling them', async () => {
    const get = vi.fn().mockResolvedValue({ tracked: true, workflowId: 'basic', stateId: 'new', revisionUsed: 1, retired: false, sourceConflict: false,
      source: { status: 'active', lastSuccess: '', error: '', trusted: false, stale: true }, edges: [{ to: 'done', allowed: 'yes', requiredRole: 'editor', missing: [] }] });
    vi.mocked(getBackendSrv).mockReturnValue({ get } as unknown as ReturnType<typeof getBackendSrv>);
    await expect(fetchWorkflow('p')).rejects.toThrow('invalid workflow response');
  });

  it('requires status revision and role metadata at the workflow boundary', async () => {
    const get = vi.fn().mockResolvedValue({ tracked: false, policyRevision: 4, availableWorkflows: [{ id: 'ops', name: { ru: 'Работа', en: 'Ops' }, minimumRole: 'admin' }] });
    vi.mocked(getBackendSrv).mockReturnValue({ get } as unknown as ReturnType<typeof getBackendSrv>);
    expect(await fetchWorkflow('p')).toMatchObject({ policyRevision: 4, availableWorkflows: [{ minimumRole: 'admin' }] });
    get.mockResolvedValue({ tracked: false, availableWorkflows: [] });
    await expect(fetchWorkflow('p')).rejects.toThrow('invalid workflow response');
    get.mockResolvedValue({ tracked: false, policyRevision: 4, availableWorkflows: [{ id: 'ops', name: { ru: 'Работа', en: 'Ops' }, minimumRole: 'viewer' }] });
    await expect(fetchWorkflow('p')).rejects.toThrow('invalid workflow response');
    const tracked = { tracked: true, workflowId: 'ops', stateId: 'new', revisionUsed: 4, retired: false, sourceConflict: false, source: { status: 'active', lastSuccess: '', error: '', trusted: false, stale: true }, edges: [{ to: 'done', allowed: false, requiredRole: 'admin', missing: ['role'] }] };
    get.mockResolvedValue(tracked);
    expect(await fetchWorkflow('p')).toMatchObject({ edges: [{ requiredRole: 'admin', missing: ['role'] }] });
    get.mockResolvedValue({ ...tracked, edges: [{ to: 'done', allowed: true, missing: [] }] });
    await expect(fetchWorkflow('p')).rejects.toThrow('invalid workflow response');
  });

  it('normalizes omitted policy roles and rejects unknown policy roles', async () => {
    const workflow = { id: 'ops', name: { en: 'Ops', ru: 'Операции' }, initialState: 'new', startRequires: {}, states: [], transitions: [{ from: 'new', to: 'done', minimumRole: 'admin', requires: {} }] };
    const response = { revision: 1, defaultsApplied: false, occupancy: [], doc: { schemaVersion: 1, severityKey: 'priority', levels: [], workflows: [workflow], routing: [], defaultWorkflow: null, views: { recent: '1h', history: '7d', columns: ['name'] }, source: { recoveredTrustMinutes: 60 } } };
    const get = vi.fn().mockResolvedValue(response);
    vi.mocked(getBackendSrv).mockReturnValue({ get } as unknown as ReturnType<typeof getBackendSrv>);
    const policy = await fetchPolicy();
    expect(policy.doc.workflows[0].minimumRole).toBe('editor');
    expect(policy.doc.workflows[0].transitions[0].minimumRole).toBe('admin');
    get.mockResolvedValue({ ...response, doc: { ...response.doc, workflows: [{ ...workflow, minimumRole: 'viewer' }] } });
    await expect(fetchPolicy()).rejects.toThrow('invalid policy response');
  });

  it('sends the rendered revision and source state on workflow mutations', async () => {
    const post = vi.fn().mockResolvedValue({ problem: { id: 'p', status: 'active' }, workflow: { tracked: true, workflowId: 'ops', stateId: 'new', revisionUsed: 7, retired: false, sourceConflict: false, source: { status: 'active', lastSuccess: '', error: '', trusted: false, stale: true }, edges: [] } });
    vi.mocked(getBackendSrv).mockReturnValue({ post } as unknown as ReturnType<typeof getBackendSrv>);
    await startWorkflow('p', 'ops', 7, 'starting');
    expect(post.mock.calls[0][1]).toEqual({ workflow: 'ops', baseRevision: 7, comment: 'starting' });
    await transitionWorkflow('p', 'new', 'in_progress', 7, 'working');
    expect(post.mock.calls[1][1]).toEqual({ from: 'new', to: 'in_progress', baseRevision: 7, comment: 'working' });
    await startWorkflow('p', undefined, 8);
    expect(post.mock.calls[2][1]).toEqual({ baseRevision: 8 });
    expect(() => startWorkflow('p', 'ops', 0)).toThrow('invalid policy revision');
    expect(() => transitionWorkflow('p', '', 'done', 7)).toThrow('invalid workflow transition');
    expect(post).toHaveBeenCalledTimes(3);
  });

  it('sends samples literally and reads occupancy violations and CAS revisions', async () => {
    const post = vi.fn().mockResolvedValue({ valid: false, issues: [], occupancyViolations: [{ workflowId: 'ops', stateId: 'new', count: 2 }], samples: [{ levelId: 'urgent', levelMatched: true, workflowId: 'ops', canStart: false, missingStartRequires: ['ack'] }] });
    const put = vi.fn().mockResolvedValue({ revision: 8 });
    vi.mocked(getBackendSrv).mockReturnValue({ post, put } as unknown as ReturnType<typeof getBackendSrv>);
    const sample = { labels: { team: ' payments ' } };
    const result = await previewPolicy(undefined, [sample]);
    expect(result.occupancyViolations[0]).toEqual({ workflowId: 'ops', stateId: 'new', count: 2 });
    expect(post.mock.calls[0][1]).toEqual({ samples: [sample] });
    const doc = { schemaVersion: 1 } as const;
    expect(await savePolicy(7, doc as Parameters<typeof savePolicy>[1])).toEqual({ revision: 8 });
    expect(put.mock.calls[0][1]).toEqual({ baseRevision: 7, doc });
  });
});

describe('self-assignment boundary', () => {
  it('claims and releases by identity without sending a body', async () => {
    const post = vi.fn().mockResolvedValue({ id: 'p', status: 'active', assignee: 'dev227-editor', labels: { app: 'api' } });
    vi.mocked(getBackendSrv).mockReturnValue({ post } as unknown as ReturnType<typeof getBackendSrv>);
    expect(await postClaim('p')).toMatchObject({ id: 'p', assignee: 'dev227-editor', labels: { app: 'api' } });
    expect(await postRelease('p')).toMatchObject({ id: 'p', assignee: 'dev227-editor' });
    expect(post.mock.calls.map((call) => call[0])).toEqual([
      '/api/plugins/mlimarenko-problemdesk-app/resources/problems/p/claim',
      '/api/plugins/mlimarenko-problemdesk-app/resources/problems/p/release',
    ]);
    for (const call of post.mock.calls) {
      expect(call[1]).toBeUndefined();
    }
  });

  it('rejects a response that is not a problem instead of showing it as the new owner', async () => {
    const post = vi.fn().mockResolvedValue({ assignee: 'dev227-editor' });
    vi.mocked(getBackendSrv).mockReturnValue({ post } as unknown as ReturnType<typeof getBackendSrv>);
    await expect(postClaim('p')).rejects.toThrow('invalid problem response');
    await expect(postRelease('p')).rejects.toThrow('invalid problem response');
  });

  it('treats only a stale ownership status as a conflict', () => {
    expect(isOwnershipConflict({ status: 409, data: { error: 'assignment_conflict' } })).toBe(true);
    expect(isOwnershipConflict({ statusCode: 409 })).toBe(true);
    expect(isOwnershipConflict({ status: 403 })).toBe(false);
    expect(isOwnershipConflict({ status: 500 })).toBe(false);
    expect(isOwnershipConflict(new Error('socket closed'))).toBe(false);
  });
});
