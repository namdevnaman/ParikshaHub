export interface Clock {
  now(): Date;
  nowMs(): number;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
  nowMs(): number {
    return Date.now();
  }
}

/** A clock the tests (and the publication scenario) can move. */
export class FixedClock implements Clock {
  constructor(private ms: number) {}
  now(): Date {
    return new Date(this.ms);
  }
  nowMs(): number {
    return this.ms;
  }
  advance(ms: number): void {
    this.ms += ms;
  }
  set(ms: number): void {
    this.ms = ms;
  }
}

export class OffsetClock implements Clock {
  constructor(
    private readonly base: Clock = new SystemClock(),
    private readonly offsetMs: number = 0,
  ) {}
  now(): Date {
    return new Date(this.base.nowMs() + this.offsetMs);
  }
  nowMs(): number {
    return this.base.nowMs() + this.offsetMs;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
