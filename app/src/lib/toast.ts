import { HttpStatus } from '@mcp-skills/shared';
import { useMemo } from 'react';
import { useToast } from '@/components/ui/toast';
import { errorText } from './error-text';
import { ApiRequestError } from './graphql-client';

/**
 * Gives a component the app's toasts.
 *
 * @returns `success` for a confirmation, `error` for a plain failure, and `apiError` for a failed request.
 */
export function useToasts() {
  const show = useToast();
  return useMemo(
    () => ({
      success: (message: string) => show(message, 'positive'),
      error: (message: string) => show(message),
      apiError: (error: unknown) => {
        // Signing in again is asked for over the page, which says it all.
        const isSignedOut = error instanceof ApiRequestError && error.status === HttpStatus.Unauthorized;
        if (isSignedOut === false) {
          show(errorText(error));
        }
      },
    }),
    [show],
  );
}
