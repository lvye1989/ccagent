export class EnergyError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "ENERGY_REQUEST") { super(message); }
}
