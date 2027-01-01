import { fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { MoveToPosition, ReorderHandle, useReorder } from './index';

function setup() {
  const onMove = vi.fn();
  const open = vi.fn();
  function Rows({ scope = 'sample', disabled = false }) {
    const ids = [
      'One',
      'Two',
      'Three',
    ];
    const order = useReorder({
      ids,
      scope,
      disabled,
      onMove,
    });
    return (
      <>
        <div
          data-order-footer=""
          data-testid="footer"
        />
        <ol ref={order.listRef}>
          {ids.map((name, i) => (
            <li
              key={name}
              {...order.row(i)}
            >
              <ReorderHandle
                order={order}
                name={name}
                index={i}
                position={i + 1}
                disabled={disabled}
                onClick={open}
              />
            </li>
          ))}
        </ol>
      </>
    );
  }
  const { rerender } = render(<Rows />);
  const [one, two, three] = screen.getAllByRole('button');
  const rows = screen.getAllByRole('listitem');
  vi.spyOn(screen.getByRole('list'), 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 320, 180),
  );
  rows.forEach((row, i) => {
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, i * 60, 320, 60));
  });
  function drag() {
    fireEvent.pointerDown(one, point(20));
    fireEvent.pointerMove(one, point(160));
  }
  return {
    one,
    two,
    three,
    rows,
    onMove,
    open,
    drag,
    changeScope: () => rerender(<Rows scope="other" />),
    lock: () => rerender(<Rows disabled />),
  };
}
function point(clientY: number, clientX = 20) {
  return {
    pointerId: 2,
    button: 0,
    clientX,
    clientY,
  };
}
it('uses the final release point, ignores other fingers and suppresses the click after a drag', () => {
  const { drag, one, rows, onMove, open } = setup();
  drag();
  expect(rows[2]).toHaveAttribute('data-drop', 'after');
  fireEvent.click(one, {
    detail: 0,
  });
  expect(open).not.toHaveBeenCalled();
  fireEvent.pointerUp(one, {
    ...point(130),
    pointerId: 3,
  });
  expect(onMove).not.toHaveBeenCalled();
  fireEvent.pointerUp(one, point(110));
  expect(onMove).toHaveBeenCalledExactlyOnceWith(0, 1);
  fireEvent.click(one, {
    detail: 1,
  });
  expect(open).not.toHaveBeenCalled();
  fireEvent.pointerDown(one, point(20));
  fireEvent.pointerMove(one, point(23));
  fireEvent.pointerUp(one, point(23));
  fireEvent.click(one, {
    detail: 1,
  });
  expect(open).toHaveBeenCalledTimes(1);
});

it('rejects drops outside, over a fixed footer, or back at the origin', () => {
  const { drag, one, onMove } = setup();
  drag();
  fireEvent.pointerUp(one, point(160, 330));
  drag();
  fireEvent.pointerUp(one, point(40));
  vi.spyOn(screen.getByTestId('footer'), 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 140, 320, 40),
  );
  drag();
  fireEvent.pointerUp(one, point(160));
  expect(onMove).not.toHaveBeenCalled();
});
it.each([
  'escape',
  'blur',
  'capture',
  'workspace',
  'lock',
])('discards the insertion line and pending click on %s', (why) => {
  const { drag, one, rows, onMove, open, changeScope, lock } = setup();
  drag();
  if (why === 'escape')
    fireEvent.keyDown(window, {
      key: 'Escape',
    });
  if (why === 'blur') fireEvent.blur(window);
  if (why === 'capture') fireEvent.lostPointerCapture(one, point(160));
  if (why === 'workspace') changeScope();
  if (why === 'lock') lock();
  expect(rows[2]).not.toHaveAttribute('data-drop');
  fireEvent.pointerUp(one, point(160));
  fireEvent.click(one, {
    detail: 1,
  });
  expect(onMove).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});
it('uses bounded keyboard movement, leaving modified shortcuts and read-only rows alone', () => {
  const { one, two, three, onMove, lock } = setup();
  fireEvent.keyDown(one, {
    key: 'ArrowUp',
  });
  fireEvent.keyDown(two, {
    key: 'ArrowUp',
    ctrlKey: true,
  });
  fireEvent.keyDown(two, {
    key: 'ArrowDown',
  });
  fireEvent.keyDown(three, {
    key: 'Home',
  });
  fireEvent.keyDown(one, {
    key: 'End',
  });
  fireEvent.keyDown(three, {
    key: 'ArrowUp',
  });
  lock();
  fireEvent.keyDown(one, {
    key: 'End',
  });
  expect(onMove.mock.calls).toEqual([
    [
      1,
      2,
    ],
    [
      2,
      0,
    ],
    [
      0,
      2,
    ],
    [
      2,
      1,
    ],
  ]);
});
it('validates exact positions and keeps the chosen position open after a rejected save', async () => {
  const onMove = vi.fn().mockRejectedValueOnce(new Error('Order changed'));
  const onClose = vi.fn();
  render(
    <MoveToPosition
      name="One"
      noun="game"
      position={1}
      total={70}
      onMove={onMove}
      onClose={onClose}
    />,
  );
  const go = screen.getByRole('button', {
    name: 'Move game',
  });
  expect(go).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Move to position'), {
    target: {
      value: '71',
    },
  });
  expect(go).toBeDisabled();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Last',
    }),
  );
  fireEvent.click(go);
  expect(await screen.findByText('Order changed')).toBeVisible();
  expect(onMove).toHaveBeenCalledExactlyOnceWith(70);
  expect(onClose).not.toHaveBeenCalled();
});
