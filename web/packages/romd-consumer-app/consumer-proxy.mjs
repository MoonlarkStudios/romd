// Match complete backend path segments. Portal routes such as /auth/callback stay in Vite.
export const backendPath =
  /^\/(?:\.well-known|connect|api|artwork|media|delivery|health|vfs)(?:[/?]|$)/;

export function consumerProxy(target) {
  return {
    [backendPath.source]: {
      target,
      // The local API derives its issuer from the portal Host header.
      changeOrigin: false,
      secure: false,
    },
  };
}
