import { InputField, useAppForm } from '@/components/app-form';
import { Alert } from '@/components/ui/alert';
import { FormElement } from '@/components/ui/form-element';
import { errorText } from '@/lib/error-text';
import { usePairSso } from '@/lib/queries';

/** Pairs with a sign-in provider from the setup URL it gave. Offer it only where the caller may pair. */
export function PairProviderForm({
  onPaired,
}: {
  /** Called once the provider is paired. */
  onPaired?: () => void;
}) {
  const pair = usePairSso();
  const form = useAppForm({
    defaultValues: { setupUrl: '' },
    onSubmit: async ({ value }) => {
      try {
        await pair.mutateAsync(value.setupUrl.trim());
        form.reset();
        onPaired?.();
      } catch {
        // Said under the field, from the mutation's error.
      }
    },
  });

  return (
    <form.AppForm>
      <FormElement className="max-w-lg gap-4" onSubmit={() => void form.handleSubmit()}>
        <InputField
          form={form}
          name="setupUrl"
          label="Setup URL"
          required
          inputMode="url"
          autoComplete="off"
          description="From your OpenID Connect provider. This server registers itself there. Whoever the provider vouches for can then sign in here, so use one you run or trust."
          validators={{ onSubmit: ({ value }) => (value.trim() === '' ? 'Paste the setup URL.' : undefined) }}
        />
        {pair.isError && (
          <Alert
            variant="destructive"
            title="Couldn’t add the provider"
            description={`${errorText(pair.error)} Check the setup URL, or ask the provider for a new one.`}
          />
        )}
        <form.SubmitButton createLabel="Add provider" loadingLabel="Adding…" />
      </FormElement>
    </form.AppForm>
  );
}
