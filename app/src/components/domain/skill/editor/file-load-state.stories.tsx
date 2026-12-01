import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { useSkillFileContent } from '@/lib/queries';
import { fileContent } from '@/storybook/fixtures';
import { apiError, apiRequest, pending } from '@/storybook/mock-api';
import { A_SKILL_ID } from '@/test/fixtures';
import { FileLoadState } from './file-load-state';

/** The state with the query it shows, as its callers hold it. */
function LoadedFile({ path }: { path: string }) {
  const file = useSkillFileContent(A_SKILL_ID, path);
  return <FileLoadState file={file} describeBinary={(size) => `${size} of bytes`} />;
}

const meta = {
  title: 'domain/skill/editor/file-load-state',
  component: LoadedFile,
  args: { path: 'logo.png' },
} satisfies Meta<typeof LoadedFile>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
  parameters: { api: { SkillFileContent: pending() } },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole('status')).toBeVisible();
  },
};

export const Binary: Story = {
  parameters: {
    api: {
      SkillFileContent: fileContent({ path: 'logo.png', content: 'AAEC', encoding: 'base64', binary: true, size: 3 }),
    },
  },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/3 B of bytes/)).toBeVisible();
  },
};

export const Failed: Story = {
  parameters: { api: { SkillFileContent: apiError(HttpStatus.NotFound, 'No file "logo.png"') } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/No file "logo\.png"/)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /again|Retry/i }));
    await expect(apiRequest).toHaveBeenCalledTimes(2);
  },
};
