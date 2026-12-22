import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PlayerMenu } from './PlayerMenu';

describe('PlayerMenu', () => {
  // The app renders under StrictMode, which mounts every effect twice.
  it.each([
    false,
    true,
  ])('resumes under StrictMode with stateOnly=%s', async (stateOnly) => {
    const onResume = vi.fn();
    render(
      <StrictMode>
        <PlayerMenu
          stateOnly={stateOnly}
          title="Game"
          detail=""
          initialItem="resume"
          fullscreen={{
            supported: false,
            active: false,
            toggle: () => Promise.resolve(false),
          }}
          sound={null}
          onSoundChange={() => undefined}
          saves={{
            states: [
              {
                slot: 'quick',
                savedAt: 1,
              },
            ],
            gameSave: {
              exists: false,
              backupSavedAt: null,
            },
          }}
          onSavesRequest={() =>
            Promise.resolve({
              ok: true,
            })
          }
          onResume={onResume}
          onControls={() => undefined}
          onQuit={() => undefined}
        />
      </StrictMode>,
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Saves',
      }),
    );
    expect(
      Boolean(
        screen.queryByRole('button', {
          name: 'Insert save file',
        }),
      ),
    ).toBe(!stateOnly);
    expect(Boolean(screen.queryByText(/does not store memory cards/))).toBe(stateOnly);
    fireEvent.click(
      screen.getByRole('button', {
        name: /^Quick save/,
      }),
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Load',
        }),
      );
    });
    expect(onResume).toHaveBeenCalledTimes(1);
  });
});
