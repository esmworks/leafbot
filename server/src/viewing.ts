/**
 * A page keeps saying which conversation its person is looking at, about once a minute. A word not
 * repeated by then is let go: a laptop shut with the page open drops no socket at once, and its
 * person should not stay counted as looking for as long as that takes.
 */
export const VIEW_TTL_MS = 90_000;

/** Ids are short; anything else a page sends counts as looking at nothing. */
const ID = /^[\w-]{1,64}$/;

/**
 * Who is looking at which conversation now, by socket: a page says so while it is in front and
 * its person is at the keys. A reply there needs no notice on their phone; they read it as it comes.
 */
export class Viewers {
  private views = new Map<string, { userId: string; threadId: string; until: number }>();

  /**
   * The conversation this socket's person looks at now; null or anything else ends it. `side`: the
   * one shown beside the chat, said apart from it.
   */
  set(
    socketId: string,
    userId: string,
    threadId: unknown,
    now = Date.now(),
    place: 'chat' | 'side' = 'chat',
  ) {
    const key = place === 'side' ? `${socketId}#side` : socketId;
    if (typeof threadId === 'string' && ID.test(threadId))
      this.views.set(key, { userId, threadId, until: now + VIEW_TTL_MS });
    else this.views.delete(key);
  }

  drop(socketId: string) {
    this.views.delete(socketId);
    this.views.delete(`${socketId}#side`);
  }

  /** The people looking at this conversation on some page now. */
  looking(threadId: string, now = Date.now()): Set<string> {
    const people = new Set<string>();
    for (const [socketId, v] of this.views) {
      if (v.until <= now) this.views.delete(socketId);
      else if (v.threadId === threadId) people.add(v.userId);
    }
    return people;
  }
}
