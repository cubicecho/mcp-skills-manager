import { CardLayout } from '@/components/card-layout';
import { ConfirmButton } from '@/components/confirm-button';
import { PairProviderForm } from '@/components/domain/auth/pair-provider-form';
import { EmptyState } from '@/components/empty-state';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { CopyButton } from '@/components/ui/copy-button';
import { Trash2 } from '@/components/ui/icons';
import type { SignInOptions } from '@/lib/api';
import { useSignInOptions, useUnpairSso } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** One provider, with the button that forgets it where the caller may. */
function ProviderRow({
  provider,
  canPair,
}: {
  provider: SignInOptions['setup']['providers'][number];
  /** Whether the caller may change how people sign in. */
  canPair: boolean;
}) {
  const toast = useToasts();
  const unpair = useUnpairSso();
  const { id, name, source, issuer, redirectUri } = provider;
  const isPaired = source === 'PAIRED';
  return (
    <ListItem
      title={name}
      description={
        isPaired ? (issuer ?? 'Added from a setup URL.') : `Set by OIDC_ISSUER in the environment. ${issuer ?? ''}`
      }
      actionSlot={
        <>
          <CopyButton
            value={redirectUri}
            label={`Copy the redirect URI of ${name}`}
            onError={() => toast.error('Failed to copy to clipboard')}
          />
          {isPaired && canPair && (
            <ConfirmButton
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${name}`}
              title={`Remove ${name}?`}
              description="Nobody can sign in with it any more. Those who did stay signed in until their sessions end."
              confirmLabel="Remove provider"
              loading={unpair.isPending}
              onConfirm={() =>
                unpair.mutate(id, { onSuccess: () => toast.success(`Removed ${name}`), onError: toast.apiError })
              }
              iconSlot={<Trash2 className="text-negative" />}
            />
          )}
        </>
      }
    />
  );
}

/** The providers people sign in with, which the admin adds and removes. Nothing where nobody is asked to sign in. */
export function SignInSetupCard() {
  const toast = useToasts();
  const query = useSignInOptions();
  const setup = query.data?.setup;
  const providers = setup?.providers ?? [];
  const canAdd = setup?.canPair && providers.length < setup.maxProviders;
  // biome-ignore lint/plugin: only an explicit false is a refusal; it is undefined while loading.
  const isAdminOnly = setup?.canPair === false;
  const isAlwaysOpen = query.data?.isLocal && providers.length === 0 && !canAdd;
  if (isAlwaysOpen) {
    return null;
  }
  return (
    <CardLayout
      level={2}
      title="Sign-in"
      description={
        isAdminOnly
          ? 'How people sign in. Only the admin can change it.'
          : 'How people sign in. Agents use API keys instead.'
      }
      contentClassName="flex flex-col gap-4"
      contentSlot={
        <>
          <LoadState
            query={query}
            what="how people sign in"
            count={providers.length}
            compact
            rows={1}
            emptySlot={<EmptyState compact title="No provider yet." />}
          />
          {providers.length > 0 && (
            <List
              contentSlot={providers.map((provider) => (
                <ProviderRow key={provider.id} provider={provider} canPair={setup?.canPair ?? false} />
              ))}
            />
          )}
          {canAdd && <PairProviderForm onPaired={() => toast.success('Added the provider')} />}
        </>
      }
    />
  );
}
