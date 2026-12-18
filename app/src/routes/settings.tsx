import { createFileRoute } from '@tanstack/react-router';
import { CardLayout } from '@/components/card-layout';
import { ApiKeysCard } from '@/components/domain/auth/api-keys-card';
import { SessionsCard } from '@/components/domain/auth/sessions-card';
import { SignInSetupCard } from '@/components/domain/auth/sign-in-setup-card';
import { ToggleRow } from '@/components/domain/toggle-row';
import { PageLayout } from '@/components/page-layout';
import { PropertyList, PropertyRow } from '@/components/property-list';
import { Button } from '@/components/ui/button';
import { Code, CodeBlock } from '@/components/ui/code';
import { RefreshCw } from '@/components/ui/icons';
import { ThemePicker } from '@/components/ui/theme-picker';
import { formatDuration } from '@/lib/format';
import { useReloadConfig, useServerStatus, useSettings, useUpdateSettings } from '@/lib/queries';
import { SKILL_TOOL_MODE_HINTS, SKILL_TOOL_MODE_LABELS } from '@/lib/skill-tool-mode';
import { useToasts } from '@/lib/toast';

/** The `/settings` route. */
export const Route = createFileRoute('/settings')({
  component: SettingsPage,
});

/** Toggles for how the MCP endpoints behave: tool exposure, how agents find skills, agent authoring and HTTP live updates. */
function McpOptionsCard() {
  const toast = useToasts();
  const { data: settings, isPending } = useSettings();
  const updateSettings = useUpdateSettings();

  return (
    <CardLayout
      level={2}
      title="MCP options"
      description={
        <>
          How the <Code>/mcp</Code> endpoints behave. Workspaces can override tool exposure per endpoint.
        </>
      }
      loading={isPending}
      contentClassName="flex flex-col gap-4"
      contentSlot={
        settings && (
          <>
            <ToggleRow
              title={SKILL_TOOL_MODE_LABELS['per-skill']}
              description={SKILL_TOOL_MODE_HINTS[settings.skillToolMode]}
              checked={settings.skillToolMode === 'per-skill'}
              disabled={updateSettings.isPending}
              onCheckedChange={(checked) =>
                updateSettings.mutate(
                  { skillToolMode: checked ? 'per-skill' : 'loader' },
                  { onSuccess: () => toast.success('MCP tool exposure updated'), onError: toast.apiError },
                )
              }
            />
            <ToggleRow
              title="Tell agents to search first"
              description={
                settings.loaderInstructions
                  ? 'A loader endpoint tells the agent to search it at the start of every task.'
                  : 'A loader endpoint sends no instructions; the agent decides when to search it.'
              }
              checked={settings.loaderInstructions}
              disabled={updateSettings.isPending}
              onCheckedChange={(loaderInstructions) =>
                updateSettings.mutate(
                  { loaderInstructions },
                  {
                    onSuccess: () =>
                      toast.success(
                        loaderInstructions ? 'Loader endpoints tell agents to search first' : 'Loader instructions off',
                      ),
                    onError: toast.apiError,
                  },
                )
              }
            />
            <ToggleRow
              title="Load the best search match"
              description={
                settings.searchAutoLoad
                  ? 'When one match clearly outranks the rest, search_skills returns that whole skill, saving a load_skill call.'
                  : 'search_skills lists matches only; the agent loads the one it wants.'
              }
              checked={settings.searchAutoLoad}
              disabled={updateSettings.isPending}
              onCheckedChange={(searchAutoLoad) =>
                updateSettings.mutate(
                  { searchAutoLoad },
                  {
                    onSuccess: () =>
                      toast.success(searchAutoLoad ? 'Search loads the best match' : 'Search lists matches only'),
                    onError: toast.apiError,
                  },
                )
              }
            />
            <ToggleRow
              title="Allow agents to author skills"
              description={
                settings.authoringEnabled
                  ? 'Authoring tools (create_skill, update_skill, …) are exposed on every endpoint.'
                  : 'Endpoints are read-only.'
              }
              checked={settings.authoringEnabled}
              disabled={updateSettings.isPending}
              onCheckedChange={(authoringEnabled) =>
                updateSettings.mutate(
                  { authoringEnabled },
                  {
                    onSuccess: () =>
                      toast.success(
                        authoringEnabled ? 'Agent authoring enabled' : 'Agent authoring disabled — endpoints read-only',
                      ),
                    onError: toast.apiError,
                  },
                )
              }
            />
            <ToggleRow
              title="Push live updates over HTTP"
              description={
                settings.httpLiveUpdates
                  ? '2025-era clients get sessions that push list_changed and resources/updated over SSE; modern clients are told of list changes on subscriptions/listen.'
                  : '/mcp is stateless; clients re-poll resources/list. Live updates over stdio are always on.'
              }
              checked={settings.httpLiveUpdates}
              disabled={updateSettings.isPending}
              onCheckedChange={(httpLiveUpdates) =>
                updateSettings.mutate(
                  { httpLiveUpdates },
                  {
                    onSuccess: () =>
                      toast.success(
                        httpLiveUpdates
                          ? 'HTTP live updates enabled — /mcp runs stateful sessions'
                          : 'HTTP live updates disabled — /mcp is stateless',
                      ),
                    onError: toast.apiError,
                  },
                )
              }
            />
          </>
        )
      }
    />
  );
}

/** The switch that announces the server on the local network, so an mcp-router there can find and link it. */
function LanDiscoveryCard() {
  const toast = useToasts();
  const { data: settings, isPending } = useSettings();
  const updateSettings = useUpdateSettings();

  return (
    <CardLayout
      level={2}
      title="Network discovery"
      description={
        <>
          The server always describes its endpoints at <Code>/.well-known/ai-catalog.json</Code>. Advertising also
          announces it over mDNS (<Code>_mcp._tcp</Code>), so tools on the same network find it without its address.
        </>
      }
      loading={isPending}
      contentSlot={
        settings && (
          <ToggleRow
            title="Advertise on the local network"
            description={
              settings.lanAdvertise
                ? 'Announced over mDNS. Connecting still needs an API key, unless this server asks for none.'
                : 'Not announced. Clients need this server’s address to connect.'
            }
            checked={settings.lanAdvertise}
            disabled={updateSettings.isPending}
            onCheckedChange={(lanAdvertise) =>
              updateSettings.mutate(
                { lanAdvertise },
                {
                  onSuccess: () =>
                    toast.success(lanAdvertise ? 'Advertising on the local network' : 'Stopped advertising'),
                  onError: toast.apiError,
                },
              )
            }
          />
        )
      }
    />
  );
}

/** The theme choice, which lives in this browser's storage, not on the server. */
function ThemeCard() {
  return (
    <CardLayout
      level={2}
      title="Theme"
      description="How the app looks in this browser. Stored on this device, not on the server."
      contentSlot={<ThemePicker />}
    />
  );
}

/** Server status, API keys and sign-in, the MCP options, network discovery, a reload-from-disk button and the stdio command line. */
function SettingsPage() {
  const toast = useToasts();
  const { data, isPending } = useServerStatus();

  const reloadConfig = useReloadConfig();

  const reload = () => {
    reloadConfig.mutate(undefined, {
      onSuccess: (result) => {
        toast.success(`Reloaded: ${result.skillCount} skills, ${result.workspaceCount} workspaces`);
      },
      onError: toast.apiError,
    });
  };

  return (
    <PageLayout
      title="Settings"
      description="Server status and configuration."
      contentSlot={
        <div className="flex flex-col gap-6 py-6">
          <CardLayout
            level={2}
            title="Status"
            loading={isPending}
            contentSlot={
              data && (
                <PropertyList
                  contentSlot={[
                    <PropertyRow key="version" label="Version" value={data.version} />,
                    <PropertyRow key="port" label="Port" value={String(data.port)} />,
                    <PropertyRow key="uptime" label="Uptime" value={formatDuration(data.uptimeSeconds)} />,
                    <PropertyRow key="skills" label="Skills" value={String(data.skillCount)} />,
                    <PropertyRow key="workspaces" label="Workspaces" value={String(data.workspaceCount)} />,
                  ]}
                />
              )
            }
          />

          <ThemeCard />

          <ApiKeysCard />

          <SignInSetupCard />

          <SessionsCard />

          <McpOptionsCard />

          <LanDiscoveryCard />

          <CardLayout
            level={2}
            title="Reload from the database"
            description="Changes made here or over MCP show at once. Reload to pick up what another server on the same database changed."
            contentSlot={
              <Button
                variant="outline"
                className="self-start"
                onClick={reload}
                content="Reload"
                iconSlot={<RefreshCw />}
              />
            }
          />

          <CardLayout
            level={2}
            title="Connect over stdio"
            description="Run the server as a stdio MCP process instead of HTTP."
            contentSlot={
              <CodeBlock
                content={`# all skills\nmcp-skills-stdio --data-dir /path/to/data\n\n# only a workspace's skills\nmcp-skills-stdio --data-dir /path/to/data --workspace backend`}
              />
            }
          />
        </div>
      }
    />
  );
}
