import React, { useCallback, useRef, useState } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { config } from '@grafana/runtime';
import { Alert, Button, Drawer, Field, Icon, Input, LinkButton, LoadingPlaceholder, RadioButtonGroup, Tab, TabsBar, TextArea, useStyles2 } from '@grafana/ui';
import { silenceAlert, silenceMinutes, type SilenceDuration, type SilenceResult } from '../api';
import { errorText, useI18n } from '../i18n';
import { navigateTabs, validLabelFilter } from '../lib/workspace';
import {
  activityContent, elapsedMs, isAcknowledged, levelDisplay, mergedActivity, problemTitle, safeURL, targetName,
  type Detail, type ErrorKind, type Level, type PolicyDoc,
} from '../model';
import { ProblemStatus, SeverityBadge } from './ProblemIndicators';
import { problemControls } from './problemControls';
import { WorkflowSection } from './WorkflowSection';

export type BusyAction = 'ack' | 'unack' | 'owner' | 'comment';

interface Props {
  selectedId: string;
  detail?: Detail;
  loading: boolean;
  error?: ErrorKind;
  actionError?: ErrorKind;
  busyAction?: BusyAction;
  draft: string;
  canWrite: boolean;
  currentLogin: string;
  ownerConflict: boolean;
  levels: Level[];
  severityKey: string;
  policy?: PolicyDoc;
  onLabelFilter: (key: string, value: string) => void;
  onWorkflowChanged: () => void;
  onDraftChange: (value: string) => void;
  onClose: () => void;
  onRetry: () => void;
  onAck: () => void;
  onUnack: () => void;
  onClaim: () => void;
  onRelease: () => void;
  onComment: () => void;
}

export function DetailDrawer(props: Props) {
  return props.selectedId ? <EpisodeDrawer key={props.selectedId} {...props} /> : null;
}

function EpisodeDrawer({
  selectedId, detail, loading, error, actionError, busyAction, draft, canWrite, currentLogin, ownerConflict,
  levels, severityKey, policy, onLabelFilter, onWorkflowChanged, onDraftChange, onClose, onRetry,
  onAck, onUnack, onClaim, onRelease, onComment,
}: Props) {
  const styles = useStyles2(getStyles);
  const { messages: m, language, formatDate, formatDuration } = useI18n();
  const [copyResult, setCopyResult] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [tab, setTab] = useState<'details' | 'comments' | 'actions' | 'workflow'>('details');
  const [silencing, setSilencing] = useState(false);
  const [minutes, setMinutes] = useState<SilenceDuration>(60);
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<SilenceResult>();
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);
  const returnToSilence = useRef(false);
  const focusHeading = useCallback((element: HTMLHeadingElement | null) => element?.focus(), []);
  const problem = detail?.problem.id === selectedId ? detail.problem : undefined;
  const title = problem ? problemTitle(problem) || m.table.untitled : m.drawer.title;
  const host = problem && targetName(problem);
  const showActions = tab === 'actions';
  const severity = problem && levelDisplay(problem, levels, severityKey, language);
  const duration = problem ? elapsedMs(problem, Date.now()) : undefined;
  const rule = problem && safeURL(problem.generatorURL);
  const acknowledged = problem && isAcknowledged(problem);
  const activity = problem && detail ? mergedActivity(detail).filter((item) => showActions || item.kind === 'comment') : [];
  const description = problem?.annotations.description?.trim();
  const canChangeOwner = canWrite && currentLogin && (!problem?.assignee || problem.assignee === currentLogin);
  const canSilence = Boolean(canWrite && currentLogin && config.bootData.user.permissions?.['alert.silences:create'] &&
    problem?.status === 'active' && problem.labels.alertname && problem.fingerprint);
  const editing = canSilence && silencing;
  const finished = result?.status === 'created' || result?.status === 'already';
  const blocked = finished || result?.status === 'unknown';

  function cancelSilence() {
    if (pending.current) return;
    returnToSilence.current = true;
    setSilencing(false);
    setResult(undefined);
  }

  async function submitSilence(event: React.FormEvent) {
    event.preventDefault();
    if (!problem || !editing || !reason.trim() || pending.current || blocked || loading || error) return;
    pending.current = true;
    setSubmitting(true);
    setResult(undefined);
    try {
      const response = await silenceAlert(problem, minutes, reason, currentLogin);
      setResult(response);
      if (response.status === 'created' || response.status === 'already' || response.status === 'unknown') setSilencing(false);
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  async function copyLink() {
    const url = new URL(window.location.href);
    for (const key of ['fingerprint', 'startsAt', 'matchers', 'ruleUID', 'instance', 'device', 'mountpoint', 'name', 'datname']) {
      url.searchParams.delete(key);
    }
    url.searchParams.set('problem', selectedId);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopyResult('copied');
    } catch {
      setCopyResult('failed');
    }
  }

  const heading = <div className={styles.heading}>
    <h2 ref={focusHeading} tabIndex={-1}>{title}</h2>
    {problem && <div className={styles.row}>
      {host && <span className={styles.caption}>{host}</span>}
      {severity && <SeverityBadge {...severity} />}
      <ProblemStatus status={problem.status} />
    </div>}
  </div>;

  return <Drawer title={heading} onClose={() => { if (!pending.current) onClose(); }} size="sm" width="min(44rem, 100vw)">
    <div className={styles.body} data-testid="problem-detail" aria-busy={loading || submitting || Boolean(busyAction)}>
      {error && <Alert title={m.errors.detailTitle} severity="error">
        {errorText(error, m)} <Button variant="secondary" size="sm" onClick={onRetry}>{m.common.retry}</Button>
      </Alert>}
      {actionError && <Alert title={m.errors.actionTitle} severity="error">{errorText(actionError, m)}</Alert>}
      {!problem && !error && <LoadingPlaceholder text={m.common.loading} />}
      {problem && <>
        <div className={styles.row}>
          {problem.assignee
            ? <span><span className={styles.caption}>{m.table.owner}: </span><strong>{problem.assignee}</strong></span>
            : !canChangeOwner && <span className={styles.caption}>{m.drawer.free}</span>}
          {canChangeOwner && (
            <Button variant={problem.assignee ? 'secondary' : 'primary'} size="sm" disabled={Boolean(busyAction)}
              onClick={problem.assignee ? onRelease : onClaim}>
              {problem.assignee ? m.drawer.release : m.drawer.claim}
            </Button>
          )}
          {acknowledged ? (
            <span className={styles.row}>
              <span className={styles.caption}>{m.ack.acknowledged}</span>
              {canWrite && <Button type="button" size="sm" variant="secondary" fill="text" aria-label={m.drawer.unacknowledge}
                disabled={Boolean(busyAction)} onClick={onUnack}>{m.drawer.undo}</Button>}
            </span>
          ) : canWrite && (
            <Button type="button" variant="secondary" size="sm" disabled={Boolean(busyAction)} onClick={onAck}>{m.drawer.acknowledge}</Button>
          )}
          {canSilence && !blocked && !editing && (
            <Button ref={(button) => {
              if (button && returnToSilence.current) {
                returnToSilence.current = false;
                button.focus();
              }
            }} icon="bell-slash" size="sm" variant="secondary" disabled={loading || !!error || Boolean(busyAction)}
              onClick={() => { setTab('details'); setSilencing(true); }}>{m.silence.open}</Button>
          )}
          {rule && <LinkButton variant="secondary" fill="text" size="sm" icon="external-link-alt" href={rule} target="_blank" rel="noopener noreferrer">{m.drawer.sourceRule}</LinkButton>}
          <Button type="button" variant="secondary" fill="text" size="sm" icon="link" onClick={() => void copyLink()}>
            <span aria-live="polite">{copyResult === 'copied' ? m.drawer.copyDone : copyResult === 'failed' ? m.drawer.copyFailed : m.drawer.copyLink}</span>
          </Button>
        </div>
        {ownerConflict && <p className={styles.warning} role="status">{m.drawer.ownerConflict}</p>}
        {editing && <form className={styles.silence} onSubmit={submitSilence} onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cancelSilence();
          }
        }}>
          <Field label={m.silence.duration}>
            <RadioButtonGroup<SilenceDuration> aria-label={m.silence.duration} disabled={submitting}
              options={silenceMinutes.map((value) => ({ value, label: formatDuration(value * 60_000) }))}
              value={minutes} onChange={setMinutes} />
          </Field>
          <Field label={m.silence.reason}>
            <Input required autoFocus aria-label={m.silence.reason} maxLength={1024} disabled={submitting} value={reason}
              onChange={(event) => setReason(event.currentTarget.value)} />
          </Field>
          <p>{m.silence.scope(Object.keys(problem.labels).length)}</p>
          <div className={styles.row}>
            <Button type="submit" disabled={!reason.trim() || submitting || !!error || loading} icon={submitting ? 'spinner' : undefined}>
              {m.silence.confirm}
            </Button>
            <Button type="button" variant="secondary" disabled={submitting} onClick={cancelSilence}>{m.common.cancel}</Button>
          </div>
        </form>}
        {result && <Alert severity={finished ? 'success' : 'warning'}
          title={result.status === 'created' ? m.silence.created(formatDate(result.until)) : m.silence[result.status]}>
          <LinkButton size="sm" variant="secondary" fill="text" icon="external-link-alt"
            href={`${config.appSubUrl}/alerting/silences?alertmanager=grafana`} target="_blank" rel="noopener noreferrer">
            {m.silence.manage}
          </LinkButton>
        </Alert>}
        {!editing && <TabsBar aria-label={m.drawer.title} className={styles.tabs} onKeyDown={navigateTabs}>
          <Tab label={m.view.details} active={tab === 'details'} onChangeTab={() => setTab('details')} />
          <Tab label={m.drawer.comments} counter={detail?.comments.length} active={tab === 'comments'} onChangeTab={() => setTab('comments')} />
          <Tab label={m.view.actions} active={showActions} onChangeTab={() => setTab('actions')} />
          {policy && <Tab label={m.workflow.title} active={tab === 'workflow'} onChangeTab={() => setTab('workflow')} />}
        </TabsBar>}
        {tab === 'workflow' && policy && (
          <WorkflowSection problem={problem} policy={policy} canWrite={canWrite} onChanged={onWorkflowChanged} />
        )}
        {(tab === 'comments' || showActions) && <section className={styles.history} aria-label={showActions ? m.drawer.activity : m.drawer.comments}>
          {canWrite && !showActions && <form onSubmit={(event) => { event.preventDefault(); if (draft.trim() && !busyAction) onComment(); }}>
            <Field label={m.activity.comment}>
              <TextArea aria-label={m.activity.comment} rows={2} maxLength={5000} value={draft} placeholder={m.drawer.commentPlaceholder}
                onChange={(event) => onDraftChange(event.currentTarget.value)} />
            </Field>
            {draft.length > 0 && <div className={styles.commentFooter}>
              {draft.length >= 4500 && <span className={styles.caption}>{draft.length} / 5000</span>}
              <Button type="submit" size="sm" disabled={Boolean(busyAction) || !draft.trim()}>{m.drawer.addComment}</Button>
            </div>}
          </form>}
          {activity.length === 0 && <p className={styles.caption}>{showActions ? m.drawer.noActions : m.drawer.noComments}</p>}
          {activity.length > 0 && <ol>
            {activity.map((item) => {
              const { text, body } = activityContent(item, language, policy?.workflows);
              return <li key={item.id}>
                <div className={styles.activityLine}>
                  <strong>{item.author || m.common.unknown}</strong>
                  {text}
                  <time dateTime={item.at}>{formatDate(item.at)}</time>
                </div>
                {body && <p className={styles.prose}>{body}</p>}
              </li>;
            })}
          </ol>}
        </section>}
        {tab === 'details' && <>
          {description && description !== title && <p className={styles.prose}>{description}</p>}
          <div className={styles.raw}>
            <dl>
              <dt>{m.drawer.facts.started}</dt><dd><time dateTime={problem.startsAt}>{formatDate(problem.startsAt)}</time></dd>
              {problem.endsAt && <><dt>{m.drawer.facts.recovered}</dt><dd><time dateTime={problem.endsAt}>{formatDate(problem.endsAt)}</time></dd></>}
              {duration !== undefined && <><dt>{m.drawer.facts.duration}</dt><dd>{formatDuration(duration)}</dd></>}
              {acknowledged && <>
                <dt>{m.table.ack}</dt><dd>{problem.acknowledgedBy}
                  {problem.acknowledgedAt && <> · <time dateTime={problem.acknowledgedAt}>{formatDate(problem.acknowledgedAt)}</time></>}
                </dd>
              </>}
            </dl>
            {[{ label: m.drawer.labels, data: problem.labels }, { label: m.drawer.annotations, data: problem.annotations }].map(({ label, data }) => {
              if (!Object.keys(data).length) return null;
              return <React.Fragment key={label}>
                <h3>{label}</h3>
                <dl>{Object.entries(data).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) =>
                  <React.Fragment key={key}><dt>{key}</dt><dd>
                    {data === problem.labels && validLabelFilter(key, value) && !editing
                      ? <button className={styles.label} type="button" title={m.filters.byLabel(key, value)}
                          aria-label={m.filters.byLabel(key, value)} onClick={() => onLabelFilter(key, value)}>
                          <span>{value || '""'}</span><Icon name="filter" size="sm" />
                        </button>
                      : value || '""'}
                  </dd></React.Fragment>)}</dl>
              </React.Fragment>;
            })}
            <dl className={styles.caption}>
              <dt>{m.drawer.facts.episode}</dt><dd>{problem.id}</dd>
              <dt>Fingerprint</dt><dd>{problem.fingerprint}</dd>
            </dl>
          </div>
        </>}
      </>}
    </div>
  </Drawer>;
}

const getStyles = (theme: GrafanaTheme2) => ({
  heading: css({
    paddingRight: theme.spacing(4), overflowWrap: 'anywhere',
    h2: { margin: theme.spacing(0, 0, 1), fontSize: theme.typography.h4.fontSize, lineHeight: theme.typography.h4.lineHeight },
  }),
  body: css({
    ...problemControls,
    display: 'flex', flexDirection: 'column', gap: theme.spacing(1.5), minWidth: 0, paddingBottom: theme.spacing(2),
  }),
  row: css({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: theme.spacing(1), overflowWrap: 'anywhere' }),
  silence: css({
    borderBlock: `1px solid ${theme.colors.border.weak}`, paddingBlock: theme.spacing(1.5),
    p: { color: theme.colors.text.secondary },
  }),
  warning: css({ margin: 0, color: theme.colors.warning.text }),
  caption: css({ color: theme.colors.text.secondary }),
  prose: css({ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }),
  history: css({
    ol: { listStyle: 'none', padding: 0, margin: 0 },
    li: { paddingTop: theme.spacing(1.5) },
    'li p': { marginTop: theme.spacing(0.5) },
  }),
  tabs: css({
    overflowX: 'auto',
    scrollbarWidth: 'thin',
    '> div': { minWidth: 'max-content' },
  }),
  commentFooter: css({ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: theme.spacing(1), marginTop: theme.spacing(1) }),
  activityLine: css({
    display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: theme.spacing(0.75), overflowWrap: 'anywhere',
    time: { color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize },
  }),
  label: css({
    display: 'inline-flex', alignItems: 'center', gap: theme.spacing(0.75), maxWidth: '100%', background: 'none',
    color: theme.colors.text.link, border: 0, padding: 0, font: 'inherit', cursor: 'pointer', textAlign: 'left',
    span: { overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }, svg: { flexShrink: 0 },
    '&:hover, &:active': { textDecoration: 'underline' },
    '&:focus-visible': { outline: `2px solid ${theme.colors.primary.border}`, outlineOffset: 2 },
  }),
  raw: css({
    h3: { fontSize: theme.typography.h5.fontSize, margin: theme.spacing(2, 0, 1) },
    dl: { display: 'grid', gridTemplateColumns: 'minmax(5rem, 1fr) minmax(0, 2fr)', gap: theme.spacing(0.5, 1.5), margin: theme.spacing(1, 0), overflowWrap: 'anywhere' },
    dt: { color: theme.colors.text.secondary, fontWeight: 'normal' },
    dd: { margin: 0, whiteSpace: 'pre-wrap' },
    '@media (max-width: 520px)': { dl: { gridTemplateColumns: 'minmax(0, 1fr)', gap: 0 }, dt: { marginTop: theme.spacing(1) } },
  }),
});
