import type { PadBinding } from '@romd/player-protocol';
import { FaceButtonGlyph } from '../player/PadGlyphs';

const faces = [
  'bottom',
  'right',
  'left',
  'top',
] as const;
const buttons = [
  'Bottom',
  'Right',
  'Left',
  'Top',
  'L1',
  'R1',
  'L2',
  'R2',
  'Select',
  'Start',
  'L3',
  'R3',
  'D-pad ↑',
  'D-pad ↓',
  'D-pad ←',
  'D-pad →',
  'Home',
];

export function PadLabel({ input, standard }: { input: PadBinding | null; standard: boolean }) {
  if (!input) return '—';
  const { index } = input;
  if (input.kind === 'axis') {
    if (index > 3 || !standard) return `Axis ${index + 1} ${input.direction > 0 ? '+' : '−'}`;
    const arrow = index % 2 ? (input.direction > 0 ? '↓' : '↑') : input.direction > 0 ? '→' : '←';
    return `${index < 2 ? 'L' : 'R'} stick ${arrow}`;
  }
  if (!standard || !buttons[index]) return `Button ${index + 1}`;
  return (
    <>
      {faces[index] && <FaceButtonGlyph lit={faces[index]} />} {buttons[index]}
    </>
  );
}
