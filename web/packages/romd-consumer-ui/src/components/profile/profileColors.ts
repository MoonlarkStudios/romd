// Published accent colors are six-digit RGB. Keep custom catalog colors
// usable without coupling the palette to the built-in option IDs.
export function mix(from: string, to: string, amount: number) {
  let color = '#';
  for (const start of [
    1,
    3,
    5,
  ]) {
    const a = Number.parseInt(from.slice(start, start + 2), 16);
    const b = Number.parseInt(to.slice(start, start + 2), 16);
    color += Math.round(a + (b - a) * amount)
      .toString(16)
      .padStart(2, '0');
  }
  return color;
}
