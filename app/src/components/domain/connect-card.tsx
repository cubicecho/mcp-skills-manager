import { Link } from '@tanstack/react-router';
import { CardLayout } from '@/components/card-layout';
import { Code, CodeBlock } from '@/components/ui/code';
import { CopyButton } from '@/components/ui/copy-button';
import { Plug } from '@/components/ui/icons';
import { useSignInOptions } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

/**
 * Writes the command that adds an endpoint to Claude Code.
 *
 * @param endpoint - The endpoint's URL.
 * @param needsKey - Whether it asks for an API key.
 * @returns The command.
 */
function addCommand(endpoint: string, needsKey: boolean): string {
  const header = needsKey ? ' \\\n  --header "Authorization: Bearer <API key>"' : '';
  return `claude mcp add --transport http mcp-skills ${endpoint}${header}`;
}

/** Shows an MCP endpoint's URL, and how an agent connects to it, with a key where it asks for one. */
export function ConnectCard({
  endpoint,
  label,
  description,
}: {
  /** The endpoint's URL, shown and copied. */
  endpoint: string;
  /** What the endpoint serves, named in the card's title. */
  label: string;
  /** The short explanation under the title. */
  description: string;
}) {
  const toast = useToasts();
  const { data: options } = useSignInOptions();
  // Asking for one is the safe thing to say until it is known.
  const needsKey = options?.isLocal !== true;
  const command = addCommand(endpoint, needsKey);
  const onError = () => toast.error('Failed to copy to clipboard');
  return (
    <CardLayout
      level={2}
      iconSlot={<Plug />}
      title={`Connect: ${label}`}
      description={description}
      contentClassName="flex flex-col gap-4"
      contentSlot={
        <>
          <CodeBlock
            content={endpoint}
            wrap
            actionSlot={<CopyButton value={endpoint} label="Copy endpoint URL" onError={onError} />}
          />
          <p className="text-sm">
            {needsKey ? (
              <>
                Make an API key for the agent in{' '}
                <Link to="/settings" className="underline">
                  Settings
                </Link>
                , and have its MCP client send it as <Code>Authorization: Bearer &lt;API key&gt;</Code>. In Claude Code:
              </>
            ) : (
              'This server asks agents for no key. In Claude Code:'
            )}
          </p>
          <CodeBlock
            content={command}
            actionSlot={<CopyButton value={command} label="Copy Claude Code command" onError={onError} />}
          />
        </>
      }
    />
  );
}
