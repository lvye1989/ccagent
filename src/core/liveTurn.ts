import { randomUUID } from "node:crypto";

export type SteeringPrompt = { id: string; text: string };

/** Updates from the human while one foreground task owns the workspace. */
export class LiveTurnInput {
  private pending: SteeringPrompt[] = [];
  private update = new AbortController();
  private stopped = new AbortController();
  accepting = true;

  get signal(): AbortSignal { return this.update.signal; }
  get stopSignal(): AbortSignal { return this.stopped.signal; }
  get hasPrompts(): boolean { return this.pending.length > 0; }
  get prompts(): readonly SteeringPrompt[] { return [...this.pending]; }

  enqueue(text: string): SteeringPrompt | null {
    if (!this.accepting || this.pending.length >= 20) return null;
    const prompt = { id: randomUUID(), text };
    this.pending.push(prompt);
    this.changed();
    return prompt;
  }

  changed(): void {
    this.update.abort();
    this.update = new AbortController();
  }

  stop(): void {
    this.accepting = false;
    this.stopped.abort();
  }

  completePrompt(): void { this.pending.shift(); }
  drainPrompts(): SteeringPrompt[] { return this.pending.splice(0); }
}
