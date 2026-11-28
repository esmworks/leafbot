import type { TurnStep } from '../db/schema';

/**
 * The steps a turn keeps on its row, with how each one ended once that is known. A step is kept
 * when the engine first sees the call, before any card, so a step that was then refused, or that
 * ran and failed, is marked afterwards: the call's name and input, held here and never stored,
 * find the step again. A mark is never changed: a step refused before it ran stays refused even
 * when the engine later reports the refusal as a failure.
 */
export class KeptSteps {
  readonly list: TurnStep[] = [];
  private readonly keys: string[] = [];

  constructor(private readonly max: number) {}

  keep(toolName: string, input: unknown, step: TurnStep): void {
    if (this.list.length >= this.max) return;
    this.list.push(step);
    this.keys.push(keyOf(toolName, input));
  }

  /** Marks the latest unmarked step of this call; a call kept nowhere (past the limit) marks nothing. */
  mark(toolName: string, input: unknown, outcome: NonNullable<TurnStep['outcome']>): void {
    const key = keyOf(toolName, input);
    for (let i = this.keys.length - 1; i >= 0; i--) {
      if (this.keys[i] !== key || this.list[i]!.outcome) continue;
      this.list[i] = { ...this.list[i]!, outcome };
      return;
    }
  }
}

function keyOf(toolName: string, input: unknown): string {
  try {
    return JSON.stringify([toolName, input ?? null]);
  } catch {
    return JSON.stringify([toolName, null]);
  }
}
