import { CardLayout } from '@/components/card-layout';
import { ConfirmButton } from '@/components/confirm-button';
import { EmptyState } from '@/components/empty-state';
import { List } from '@/components/list';
import { ListItem } from '@/components/list-item';
import { LoadState } from '@/components/load-state';
import { Badge } from '@/components/ui/badge';
import { LogOut } from '@/components/ui/icons';
import { formatAgo, formatDate, joinStats } from '@/lib/format';
import { useEndOtherSessions, useEndSession, useMe, useMySessions } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/** Most of a browser's own description that says which one it is. */
const USER_AGENT_LENGTH = 80;

/** Who is signed in, and every browser they are signed in with, each of which can be signed out. */
export function SessionsCard() {
  const toast = useToasts();
  const { data: me } = useMe();
  const query = useMySessions();
  const end = useEndSession();
  const endOthers = useEndOtherSessions();
  const sessions = query.data ?? [];
  const hasOthers = sessions.length > 1;
  return (
    <CardLayout
      level={2}
      title="Your sessions"
      description={me && `Signed in as ${me.name || me.email}${me.role === 'ADMIN' ? ', the admin' : ''}.`}
      actionSlot={
        hasOthers && (
          <ConfirmButton
            variant="outline"
            size="sm"
            title="Sign out everywhere else?"
            description="Every other browser you are signed in with is asked to sign in again."
            confirmLabel="Sign out elsewhere"
            loading={endOthers.isPending}
            onConfirm={() =>
              endOthers.mutate(undefined, {
                onSuccess: () => toast.success('Signed out everywhere else'),
                onError: toast.apiError,
              })
            }
            content="Sign out elsewhere"
          />
        )
      }
      contentSlot={
        <>
          <LoadState
            query={query}
            what="your sessions"
            count={sessions.length}
            compact
            rows={1}
            emptySlot={<EmptyState compact title="No sessions." />}
          />
          {sessions.length > 0 && (
            <List
              contentSlot={sessions.map(({ id, userAgent, createdAt, expiresAt, isCurrent }) => (
                <ListItem
                  key={id}
                  title={userAgent?.slice(0, USER_AGENT_LENGTH) || 'A browser'}
                  description={joinStats(`since ${formatAgo(createdAt)}`, `until ${formatDate(expiresAt)}`)}
                  actionSlot={
                    isCurrent ? (
                      <Badge variant="outline">This one</Badge>
                    ) : (
                      <ConfirmButton
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Sign this browser out"
                        title="Sign this browser out?"
                        description="It is asked to sign in again."
                        confirmLabel="Sign out"
                        onConfirm={() => end.mutate(id, { onError: toast.apiError })}
                        iconSlot={<LogOut />}
                      />
                    )
                  }
                />
              ))}
            />
          )}
        </>
      }
    />
  );
}
