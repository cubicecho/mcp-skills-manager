import { ApiRequestError } from './graphql-client';

/**
 * Words a failure on one line.
 *
 * @param error - What a request threw.
 * @returns The message, followed by the API's detail when there is one; a non-Error is stringified.
 */
export function errorText(error: unknown): string {
  if (error instanceof ApiRequestError) {
    return error.detail ? `${error.message}: ${error.detail}` : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}
