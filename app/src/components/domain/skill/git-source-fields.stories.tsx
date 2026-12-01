import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { useAppForm } from '@/components/app-form';
import { EMPTY_GIT_SOURCE, GitSourceFields } from './git-source-fields';

/** The fields in a form of their own. */
function FieldsInAForm() {
  const form = useAppForm({ defaultValues: { source: EMPTY_GIT_SOURCE } });
  return <GitSourceFields form={form} />;
}

const meta = { title: 'domain/skill/git-source-fields', component: FieldsInAForm } satisfies Meta<typeof FieldsInAForm>;
export default meta;
type Story = StoryObj<typeof meta>;

export const APastedFolderLinkFillsAllThree: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('textbox', { name: /^Repository URL/ }));
    await userEvent.paste('https://github.com/cubicecho/cubeui/tree/main/skills/cubeui');
    await expect(canvas.getByRole('textbox', { name: /^Repository URL/ })).toHaveValue(
      'https://github.com/cubicecho/cubeui',
    );
    await expect(canvas.getByRole('textbox', { name: /^Branch or tag/ })).toHaveValue('main');
    await expect(canvas.getByRole('textbox', { name: /^Folder/ })).toHaveValue('skills/cubeui');
  },
};

export const RefusesCredentials: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const repo = await canvas.findByRole('textbox', { name: /^Repository URL/ });
    await userEvent.type(repo, 'https://user:pass@github.com/o/r');
    await expect(await canvas.findByText(/without embedded credentials/)).toBeVisible();
    await expect(repo).toBeInvalid();
  },
};
