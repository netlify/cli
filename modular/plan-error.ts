/** We throw this when the CLI source breaks one of the rules of the split. */
export class PlanError extends Error {
  constructor(message: string, details: string[] = []) {
    super([message, ...details.map((detail) => `  ${detail}`)].join('\n'))
    this.name = 'PlanError'
  }
}
