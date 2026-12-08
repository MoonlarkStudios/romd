import { within } from '@testing-library/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { authCardStyles } from '../../../config/portalTheme';
import indexHtml from '../index.html?raw';

function loadShell(): HTMLElement {
  document.documentElement.innerHTML = indexHtml;
  const app = document.getElementById('app');
  if (!app) {
    throw new Error('index.html has no #app mount root');
  }
  return app;
}

describe('index.html boot fallback', () => {
  it('tells visitors without JavaScript that ROMD needs it', () => {
    const app = loadShell();

    const noscriptText = Array.from(
      app.querySelectorAll('noscript'),
      (element) => element.textContent,
    ).join(' ');

    expect(noscriptText).toContain('ROMD needs JavaScript');
  });

  it('keeps a hidden slow-start message in the mount root', () => {
    const app = loadShell();

    expect(app).toHaveTextContent('ROMD is taking a while to start');
    expect(app.querySelector('main')).not.toBeVisible();
    expect(within(app).getByText('Reload page')).toHaveAttribute('href', '');
  });

  it('inlines the sign-in card styles so the fallback keeps its look when the bundle fails', () => {
    const styles = authCardStyles()
      .transformIndexHtml.handler()
      .find(({ tag }) => tag === 'style');

    expect(styles?.children).toContain('.romd-auth-card');
    expect(styles?.children).toContain('.romd-auth-submit');
  });

  it('replaces the fallback when the app renders', async () => {
    const app = loadShell();
    const root = createRoot(app);

    await act(async () => {
      root.render(<p>Library</p>);
    });

    expect(app).toHaveTextContent('Library');
    expect(app).not.toHaveTextContent('ROMD is taking a while to start');
    expect(app.querySelector('noscript')).toBeNull();
    act(() => root.unmount());
  });
});
