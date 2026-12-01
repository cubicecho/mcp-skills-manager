import { CenteredCardLayout } from '@/components/centered-card-layout';
import { SignInPanel } from '@/components/domain/auth/sign-in-panel';
import { Alert } from '@/components/ui/alert';
import { KeyRound } from '@/components/ui/icons';
import { useSignInOptions } from '@/lib/queries';

/** What to do about a failure, by what better-auth calls it. A URL can hold anything, so no other text of it is shown. */
const ADVICE = new Map([
  ['missing_user_info', 'Your account there has no email address. Add one at the provider, then try again.'],
]);
/** What to do about any other. */
const OTHER_ADVICE = 'Try again, or ask whoever runs the provider.';

/** The page someone who is not signed in gets. */
export function SignInPage({
  hasFailed = false,
  reason,
}: {
  /** A sign-in through a provider has just failed. */
  hasFailed?: boolean;
  /** Why, as the server's redirect says it. */
  reason?: string | undefined;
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
              description={ADVICE.get(reason ?? '') ?? OTHER_ADVICE}
            />
          )}
          <SignInPanel />
        </>
      }
    />
  );
}
