/** EmulatorJS identifies a direction by its own action ID. The sign on a
 * binding selects the half of the physical axis that drives that action.
 * Keep analog travel on the main stick. C buttons and D-pads are switches. */
export function axisStrength(id: number, direction: 1 | -1, value: number) {
  const travel = value * direction;
  if (!Number.isFinite(travel) || travel < 0.01) return 0;
  return id >= 16 && id <= 19 ? Math.min(travel, 1) : Number(travel > 0.5);
}
