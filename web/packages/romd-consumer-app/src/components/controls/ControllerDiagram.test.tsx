import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { accountBindings, controlSystems } from '../../controls/account';
import { editorBindings } from '../../controls/editor';
import { ControllerDiagram } from './ControllerDiagram';

const assets = import.meta.glob<string>(
  '../../../../../../reference-data/controls/diagrams/*.svg',
  {
    eager: true,
    query: '?raw',
    import: 'default',
  },
);

it.each(controlSystems)('matches every $name button to exactly one shape in the drawing', ({
  key,
  name,
}) => {
  const settings = accountBindings(key, {
    layout: null,
    override: false,
    importLegacy: false,
  });
  const { system, targets } = editorBindings(key, settings);
  const { getByRole } = render(
    <ControllerDiagram
      system={system}
      label={name}
      editing={false}
    />,
  );
  const url = getByRole('img').querySelector('image')?.getAttribute('href');
  expect(url).toContain(`/${key}.svg`);
  const asset = Object.entries(assets).find(([path]) => path.endsWith(`/${key}.svg`));
  if (!asset) throw new Error(`Missing diagram for ${key}`);
  const svg = new DOMParser().parseFromString(asset[1], 'image/svg+xml');
  expect(svg.documentElement.getAttribute('viewBox')).toBe('0 0 400 220');
  const hardware = settings.players[0].rows.filter(
    (row) => row.id < 24 && !(key === 'nes' && (row.id === 10 || row.id === 11)),
  );
  expect([
    ...targets.keys(),
  ]).toEqual(hardware.map((row) => row.id));
  for (const target of targets.values()) {
    const shapes = svg.querySelectorAll(`[id="${target}"]`);
    expect(shapes, target).toHaveLength(1);
    expect(shapes[0].matches('circle, rect, path')).toBe(true);
  }
});

it('leaves unfamiliar hardware to the numeric editor', () => {
  const { container } = render(
    <ControllerDiagram
      system="unknown"
      label="New console"
      editing={false}
    />,
  );
  expect(container).toBeEmptyDOMElement();
});
