import { DialogLayout } from '@/components/dialog-layout';
import { SignInPage } from '@/components/domain/auth/sign-in-page';
import { SignInPanel } from '@/components/domain/auth/sign-in-panel';
import { SessionState, useSessionState } from '@/lib/session';
import type { SlotNode } from '@/lib/utils';

/**
 * Shows the app to someone signed in, and the sign-in page to someone who is not.
 *
 * @remarks
 * A session that ends while the app is open is asked for over it, and the app stays as it is underneath: there may be
 * unsaved edits in it.
 */
export function SignInGate({
  contentSlot,
}: {
  /** The app. */
  contentSlot: SlotNode;
}) {
  const state = useSessionState();
  if (state === SessionState.Out) {
    return <SignInPage />;
  }
  return (
    <>
      {contentSlot}
      <DialogLayout
        open={state === SessionState.Ended}
        dismissible={false}
        showCloseButton={false}
        size="sm"
        title="Sign in again"
        description="Your session has ended. What you were doing is still here, under this."
        contentSlot={<SignInPanel isOverPage />}
      />
    </>
  );
}
