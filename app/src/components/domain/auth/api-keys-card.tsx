import { useState } from 'react';
import { CardLayout } from '@/components/card-layout';
import { ConfirmButton } from '@/components/confirm-button';
import { CreateApiKeyDialog } from '@/components/domain/auth/create-api-key-dialog';
import { EmptyState } from '@/components/empty-state';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { Button } from '@/components/ui/button';
import { Code } from '@/components/ui/code';
import { Plus, Trash2 } from '@/components/ui/icons';
import type { ApiKey } from '@/lib/api';
import { formatAgo, formatDate, joinStats } from '@/lib/format';
import { useApiKeys, useRevokeApiKey } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** One key, with when it was last used and the button that revokes it. */
function KeyRow({ apiKey }: { apiKey: ApiKey }) {
  const toast = useToasts();
  const revoke = useRevokeApiKey();
  const { id, name, start, createdAt, expiresAt, lastUsedAt } = apiKey;
  return (
    <ListItem
      title={name}
      description={joinStats(
        start !== null && `${start}…`,
        `made ${formatAgo(createdAt)}`,
        expiresAt !== null && `expires ${formatDate(expiresAt)}`,
        lastUsedAt === null ? 'never used' : `last used ${formatAgo(lastUsedAt)}`,
      )}
      actionSlot={
        <ConfirmButton
          variant="ghost"
          size="icon-sm"
          aria-label={`Revoke ${name}`}
          title={`Revoke ${name}?`}
          description="Whatever uses it is cut off at once, and needs a new key. This can’t be undone."
          confirmLabel="Revoke key"
          loading={revoke.isPending}
          onConfirm={() =>
            revoke.mutate(id, { onSuccess: () => toast.success(`Revoked ${name}`), onError: toast.apiError })
          }
          iconSlot={<Trash2 className="text-negative" />}
        />
      }
    />
  );
}

/** The keys agents and MCP clients send, with a button that makes one. */
export function ApiKeysCard() {
  const query = useApiKeys();
  const [isCreating, setIsCreating] = useState(false);
  const keys = query.data ?? [];
  return (
    <>
      <CardLayout
        level={2}
        title="API keys"
        description={
          <>
            For agents, MCP clients and scripts: they send one as <Code>Authorization: Bearer &lt;key&gt;</Code>. A key
            reads and changes skills and workspaces, and cannot touch settings, keys or sign-in.
          </>
        }
        actionSlot={<Button size="sm" iconSlot={<Plus />} onClick={() => setIsCreating(true)} content="New API key" />}
        contentSlot={
          <>
            <LoadState
              query={query}
              what="the API keys"
              count={keys.length}
              compact
              rows={2}
              emptySlot={<EmptyState compact title="No API keys yet. Make one for each client that connects." />}
            />
            {keys.length > 0 && <List contentSlot={keys.map((key) => <KeyRow key={key.id} apiKey={key} />)} />}
          </>
        }
      />
      {isCreating && <CreateApiKeyDialog open onOpenChange={setIsCreating} />}
    </>
  );
}
