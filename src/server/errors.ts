/**
 * Typed error a reducer throws when an action cannot apply to the current state.
 * POST /api/actions maps `status` to the HTTP status code.
 *   400 = the action is malformed for this state, 404 = unknown reference
 *   (token, concernId, slotId …), 409 = valid reference in the wrong state.
 */
export type DispatchErrorStatus = 400 | 404 | 409;

export class DispatchError extends Error {
  readonly status: DispatchErrorStatus;

  constructor(status: DispatchErrorStatus, message: string) {
    super(message);
    this.name = 'DispatchError';
    this.status = status;
  }
}

export const notFound = (what: string, id: string) => new DispatchError(404, `Unknown ${what}: ${id}`);
export const conflict = (message: string) => new DispatchError(409, message);
