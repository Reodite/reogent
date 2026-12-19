/** Error thrown by a dataset tool when a valid lookup has no matching records. */
export class EmptyResultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmptyResultError";
  }
}

/** True when a dataset lookup failed only because no records matched. */
export function isEmptyResult(error: unknown): error is EmptyResultError {
  return error instanceof EmptyResultError;
}
