import { CardLayout } from '@/components/card-layout';
import { CodeBlock } from '@/components/ui/code';
import { CopyButton } from '@/components/ui/copy-button';
import { Plug } from '@/components/ui/icons';
import { useToasts } from '@/lib/toast';

/** Shows an MCP endpoint URL with a copy button and a short explanation. */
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
  return (
    <CardLayout
      level={2}
      iconSlot={<Plug />}
      title={`Connect: ${label}`}
      description={description}
      contentSlot={
        <CodeBlock
          content={endpoint}
          wrap
          actionSlot={
            <CopyButton
              value={endpoint}
              label="Copy endpoint URL"
              onError={() => toast.error('Failed to copy to clipboard')}
            />
          }
        />
      }
    />
  );
}
