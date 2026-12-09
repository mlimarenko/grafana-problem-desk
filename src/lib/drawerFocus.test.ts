import { describe, expect, it } from 'vitest';
import { resolveDrawerReturnTarget } from './drawerFocus';

function makeElement(connected: boolean, problemId?: string): HTMLElement {
  return {
    isConnected: connected,
    getAttribute: (name: string) => (name === 'data-problem-trigger' ? (problemId ?? null) : null),
  } as unknown as HTMLElement;
}

describe('resolveDrawerReturnTarget', () => {
  it('returns the original opener when it is still connected', () => {
    const opener = makeElement(true, 'ep-1');
    const fallback = makeElement(true, 'ep-1');
    const root = { querySelectorAll: () => [fallback] } as unknown as ParentNode;
    expect(resolveDrawerReturnTarget(opener, 'ep-1', root)).toBe(opener);
  });

  it('falls back to matching data-problem-trigger after table refresh detaches the opener', () => {
    const detached = makeElement(false, 'ep-2');
    const other = makeElement(true, 'ep-1');
    const refreshed = makeElement(true, 'ep-2');
    const root = { querySelectorAll: () => [other, refreshed] } as unknown as ParentNode;
    expect(resolveDrawerReturnTarget(detached, 'ep-2', root)).toBe(refreshed);
  });

  it('returns null when neither opener nor refreshed trigger exists', () => {
    const detached = makeElement(false, 'ep-3');
    const other = makeElement(true, 'ep-1');
    const root = { querySelectorAll: () => [other] } as unknown as ParentNode;
    expect(resolveDrawerReturnTarget(detached, 'ep-3', root)).toBeNull();
  });
});
