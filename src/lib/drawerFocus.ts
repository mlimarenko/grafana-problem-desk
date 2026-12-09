export function resolveDrawerReturnTarget(
  opener: HTMLElement | null,
  problemId: string | undefined,
  root: ParentNode | null,
): HTMLElement | null {
  if (opener?.isConnected) {
    return opener;
  }
  if (!problemId || !root) {
    return null;
  }
  const triggers = root.querySelectorAll<HTMLElement>('[data-problem-trigger]');
  for (const el of Array.from(triggers)) {
    if (el.getAttribute('data-problem-trigger') === problemId) {
      return el;
    }
  }
  return null;
}
