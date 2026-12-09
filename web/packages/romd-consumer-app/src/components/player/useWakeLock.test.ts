import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWakeLock } from './useWakeLock';

function stubWakeLock(
  request: () => Promise<{
    release: () => Promise<void>;
  }>,
) {
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request,
    },
  });
}

describe('useWakeLock', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'wakeLock');
  });

  it('holds a screen lock while active, retakes it on return and releases it after', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn().mockResolvedValue({
      release,
    });
    stubWakeLock(request);
    const { rerender } = renderHook(({ active }) => useWakeLock(active), {
      initialProps: {
        active: false,
      },
    });
    expect(request).not.toHaveBeenCalled();

    rerender({
      active: true,
    });
    await waitFor(() => expect(request).toHaveBeenCalledExactlyOnceWith('screen'));
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    rerender({
      active: false,
    });
    await waitFor(() => expect(release).toHaveBeenCalled());
    document.dispatchEvent(new Event('visibilitychange'));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('ignores a refused lock and a browser without the API', async () => {
    const { unmount } = renderHook(() => useWakeLock(true));
    unmount();
    const request = vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    stubWakeLock(request);
    renderHook(() => useWakeLock(true)).unmount();
    await waitFor(() => expect(request).toHaveBeenCalledOnce());
  });
});
