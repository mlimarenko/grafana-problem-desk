import React, { useCallback, useEffect, useRef, useState } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2, SelectableValue } from '@grafana/data';
import { config, locationService, PluginPage } from '@grafana/runtime';
import {
  Alert,
  Button,
  Combobox,
  EmptyState,
  Field,
  Icon,
  Input,
  LinkButton,
  Pagination,
  RadioButtonGroup,
  Select,
  Spinner,
  Stack,
  Tab,
  TabsBar,
  Toggletip,
  useStyles2,
} from '@grafana/ui';
import { DetailDrawer, type BusyAction } from '../components/DetailDrawer';
import { resolveDrawerReturnTarget } from '../lib/drawerFocus';
import { columnLabels, ProblemColumnFilter, type ColumnFilterProps } from '../components/ProblemColumnFilter';
import { problemControls } from '../components/problemControls';
import { ProblemTable } from '../components/ProblemTable';
import { ProblemVariable } from '../components/ProblemVariable';
import { ViewOptions } from '../components/ViewOptions';
import { errorText, I18nProvider, useI18n, type Language } from '../i18n';
import { dateTimeLocalToISO, toDateTimeLocalValue, type TimeZoneMode } from '../i18n/format';
import {
  errorStatus,
  fetchDetail,
  fetchPolicy,
  fetchProblems,
  isOwnershipConflict,
  postAck,
  postClaim,
  postComment,
  postRelease,
  postSync,
  postUnack,
  resolveProblem,
} from '../api';
import { toCSV, downloadCSV } from '../lib/csv';
import { resolveDeepLink, type DeepLinkError } from '../lib/deeplink';
import { useViewPreferences } from '../lib/preferences';
import { correctedOffset, navigateTabs, submitCommentDraft, validLabelFilter } from '../lib/workspace';
import {
  activeFilterCount,
  clearDeepLink,
  closeProblem,
  fitsFilter,
  hasDeepLink,
  mergedQueryString,
  pageCount,
  parseQuery,
  queryString,
  rangeWindow,
  resetFilters,
  selectProblem,
  sortByColumn,
  validateCustomRange,
  toggleSort,
  withView,
  type RangePreset,
  type View,
  type WorkspaceQuery,
} from '../lib/query';
import {
  classifyError,
  elapsedMs,
  problemColumns,
  problemTitle,
  targetName,
  levelDisplay,
  compareLevels,
  type Detail,
  type ErrorKind,
  type Listing,
  type Problem,
  type PolicyResponse,
} from '../model';
import { pluginId } from '../model';

export function Problems() {
  return (
    <I18nProvider>
      <Workspace />
    </I18nProvider>
  );
}

type ResolveState =
  | { status: 'idle' }
  | { status: 'resolving' }
  | { status: 'not-found' }
  | { status: 'ambiguous' }
  | { status: 'invalid'; error: DeepLinkError }
  | { status: 'error' };

function Workspace() {
  const styles = useStyles2(getStyles);
  const {
    language,
    setLanguage,
    timeZone,
    setTimeZone,
    messages: m,
    formatDate,
    formatDuration,
  } = useI18n();
  const preferences = useViewPreferences();
  const { showSummary } = preferences;
  const role = config.bootData.user.orgRole;
  const canWrite = role === 'Editor' || role === 'Admin';
  const canSync = role === 'Admin';
  const currentLogin = config.bootData.user.login;

  const [query, setQueryState] = useState<WorkspaceQuery>(() => parseQuery(window.location.search));
  const [policy, setPolicy] = useState<PolicyResponse>();
  const [policyError, setPolicyError] = useState<ErrorKind>();
  const [policyAttempt, setPolicyAttempt] = useState(0);
  const queryRef = useRef(query);

  const adoptQuery = useCallback((next: WorkspaceQuery) => {
    queryRef.current = next;
    setQueryState(next);
  }, []);

  useEffect(() => {
    let active = true;
    setPolicyError(undefined);
    fetchPolicy().then((response) => {
      if (active) {
        adoptQuery(parseQuery(locationService.getLocation().search, response.doc.views));
        setPolicy(response);
      }
    }).catch((error) => { if (active) setPolicyError(classifyError(error)); });
    return () => { active = false; };
  }, [adoptQuery, policyAttempt]);

  const navigate = useCallback(
    (next: WorkspaceQuery, replace = false) => {
      adoptQuery(next);
      const location = locationService.getLocation();
      const search = mergedQueryString(location.search, next);
      const target = `${location.pathname}${search ? `?${search}` : ''}`;
      if (replace) {
        locationService.replace(target);
      } else {
        locationService.push(target);
      }
    },
    [adoptQuery]
  );

  useEffect(() => {
    const subscription = locationService.getLocationObservable().subscribe((location) => {
      const next = parseQuery(location.search, policy?.doc.views);
      if (queryString(next) !== queryString(queryRef.current)) {
        adoptQuery(next);
      }
    });
    return () => subscription.unsubscribe();
  }, [adoptQuery, policy]);

  useEffect(() => {
    const current = queryRef.current;
    if (current.problem && hasDeepLink(current)) {
      navigate(clearDeepLink(current), true);
    }
  }, [navigate]);

  const selectedId = query.problem;
  const [listing, setListing] = useState<Listing>();
  const [listLoading, setListLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [listError, setListError] = useState<ErrorKind>();
  const [lastLoadedAt, setLastLoadedAt] = useState(0);
  const [refreshToken, setRefreshToken] = useState(0);
  const lastListKey = useRef('');
  const listKey = listQueryKey(query);

  useEffect(() => {
    if (!policy) return;
    let active = true;
    const requestedQuery = queryRef.current;
    const isCurrent = () => active && listQueryKey(queryRef.current) === listKey;
    const changed = lastListKey.current !== listKey;
    lastListKey.current = listKey;
    if (changed) {
      setListing(undefined);
      setListLoading(true);
      setRefreshing(false);
      setListError(undefined);
    } else {
      setRefreshing(true);
    }
    fetchProblems(requestedQuery, new Date())
      .then((data) => {
        if (!isCurrent()) {
          return;
        }
        const offset = correctedOffset(requestedQuery.offset, requestedQuery.limit, data.total);
        if (offset !== requestedQuery.offset) {
          active = false;
          setListing(undefined);
          setListLoading(true);
          setRefreshing(false);
          navigate({ ...queryRef.current, offset }, true);
          return;
        }
        setListing(data);
        setListError(undefined);
        setLastLoadedAt(Date.now());
      })
      .catch((error) => {
        if (isCurrent()) {
          setListError(classifyError(error));
        }
      })
      .finally(() => {
        if (isCurrent()) {
          setListLoading(false);
          setRefreshing(false);
        }
      });
    return () => {
      active = false;
    };
  }, [listKey, refreshToken, navigate, policy]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setRefreshToken((value) => value + 1);
      }
    }, 30000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        setRefreshToken((value) => value + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const [detail, setDetail] = useState<Detail>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<ErrorKind>();
  const [detailAttempt, setDetailAttempt] = useState(0);
  const detailSequence = useRef(0);

  useEffect(() => {
    if (!selectedId) {
      detailSequence.current += 1;
      setDetail(undefined);
      setDetailError(undefined);
      setDetailLoading(false);
      return;
    }
    const sequence = detailSequence.current + 1;
    detailSequence.current = sequence;
    setDetail((previous) => (previous?.problem.id === selectedId ? previous : undefined));
    setDetailLoading(true);
    setDetailError(undefined);
    fetchDetail(selectedId)
      .then((data) => {
        if (sequence !== detailSequence.current || queryRef.current.problem !== selectedId) {
          return;
        }
        setDetail(data);
        setDetailError(undefined);
      })
      .catch((error) => {
        if (sequence === detailSequence.current && queryRef.current.problem === selectedId) {
          setDetailError(classifyError(error));
        }
      })
      .finally(() => {
        if (sequence === detailSequence.current) {
          setDetailLoading(false);
        }
      });
  }, [selectedId, refreshToken, detailAttempt]);

  useEffect(() => {
    setActionError(undefined);
    setOwnerConflict(false);
  }, [selectedId]);

  const [busyAction, setBusyAction] = useState<BusyAction>();
  const [actionError, setActionError] = useState<ErrorKind>();
  const [ownerConflict, setOwnerConflict] = useState(false);
  const ownershipPending = useRef(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<ErrorKind>();
  const [drafts, setDrafts] = useState<Record<string, string>>(() => Object.create(null));
  const draft = selectedId ? drafts[selectedId] ?? '' : '';

  const [searchDraft, setSearchDraft] = useState(query.search);
  const searchValid = fitsFilter(searchDraft.trim(), 1024);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [showSort, setShowSort] = useState(false);
  const [labelKeyDraft, setLabelKeyDraft] = useState(query.labelKey);
  const [labelValueDraft, setLabelValueDraft] = useState(query.labelValue);
  const [customOpen, setCustomOpen] = useState(query.range === 'custom');
  const [rangeFromDraft, setRangeFromDraft] = useState(toDateTimeLocalValue(query.from, timeZone));
  const [rangeToDraft, setRangeToDraft] = useState(toDateTimeLocalValue(query.to, timeZone));
  const [filterError, setFilterError] = useState('');
  const [rangeError, setRangeError] = useState('');

  useEffect(() => {
    setSearchDraft(query.search);
  }, [query.search]);

  useEffect(() => {
    const search = searchDraft.trim();
    if (!searchValid || search === query.search || query.problem) return;
    const timer = window.setTimeout(() => {
      navigate({ ...queryRef.current, search, offset: 0 }, true);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [navigate, query.problem, query.search, searchDraft, searchValid]);

  useEffect(() => {
    setLabelKeyDraft(query.labelKey);
    setLabelValueDraft(query.labelValue);
  }, [query.labelKey, query.labelValue]);

  useEffect(() => {
    setCustomOpen(query.range === 'custom');
    setRangeFromDraft(toDateTimeLocalValue(query.from, timeZone));
    setRangeToDraft(toDateTimeLocalValue(query.to, timeZone));
    setRangeError('');
  }, [query.range, query.from, query.to, query.view, timeZone]);

  const [resolveState, setResolveState] = useState<ResolveState>({ status: 'idle' });
  const [resolveAttempt, setResolveAttempt] = useState(0);
  const deepLinkKey = JSON.stringify([
    query.fingerprint,
    query.startsAt,
    query.matchers,
    query.ruleUID,
    query.instance,
    query.device,
    query.mountpoint,
    query.name,
    query.datname,
  ]);

  useEffect(() => {
    if (queryRef.current.problem) {
      setResolveState({ status: 'idle' });
      return;
    }
    const resolution = resolveDeepLink(queryRef.current);
    if (!resolution) {
      setResolveState({ status: 'idle' });
      return;
    }
    if ('error' in resolution) {
      setResolveState({ status: 'invalid', error: resolution.error });
      return;
    }
    let active = true;
    setResolveState({ status: 'resolving' });
    resolveProblem(resolution.request)
      .then((problemId) => {
        if (!active) {
          return;
        }
        const current = queryRef.current;
        const currentKey = JSON.stringify([
          current.fingerprint,
          current.startsAt,
          current.matchers,
          current.ruleUID,
          current.instance,
          current.device,
          current.mountpoint,
          current.name,
          current.datname,
        ]);
        if (current.problem || currentKey !== deepLinkKey) {
          return;
        }
        setResolveState({ status: 'idle' });
        navigate(selectProblem(current, problemId), true);
      })
      .catch((error) => {
        if (!active) {
          return;
        }
        const status = errorStatus(error);
        if (status === 404) {
          setResolveState({ status: 'not-found' });
        } else if (status === 409) {
          setResolveState({ status: 'ambiguous' });
        } else if (status === 400) {
          setResolveState({ status: 'invalid', error: query.fingerprint ? 'fingerprint' : 'matchers' });
        } else {
          setResolveState({ status: 'error' });
        }
      });
    return () => {
      active = false;
    };
  }, [deepLinkKey, query.problem, resolveAttempt, navigate]);

  function severityLabel(problem: Problem): string {
    return levelDisplay(problem, listing?.levels ?? [], listing?.severityKey ?? '', language).label;
  }

  const drawerOpenerRef = useRef<HTMLElement | null>(null);
  const drawerHistoryKey = useRef<string | undefined>(undefined);
  const tableCardRef = useRef<HTMLElement | null>(null);
  const previousEpisode = useRef(selectedId);

  useEffect(() => {
    const closingId = previousEpisode.current;
    previousEpisode.current = selectedId;
    if (!closingId || selectedId) return;
    const opener = drawerOpenerRef.current;
    drawerOpenerRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      const target = resolveDrawerReturnTarget(opener, closingId, tableCardRef.current);
      (target ?? tableCardRef.current)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedId]);

  function openProblem(problem: Problem) {
    if (problem.id === selectedId) {
      return;
    }
    if (!confirmDiscard()) {
      return;
    }
    const active = document.activeElement;
    drawerOpenerRef.current = active instanceof HTMLElement && active.dataset.problemTrigger === problem.id ? active : null;
    setActionError(undefined);
    navigate(selectProblem(queryRef.current, problem.id));
    const history = locationService.getHistory();
    drawerHistoryKey.current = history.action === 'PUSH' ? history.location.key : undefined;
  }

  function confirmDiscard(): boolean {
    if (!selectedId) {
      return true;
    }
    if (!drafts[selectedId]?.trim()) {
      return true;
    }
    if (!window.confirm(m.drawer.discardConfirm)) {
      return false;
    }
    discardDraft(selectedId);
    return true;
  }

  function discardDraft(problemId: string) {
    setDrafts((previous) => {
      if (!(problemId in previous)) {
        return previous;
      }
      const next = Object.assign(Object.create(null), previous);
      delete next[problemId];
      return next;
    });
  }

  function closeDrawer(filter?: Partial<WorkspaceQuery>) {
    if (!confirmDiscard()) {
      return;
    }
    if (filter) drawerOpenerRef.current = tableCardRef.current;
    setActionError(undefined);
    const history = locationService.getHistory();
    if (!filter && drawerHistoryKey.current && history.location.key === drawerHistoryKey.current) {
      history.goBack();
    } else {
      const next = closeProblem(queryRef.current);
      navigate(filter ? { ...next, ...filter, offset: 0 } : next, !filter);
    }
  }

  function setDraft(value: string) {
    if (!selectedId) {
      return;
    }
    setDrafts((previous) => Object.assign(Object.create(null), previous, { [selectedId]: value }));
  }

  function updateDetailProblem(updated: Problem) {
    if (!updated || typeof updated.id !== 'string') {
      return;
    }
    if (queryRef.current.problem === updated.id) {
      detailSequence.current += 1;
    }
    setDetail((previous) => (previous && previous.problem.id === updated.id ? { ...previous, problem: updated } : previous));
  }

  async function runAction(action: BusyAction, problemId: string, operation: () => Promise<void>) {
    setBusyAction(action);
    setActionError(undefined);
    try {
      await operation();
      setRefreshToken((value) => value + 1);
    } catch (error) {
      if (queryRef.current.problem === problemId) {
        setActionError(classifyError(error));
      }
    } finally {
      setBusyAction(undefined);
    }
  }

  function acknowledge() {
    const problemId = queryRef.current.problem;
    if (!problemId) {
      return;
    }
    void runAction('ack', problemId, async () => {
      updateDetailProblem(await postAck(problemId));
    });
  }

  function unacknowledge() {
    const problemId = queryRef.current.problem;
    if (!problemId) {
      return;
    }
    void runAction('unack', problemId, async () => {
      updateDetailProblem(await postUnack(problemId));
    });
  }

  async function writeOwnership(claim: boolean) {
    const problemId = queryRef.current.problem;
    if (!problemId || ownershipPending.current) {
      return;
    }
    ownershipPending.current = true;
    setBusyAction('owner');
    setActionError(undefined);
    setOwnerConflict(false);
    try {
      const updated = claim ? await postClaim(problemId) : await postRelease(problemId);
      if (queryRef.current.problem === problemId) {
        updateDetailProblem(updated);
      }
    } catch (error) {
      if (queryRef.current.problem === problemId) {
        if (isOwnershipConflict(error)) {
          setOwnerConflict(true);
        } else {
          setActionError(classifyError(error));
        }
      }
    } finally {
      ownershipPending.current = false;
      setBusyAction((current) => (current === 'owner' ? undefined : current));
      setRefreshToken((value) => value + 1);
    }
  }

  function addComment() {
    const problemId = selectedId;
    const submittedDraft = draft;
    const body = submittedDraft.trim();
    if (!problemId || queryRef.current.problem !== problemId || !body) {
      return;
    }
    void runAction('comment', problemId, async () => {
      await submitCommentDraft(problemId, submittedDraft, postComment, setDrafts);
    });
  }

  async function sync() {
    setSyncing(true);
    setSyncError(undefined);
    try {
      await postSync();
      setRefreshToken((value) => value + 1);
    } catch (error) {
      setSyncError(classifyError(error));
    } finally {
      setSyncing(false);
    }
  }

  function applyLabels(event: React.FormEvent) {
    event.preventDefault();
    const key = labelKeyDraft;
    const value = labelValueDraft;
    if (!validLabelFilter(key, value)) {
      setFilterError(!key && value ? m.filters.labelPairError : m.filters.textTooLong);
      return;
    }
    setFilterError('');
    navigate({
      ...queryRef.current,
      labelKey: key,
      labelValue: value,
      labelKeyPresent: key !== '',
      labelValuePresent: key !== '',
      offset: 0,
    });
  }

  function resetAllFilters() {
    setFilterError('');
    setSearchDraft('');
    setLabelKeyDraft('');
    setLabelValueDraft('');
    navigate(resetFilters(queryRef.current));
  }

  function chooseRange(value: RangePreset) {
    if (value === 'custom') {
      const currentWindow = rangeWindow(queryRef.current, new Date());
      setCustomOpen(true);
      setRangeError('');
      if (currentWindow) {
        navigate({
          ...queryRef.current,
          range: 'custom',
          rangeExplicit: true,
          from: currentWindow.from.toISOString(),
          to: currentWindow.to.toISOString(),
          offset: 0,
        });
      }
      return;
    }
    setCustomOpen(false);
    setRangeError('');
    navigate({ ...queryRef.current, range: value, rangeExplicit: true, from: '', to: '', offset: 0 });
  }

  function applyCustomRange() {
    const from = dateTimeLocalToISO(rangeFromDraft, timeZone);
    const to = dateTimeLocalToISO(rangeToDraft, timeZone);
    if (!from || !to) {
      setRangeError(m.range.invalidDate);
      return;
    }
    const validation = validateCustomRange(from, to, queryRef.current.view);
    if (validation === 'invalid') {
      setRangeError(m.range.invalidDate);
      return;
    }
    if (validation === 'order') {
      setRangeError(m.range.invalidOrder);
      return;
    }
    if (validation === 'too-long') {
      setRangeError(m.range.tooLong);
      return;
    }
    setRangeError('');
    navigate({ ...queryRef.current, range: 'custom', rangeExplicit: true, from, to, offset: 0 });
  }

  function applySingleFilter(patch: Partial<WorkspaceQuery>) {
    setFilterError('');
    navigate({ ...queryRef.current, ...patch, offset: 0 });
  }

  function changeView(view: View) {
    setFilterError('');
    navigate(withView(queryRef.current, view, policy?.doc.views));
  }

  function exportPage() {
    if (!listing?.problems.length) {
      return;
    }
    const headers = [
      m.table.severity,
      m.filters.host,
      m.filters.group,
      m.table.problem,
      m.table.status,
      m.table.started,
      m.table.duration,
      m.table.owner,
      m.table.ack,
    ];
    const rows = listing.problems.map((problem) => [
      severityLabel(problem),
      targetName(problem),
      problem.labels.group ?? '',
      problemTitle(problem) || m.table.untitled,
      problem.status === 'active' ? m.status.active : m.status.recovered,
      formatDate(problem.startsAt),
      (() => {
        const duration = elapsedMs(problem, Date.now());
        return duration === undefined ? '' : formatDuration(duration);
      })(),
      problem.assignee || m.filters.unassigned,
      problem.acknowledgedBy ? m.ack.acknowledgedBy(problem.acknowledgedBy) : m.ack.notAcknowledged,
    ]);
    downloadCSV(`problem-desk-${new Date().toISOString().slice(0, 10)}.csv`, toCSV(headers, rows));
  }

  const summary = listing?.summary ?? {
    active: 0,
    recovered: 0,
    acknowledged: 0,
    unacknowledged: 0,
    unassigned: 0,
    byLevel: Object.create(null) as Record<string, number>,
  };
  const levelStats = (listing?.levels ?? []).slice().sort(compareLevels).map((level) => ({
    label: level.name[language], value: summary.byLevel[level.id] ?? 0, tone: '',
  }));
  const knownLevelIds = new Set((listing?.levels ?? []).map((level) => level.id));
  for (const [id, value] of Object.entries(summary.byLevel)) {
    if (!knownLevelIds.has(id)) levelStats.push({ label: m.summary.retired(id), value, tone: '' });
  }
  const total = listing?.total ?? 0;
  const now = lastLoadedAt || Date.now();
  const windowRange = rangeWindow(query, new Date(lastLoadedAt || Date.now()));
  const windowLabel = windowRange
    ? m.range.window(formatDate(windowRange.from.toISOString()), formatDate(windowRange.to.toISOString()))
    : '';
  const activeFilters = activeFilterCount(query);
  const rangeOptions: Array<SelectableValue<RangePreset>> = [
    { label: m.range.oneHour, value: '1h' },
    { label: m.range.twentyFourHours, value: '24h' },
    { label: m.range.sevenDays, value: '7d' },
    { label: m.range.thirtyDays, value: '30d' },
    { label: m.range.custom, value: 'custom' },
  ];
  const workflowOptions: Array<SelectableValue<string>> = [
    { label: m.filters.workflowAll, value: '' },
    ...(policy?.doc.workflows ?? []).map((workflow) => ({ label: workflow.name[language], value: workflow.id })),
  ];
  if (query.workflow && !workflowOptions.some((option) => option.value === query.workflow)) workflowOptions.push({ label: m.summary.retired(query.workflow), value: query.workflow });
  const states = new Map<string, string>();
  for (const workflow of policy?.doc.workflows ?? []) {
    if (!query.workflow || query.workflow === workflow.id) {
      for (const state of workflow.states) if (!states.has(state.id)) states.set(state.id, state.name[language]);
    }
  }
  const workStateOptions: Array<SelectableValue<string>> = [{ label: m.filters.workStateAll, value: '' }, ...Array.from(states, ([value, label]) => ({ value, label }))];
  if (query.workState && !states.has(query.workState)) workStateOptions.push({ label: m.summary.retired(query.workState), value: query.workState });
  const pageSizeOptions: Array<SelectableValue<WorkspaceQuery['limit']>> = [
    { label: '25', value: 25 },
    { label: '50', value: 50 },
    { label: '100', value: 100 },
  ];
  const labelOptions = (listing?.facets.labelKeys ?? []).map((value) => ({ label: value, value }));
  if (query.labelKey && !labelOptions.some((option) => option.value === query.labelKey)) {
    labelOptions.unshift({ label: query.labelKey, value: query.labelKey });
  }
  const empty = listing && listing.total === 0 && !listLoading;

  const columns = policy?.doc.views.columns ?? problemColumns;
  const labels = columnLabels(m);
  const sortOptions = problemColumns.filter((column) => column !== 'status' || query.view !== 'problems')
    .map((column) => ({ value: sortByColumn[column], label: labels[column] }));
  sortOptions.splice(1, 0, { value: 'host', label: m.filters.host });
  if (query.view !== 'problems') sortOptions.push({ value: 'recovered', label: m.drawer.facts.recovered });
  const columnFilters: ColumnFilterProps = {
    query,
    levels: listing?.levels ?? policy?.doc.levels ?? [],
    facets: listing?.facets,
    onFilter: applySingleFilter,
    onSort: (key) => navigate(toggleSort(queryRef.current, key)),
  };
  const headerActions = (
    <div className={styles.headerActions}>
      <Button size="sm" variant="secondary" fill="text" icon="sync" disabled={refreshing} onClick={() => setRefreshToken((value) => value + 1)}>
        {refreshing ? m.common.refreshing : m.app.refresh}
      </Button>
      {canSync && (
        <Button size="sm" variant="secondary" fill="text" icon="cloud-download" disabled={syncing} onClick={() => void sync()}
          aria-label={syncing ? m.app.syncing : m.app.syncSource} title={m.app.syncSource}>
          <span className={styles.adminLabel}>{syncing ? m.app.syncing : m.app.syncSource}</span>
        </Button>
      )}
      <ViewOptions preferences={preferences}>
        <Field label={m.app.language}>
          <RadioButtonGroup<Language>
            options={[{ label: 'English', value: 'en' }, { label: 'Русский', value: 'ru' }]}
            aria-label={m.app.language} value={language} onChange={setLanguage}
          />
        </Field>
        <Field label={m.app.timeZone}>
          <RadioButtonGroup<TimeZoneMode>
            options={[{ label: m.view.localTime, value: 'local' }, { label: m.app.utc, value: 'UTC' }]}
            aria-label={m.app.timeZone} value={timeZone} onChange={setTimeZone}
          />
        </Field>
      </ViewOptions>
      {canSync && <LinkButton size="sm" variant="secondary" fill="text" icon="cog" href={`${config.appSubUrl}/plugins/${pluginId}?page=configuration`}
        aria-label={m.app.configuration} title={m.app.configuration}>
        <span className={styles.adminLabel}>{m.app.configuration}</span>
      </LinkButton>}
    </div>
  );

  return (
    <PluginPage actions={headerActions} subTitle={false}>
      <div className={styles.page}>

      <div className={styles.tabs}>
      <TabsBar aria-label={m.tabs.label} onKeyDown={navigateTabs}>
        <Tab
          label={m.tabs.problems}
          active={query.view === 'problems'}
          counter={query.view === 'problems' ? listing?.total : undefined}
          tooltip={m.tabs.problemsHint}
          onChangeTab={() => changeView('problems')}
        />
        <Tab
          label={m.tabs.recent}
          active={query.view === 'recent'}
          counter={query.view === 'recent' ? listing?.total : undefined}
          tooltip={m.tabs.recentHint}
          onChangeTab={() => changeView('recent')}
        />
        <Tab
          label={m.tabs.history}
          active={query.view === 'history'}
          counter={query.view === 'history' ? listing?.total : undefined}
          tooltip={m.tabs.historyHint}
          onChangeTab={() => changeView('history')}
        />
      </TabsBar>
      <div className={styles.meta} role="status">
        {listLoading ? m.common.loading : refreshing ? m.common.refreshing : listing && !listing.source.error &&
          (listing.source.lastSuccess ? m.source.lastSuccess(formatDate(listing.source.lastSuccess)) : m.source.never)}
      </div>
      </div>

      {listing && showSummary && <section className={styles.stats} aria-label={m.view.summary}>
        {[
          { label: m.summary.active, value: summary.active, tone: 'critical' },
          { label: m.summary.recovered, value: summary.recovered, tone: 'success' },
          ...levelStats,
          { label: m.summary.acknowledged, value: summary.acknowledged, tone: 'success' },
          { label: m.summary.unacknowledged, value: summary.unacknowledged, tone: '' },
          { label: m.summary.unassigned, value: summary.unassigned, tone: '' },
        ].filter((stat, index) => index === 0 || stat.value !== 0).map((stat, index) => (
          <div className={styles.stat} key={`${index}:${stat.label}`}>
            <span className={styles.statLabel}>{stat.label}</span>
            <strong className={stat.tone ? styles.statValue(stat.tone) : styles.statValuePlain}>{stat.value}</strong>
          </div>
        ))}
      </section>}

      <DeepLinkNotice
        state={resolveState}
        startsAt={query.startsAt}
        onRetry={() => setResolveAttempt((value) => value + 1)}
      />

      {syncError && (
        <Alert title={m.errors.syncTitle} severity="error">
          {errorText(syncError, m)}
        </Alert>
      )}
      {policyError && (
        <Alert title={m.errors.listTitle} severity="error">
          {errorText(policyError, m)} <Button size="sm" variant="secondary" onClick={() => setPolicyAttempt((value) => value + 1)}>{m.common.retry}</Button>
        </Alert>
      )}
      {listError && (
        <Alert title={m.errors.listTitle} severity="error">
          <p>{errorText(listError, m)}</p>
          <Button size="sm" variant="secondary" onClick={() => setRefreshToken((value) => value + 1)}>
            {m.common.retry}
          </Button>
        </Alert>
      )}
      {listing?.source.error && (
        <Alert title={m.source.staleTitle} severity="warning">
          {listing.source.lastSuccess ? m.source.staleBody(formatDate(listing.source.lastSuccess)) : m.source.never}
          {canSync && <Button size="sm" variant="secondary" fill="text" disabled={syncing} onClick={() => void sync()}>
            {syncing ? m.app.syncing : m.common.retry}
          </Button>}
        </Alert>
      )}

      <section ref={tableCardRef} tabIndex={-1} className={styles.tableCard} aria-label={m.table.caption} aria-busy={listLoading || refreshing}>

        {query.view !== 'problems' && (
          <div className={styles.rangeRow}>
            <Field label={m.range.label} className={styles.rangeField}>
              <RadioButtonGroup<RangePreset>
                options={rangeOptions}
                value={query.range}
                onChange={(value) => value && chooseRange(value)}
                aria-label={m.range.label}
              />
            </Field>
            {customOpen && (
              <div className={styles.customRange}>
                <Field label={m.range.from}>
                  <Input
                    type="datetime-local"
                    aria-label={m.range.from}
                    value={rangeFromDraft}
                    onChange={(event) => setRangeFromDraft(event.currentTarget.value)}
                  />
                </Field>
                <Field label={m.range.to}>
                  <Input
                    type="datetime-local"
                    aria-label={m.range.to}
                    value={rangeToDraft}
                    onChange={(event) => setRangeToDraft(event.currentTarget.value)}
                  />
                </Field>
                <Button size="sm" variant="secondary" icon="calendar-alt" onClick={applyCustomRange}>
                  {m.range.apply}
                </Button>
              </div>
            )}
            {rangeError && <span role="alert" className={styles.fieldError}>{rangeError}</span>}
            {windowLabel && <span className={styles.rangeHint} title={m.range.rolling}>{windowLabel}</span>}
          </div>
        )}

        <div className={styles.tableToolbar}>
          <ProblemVariable target={{ field: 'group' }} query={query} className={styles.group} value={query.group}
            onChange={(group) => applySingleFilter({ group })} />
          <ProblemVariable target={{ field: 'host' }} query={query} className={styles.host} value={query.host}
            onChange={(host, hostExact) => applySingleFilter({ host, hostExact })} />
          <form className={styles.search} role="search" onSubmit={(event) => {
            event.preventDefault();
            if (searchValid && query.search !== searchDraft.trim()) applySingleFilter({ search: searchDraft.trim() });
          }}>
            <Field label={m.filters.search} invalid={!searchValid} error={!searchValid ? m.filters.textTooLong : undefined}>
              <Input
                type="search"
                prefix={<Icon name="search" />}
                aria-label={m.filters.search}
                placeholder={m.filters.searchPlaceholder}
                value={searchDraft}
                maxLength={512}
                onChange={(event) => setSearchDraft(event.currentTarget.value)}
              />
            </Field>
          </form>
          <span className={styles.filterActions}>
            <span className={styles.toolbarSort}>
              <Toggletip placement="bottom-end" show={showSort}
                onOpen={() => setShowSort(true)} onClose={() => setShowSort(false)}
                content={
                  <Stack direction="column" gap={1}>
                    <Combobox aria-label={m.filters.sortBy} options={sortOptions} value={query.sort}
                      onChange={({ value }) => { columnFilters.onSort(value); setShowSort(false); }} />
                    <Button type="button" variant="secondary" icon={query.order === 'asc' ? 'arrow-up' : 'arrow-down'}
                      aria-label={m.filters.reverse} title={m.filters.reverse}
                      onClick={() => { columnFilters.onSort(query.sort); setShowSort(false); }}>
                      {m.filters.reverse}
                    </Button>
                  </Stack>
                }>
                <Button type="button" variant="secondary" icon="sort-amount-down" aria-expanded={showSort}>
                  {m.filters.sortBy}
                </Button>
              </Toggletip>
            </span>
            <Button type="button" variant="secondary" icon="filter" aria-expanded={showAdvancedFilters} aria-controls={showAdvancedFilters ? 'problem-desk-advanced-filters' : undefined}
              onClick={() => setShowAdvancedFilters((show) => !show)}>
              {m.filters.more}
            </Button>
            {activeFilters > 0 && (
              <Button type="button" variant="secondary" fill="text" icon="times" aria-label={`${m.filters.reset} (${activeFilters})`}
                title={m.filters.activeCount(activeFilters)} onClick={resetAllFilters}>
                {m.common.reset} ({activeFilters})
              </Button>
            )}
            <Button type="button" variant="secondary" fill="text" icon="download-alt" aria-label={m.csv.exportPage} title={m.csv.exportPage}
              disabled={listLoading || !listing?.problems.length} onClick={exportPage}>
              CSV
            </Button>
          </span>
        </div>
        {query.labelKeyPresent && (
          <div className={styles.applied}>
            <Button size="sm" icon="times" variant="secondary" title={m.common.clear}
              onClick={() => applySingleFilter({ labelKey: '', labelValue: '', labelKeyPresent: false, labelValuePresent: false })}>
              <span className={styles.labelText}>{query.labelKey} = {query.labelValue}</span>
            </Button>
          </div>
        )}
        {showAdvancedFilters && (
          <div className={styles.advanced} id="problem-desk-advanced-filters">
            <form onSubmit={applyLabels} className={styles.filterRow}>
              <Field label={m.filters.labelKey} className={styles.field}>
                <Combobox<string> aria-label={m.filters.labelKey} placeholder={m.filters.labelKeyPlaceholder}
                  options={labelOptions} value={labelKeyDraft || null} isClearable createCustomValue customValueDescription={m.filters.useValue}
                  onChange={(option) => { setLabelKeyDraft(option?.value ?? ''); setLabelValueDraft(''); setFilterError(''); }} />
              </Field>
              <ProblemVariable key={labelKeyDraft} target={{ field: 'label', key: labelKeyDraft }} className={styles.field}
                query={query} value={labelValueDraft} onChange={setLabelValueDraft} />
              <Button type="submit" variant="secondary" disabled={!labelKeyDraft && !query.labelKeyPresent}>{m.common.apply}</Button>
            </form>
            <div className={styles.filterRow}>
              <Field label={m.filters.workflow} className={styles.field}>
                <Select aria-label={m.filters.workflow} options={workflowOptions} value={query.workflow}
                  onChange={(option) => applySingleFilter({ workflow: option.value ?? '' })} />
              </Field>
              <Field label={m.filters.workState} className={styles.field}>
                <Select aria-label={m.filters.workState} options={workStateOptions} value={query.workState}
                  onChange={(option) => applySingleFilter({ workState: option.value ?? '' })} />
              </Field>
            </div>
            <div className={styles.filterRow}>
              {problemColumns.map((column) => (
                <span key={column} className={columns.includes(column) ? styles.compactFilter : undefined}>
                  <ProblemColumnFilter column={column} labeled {...columnFilters} />
                </span>
              ))}
            </div>
            {filterError && <div role="alert" className={styles.fieldError}>{filterError}</div>}
          </div>
        )}

        {policy && (
          <ProblemTable {...columnFilters}
            problems={listLoading ? [] : listing?.problems ?? []}
            severityKey={listing?.severityKey ?? policy.doc.severityKey}
            columns={columns} selectedId={selectedId} now={now} onOpen={openProblem} />
        )}
        {listLoading && !policyError && <TableSkeleton />}
        {empty && (
          <EmptyState
            variant={activeFilters > 0 ? 'not-found' : 'call-to-action'}
            role="status"
            message={activeFilters > 0 ? m.filters.noMatches : emptyTitle(query.view, m)}
            button={activeFilters > 0
              ? <Button size="sm" variant="secondary" onClick={resetAllFilters}>{m.empty.resetFilters}</Button>
              : undefined}
          >
            {activeFilters === 0 && <p>{emptyBody(query.view, m)}</p>}
          </EmptyState>
        )}
        {listing && !listLoading && (
          <div className={styles.pagination}>
             <Pagination
               currentPage={Math.floor(query.offset / query.limit) + 1}
               numberOfPages={pageCount(total, query.limit)}
               onNavigate={(page) => navigate({ ...queryRef.current, offset: (page - 1) * query.limit })}
               hideWhenSinglePage showSmallVersion
             />
             <span>
               {total === 0
                 ? m.summary.matching(0)
                 : m.pagination.range(query.offset + 1, Math.min(query.offset + query.limit, total), total)}
             </span>
            <span className={styles.pageSize}>
              <span>{m.pagination.pageSize}</span>
              <Select<WorkspaceQuery['limit']>
                aria-label={m.pagination.pageSize}
                width={8}
                options={pageSizeOptions}
                value={query.limit}
                onChange={(option) =>
                  option.value && navigate({ ...queryRef.current, limit: option.value, offset: 0 })
                }
              />
            </span>
          </div>
        )}
      </section>

      <DetailDrawer
        selectedId={selectedId}
        detail={detail}
        loading={detailLoading}
        error={detailError}
        actionError={actionError}
        busyAction={busyAction}
        draft={draft}
        currentLogin={currentLogin}
        ownerConflict={ownerConflict}
        canWrite={canWrite}
        levels={listing?.levels ?? policy?.doc.levels ?? []}
        severityKey={listing?.severityKey ?? policy?.doc.severityKey ?? ''}
        policy={policy?.doc}
        onLabelFilter={(key, value) => closeDrawer(key === 'group' && value && fitsFilter(value, 256)
          ? { group: value } : { labelKey: key, labelValue: value, labelKeyPresent: true, labelValuePresent: true })}
        onWorkflowChanged={() => setRefreshToken((value) => value + 1)}
        onDraftChange={setDraft}
        onClose={() => closeDrawer()}
        onRetry={() => setDetailAttempt((value) => value + 1)}
        onAck={acknowledge}
        onUnack={unacknowledge}
        onClaim={() => void writeOwnership(true)}
        onRelease={() => void writeOwnership(false)}
        onComment={addComment}
      />
      </div>
    </PluginPage>
  );
}

function listQueryKey(query: WorkspaceQuery): string {
  return queryString(closeProblem(query));
}

function emptyTitle(view: View, messages: ReturnType<typeof useI18n>['messages']): string {
  if (view === 'recent') return messages.empty.recentTitle;
  if (view === 'history') return messages.empty.historyTitle;
  return messages.empty.problemsTitle;
}

function emptyBody(view: View, messages: ReturnType<typeof useI18n>['messages']): string {
  if (view === 'recent') return messages.empty.recentBody;
  if (view === 'history') return messages.empty.historyBody;
  return messages.empty.problemsBody;
}

function TableSkeleton() {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.skeleton} aria-hidden="true">
      {Array.from({ length: 8 }).map((_, index) => (
        <div className={styles.skeletonRow} key={index} />
      ))}
    </div>
  );
}

function DeepLinkNotice({
  state,
  startsAt,
  onRetry,
}: {
  state: ResolveState;
  startsAt: string;
  onRetry: () => void;
}) {
  const styles = useStyles2(getStyles);
  const { messages: m, formatDate } = useI18n();
  if (state.status === 'idle') {
    return null;
  }
  if (state.status === 'resolving') {
    return (
      <div className={styles.linkNotice} role="status">
        <Spinner size={16} />
        <span>{m.deepLink.resolving}</span>
      </div>
    );
  }
  if (state.status === 'not-found') {
    return (
      <Alert title={m.deepLink.notFoundTitle} severity="warning">
        <p>{startsAt ? m.deepLink.notFoundBodyStart(formatDate(startsAt)) : m.deepLink.notFoundBody}</p>
        <Button size="sm" variant="secondary" onClick={onRetry}>
          {m.deepLink.retry}
        </Button>
      </Alert>
    );
  }
  if (state.status === 'ambiguous') {
    return (
      <Alert title={m.deepLink.ambiguousTitle} severity="error">
        {m.deepLink.ambiguousBody}
      </Alert>
    );
  }
  if (state.status === 'invalid') {
    return (
      <Alert title={m.deepLink.invalidTitle} severity="error">
        {state.error === 'fingerprint' ? m.deepLink.invalidFingerprintBody : m.deepLink.invalidMatchersBody}
      </Alert>
    );
  }
  return (
    <Alert title={m.deepLink.errorTitle} severity="error">
      <p>{m.deepLink.errorBody}</p>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        {m.deepLink.retry}
      </Button>
    </Alert>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  page: css({
    ...problemControls,
    containerType: 'inline-size',
    minWidth: 0,
    paddingBottom: theme.spacing(2),
  }),
  headerActions: css`
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: ${theme.spacing(1)};
    flex-wrap: wrap;
    flex: 0 1 auto;
    @media (max-width: 700px) {
      justify-content: flex-start;
      gap: ${theme.spacing(0.5)};
      button, a { min-height: 44px; min-width: 44px; }
    }
  `,
  adminLabel: css`
    @media (max-width: 700px) { display: none; }
  `,
  tabs: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    justify-content: space-between;
    border-bottom: 1px solid ${theme.colors.border.weak};
    margin-bottom: ${theme.spacing(1.5)};
    > :first-child { max-width: 100%; overflow-x: auto; border: 0; }
    @container (max-width: 26rem) {
      [role='tab'] { padding-inline: ${theme.spacing(0.5)}; }
      [role='tablist'] > div { padding-inline: 0; }
    }
  `,
  stats: css`
    display: flex;
    flex-wrap: wrap;
    margin-bottom: ${theme.spacing(1)};
  `,
  stat: css`
    display: flex;
    align-items: baseline;
    gap: ${theme.spacing(0.5)};
    padding: ${theme.spacing(0.5, 2, 0.5, 0)};
  `,
  statLabel: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    overflow-wrap: anywhere;
  `,
  statValue: (tone: string) => css`
    font-variant-numeric: tabular-nums;
    color: ${tone === 'critical'
      ? theme.colors.error.text
      : tone === 'warning'
        ? theme.colors.warning.text
        : theme.colors.success.text};
  `,
  statValuePlain: css`
    font-variant-numeric: tabular-nums;
    color: ${theme.colors.text.primary};
  `,
  linkNotice: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    padding: ${theme.spacing(1)} ${theme.spacing(1.5)};
    margin-bottom: ${theme.spacing(1.5)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.secondary};
    color: ${theme.colors.text.secondary};
  `,
  advanced: css`
    display: flex;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: ${theme.spacing(1, 2)};
    margin-bottom: ${theme.spacing(1.5)};
    > form { flex: 1 1 35rem; }
    > form + div { flex: 1 1 28rem; }
    @media (max-width: 700px), (pointer: coarse) {
      &, > form, > div { row-gap: ${theme.spacing(2)}; }
      margin-bottom: ${theme.spacing(3)};
    }
  `,
  rangeHint: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  rangeRow: css`
    display: flex;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: ${theme.spacing(1.5)};
    margin-bottom: ${theme.spacing(1.5)};
  `,
  rangeField: css`
    flex: 0 1 auto;
    min-width: 0;
    margin-bottom: 0;
  `,
  customRange: css`
    display: flex;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: ${theme.spacing(1)};
    > div {
      min-width: 0;
      max-width: 100%;
      margin-bottom: 0;
    }
  `,
  filterRow: css`
    display: flex;
    flex: 0 1 auto;
    min-width: 0;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: ${theme.spacing(1)};
    > span:empty { display: none; }
  `,
  toolbarSort: css`
    display: none;
    @container (max-width: 80rem) { display: inline-flex; }
  `,
  compactFilter: css`
    @container (width > 80rem) { display: none; }
  `,
  field: css`
    flex: 1 1 14rem;
    min-width: min(100%, 12rem);
    margin-bottom: 0;
  `,
  group: css`
    flex: 1 1 12rem;
    max-width: 17rem;
  `,
  host: css`
    flex: 1 1 16rem;
    max-width: 23rem;
  `,
  search: css`
    flex: 2 1 18rem;
    max-width: 32rem;
    > div { margin-bottom: 0; }
  `,
  filterActions: css`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${theme.spacing(1)};
    max-width: 100%;
    flex: 1 0 auto;
    > button:last-child { margin-left: auto; }
    @container (max-width: 28rem) {
      button { padding-inline: ${theme.spacing(0.75)}; }
      button > svg { display: none; }
    }
  `,
  applied: css`
    display: flex;
    margin-bottom: ${theme.spacing(1)};
    button { max-width: 100%; height: auto; }
  `,
  labelText: css`
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  `,
  fieldError: css`
    color: ${theme.colors.error.text};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin: ${theme.spacing(0.5)} 0;
  `,
  meta: css`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(1.5)};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    padding-block: ${theme.spacing(0.5)};
    &:empty { padding: 0; }
  `,
  tableCard: css`
    min-width: 0;
    &:focus-visible { outline: 2px solid ${theme.colors.primary.border}; }
  `,
  tableToolbar: css`
    display: flex;
    align-items: flex-end;
    gap: ${theme.spacing(1)};
    flex-wrap: wrap;
    margin-bottom: ${theme.spacing(1.5)};
    > div, > form { min-width: 0; margin-bottom: 0; }
    @container (max-width: 80rem) {
      > div { flex: 1 1 10rem; max-width: none; }
      > form { flex: 2 1 14rem; max-width: none; }
    }
    @container (max-width: 40rem) {
      > div { flex-basis: calc(50% - ${theme.spacing(0.5)}); }
      > form { flex-basis: 100%; }
    }
    @container (max-width: 23rem) {
      > div { flex-basis: 100%; }
    }
  `,
  skeleton: css`
    padding: ${theme.spacing(1.5)};
  `,
  skeletonRow: css`
    height: 30px;
    margin-bottom: ${theme.spacing(0.75)};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.secondary};
  `,
  pagination: css`
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: ${theme.spacing(1)};
    flex-wrap: wrap;
    padding: ${theme.spacing(1)} ${theme.spacing(1.5)};
    border-top: 1px solid ${theme.colors.border.weak};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  pageSize: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.75)};
    white-space: nowrap;
  `,
});
