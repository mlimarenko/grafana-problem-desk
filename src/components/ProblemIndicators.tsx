import React from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Icon, useStyles2 } from '@grafana/ui';
import { useI18n } from '../i18n';
import { levelColor, type LevelTone, type Problem } from '../model';

export function SeverityBadge({ label, tone }: { label: string; tone: LevelTone }) {
  const styles = useStyles2(getStyles);
  const icon = tone === 'red' ? 'exclamation-triangle' : tone === 'orange' || tone === 'yellow' ? 'exclamation-circle' : tone === 'blue' ? 'info-circle' : 'circle';
  return <span className={styles.level(tone)} title={label}><Icon name={icon} size="lg" /><span>{label}</span></span>;
}

export function ProblemStatus({ status }: { status: Problem['status'] }) {
  const styles = useStyles2(getStyles);
  const { messages: m } = useI18n();
  return <span className={styles.status(status)}>{status === 'active' ? m.status.active : m.status.recovered}</span>;
}

const getStyles = (theme: GrafanaTheme2) => ({
  level: (tone: LevelTone) => css`
    display: inline-flex;
    max-width: 100%;
    align-items: center;
    gap: ${theme.spacing(0.75)};
    color: ${theme.colors.text.primary};
    font-weight: ${theme.typography.fontWeightMedium};
    vertical-align: middle;
    svg { color: ${levelColor(theme, tone)}; flex-shrink: 0; }
    span { overflow-wrap: anywhere; }
  `,
  status: (status: Problem['status']) => css`
    display: inline-flex;
    max-width: 100%;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    color: ${theme.colors.text.primary};
    font-weight: ${theme.typography.fontWeightMedium};
    overflow-wrap: anywhere;
    &::before {
      content: '';
      width: 7px;
      height: 7px;
      flex-shrink: 0;
      border-radius: 50%;
      background: ${status === 'active' ? theme.colors.error.main : theme.colors.success.main};
    }
  `,
});
