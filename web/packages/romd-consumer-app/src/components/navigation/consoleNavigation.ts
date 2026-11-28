interface ConsoleCardReturn {
  systemKey: string;
  entryKey: string;
}

export function readConsoleCardReturn(value: unknown): ConsoleCardReturn | undefined {
  const card = value as Partial<ConsoleCardReturn> | null;
  if (typeof card?.systemKey === 'string' && typeof card.entryKey === 'string') {
    return {
      systemKey: card.systemKey,
      entryKey: card.entryKey,
    };
  }
}
