import { Modal } from '@mantine/core';
import { IconArrowBigUp, IconBackspace } from '@tabler/icons-react';
import { type KeyboardEvent, useCallback, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import classes from './ControllerKeyboard.module.css';

interface ControllerKeyboardProps {
  input: HTMLInputElement;
  onClose: () => void;
}

// A nested Mantine dialog otherwise closes together with the keyboard on Escape.
const keyProps = {
  type: 'button',
  'data-mantine-stop-propagation': 'true',
} as const;

export function ControllerKeyboard({ input, onClose }: ControllerKeyboardProps) {
  const [shift, setShift] = useState(false);
  const draft = useRef<HTMLInputElement>(null);
  const attachDraft = useCallback((field: HTMLInputElement | null) => {
    draft.current = field;
    field?.setSelectionRange(field.value.length, field.value.length);
  }, []);
  const search = input.type === 'search';
  const title =
    input.labels?.[0]?.textContent ||
    input.placeholder ||
    input.getAttribute('aria-label') ||
    'Keyboard';
  const close = () => {
    onClose();
    input.focus({
      preventScroll: true,
    });
  };
  const done = () => {
    const field = draft.current;
    if (field && input.isConnected && !input.disabled && !input.readOnly) {
      if (input.value !== field.value) {
        // Edit through the native field so React observes the input event. The
        // header form's submit handler must see the committed query immediately.
        input.setRangeText(field.value, 0, input.value.length, 'end');
        flushSync(() =>
          input.dispatchEvent(
            new Event('input', {
              bubbles: true,
            }),
          ),
        );
      }
      if (input.form?.hasAttribute('data-controller-search')) input.form.requestSubmit();
    }
    close();
  };
  const edit = (text: string) => {
    const field = draft.current;
    if (!field) return;
    let start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    if (!text && start === end) {
      // Erase the whole character when the preceding code point spans two UTF-16 units.
      start -= Array.from(field.value.slice(0, start)).at(-1)?.length ?? 0;
    }
    if (field.maxLength >= 0 && field.value.length - (end - start) + text.length > field.maxLength)
      return;
    field.setRangeText(text, start, end, 'end');
    field.scrollLeft = field.scrollWidth;
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.target === draft.current) {
      if (event.key === 'Enter') {
        event.preventDefault();
        done();
      }
    } else if (event.key === 'Backspace' || (event.key.length === 1 && event.key !== ' ')) {
      event.preventDefault();
      draft.current?.focus();
      edit(event.key === 'Backspace' ? '' : event.key);
    }
  };

  const letters = (keys: string) =>
    Array.from(keys, (letter) => (
      <button
        {...keyProps}
        key={letter}
        data-autofocus={letter === 'a' || undefined}
        onClick={() => edit(shift ? letter.toUpperCase() : letter)}
      >
        {shift ? letter.toUpperCase() : letter}
      </button>
    ));

  return (
    <Modal
      opened
      centered
      size="42rem"
      xOffset="var(--mantine-spacing-xs)"
      yOffset="var(--mantine-spacing-xs)"
      radius="lg"
      title={<span className="romd-card-title">{title}</span>}
      withCloseButton={false}
      closeOnEscape={false}
      onClose={close}
      onKeyDown={keydown}
    >
      <div
        className={classes.keyboard}
        data-controller-keyboard
      >
        <input
          ref={attachDraft}
          className={classes.draft}
          data-mantine-stop-propagation="true"
          aria-label="Keyboard entry"
          autoComplete="off"
          maxLength={input.maxLength >= 0 ? input.maxLength : undefined}
          defaultValue={input.value}
        />
        <button
          {...keyProps}
          className={classes.clear}
          onClick={() => {
            if (draft.current) draft.current.value = '';
          }}
        >
          Clear
        </button>
        {letters(shift ? '!@#$%&*()?' : '1234567890')}
        {letters(shift ? 'qwertyuiopasdfghjkl:' : "qwertyuiopasdfghjkl'")}
        <button
          {...keyProps}
          aria-label="Shift"
          aria-pressed={shift}
          onClick={() => setShift(!shift)}
        >
          <IconArrowBigUp aria-hidden />
        </button>
        {letters(shift ? 'zxcvbnm.' : 'zxcvbnm-')}
        <button
          {...keyProps}
          aria-label="Backspace"
          data-controller-action="erase"
          onClick={() => edit('')}
        >
          <IconBackspace aria-hidden />
        </button>
        <button
          {...keyProps}
          className={classes.cancel}
          data-controller-action="cancel"
          onClick={close}
        >
          Cancel
        </button>
        <button
          {...keyProps}
          className={classes.space}
          onClick={() => edit(' ')}
        >
          Space
        </button>
        <button
          {...keyProps}
          className={classes.done}
          data-controller-action="done"
          onClick={done}
        >
          {search ? 'Search' : 'Done'}
        </button>
      </div>
    </Modal>
  );
}
