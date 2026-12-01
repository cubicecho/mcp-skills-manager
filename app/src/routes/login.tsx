import { createFileRoute, Navigate } from '@tanstack/react-router';
import { SignInPage } from '@/components/domain/auth/sign-in-page';
import { SessionState, useSessionState } from '@/lib/session';

/** What the sign-in page is opened with. */
interface LoginSearch {
  /** Set when a sign-in through a provider failed, whatever its code. */
  error?: string;
}

/** The `/login` route. */
export const Route = createFileRoute('/login')({
  validateSearch: (search: Record<string, unknown>): LoginSearch =>
    typeof search.error === 'string' ? { error: search.error } : {},
  component: LoginPage,
});

/** The sign-in page; someone who is signed in goes on to the app. */
function LoginPage() {
  const { error } = Route.useSearch();
  const isSignedIn = useSessionState() === SessionState.In;
  return isSignedIn ? <Navigate to="/" replace /> : <SignInPage hasFailed={error !== undefined} />;
}
