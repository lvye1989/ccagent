export class EnergyError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "ENERGY_REQUEST") { super(message); }
}

// Only mark transient failures that can recur without duplicating a side effect.
export class RetryableEnergyError extends EnergyError {}
