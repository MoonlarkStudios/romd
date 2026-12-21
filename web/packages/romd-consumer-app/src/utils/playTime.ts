import type { ConsumerTitleCard, PlaySession } from '@romd/consumer-api-client';
import type { ConsumerTitleDetail } from '../types/consumerTitle';

export function historyCard(game: ConsumerTitleDetail | undefined): ConsumerTitleCard | null {
  if (!game) return null;
  const { releases, media: _, ...card } = game;
  return {
    ...card,
    releaseCount: releases.length,
  };
}

// Group after flattening pages so a session loaded at a cursor boundary joins
// the existing disclosure. Keep the API's newest-first order within each day.
export function historyDays(sessions: PlaySession[], now = new Date()) {
  const days = new Map<string, Map<string, PlaySession[]>>();
  for (const session of sessions) {
    const date = playDay(session.startedAt, now);
    const titles = days.get(date) ?? new Map<string, PlaySession[]>();
    const entries = titles.get(session.titleId) ?? [];
    entries.push(session);
    titles.set(session.titleId, entries);
    days.set(date, titles);
  }
  return days;
}

export function recordedTime(entries: PlaySession[]) {
  const recorded = entries.filter((s) => s.activeDurationSeconds != null);
  if (!recorded.length)
    return entries.every((s) => !s.endedAt) ? 'End not recorded' : 'Not recorded';
  const total = recorded.reduce((sum, s) => sum + (s.activeDurationSeconds ?? 0), 0);
  return recorded.length === entries.length
    ? formatDuration(total)
    : `${formatDuration(total)} recorded`;
}

const dayFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
export const clockFormat = new Intl.DateTimeFormat(undefined, {
  timeStyle: 'short',
});

export function playDay(time: string, now = new Date()) {
  const date = new Date(time);
  if (date.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? 'Yesterday' : dayFormat.format(date);
}

export function playDevice(id: string) {
  return id === 'romd.web' ? 'Browser' : id === 'romd.console' ? 'ROMD Console' : 'Other device';
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null) return 'Not recorded';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
