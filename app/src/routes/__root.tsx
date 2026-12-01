import { createRootRoute, Outlet, useLocation } from '@tanstack/react-router';
import { AppLayout } from '@/components/layouts/app-layout';
import { SignInGate } from '@/components/layouts/sign-in-gate';
import { useThemePreference } from '@/components/ui/theme-preference';
import { ToastProvider } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useLiveUpdates } from '@/lib/live-updates';

/** The root route: the shell every page is drawn in. */
export const Route = createRootRoute({
  component: RootComponent,
});

/** The pages of signing in, which have no frame and ask for no session. */
const SIGN_IN_PAGES: readonly string[] = ['/login', '/auth/sso'];

/** The app shell: tooltips, toasts and the sign-in gate around the layout that holds the current page. */
function RootComponent() {
  const isSigningIn = useLocation({ select: ({ pathname }) => SIGN_IN_PAGES.includes(pathname) });
  // Applies the stored theme on every screen and keeps System following the device.
  useThemePreference();
  useLiveUpdates();
  return (
    <TooltipProvider>
      <ToastProvider>
        {isSigningIn ? <Outlet /> : <SignInGate contentSlot={<AppLayout contentSlot={<Outlet />} />} />}
      </ToastProvider>
    </TooltipProvider>
  );
}
