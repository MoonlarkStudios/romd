/** The installed portal uses its own origin. Connected development supplies the server at startup. */
export function consumerServerOrigin(): string {
  return import.meta.env.ROMD_SERVER_ORIGIN ?? window.location.origin;
}
