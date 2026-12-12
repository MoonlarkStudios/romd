import { Modal } from '@mantine/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { ControllerKeyboard } from './ControllerKeyboard';

function setup(search = false) {
  const submitted = vi.fn();
  const dismiss = vi.fn();
  function Form() {
    const [value, setValue] = useState('R');
    const [editing, setEditing] = useState<HTMLInputElement | null>(null);
    return (
      <>
        <Modal
          opened
          onClose={dismiss}
          title="Parent dialog"
        >
          <form
            data-controller-search={search || undefined}
            onSubmit={(event) => {
              event.preventDefault();
              submitted(value);
            }}
          >
            <input
              type={search ? 'search' : 'text'}
              aria-label="Source"
              value={value}
              maxLength={8}
              onChange={(event) => setValue(event.currentTarget.value)}
              onClick={(event) => setEditing(event.currentTarget)}
            />
          </form>
        </Modal>
        {editing && (
          <ControllerKeyboard
            input={editing}
            onClose={() => setEditing(null)}
          />
        )}
      </>
    );
  }
  render(<Form />);
  const input = screen.getByLabelText('Source');
  fireEvent.click(input);
  const keypad = within(
    screen.getByRole('dialog', {
      name: 'Source',
    }),
  );
  const key = (name: string) =>
    keypad.getByRole('button', {
      name,
    });
  return {
    input,
    key,
    submitted,
    dismiss,
    draft: keypad.getByLabelText('Keyboard entry'),
  };
}

describe('ControllerKeyboard', () => {
  it('updates the controlled field before submitting a header search', async () => {
    const { input, key, submitted } = setup(true);
    await waitFor(() => expect(key('a')).toHaveFocus());
    fireEvent.click(key('Clear'));
    for (const letter of [
      'm',
      'a',
      'r',
      'i',
      'o',
      'Space',
      '2',
      'Backspace',
      '3',
    ]) {
      fireEvent.click(key(letter));
    }
    expect(input).toHaveValue('R');
    fireEvent.click(key('Search'));
    expect(submitted).toHaveBeenCalledExactlyOnceWith('mario 3');
    expect(input).toHaveValue('mario 3');
  });

  it('edits a selection and respects the field limit without submitting other forms', () => {
    const { input, key, draft, submitted } = setup();
    fireEvent.click(key('Shift'));
    fireEvent.click(key('O'));
    expect(draft).toHaveValue('RO');
    fireEvent.change(draft, {
      target: {
        value: '12345678',
      },
    });
    fireEvent.click(key('A'));
    expect(draft).toHaveValue('12345678');
    if (!(draft instanceof HTMLInputElement)) throw new Error('Missing draft input');
    draft.setSelectionRange(1, 3);
    fireEvent.click(key('A'));
    fireEvent.click(key('Done'));
    expect(input).toHaveValue('1A45678');
    expect(submitted).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
  });

  it('accepts desktop typing and Enter when switching away from a controller', () => {
    const { input, draft, key, submitted } = setup();
    fireEvent.keyDown(key('a'), {
      key: 'x',
    });
    expect(draft).toHaveFocus();
    expect(draft).toHaveValue('Rx');
    fireEvent.keyDown(draft, {
      key: 'Enter',
    });
    expect(input).toHaveValue('Rx');
    expect(submitted).not.toHaveBeenCalled();
  });

  it('cancels only the keyboard without discarding the surrounding dialog', () => {
    const { input, key, dismiss, submitted } = setup(true);
    fireEvent.click(key('u'));
    fireEvent.keyDown(key('u'), {
      key: 'Escape',
    });
    expect(input).toHaveFocus();
    expect(input).toHaveValue('R');
    expect(screen.queryByLabelText('Keyboard entry')).not.toBeInTheDocument();
    expect(dismiss).not.toHaveBeenCalled();
    expect(submitted).not.toHaveBeenCalled();
  });
});
