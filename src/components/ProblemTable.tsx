import React from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Icon, useStyles2 } from '@grafana/ui';
import {
  elapsedMs,
  isAcknowledged,
  problemTitle,
  levelDisplay,
  problemColumns,
  targetMetadata,
  targetName,
  type Problem,
  type PolicyColumn,
} from '../model';
import { useI18n } from '../i18n';
import { tableDate } from '../i18n/format';
import { fitsFilter, sortByColumn } from '../lib/query';
import { columnLabels, ProblemColumnFilter, type ColumnFilterProps } from './ProblemColumnFilter';
import { ProblemStatus, SeverityBadge } from './ProblemIndicators';

interface Props extends ColumnFilterProps {
  problems: Problem[];
  selectedId: string;
  now: number;
  severityKey: string;
  columns: readonly PolicyColumn[];
  onOpen: (problem: Problem) => void;
}

type Column = PolicyColumn | 'host';
const columnWidths: Record<Column, string> = {
  level: '13rem', host: '14%', name: 'auto', status: '10rem', started: '10rem', duration: '10rem', owner: '11rem', ack: '11.5rem',
};

export function ProblemTable({ problems, selectedId, now, severityKey, columns, onOpen, ...filters }: Props) {
  const styles = useStyles2(getStyles);
  const { messages: m, language, timeZone, formatDate, formatDuration, formatRelative } = useI18n();
  const { levels, onSort, query } = filters;
  const labels = { ...columnLabels(m), host: m.filters.host };
  const showName = columns.includes('name');
  const showStatus = columns.includes('status') && (query.view !== 'problems' || !showName);
  const visibleColumns = problemColumns.filter((column) => columns.includes(column) && (column !== 'status' || showStatus))
    .flatMap<Column>((column) => column === 'name' ? ['host', 'name'] : [column]);

  return (
    <div className={styles.wrap}>
      <table className={styles.table}>
        <caption className={styles.srOnly}>{m.table.caption}</caption>
        <colgroup>
          {visibleColumns.map((column) => <col key={column} style={{ width: columnWidths[column] }} />)}
        </colgroup>
        <thead>
          <tr>
            {visibleColumns.map((column) => {
              const sort = column === 'host' ? 'host' : sortByColumn[column];
              const sorted = query.sort === sort || (column === 'status' && query.sort === 'recovered');
              return (
                <th key={column} scope="col" data-column={column}
                  aria-sort={sorted ? (query.order === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <div className={styles.head}>
                    <button type="button" className={styles.sort} title={labels[column]} onClick={() => onSort(sort)}>
                      <span>{labels[column]}</span>
                      {sorted && <Icon name={query.order === 'asc' ? 'arrow-up' : 'arrow-down'} size="sm" />}
                    </button>
                    {column !== 'host' && <ProblemColumnFilter column={column} {...filters} />}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {problems.map((problem) => {
            const title = problemTitle(problem) || m.table.untitled;
            const target = targetName(problem);
            const metadata = targetMetadata(problem);
            const severity = levelDisplay(problem, levels, severityKey, language);
            const acknowledged = isAcknowledged(problem);
            const duration = elapsedMs(problem, now);
            const selected = problem.id === selectedId;
            return (
              <tr
                key={problem.id}
                className={styles.row}
                aria-selected={selected}
                onClick={() => onOpen(problem)}
                tabIndex={columns.includes('name') ? undefined : 0}
                aria-label={columns.includes('name') ? undefined : m.table.open(title)}
                onKeyDown={(event) => {
                  if (!columns.includes('name') && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    onOpen(problem);
                  }
                }}
                data-problem-trigger={columns.includes('name') ? undefined : problem.id}
                data-testid="problem-row"
              >
                {columns.includes('level') && <td className={styles.level}>
                  <SeverityBadge {...severity} />
                </td>}
                {showName && <td className={styles.host}>
                  {target && fitsFilter(target, 256) ? <button type="button" className={styles.hostButton}
                    title={[target, ...metadata].join(' · ')}
                    aria-label={m.filters.byLabel(m.filters.host, target)}
                    onClick={(event) => {
                      event.stopPropagation();
                      filters.onFilter({ host: target, hostExact: true });
                    }}>{target}</button> : <span className={styles.muted}>{target || m.table.noTarget}</span>}
                </td>}
                {showName && <td className={styles.name}>
                  <button
                    type="button"
                    className={styles.titleButton}
                    data-problem-trigger={problem.id}
                    aria-label={m.table.open(title)}
                    aria-expanded={selected}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpen(problem);
                    }}
                  >
                    {title}
                  </button>
                </td>}
                {showStatus && <td className={styles.status}>
                  <ProblemStatus status={problem.status} />
                  {problem.status === 'recovered' && problem.endsAt && (
                    <time className={styles.secondary} dateTime={problem.endsAt} title={formatDate(problem.endsAt)}>
                      {formatRelative(problem.endsAt, now)}
                    </time>
                  )}
                </td>}
                {columns.includes('started') && <td data-label={m.table.started}>
                  <time dateTime={problem.startsAt} title={formatDate(problem.startsAt)}>
                    {tableDate(problem.startsAt, timeZone)}
                  </time>
                </td>}
                {columns.includes('duration') && <td data-label={m.table.duration}>{duration === undefined ? m.common.unknown : formatDuration(duration)}</td>}
                {columns.includes('owner') && <td data-label={m.table.owner}>
                  <span className={problem.assignee ? undefined : styles.muted}>
                    {problem.assignee || m.filters.unassigned}
                  </span>
                </td>}
                {columns.includes('ack') && <td data-label={m.table.ack}>
                  {acknowledged ? (
                    <span className={styles.ackBadge} title={m.ack.acknowledgedBy(problem.acknowledgedBy)}>
                      <Icon name="check" size="sm" />
                      <span>{problem.acknowledgedBy}</span>
                    </span>
                  ) : (
                    <span className={styles.muted} title={m.ack.notAcknowledged}>{m.policy.no}</span>
                  )}
                </td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css`
    min-width: 0;
  `,
  table: css`
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
    font-size: 0.9375rem;
    font-variant-numeric: tabular-nums;
    background: ${theme.colors.background.canvas};
    th,
    td {
      padding: ${theme.spacing(0.75, 1)};
      border-bottom: 1px solid ${theme.colors.border.weak};
      text-align: left;
      vertical-align: middle;
    }
    td {
      overflow-wrap: anywhere;
    }
    th {
      position: sticky;
      top: 0;
      z-index: 1;
      padding-inline: ${theme.spacing(0.75)};
      background: ${theme.colors.background.secondary};
      border-block: 1px solid ${theme.colors.border.weak};
      color: ${theme.colors.text.secondary};
      font-size: 0.93em;
      font-weight: ${theme.typography.fontWeightMedium};
      white-space: nowrap;
    }
    @container (max-width: 80rem) {
      &, tbody { display: block; }
      thead, colgroup { display: none; }
      tbody tr {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: ${theme.spacing(0.5, 1.5)};
        padding: ${theme.spacing(1)};
        border-bottom: 1px solid ${theme.colors.border.weak};
      }
      td { order: 4; min-width: 0; max-width: 100%; padding: 0; border: 0; }
      td[data-label] { flex: 1 1 calc(25% - ${theme.spacing(1.5)}); font-size: ${theme.typography.bodySmall.fontSize}; }
      td[data-label]::before { content: attr(data-label) ': '; color: ${theme.colors.text.secondary}; }
    }
    @container (max-width: 55rem) {
      td[data-label] { flex-basis: calc(50% - ${theme.spacing(0.75)}); }
      td[data-label]::before { display: block; content: attr(data-label); }
    }
    tbody tr:last-child td {
      border-bottom: 0;
    }
  `,
  head: css`
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: ${theme.spacing(3)};
    gap: ${theme.spacing(0.5)};
  `,
  sort: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    min-width: 0;
    min-height: ${theme.spacing(3)};
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    > span:first-child { overflow: hidden; text-overflow: ellipsis; }
    > svg { flex-shrink: 0; }
    &:hover { color: ${theme.colors.text.primary}; }
    &:focus-visible {
      outline: 2px solid ${theme.colors.primary.border};
      outline-offset: 1px;
    }
  `,
  row: css`
    cursor: pointer;
    &:hover { background: ${theme.colors.action.hover}; }
    &[aria-selected='true'], &:active { background: ${theme.colors.action.selected}; }
    &:focus-visible { outline: 2px solid ${theme.colors.primary.border}; outline-offset: -2px; }
  `,
  level: css`
    > span > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    @container (max-width: 80rem) { order: 1; flex: 0 0 auto; }
  `,
  status: css`
    @container (max-width: 80rem) { order: 1; flex: 0 0 auto; }
  `,
  host: css`
    @container (max-width: 80rem) { order: 3; flex: 1 1 10rem; }
  `,
  name: css`
    @container (max-width: 80rem) { order: 2; flex: 1 1 100%; }
  `,
  hostButton: css`
    color: ${theme.colors.text.link};
    padding: 0;
    border: 0;
    background: transparent;
    font: inherit;
    text-align: left;
    overflow-wrap: anywhere;
    cursor: pointer;
    &:hover { text-decoration: underline; }
    &:focus-visible { outline: 2px solid ${theme.colors.primary.border}; outline-offset: 2px; }
  `,
  titleButton: css`
    display: block;
    width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: ${theme.colors.text.primary};
    font: inherit;
    font-weight: ${theme.typography.fontWeightMedium};
    text-align: left;
    overflow-wrap: anywhere;
    cursor: pointer;
    &:hover {
      color: ${theme.colors.text.link};
      text-decoration: underline;
    }
    &:focus-visible {
      outline: 2px solid ${theme.colors.primary.border};
      outline-offset: 2px;
    }
  `,
  secondary: css`
    display: block;
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin-top: 2px;
  `,
  ackBadge: css`
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: ${theme.spacing(0.5)};
    color: ${theme.colors.success.text};
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
  `,
  srOnly: css`
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  `,
});
