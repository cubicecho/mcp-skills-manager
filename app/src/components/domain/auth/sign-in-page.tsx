import { CenteredCardLayout } from '@/components/centered-card-layout';
import { SignInPanel } from '@/components/domain/auth/sign-in-panel';
import { Alert } from '@/components/ui/alert';
import { KeyRound } from '@/components/ui/icons';
import { useSignInOptions } from '@/lib/queries';

/** The page someone who is not signed in gets. */
export function SignInPage({
  hasFailed = false,
}: {
  /** A sign-in through a provider has just failed. */
  hasFailed?: boolean;
}) {
  const { data } = useSignInOptions();
  const isNew = data !== undefined && data.isLocal === false && data.providers.length === 0 && data.setup.canPair;
  return (
    <CenteredCardLayout
      level={1}
      iconSlot={<KeyRound />}
      title="Sign in to MCP Skills"
      description={
        isNew ? 'This server is new. Add the provider people sign in with: the first to sign in runs it.' : undefined
      }
      contentClassName="flex flex-col gap-4"
      contentSlot={
        <>
          {hasFailed && (
            <Alert
              variant="destructive"
              title="Signing in didn’t finish"
              description="Try again, or ask whoever runs the provider."
            />
          )}
          <SignInPanel />
        </>
      }
    />
  );
}
