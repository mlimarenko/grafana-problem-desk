import { useState } from 'react';
import { pluginId } from '../model';

export function readPreference(key: string): string | undefined {
  try {
    return window.localStorage.getItem(`${pluginId}.${key}`) ?? undefined;
  } catch {
    return undefined;
  }
}

export function writePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(`${pluginId}.${key}`, value);
  } catch {
    // The selection still applies to the current page.
  }
}

export function useViewPreferences() {
  const [showSummary, setShowSummary] = useState(() => readPreference('viewSections')?.split(',').includes('summary') ?? false);
  return {
    showSummary,
    setSummary(enabled: boolean) {
      setShowSummary(enabled);
      writePreference('viewSections', enabled ? 'summary' : '');
    },
  };
}
