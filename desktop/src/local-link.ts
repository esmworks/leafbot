/**
 * Links this computer's server to the account the app is signed in to when it is linked to none, as
 * the owner's own sign-in on the server's page would: the person signed in to the app already, and
 * is not asked for their email a second time. The account becomes the server's owner there on its
 * first visit, as after that sign-in.
 */

export interface LocalLinkDeps {
  /** Whether the server is linked to an account, and its id there; null when it cannot say. */
  state(): Promise<{ linked: boolean; hostId: string | null } | null>;
  /** The app's session at the account; null while signed out. */
  session(): string | null;
  installCode(name: string): Promise<string>;
  /** Links the server with an install code; false when the server refused. */
  link(code: string, name: string): Promise<boolean>;
  /** The server's name at the account. */
  name(): string;
  warn(message: string, err?: unknown): void;
}

/**
 * Returns a function that gives the server's id at the account, linking it first when it is linked
 * to none. It links at most once for each session of the app, so a server that will not link (or
 * an account out of reach) is not asked again on every reconnect, and one the owner unlinked in
 * Settings stays so until the app starts again, when the server's page would ask too.
 */
export function localLinker(d: LocalLinkDeps): () => Promise<string | null> {
  let tried: string | null = null;
  let running: Promise<string | null> | null = null;
  const run = async (): Promise<string | null> => {
    const state = await d.state();
    const session = d.session();
    if (!state || state.linked || !session || tried === session) return state?.hostId ?? null;
    tried = session;
    try {
      const name = d.name();
      if (!(await d.link(await d.installCode(name), name))) {
        d.warn("account: this computer's server did not take the link");
        return null;
      }
      return (await d.state())?.hostId ?? null;
    } catch (err) {
      d.warn("account: this computer's server could not be linked", err);
      return null;
    }
  };
  return () =>
    (running ??= run().finally(() => {
      running = null;
    }));
}
