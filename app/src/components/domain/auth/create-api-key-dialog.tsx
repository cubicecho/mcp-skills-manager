import { API_KEY_REQUEST_DEFAULTS } from '@mcp-skills/shared';
import { useState } from 'react';
import { InputField, type SelectEntry, SelectField, useAppForm } from '@/components/app-form';
import { DialogLayout } from '@/components/dialog-layout';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Code, CodeBlock } from '@/components/ui/code';
import { CopyButton } from '@/components/ui/copy-button';
import { FormElement } from '@/components/ui/form-element';
import type { CreatedApiKey } from '@/lib/api';
import { errorText } from '@/lib/error-text';
import { useCreateApiKey } from '@/lib/queries';
import { useToasts } from '@/lib/toast';

const FORM_ID = 'create-api-key-form';
/** The select's value for a key that never expires. */
const NEVER = 'never';

/** How long a key may last; a value is its days. */
const EXPIRY_OPTIONS: SelectEntry[] = [
  { value: NEVER, label: 'Never' },
  { value: '30', label: 'In 30 days' },
  { value: '90', label: 'In 90 days' },
  { value: '365', label: 'In a year' },
];

/** What the dialog is given. */
interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Shows a key that was just made, the one time there is. */
function CreatedKey({ created, onOpenChange }: Omit<Props, 'open'> & { created: CreatedApiKey }) {
  const toast = useToasts();
  return (
    <DialogLayout
      open
      onOpenChange={onOpenChange}
      title={`Copy the key for ${created.apiKey.name}`}
      description="It is shown this once. If it is lost, revoke it and make another."
      contentClassName="flex flex-col gap-4"
      contentSlot={
        <>
          <CodeBlock
            wrap
            content={created.key}
            actionSlot={
              <CopyButton
                value={created.key}
                label="Copy API key"
                onError={() => toast.error('Failed to copy to clipboard')}
              />
            }
          />
          <Alert
            variant="info"
            description={
              <>
                Give it to the MCP client as the header <Code>Authorization: Bearer &lt;key&gt;</Code>, or as{' '}
                <Code>x-api-key</Code>.
              </>
            }
          />
        </>
      }
      footerActionsSlot={(close) => <Button onClick={close} content="Done" />}
    />
  );
}

/** The dialog that makes an API key and shows it once. Closing it forgets the key. */
export function CreateApiKeyDialog({ open, onOpenChange }: Props) {
  const create = useCreateApiKey();
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const form = useAppForm({
    defaultValues: { name: '', expires: NEVER },
    onSubmit: async ({ value }) => {
      const expiresInDays = value.expires === NEVER ? undefined : Number(value.expires);
      try {
        setCreated(await create.mutateAsync({ name: value.name.trim(), expiresInDays }));
        // What it answered holds the key, which this dialog alone is to have.
        create.reset();
      } catch {
        // Said in the dialog, from the mutation's error.
      }
    },
  });

  if (created !== null) {
    return <CreatedKey created={created} onOpenChange={onOpenChange} />;
  }
  return (
    <form.AppForm>
      <DialogLayout
        open={open}
        onOpenChange={onOpenChange}
        title="New API key"
        description="One for each agent or MCP client, so one can be revoked without the others."
        hasUnsavedChanges={() => form.state.isDefaultValue === false}
        contentSlot={
          <FormElement id={FORM_ID} className="gap-4 py-1" onSubmit={() => void form.handleSubmit()}>
            <InputField
              form={form}
              name="name"
              label="Name"
              required
              autoFocus
              autoComplete="off"
              maxLength={API_KEY_REQUEST_DEFAULTS.nameLength}
              placeholder="Claude Code on my laptop"
              description="What will use it, so you know which one to revoke."
              validators={{ onSubmit: ({ value }) => (value.trim() === '' ? 'Give the key a name.' : undefined) }}
            />
            <SelectField form={form} name="expires" label="Expires" options={EXPIRY_OPTIONS} />
            {create.isError && (
              <Alert variant="destructive" title="Couldn’t make the key" description={errorText(create.error)} />
            )}
          </FormElement>
        }
        footerActionsSlot={(close) => (
          <>
            <Button type="button" variant="outline" onClick={close} content="Cancel" />
            <form.SubmitButton form={FORM_ID} createLabel="Make key" loadingLabel="Making…" />
          </>
        )}
      />
    </form.AppForm>
  );
}
