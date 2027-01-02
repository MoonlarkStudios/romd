import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { UploadDropZone } from '../../pages/Library/UploadDropZone';
import { DatUploadZone } from '../../pages/Systems/components/DatUploadZone';
import { render } from '../../test/utils/render';

function drag(
  files: File[],
  types = [
    'Files',
  ],
) {
  return {
    dataTransfer: {
      types,
      files,
      items: files.map((file) => ({
        kind: 'file',
        type: file.type,
        getAsFile: () => file,
      })),
    },
  };
}

const dat = () =>
  new File(
    [
      'test',
    ],
    'catalog.DAT',
  );
const rom = () =>
  new File(
    [
      'test',
    ],
    'game.gb',
  );

it('opens the native picker once from the whole DAT target and from its keyboard action', async () => {
  const user = userEvent.setup();
  render(
    <DatUploadZone
      compact
      onDrop={vi.fn()}
    />,
  );
  const input = screen.getByLabelText('file upload');
  expect(input).not.toHaveAttribute('multiple');
  const choose = screen.getByRole('button', {
    name: 'Choose file',
  });
  const picker = vi.spyOn(input, 'click');
  choose.focus();
  await user.keyboard('{Enter}');
  expect(picker).toHaveBeenCalledTimes(1);
  await user.click(screen.getByText('Drop a DAT file here'));
  expect(picker).toHaveBeenCalledTimes(2);
  picker.mockRestore();
});

it('rejects an entire multi-file drop before any single-file action and clears feedback on retry', async () => {
  const onDrop = vi.fn();
  render(<DatUploadZone onDrop={onDrop} />);
  const zone = screen.getByRole('group', {
    name: 'Upload a DAT file',
  });
  fireEvent.drop(
    zone,
    drag([
      dat(),
      dat(),
    ]),
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose one file at a time.');
  expect(onDrop).not.toHaveBeenCalled();
  fireEvent.drop(
    zone,
    drag([
      rom(),
    ]),
  );
  await screen.findByText('Choose a Logiqx .dat or .xml catalog.');
  expect(onDrop).not.toHaveBeenCalled();
  const xml = new File(
    [
      'game',
    ],
    'catalog',
    {
      type: 'text/xml',
    },
  );
  fireEvent.drop(
    zone,
    drag([
      xml,
    ]),
  );
  await waitFor(() =>
    expect(onDrop).toHaveBeenCalledWith([
      xml,
    ]),
  );
  expect(screen.queryByRole('alert')).toBeNull();
});

it('ignores internal drags even alongside a file and resets the highlight on leave', async () => {
  const onDrop = vi.fn();
  render(<DatUploadZone onDrop={onDrop} />);
  const zone = screen.getByTestId('dat-upload-zone');
  const local = drag(
    [
      dat(),
    ],
    [
      'application/x-romd-bundle',
      'Files',
    ],
  );
  fireEvent.dragEnter(zone, local);
  fireEvent.dragOver(zone, local);
  expect(zone).not.toHaveAttribute('data-over');
  fireEvent.drop(zone, local);
  const file = dat();
  const external = drag([
    file,
  ]);
  fireEvent.dragEnter(zone, external);
  fireEvent.dragOver(zone, external);
  expect(await screen.findByText('Release to check the file')).toBeVisible();
  expect(onDrop).not.toHaveBeenCalled();
  fireEvent.dragLeave(zone, external);
  expect(zone).not.toHaveAttribute('data-over');
  fireEvent.drop(zone, external);
  await waitFor(() =>
    expect(onDrop).toHaveBeenCalledWith([
      file,
    ]),
  );
  expect(onDrop).toHaveBeenCalledTimes(1);
});

it.each([
  {
    loading: true,
  },
  {
    disabled: true,
  },
])('locks picker and drop handling while %o', (state) => {
  const onDrop = vi.fn();
  render(
    <DatUploadZone
      {...state}
      onDrop={onDrop}
    />,
  );
  expect(
    screen.getByRole('button', {
      name: 'Choose file',
    }),
  ).toBeDisabled();
  expect(screen.getByLabelText('file upload')).toBeDisabled();
  expect(
    fireEvent.drop(
      screen.getByTestId('dat-upload-zone'),
      drag([
        dat(),
      ]),
    ),
  ).toBe(false);
  expect(onDrop).not.toHaveBeenCalled();
});

it('rejects catalogs in ROM mode and accepts the next ROM', async () => {
  const onDrop = vi.fn();
  const user = userEvent.setup();
  render(
    <UploadDropZone
      mode="rom"
      onDrop={onDrop}
    />,
  );
  const input = screen.getByLabelText('file upload');
  await user.upload(input, dat());
  expect(await screen.findByRole('alert')).toHaveTextContent('Catalog Definitions');
  expect(onDrop).not.toHaveBeenCalled();
  const game = rom();
  await user.upload(input, game);
  await waitFor(() =>
    expect(onDrop).toHaveBeenCalledWith([
      game,
    ]),
  );
});
