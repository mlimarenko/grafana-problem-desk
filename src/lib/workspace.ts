import type { KeyboardEvent } from 'react';
import { fitsFilter, pageCount } from './query';
import type { MinimumRole } from '../model';

export function roleAllows(actor: string | undefined, required: MinimumRole): boolean {
  return actor === 'Admin' || (actor === 'Editor' && required === 'editor');
}

export function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not([aria-disabled="true"])'));
  const index = tabs.findIndex((tab) => tab === event.target);
  if (index < 0) return;
  event.preventDefault();
  const step = event.key === 'ArrowRight' ? 1 : -1;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + step + tabs.length) % tabs.length;
  tabs[next].focus();
  tabs[next].click();
}

export function correctedOffset(offset: number, limit: number, total: number): number {
  return Math.min(offset, (pageCount(total, limit) - 1) * limit);
}

export function clearSubmittedDraft(drafts: Record<string, string>, problemId: string, submittedDraft: string): Record<string, string> {
  if (!Object.hasOwn(drafts, problemId) || drafts[problemId] !== submittedDraft) {
    return drafts;
  }
  const next: Record<string, string> = Object.assign(Object.create(null), drafts);
  delete next[problemId];
  return next;
}

export async function submitCommentDraft(
  problemId: string,
  submittedDraft: string,
  post: (problemId: string, body: string) => Promise<unknown>,
  updateDrafts: (update: (drafts: Record<string, string>) => Record<string, string>) => void
): Promise<void> {
  await post(problemId, submittedDraft.trim());
  updateDrafts((drafts) => clearSubmittedDraft(drafts, problemId, submittedDraft));
}

export function validLabelFilter(key: string, value: string): boolean {
  return (key !== '' || value === '') && fitsFilter(key, 256) && fitsFilter(value, 1024);
}
