import { HttpStatus } from '@mcp-skills/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { skillRow } from '@/storybook/fixtures';
import { apiError, apiRequest } from '@/storybook/mock-api';
import { NewSkillDialog } from './new-skill-dialog';

const meta = {
  component: NewSkillDialog,
  args: { open: true, onOpenChange: fn() },
  parameters: { api: { CreateSkill: { createSkill: skillRow({ name: 'deploy-it' }) } } },
} satisfies Meta<typeof NewSkillDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CreatesAndGoesToTheSkill: Story = {
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: /^Title/ }), 'Deploy it');
    await expect(await body.findByText('deploy-it')).toBeVisible();
    await userEvent.click(body.getByRole('radio', { name: /Directory/ }));
    await userEvent.click(body.getByRole('button', { name: 'Create & edit' }));
    await expect(await body.findByText('Navigated to /skills/deploy-it')).toBeVisible();
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
    await expect(apiRequest).toHaveBeenCalledWith('CreateSkill', {
      input: { title: 'Deploy it', description: '', format: 'dir', body: '# Deploy it\n\n' },
    });
  },
};

export const KeepsWhatWasTypedWhenRefused: Story = {
  parameters: { api: { CreateSkill: apiError(HttpStatus.Conflict, 'Skill "deploy-it" already exists') } },
  play: async ({ args, canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: /^Title/ }), 'Deploy it');
    await userEvent.click(body.getByRole('button', { name: 'Create & edit' }));
    await expect(await body.findByText('Skill "deploy-it" already exists')).toBeVisible();
    await expect(body.getByRole('textbox', { name: /^Title/ })).toHaveValue('Deploy it');
    await expect(args.onOpenChange).not.toHaveBeenCalled();
  },
};

export const HasATabPerWay: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('tab', { name: 'Upload' }));
    await expect(await body.findByRole('button', { name: 'Choose folder' })).toBeVisible();
    await expect(body.getByRole('button', { name: 'Import skill' })).toBeDisabled();
    await userEvent.click(body.getByRole('tab', { name: 'From Git' }));
    await expect(await body.findByRole('textbox', { name: /^Repository URL/ })).toBeVisible();
    await expect(body.getByRole('button', { name: 'Link skill' })).toBeDisabled();
  },
};
