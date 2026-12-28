import { log } from './observability.mjs';

export class CircuitBreaker {
  constructor(name, { failureThreshold = 4, cooldownMs = 60_000 } = {}) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.cooldownMs = cooldownMs;
    this.failures = 0;
    this.state = 'closed';
    this.openedAt = 0;
  }

  canExecute() {
    if (this.state === 'closed') return true;
    if (Date.now() - this.openedAt >= this.cooldownMs) {
      this.state = 'half-open';
      return true;
    }
    return false;
  }

  recordSuccess() {
    if (this.state !== 'closed') {
      log('info', 'circuit_closed', { circuit: this.name });
    }
    this.failures = 0;
    this.state = 'closed';
    this.openedAt = 0;
  }

  recordFailure(error) {
    this.failures += 1;
    if (this.state === 'half-open' || this.failures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAt = Date.now();
      log('warn', 'circuit_opened', {
        circuit: this.name,
        failures: this.failures,
        reason: error?.message || 'upstream error'
      });
    }
  }

  async execute(fn) {
    if (!this.canExecute()) {
      const err = new Error(`Circuit open for ${this.name}`);
      err.code = 'CIRCUIT_OPEN';
      throw err;
    }
    try {
      const result = await fn();
      this.recordSuccess();
      return result;
    } catch (error) {
      this.recordFailure(error);
      throw error;
    }
  }

  status() {
    return {
      name: this.name,
      state: this.state,
      failures: this.failures,
      cooldownRemainingMs: this.state === 'open' ? Math.max(0, this.cooldownMs - (Date.now() - this.openedAt)) : 0
    };
  }
}

const breakers = new Map();

export function getBreaker(name, options) {
  if (!breakers.has(name)) {
    breakers.set(name, new CircuitBreaker(name, options));
  }
  return breakers.get(name);
}

export function getAllBreakerStatuses() {
  return [...breakers.values()].map((b) => b.status());
}

export function resetBreakers() {
  breakers.clear();
}
