import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PlayerMenu } from './PlayerMenu';

describe('PlayerMenu', () => {
  // The app renders under StrictMode, which mounts every effect twice.
  it('resumes the game after loading a save state under StrictMode', async () => {
    const onResume = vi.fn();
    render(
      <StrictMode>
        <PlayerMenu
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
