import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { CenteredCardLayout } from '@/components/centered-card-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { KeyRound } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/spinner';
import { useVerifySignIn } from '@/lib/queries';
import { takeSignIn } from '@/lib/sign-in-return';

/** What a provider's sign-in opens this page with. */
interface SsoSearch {
  /** The one-time token to spend for a session. */
  token?: string;
}

/** The `/auth/sso` route: where a sign-in through a provider ends. */
export const Route = createFileRoute('/auth/sso')({
  validateSearch: (search: Record<string, unknown>): SsoSearch =>
    typeof search.token === 'string' ? { token: search.token } : {},
  component: SsoPage,
});

/** Spends the one-time token for a session, then opens the app, or sends the reader back to the tab that asked. */
function SsoPage() {
  const navigate = useNavigate();
  const { token } = Route.useSearch();
  const verify = useVerifySignIn();
  const [isForAnotherTab, setIsForAnotherTab] = useState(false);
  const [isOurs, setIsOurs] = useState(true);

  // Once: the token works a single time, and strict mode runs effects twice.
  const hasSpent = useRef(false);
  useEffect(() => {
    if (token === undefined || hasSpent.current) {
      return;
    }
    hasSpent.current = true;
    const started = takeSignIn();
    if (started === null) {
      setIsOurs(false);
      return;
    }
    verify.mutate(token, {
      onSuccess: () => {
        if (started.isForAnotherTab) {
          setIsForAnotherTab(true);
          window.close();
          return;
        }
        void navigate({ href: started.path, replace: true });
      },
    });
  });

  if (isForAnotherTab) {
    return (
      <CenteredCardLayout
        level={1}
        iconSlot={<KeyRound />}
        title="You’re signed in"
        description="Go back to the tab you were in: your edits are still there. You can close this one."
      />
    );
  }
  const hasFailed = verify.isError || token === undefined || isOurs === false;
  return (
    <CenteredCardLayout
      level={1}
      iconSlot={<KeyRound />}
      title={hasFailed ? 'Signing in didn’t finish' : 'Signing in'}
      contentSlot={
        hasFailed ? (
          <Alert
            variant="destructive"
            description="A sign-in has to be finished in the browser it was started in, within a few minutes, and only once. Start it again."
          />
        ) : (
          <Spinner label="Signing in" />
        )
      }
      footerActionsSlot={
        hasFailed && <Button variant="outline" linkSlot={<Link to="/login" />} content="Back to sign-in" />
      }
    />
  );
}
