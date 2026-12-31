// The Admin API still uses Smart for collections that update automatically.
export function collectionBehaviorLabel(behavior: string | null | undefined) {
  return behavior === 'Smart' ? 'Dynamic' : 'Curated';
}
