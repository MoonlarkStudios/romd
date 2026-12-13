import type { Rom } from '@romd/admin-api-client';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { RomRow } from './RomRow';

const rom: Rom = {
  id: 'file',
  originalFilename: 'mystery.bin',
  size: '1024',
  sha1: 'a'.repeat(40),
  status: 'unidentified',
};

afterEach(() => vi.restoreAllMocks());

it('makes the filename a keyboard link and gives truthful copy feedback in the row', async () => {
  const user = userEvent.setup();
  const write = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockRejectedValueOnce(new Error('Denied'));
  render(
    <RomRow
      rom={rom}
      to="/roms/file?tab=attention"
    />,
  );
  await user.tab();
  const file = screen.getByRole('link', {
    name: rom.originalFilename,
  });
  expect(file).toHaveFocus();
  expect(file).toHaveAttribute('href', '/roms/file?tab=attention');
  expect(screen.queryByText('Lookup Hash')).not.toBeInTheDocument();
  const copy = screen.getByRole('button', {
    name: 'Copy SHA1 for mystery.bin',
  });
  await user.click(copy);
  expect(screen.getByRole('status')).toHaveTextContent('Copy failed');
  await user.click(copy);
  expect(screen.getByRole('status')).toHaveTextContent('Copied');
  expect(write).toHaveBeenLastCalledWith(rom.sha1);
});
