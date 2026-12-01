import { createFileRoute, Navigate } from '@tanstack/react-router';
import { SignInPage } from '@/components/domain/auth/sign-in-page';
import { SessionState, useSessionState } from '@/lib/session';

/** What the sign-in page is opened with. */
interface LoginSearch {
  /** Set when a sign-in through a provider failed, whatever its code. */
  error?: string;
  /** Says why. */
  error_description?: string;
}

/** The `/login` route. */
export const Route = createFileRoute('/login')({
  validateSearch: ({ error, error_description: reason }: Record<string, unknown>): LoginSearch => ({
    ...(typeof error === 'string' ? { error } : {}),
    ...(typeof reason === 'string' ? { error_description: reason } : {}),
  }),
  component: LoginPage,
});

/** The sign-in page; someone who is signed in goes on to the app. */
function LoginPage() {
  const { error, error_description: reason } = Route.useSearch();
  const isSignedIn = useSessionState() === SessionState.In;
  return isSignedIn ? <Navigate to="/" replace /> : <SignInPage hasFailed={error !== undefined} reason={reason} />;
}
