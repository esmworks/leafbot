import type { AiAccountCreate, ClaudeAuthSet, ClaudeAuthStatus } from '@leafbot/shared';
import type { ClaudeCredential } from '../engine/claude';
import { HttpError } from '../util';
import type { AccountRow, AiAccountService } from './ai-accounts';
import { endpointUrl, keySafeAt } from './keys';

const PROVIDER = 'claude';

/**
 * How Claude bots sign in: the Claude login of the machine the server runs on (the default),
 * or one of the saved accounts: a subscription token from `claude setup-token`, or an Anthropic
 * API key (billed per use). A bot runs on the account it chose, else on the default one; with no
 * default the machine's login. The token or key is encrypted with the vault key; the API
 * returns only a hint.
 */
export class ClaudeAuthService {
  constructor(private accounts: AiAccountService) {}

  private parse(row: AccountRow | null): ClaudeCredential | null {
    if (!row) return null;
    try {
      const c = JSON.parse(this.accounts.open(row) ?? '') as ClaudeCredential;
      return (c.kind === 'token' || c.kind === 'apiKey') && c.value ? c : null;
    } catch {
      // A data folder restored without its vault key: fall back to the machine's login.
      return null;
    }
  }

  /** The account a bot's turns run on: the one it chose if it still exists, else the default; null is the login. */
  async accountFor(botId?: string): Promise<AccountRow | null> {
    return this.accounts.resolve(PROVIDER, await this.accounts.chosenBy(botId));
  }

  /** Whether the bot runs on the default way (no account of its own that is still there). */
  async usesDefault(botId?: string): Promise<boolean> {
    const chosen = await this.accounts.chosenBy(botId);
    if (!chosen) return true;
    return (await this.accountFor(botId))?.id !== chosen;
  }

  /**
   * The token or key a bot's turns send; without a bot, the default account's. With `account`, that
   * account's, to check one just added. Null: the machine's login.
   */
  async credential(botId?: string, account?: string): Promise<ClaudeCredential | null> {
    if (account) {
      const row = await this.accounts.get(account);
      return row?.provider === PROVIDER ? this.parse(row) : null;
    }
    return this.parse(await this.accountFor(botId));
  }

  /** The default account's sign-in, as the single entry used to read. */
  async status(): Promise<ClaudeAuthStatus> {
    const c = this.parse(await this.accounts.defaultOf(PROVIDER));
    return c
      ? { kind: c.kind, hint: `…${c.value.slice(-4)}`, ...(c.baseUrl && { baseUrl: c.baseUrl }) }
      : { kind: 'login', hint: null };
  }

  /** Checks a token or key and the gateway given with it, as the text the account keeps. */
  private sealed(input: ClaudeAuthSet): string {
    // Terminals wrap long tokens; pasted line breaks and spaces are never part of one.
    const value = input.value.replace(/\s+/g, '');
    if (input.kind === 'token' && !value.startsWith('sk-ant-oat')) {
      throw new HttpError(400, 'error.notClaudeToken');
    }
    if (input.kind === 'apiKey' && (value.startsWith('sk-ant-oat') || value.length < 20)) {
      throw new HttpError(400, 'error.notAnthropicKey');
    }
    // A gateway gets the key with every request: only over https, or plain http on this computer.
    let baseUrl: string | undefined;
    if (input.baseUrl) {
      if (input.kind !== 'apiKey') throw new HttpError(400, 'error.gatewayKeyOnly');
      const url = endpointUrl(input.baseUrl);
      if (!url) throw new HttpError(400, 'error.endpointUrl');
      if (!keySafeAt(url)) throw new HttpError(400, 'error.endpointKeyHttp');
      baseUrl = url;
    }
    return JSON.stringify({ kind: input.kind, value, ...(baseUrl && { baseUrl }) });
  }

  /** Saves the token or key as the default account's: changes it where there is one, else adds the first. */
  async set(input: ClaudeAuthSet): Promise<void> {
    const secret = this.sealed(input);
    const current = await this.accounts.defaultOf(PROVIDER);
    if (current) await this.accounts.replaceSecret(current.id, secret);
    else await this.accounts.add(PROVIDER, '', secret, { asDefault: true });
  }

  /** Adds a token or key as another account; the default stays where it is. */
  async add(input: AiAccountCreate): Promise<AccountRow> {
    const { label, ...auth } = input;
    return this.accounts.add(PROVIDER, label, this.sealed(auth));
  }

  /** Removes the default account: Claude goes back to the machine's login. Other accounts stay. */
  async clear(): Promise<void> {
    const current = await this.accounts.defaultOf(PROVIDER);
    if (current) await this.accounts.remove(current.id);
  }
}
