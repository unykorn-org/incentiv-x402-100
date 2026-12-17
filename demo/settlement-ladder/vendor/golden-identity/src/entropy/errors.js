export class EntropyUnavailableError extends Error {
  constructor(provider, message) { super(message); this.name = 'EntropyUnavailableError'; this.provider = provider; }
}
export class ClassicalEntropyRefused extends Error {
  constructor(message) { super(message); this.name = 'ClassicalEntropyRefused'; }
}
