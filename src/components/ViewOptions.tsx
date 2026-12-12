import React, { type PropsWithChildren } from 'react';
import { Button, Checkbox, Stack, Toggletip } from '@grafana/ui';
import { useI18n } from '../i18n';
import type { useViewPreferences } from '../lib/preferences';

interface Props {
  preferences: ReturnType<typeof useViewPreferences>;
}

export function ViewOptions({ preferences, children }: PropsWithChildren<Props>) {
  const { messages: { view } } = useI18n();
  return (
    <Toggletip title={view.title} placement="bottom-end" fitContent content={
      <Stack direction="column" gap={1.5}>
        {children}
        <Checkbox label={view.summary} checked={preferences.showSummary}
          onChange={(event) => preferences.setSummary(event.currentTarget.checked)} />
      </Stack>
    }>
      <Button type="button" size="sm" variant="secondary" fill="text" icon="sliders-v-alt">{view.title}</Button>
    </Toggletip>
  );
}
