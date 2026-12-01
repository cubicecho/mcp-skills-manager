import { useEffect, useRef } from 'react';
import { PairProviderForm } from '@/components/domain/auth/pair-provider-form';
import { LoadError } from '@/components/load-state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { Spinner } from '@/components/ui/spinner';
import { errorText } from '@/lib/error-text';
import { useSignInLocally, useSignInOptions } from '@/lib/queries';
import { noteSignIn } from '@/lib/sign-in-return';

/** Signs in by where the app was opened, at once, and says when that fails. */
function LocalSignIn() {
  const { mutate, isError, error, isPending } = useSignInLocally();
  // Once: strict mode runs effects twice.
  const hasStarted = useRef(false);
  useEffect(() => {
    if (hasStarted.current === false) {
      hasStarted.current = true;
      mutate();
    }
  }, [mutate]);

  return isError ? (
    <Alert
      variant="destructive"
      title="Couldn’t sign in"
      description={errorText(error)}
      actionSlot={
        <Button variant="outline" size="sm" loading={isPending} onClick={() => mutate()} content="Try again" />
      }
    />
  ) : (
    <Spinner label="Signing in" />
  );
}

/** The ways to sign in: a button per provider, at once where nobody is asked, or setting a new server up. */
export function SignInPanel({
  isOverPage = false,
}: {
  /** A page with unsaved edits may be open under it, so signing in leaves it open and happens in a tab of its own. */
  isOverPage?: boolean;
}) {
  const options = useSignInOptions();
  if (options.isPending) {
    return <Spinner label="Loading how to sign in" />;
  }
  if (options.isError) {
    return <LoadError error={options.error} onRetry={() => options.refetch()} what="how to sign in" />;
  }
  const { isLocal, providers, setup } = options.data;
  if (isLocal) {
    return <LocalSignIn />;
  }
  const isStuck = providers.length === 0 && setup.canPair === false;
  const canSetUp = providers.length === 0 && setup.canPair;
  return (
    <div className="flex flex-col gap-4">
      {providers.map(({ id, name, signInUrl }) => (
        <Button
          key={id}
          // A navigation, not a fetch: the provider's own pages follow.
          linkSlot={
            <a
              href={signInUrl}
              {...(isOverPage ? { target: '_blank', rel: 'noopener' } : {})}
              onClick={() => noteSignIn(isOverPage)}
              // Opened in a new tab by the reader.
              onAuxClick={() => noteSignIn(isOverPage)}
            />
          }
          content={`Sign in with ${name}`}
        />
      ))}
      {isOverPage && providers.length > 0 && (
        <p className="text-sm text-foreground/60">It opens in a new tab. Come back here once you are signed in.</p>
      )}
      {canSetUp && <PairProviderForm />}
      {isStuck && (
        <Alert
          variant="warning"
          title="Nobody can sign in yet"
          description={
            <>
              Whoever runs this server can restart it and set sign-in up here within a few minutes, set{' '}
              <Code>OIDC_ISSUER</Code>, or set <Code>SECURE_LOCAL_NET</Code> on a private network.
            </>
          }
        />
      )}
    </div>
  );
}
